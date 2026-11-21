import { cmd, pipeline } from './_store.js';

// 1-on-1 voice/video calls. Audio/video go straight between the two browsers (WebRTC);
// the server only passes the setup messages ("signals") between them.
export const RING_SECS = 40;   // how long a call rings before giving up
export const ALIVE_SECS = 20;  // a participant who stops checking in this long has left
const CALL_TTL = 4 * 3600;

export const callKey = (id) => `chat:call:${id}`;
export const sigKey = (id, u) => `chat:sig:${id}:${u}`;
export const ringKey = (u) => `chat:ringing:${u}`;
export const busyKey = (u) => `chat:incall:${u}`;
export const isCallId = (id) => /^[a-f0-9]{16}$/.test(String(id || ''));

// STUN finds a direct route between the two browsers. Some networks (strict school/work Wi-Fi,
// some mobile data) also need a TURN relay: set TURN_URL / TURN_USERNAME / TURN_CREDENTIAL.
export function iceServers() {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (process.env.TURN_URL) {
    list.push({
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || '',
    });
  }
  return list;
}

export async function getCall(id) {
  if (!isCallId(id)) return null;
  const raw = await cmd('GET', callKey(id));
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
export const saveCall = (c) => cmd('SET', callKey(c.id), JSON.stringify(c), 'EX', CALL_TTL);
export const otherSide = (c, u) => (c.from === u ? c.to : c.from);
export const callView = (c) => ({ id: c.id, from: c.from, to: c.to, video: c.video, state: c.state, reason: c.reason || null, started: c.started || null });

export async function endCall(c, by, reason) {
  if (c.state !== 'ended') Object.assign(c, { state: 'ended', endedBy: by, reason, ended: Date.now() });
  const [ring, b1, b2] = await pipeline([['GET', ringKey(c.to)], ['GET', busyKey(c.from)], ['GET', busyKey(c.to)]]);
  const cmds = [['SET', callKey(c.id), JSON.stringify(c), 'EX', 600]];
  if (ring === c.id) cmds.push(['DEL', ringKey(c.to)]);
  if (b1 === c.id) cmds.push(['DEL', busyKey(c.from)]);
  if (b2 === c.id) cmds.push(['DEL', busyKey(c.to)]);
  await pipeline(cmds);
}
