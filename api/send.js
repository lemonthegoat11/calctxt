import { cmd, pipeline, route, cleanChannel, readBody, isImageId, MAX_MESSAGES_PER_CHANNEL } from './_store.js';
import { requireUser } from './_auth.js';
import { getChannel, canView } from './_channels.js';
import { loadServer, chanListKey, msgsKey } from './_servers.js';
import { blockSlurs } from './_moderation.js';
import { DM, isDmId, dmKey, parseDm, dmMsgsKey, lastKey, readKey, parseRead, markOf, bumpRead, recordMentions } from './_unread.js';

// POST /api/send  { server, channel, text, image? (id from /api/upload) }
// server "dm" + channel <dm id> sends a direct message.
export default route(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const user = await requireUser(req, res);
  if (!user) return;

  const body = readBody(req);
  const text = String(body.text || '').trim().slice(0, 2000);
  const image = isImageId(body.image) ? body.image : null;
  if (!text && !image) return res.status(400).json({ error: 'Empty message' });

  const msg = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    user: user.username,
    text,
    image,
    ts: Date.now(),
  };

  let key, sid, chan, server = null, ch = null;
  if (body.server === DM) {
    sid = DM;
    chan = String(body.channel || '');
    const d = isDmId(chan) ? parseDm(await cmd('GET', dmKey(chan))) : null;
    if (!d || !d.users.includes(user.username)) return res.status(404).json({ error: "That conversation doesn't exist" });
    if (await blockSlurs(req, res, user, [text])) return;
    key = dmMsgsKey(chan);
  } else {
    server = await loadServer(res, body.server, user);
    if (!server) return;
    sid = server.id;
    chan = cleanChannel(body.channel) || 'general';
    if (await blockSlurs(req, res, user, [text])) return;
    if (chan !== 'general' && !(await cmd('LRANGE', chanListKey(sid), 0, -1)).includes(chan)) {
      return res.status(404).json({ error: 'That channel was deleted' });
    }
    ch = await getChannel(server, chan);
    if (!canView(ch, user, server)) return res.status(403).json({ error: "You're not in this channel" });
    key = msgsKey(sid, chan);
  }

  const [, , , readRaw] = await pipeline([
    ['RPUSH', key, JSON.stringify(msg)],
    ['LTRIM', key, -MAX_MESSAGES_PER_CHANNEL, -1],
    ['SET', lastKey(sid, chan), String(msg.ts)],
    ['GET', readKey(user.username)],
  ]);
  // your own message doesn't make the channel unread for you
  const read = parseRead(readRaw);
  if (bumpRead(read, markOf(sid, chan), msg.ts)) await cmd('SET', readKey(user.username), JSON.stringify(read));
  if (ch) await recordMentions(user, server, ch, msg);
  res.status(200).json({ message: msg });
});
