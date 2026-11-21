import crypto from 'node:crypto';
import { cmd, pipeline, route, readBody } from './_store.js';
import { requireUser, cleanUsername, userKey, parseUser, statusOf } from './_auth.js';
import {
  RING_SECS, ALIVE_SECS, callKey, sigKey, ringKey, busyKey, iceServers,
  getCall, saveCall, otherSide, callView, endCall,
} from './_calls.js';

const MAX_SIGNAL = 30000;

// GET  /api/call?id=ID          -> { call, signals, peerAlive }  (checked ~every second during a call)
// POST /api/call
//   { action: "start", to, video }     -> { call, ice }
//   { action: "accept", id }           -> { call, ice }
//   { action: "decline" | "hangup", id }
//   { action: "signal", id, data }     -> pass a WebRTC setup message to the other person
export default route(async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;

  if (req.method === 'GET') {
    const c = await getCall(req.query.id);
    if (!c || (c.from !== me.username && c.to !== me.username)) return res.status(404).json({ error: 'Call not found' });
    const peer = otherSide(c, me.username);
    if (c.state === 'ringing' && c.from === me.username && (await cmd('GET', ringKey(c.to))) !== c.id) {
      await endCall(c, peer, 'no-answer'); // rang out
    }
    const key = sigKey(c.id, me.username);
    const pre = [['LRANGE', key, 0, -1], ['GET', busyKey(peer)]];
    if (c.state !== 'ended') pre.push(['SET', busyKey(me.username), c.id, 'EX', ALIVE_SECS]);
    const [raw, peerBusy] = await pipeline(pre);
    if (raw.length) await cmd('LTRIM', key, raw.length, -1); // remove only what we read
    const signals = raw.map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
    let peerAlive = true;
    if (c.state === 'active' && peerBusy !== c.id && Date.now() - (c.started || 0) > ALIVE_SECS * 1000) {
      peerAlive = false;
      await endCall(c, peer, 'lost');
    }
    return res.status(200).json({ call: callView(c), signals, peerAlive });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });

  const b = readBody(req);

  if (b.action === 'start') {
    const to = cleanUsername(b.to);
    if (!to || to === me.username) return res.status(400).json({ error: "You can't call that person" });
    const [raw, theirRing, theirBusy, myBusy] = await pipeline([
      ['GET', userKey(to)], ['GET', ringKey(to)], ['GET', busyKey(to)], ['GET', busyKey(me.username)],
    ]);
    if (!raw) return res.status(404).json({ error: 'No such user' });
    const target = parseUser(raw);
    if (target.banned || statusOf(target) !== 'approved') return res.status(400).json({ error: "You can't call that person" });
    if (myBusy) {
      const mine = await getCall(myBusy);
      if (mine && mine.state !== 'ended') return res.status(409).json({ error: "You're already in a call" });
    }
    if (theirRing || theirBusy) return res.status(409).json({ error: `${target.displayName || to} is busy in another call` });
    const c = { id: crypto.randomBytes(8).toString('hex'), from: me.username, to, video: !!b.video, state: 'ringing', created: Date.now() };
    await pipeline([
      ['SET', callKey(c.id), JSON.stringify(c), 'EX', 4 * 3600],
      ['SET', ringKey(to), c.id, 'EX', RING_SECS],
      ['SET', busyKey(me.username), c.id, 'EX', ALIVE_SECS],
    ]);
    return res.status(200).json({ call: callView(c), ice: iceServers() });
  }

  const c = await getCall(b.id);
  if (!c || (c.from !== me.username && c.to !== me.username)) return res.status(404).json({ error: 'That call has ended' });

  if (b.action === 'accept') {
    if (c.to !== me.username || c.state !== 'ringing' || (await cmd('GET', ringKey(me.username))) !== c.id) {
      return res.status(410).json({ error: 'That call has ended' });
    }
    Object.assign(c, { state: 'active', started: Date.now() });
    await pipeline([
      ['SET', callKey(c.id), JSON.stringify(c), 'EX', 4 * 3600],
      ['SET', busyKey(me.username), c.id, 'EX', ALIVE_SECS],
      ['DEL', ringKey(me.username)],
    ]);
    return res.status(200).json({ call: callView(c), ice: iceServers() });
  }

  if (b.action === 'decline' || b.action === 'hangup') {
    const reason = b.action === 'decline' ? 'declined' : c.state === 'ringing' ? 'cancelled' : 'hangup';
    await endCall(c, me.username, reason);
    return res.status(200).json({ ok: true });
  }

  if (b.action === 'signal') {
    if (c.state === 'ended') return res.status(410).json({ error: 'That call has ended' });
    const data = JSON.stringify(b.data || null);
    if (data.length > MAX_SIGNAL) return res.status(400).json({ error: 'Signal too large' });
    const key = sigKey(c.id, otherSide(c, me.username));
    await pipeline([['RPUSH', key, data], ['EXPIRE', key, 300]]);
    return res.status(200).json({ ok: true });
  }

  res.status(400).json({ error: 'Unknown action' });
});
