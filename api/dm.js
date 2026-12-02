import crypto from 'node:crypto';
import { cmd, pipeline, route, readBody } from './_store.js';
import { requireUser, cleanUsername, resolveUsername, userKey, parseUser, statusOf } from './_auth.js';
import { dmKey, dmPairKey, userDmKey, parseDm } from './_unread.js';

// POST /api/dm  { to: username }  -> { id, with }   opens (or creates) your DM with someone
export default route(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const me = await requireUser(req, res);
  if (!me) return;

  const to = await resolveUsername(cleanUsername(String(readBody(req).to || '').replace(/^@/, '')));
  if (!to) return res.status(404).json({ error: 'No one has that username' });
  if (to === me.username) return res.status(400).json({ error: "You can't message yourself" });
  const raw = await cmd('GET', userKey(to));
  const them = raw && parseUser(raw);
  if (!them || them.banned || statusOf(them) !== 'approved') return res.status(400).json({ error: "You can't message that person" });

  const pair = dmPairKey(me.username, to);
  let id = await cmd('GET', pair);
  if (!id || !parseDm(await cmd('GET', dmKey(id)))) {
    const fresh = crypto.randomBytes(6).toString('hex');
    await cmd('SET', dmKey(fresh), JSON.stringify({ id: fresh, users: [me.username, to], created: Date.now() }));
    // if two people open it at the same moment, keep whichever was saved first
    const won = await cmd('SET', pair, fresh, 'NX');
    if (won) id = fresh;
    else { id = await cmd('GET', pair); if (!parseDm(await cmd('GET', dmKey(id)))) { await cmd('SET', pair, fresh); id = fresh; } }
  }
  // put it in both people's DM lists (once)
  await pipeline([
    ['LREM', userDmKey(me.username), 0, id], ['LPUSH', userDmKey(me.username), id],
    ['LREM', userDmKey(to), 0, id], ['LPUSH', userDmKey(to), id],
  ]);
  res.status(200).json({ id, with: to });
});
