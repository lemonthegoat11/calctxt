import { cmd, pipeline } from './_store.js';
import { userKey, reservedKey, SESSION_TTL, saveUser } from './_auth.js';
import { MAIN, srvKey, memKey, userSrvKey, chanListKey, chanKey, parseServer } from './_servers.js';
import { parseChannel } from './_channels.js';

export const RENAME_COOLDOWN_MS = 10 * 60 * 1000;

// Updates channel owner/member lists in one server (Home or another one).
async function renameInChannels(sid, oldName, newName) {
  const names = ['general', ...(await cmd('LRANGE', chanListKey(sid), 0, -1)).filter((c) => c !== 'general')];
  const raws = (await pipeline([['MGET', ...names.map((n) => chanKey(sid, n))]]))[0];
  const writes = [];
  names.forEach((n, i) => {
    if (!raws[i]) return;
    const ch = parseChannel(n, raws[i]);
    if (ch.owner !== oldName && !ch.members.includes(oldName)) return;
    if (ch.owner === oldName) ch.owner = newName;
    ch.members = [...new Set(ch.members.map((m) => (m === oldName ? newName : m)))];
    writes.push(['SET', chanKey(sid, n), JSON.stringify(ch)]);
  });
  if (writes.length) await pipeline(writes);
}

/**
 * Moves an account from user.username to newName: the account itself, the session,
 * user list, servers (owner + member lists), channels (creator + members), strikes, pending list.
 * Old messages aren't rewritten; they're shown with the new name through chat:reserved:<old>.
 * Returns false if newName was taken in the meantime.
 */
export async function renameUser(user, newName, token) {
  const oldName = user.username;
  const former = [...new Set([...(user.formerNames || []), oldName])].filter((n) => n !== newName);
  const moved = { ...user, username: newName, formerNames: former, renamedAt: Date.now() };
  // if their display name was just their old username, update it too
  if (String(user.displayName || '').toLowerCase() === oldName) moved.displayName = newName;
  if (!(await cmd('SET', userKey(newName), JSON.stringify(moved), 'NX'))) return false;

  const [list, ownerKey, pending, strikes, myServers] = await pipeline([
    ['LRANGE', 'chat:userlist', 0, -1],
    ['GET', 'chat:owner'],
    ['SISMEMBER', 'chat:pending', oldName],
    ['GET', `chat:strikes:${oldName}`],
    ['LRANGE', userSrvKey(oldName), 0, -1],
  ]);
  const cmds = [
    ['DEL', userKey(oldName)],
    // every old name now points at the newest one; the new name is no longer "reserved"
    ...former.map((n) => ['SET', reservedKey(n), newName]),
    ['DEL', reservedKey(newName)],
  ];
  if (token) cmds.push(['SET', `chat:sess:${token}`, newName, 'EX', SESSION_TTL]);
  const idx = list.indexOf(oldName);
  if (idx >= 0) cmds.push(['LSET', 'chat:userlist', idx, newName]);
  if (ownerKey === oldName) cmds.push(['SET', 'chat:owner', newName]);
  if (pending === 1) cmds.push(['SREM', 'chat:pending', oldName], ['SADD', 'chat:pending', newName]);
  if (strikes) cmds.push(['SET', `chat:strikes:${newName}`, strikes, 'EX', 24 * 3600], ['DEL', `chat:strikes:${oldName}`]);
  if (myServers.length) cmds.push(['DEL', userSrvKey(oldName)], ['RPUSH', userSrvKey(newName), ...myServers]);
  await pipeline(cmds);

  // servers you're in: member lists, ownership, and their channels
  const ids = [...new Set(myServers)].filter((id) => id && id !== MAIN);
  if (ids.length) {
    const raws = (await pipeline([['MGET', ...ids.map(srvKey)]]))[0];
    const writes = [];
    ids.forEach((id, i) => {
      writes.push(['SREM', memKey(id), oldName], ['SADD', memKey(id), newName]);
      const s = parseServer(raws[i]);
      if (s && s.owner === oldName) { s.owner = newName; writes.push(['SET', srvKey(id), JSON.stringify(s)]); }
    });
    await pipeline(writes);
  }
  for (const sid of [MAIN, ...ids]) await renameInChannels(sid, oldName, newName);

  Object.assign(user, moved);
  return true;
}

export { saveUser };
