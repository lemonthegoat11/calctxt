import { cmd, pipeline } from './_store.js';
import { userKey, parseUser, statusOf, resolveUsername } from './_auth.js';
import { MAIN, memKey, chanListKey, chanKey } from './_servers.js';
import { parseChannel, canView } from './_channels.js';

/* ---------- unread dots, mention badges, DMs ----------
   chat:last:<server>:<channel>  time of the newest message in a channel ("dm" is the server for DMs)
   chat:read:<user>              JSON { "<server>:<channel>": time you last read it }
   chat:mentions:<user>          list of { s: server, c: channel, id, ts, from } (newest first, last 100)
   chat:dm:<id>                  { id, users: [a, b], created }
   chat:dmpair:<a>|<b>           the DM id between two people (names sorted)
   chat:udm:<user>               list of your DM ids */
export const DM = 'dm';
export const lastKey = (sid, chan) => `chat:last:${sid}:${chan}`;
export const readKey = (u) => `chat:read:${u}`;
export const mentionKey = (u) => `chat:mentions:${u}`;
export const dmKey = (id) => `chat:dm:${id}`;
export const dmPairKey = (a, b) => `chat:dmpair:${[a, b].sort().join('|')}`;
export const userDmKey = (u) => `chat:udm:${u}`;
export const dmMsgsKey = (id) => `chat:msgs:dm:${id}`;
export const isDmId = (id) => /^[a-f0-9]{12}$/.test(String(id || ''));
export const markOf = (sid, chan) => `${sid}:${chan}`;

export function parseRead(raw) {
  try { const o = JSON.parse(raw || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
export function parseMentions(list) {
  return (list || []).map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}
export function parseDm(raw) {
  try { const d = JSON.parse(raw); return d && Array.isArray(d.users) ? d : null; } catch { return null; }
}

// Mark a channel read up to `ts` (only ever moves forward). Returns true if it changed.
export function bumpRead(read, mark, ts) {
  if (!ts || +ts <= (read[mark] || 0)) return false;
  read[mark] = +ts;
  return true;
}
export const saveRead = (username, read) => cmd('SET', readKey(username), JSON.stringify(read));

// Unread / mention counts for every channel you can see in each of `servers` (server objects).
// Returns { [serverId]: { u: bool, m: number, chans: { [channel]: { u, m } } } }.
export async function unreadForServers(me, servers, read, mentions) {
  if (!servers.length) return {};
  const lists = await pipeline(servers.map((s) => ['LRANGE', chanListKey(s.id), 0, -1]));
  const pairs = [];
  servers.forEach((s, i) => {
    for (const n of ['general', ...(lists[i] || []).filter((c) => c !== 'general')]) pairs.push([s, n]);
  });
  const [metas, lasts] = await pipeline([
    ['MGET', ...pairs.map(([s, n]) => chanKey(s.id, n))],
    ['MGET', ...pairs.map(([s, n]) => lastKey(s.id, n))],
  ]);
  const out = {};
  pairs.forEach(([s, n], i) => {
    const ch = parseChannel(n, metas[i]);
    if (!canView(ch, me, s)) return;
    const mark = read[markOf(s.id, n)] || 0;
    const u = +(lasts[i] || 0) > mark;
    const m = mentions.filter((x) => x.s === s.id && x.c === n && x.ts > mark).length;
    const srv = (out[s.id] ||= { u: false, m: 0, chans: {} });
    srv.chans[n] = { u, m };
    srv.u ||= u;
    srv.m += m;
  });
  return out;
}

// Your DMs: [{ id, with, last, u }] newest first.
export async function dmList(me, read) {
  const ids = [...new Set(await cmd('LRANGE', userDmKey(me.username), 0, -1))].filter(isDmId);
  if (!ids.length) return [];
  const [metas, lasts] = await pipeline([['MGET', ...ids.map(dmKey)], ['MGET', ...ids.map((id) => lastKey(DM, id))]]);
  const out = [];
  ids.forEach((id, i) => {
    const d = parseDm(metas[i]);
    if (!d || !d.users.includes(me.username)) return;
    const last = +(lasts[i] || 0);
    out.push({ id, with: d.users.find((u) => u !== me.username) || me.username, last: last || d.created || 0, u: last > (read[markOf(DM, id)] || 0) });
  });
  return out.sort((a, b) => b.last - a.last);
}

// "@name" words in a message (lowercase, unique, at most 10).
export function extractMentions(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[^a-z0-9_.@])@([a-z0-9_.]{3,20})/gi)) {
    out.add(m[1].toLowerCase().replace(/\.+$/, ''));
    if (out.size >= 10) break;
  }
  return [...out].filter((n) => n.length >= 3);
}

// Records a mention for everyone @named in a server channel message who can see that channel.
export async function recordMentions(sender, server, ch, msg) {
  const names = extractMentions(msg.text);
  if (!names.length) return;
  const current = [...new Set((await Promise.all(names.map(resolveUsername))).filter(Boolean))].filter((n) => n !== sender.username);
  if (!current.length) return;
  const raws = await cmd('MGET', ...current.map(userKey));
  let people = raws.map((r) => (r ? parseUser(r) : null)).filter((u) => u && !u.banned && statusOf(u) === 'approved');
  if (server.id !== MAIN && people.length) {
    const inServer = await cmd('SMISMEMBER', memKey(server.id), ...people.map((u) => u.username));
    people = people.filter((_, i) => inServer[i]);
  }
  people = people.filter((u) => canView(ch, u, server));
  if (!people.length) return;
  const rec = JSON.stringify({ s: server.id, c: ch.name, id: msg.id, ts: msg.ts, from: sender.username });
  await pipeline(people.flatMap((u) => [['LPUSH', mentionKey(u.username), rec], ['LTRIM', mentionKey(u.username), 0, 99]]));
}
