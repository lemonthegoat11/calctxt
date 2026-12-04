// Storage helper. Uses Upstash Redis (REST) when its env vars are present,
// otherwise an in-memory store for local development / testing.
// Files starting with "_" in /api are not exposed as routes on Vercel.

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

export const MAX_MESSAGES_PER_CHANNEL = 500;
export const MAX_CHANNELS = 50;
export const ONLINE_WINDOW_MS = 30_000;

// The site-wide announcement banner (posted by the owner/co-owners): { id, text, by, byName, ts, until }
export const ANNOUNCE_KEY = 'chat:announce';
export function parseAnnouncement(raw) {
  try {
    const a = raw ? JSON.parse(raw) : null;
    return a && (!a.until || a.until > Date.now()) ? a : null;
  } catch { return null; }
}

// Sends commands to Upstash (counts toward the monthly command limit).
async function remote(cmds) {
  if (!cmds.length) return [];
  const r = await fetch(`${REDIS_URL.replace(/\/$/, '')}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds.map((c) => c.map(String))),
  });
  if (!r.ok) throw new Error(`Database error (${r.status})`);
  const out = await r.json();
  return out.map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

/* ---------- memory cache in front of Upstash ----------
   Upstash's free plan allows 500k commands a month, and every open chat checks for news every 2s.
   On a single always-on server (Render), this process remembers what it has read and answers
   repeat reads from memory. Every change is still written to Upstash straight away, so nothing is lost.
   Off on Vercel (many short-lived copies can't share memory), or with UPSTASH_CACHE=off.
   Note: edits made by hand in the Upstash console show up after the next restart/redeploy. */
const CACHE = !!(REDIS_URL && REDIS_TOKEN) && !process.env.VERCEL && process.env.UPSTASH_CACHE !== 'off';
const loaded = new Set();   // keys whose full current value is in memory
const writeGen = new Map(); // bumps whenever a key is written, so a slow load can't store an old value

// Short-lived data that never needs saving: who's online, call ringing/signals, login attempt counters.
const LOCAL = ['chat:online', 'chat:ringing:', 'chat:incall:', 'chat:sig:', 'chat:call:', 'chat:fail:'];
const isLocal = (k) => LOCAL.some((p) => k === p || k.startsWith(p));

const READS = new Set(['GET', 'MGET', 'LRANGE', 'SISMEMBER', 'SMISMEMBER', 'SMEMBERS', 'SCARD', 'EXISTS', 'ZRANGEBYSCORE']);
const keysOf = (c) => (['MGET', 'DEL', 'EXISTS'].includes(c[0]) ? c.slice(1) : [c[1]]);

function forget(k) {
  mem.strings.delete(k); mem.expires.delete(k);
  delete mem.lists[k]; delete mem.sets[k]; delete mem.zsets[k];
}

// Copies keys from Upstash into memory (once each; about 3 commands per key).
async function ensureLoaded(keys) {
  const missing = [...new Set(keys)].filter((k) => !loaded.has(k));
  if (!missing.length) return;
  const gens = missing.map((k) => writeGen.get(k) || 0);
  const meta = await remote(missing.flatMap((k) => [['TYPE', k], ['PTTL', k]]));
  const fetchFor = { string: (k) => ['GET', k], list: (k) => ['LRANGE', k, 0, -1], set: (k) => ['SMEMBERS', k], zset: (k) => ['ZRANGE', k, 0, -1, 'WITHSCORES'] };
  const want = missing.map((k, i) => fetchFor[meta[2 * i]]?.(k)).filter(Boolean);
  const vals = await remote(want);
  let v = 0;
  missing.forEach((k, i) => {
    const type = meta[2 * i];
    const ttl = +meta[2 * i + 1];
    const val = fetchFor[type] ? vals[v++] : null;
    if ((writeGen.get(k) || 0) !== gens[i]) return; // changed while loading: try again next time
    forget(k);
    if (type === 'string') mem.strings.set(k, val);
    else if (type === 'list') mem.lists[k] = val;
    else if (type === 'set') mem.sets[k] = new Set(val);
    else if (type === 'zset') { const z = new Map(); for (let j = 0; j < val.length; j += 2) z.set(val[j], +val[j + 1]); mem.zsets[k] = z; }
    if (ttl > 0) mem.expires.set(k, Date.now() + ttl);
    loaded.add(k);
  });
}

async function cachedPipeline(cmds) {
  const out = new Array(cmds.length);
  const shared = []; // [index, cmd] for data saved in Upstash
  cmds.forEach((c, i) => {
    if (isLocal(c[1] || '')) out[i] = memExec(c);
    else shared.push([i, c]);
  });
  if (!shared.length) return out;

  const hasWrite = shared.some(([, c]) => !READS.has(c[0]));
  if (!hasWrite) {
    await ensureLoaded(shared.flatMap(([, c]) => keysOf(c)));
    if (shared.every(([, c]) => keysOf(c).every((k) => loaded.has(k)))) {
      for (const [i, c] of shared) out[i] = memExec(c);
      return out;
    }
  }

  // Writes (or a key that couldn't be cached): Upstash does it, then memory copies the change.
  const res = await remote(shared.map(([, c]) => c));
  shared.forEach(([i, c], j) => {
    out[i] = res[j];
    if (READS.has(c[0])) return;
    const ks = keysOf(c);
    ks.forEach((k) => writeGen.set(k, (writeGen.get(k) || 0) + 1));
    if (c[0] === 'DEL') { ks.forEach((k) => { forget(k); loaded.add(k); }); return; }
    if (c[0] === 'SET' && !c.slice(3).some((o) => o.toUpperCase() === 'NX')) { memExec(c); loaded.add(c[1]); return; }
    if (c[0] === 'SET' && res[j] === 'OK') { memExec(c.filter((o, n) => n < 3 || o.toUpperCase() !== 'NX')); loaded.add(c[1]); return; }
    if (ks.every((k) => loaded.has(k))) memExec(c);
  });
  return out;
}

export async function pipeline(cmds) {
  cmds = cmds.map((c) => { const s = c.map(String); s[0] = s[0].toUpperCase(); return s; });
  if (REDIS_URL && REDIS_TOKEN) return CACHE ? cachedPipeline(cmds) : remote(cmds);
  if (process.env.VERCEL) {
    throw new Error('Database not connected. Add an Upstash Redis store in your Vercel project (Storage tab) and redeploy.');
  }
  return cmds.map((c) => memExec(c));
}

export async function cmd(...args) {
  return (await pipeline([args]))[0];
}

// ---------- in-memory fallback ----------
const mem = globalThis.__chatMem || (globalThis.__chatMem = { lists: {}, zsets: {}, sets: {}, strings: new Map(), expires: new Map() });
mem.sets ||= {};

function range(start, stop, len) {
  let s = +start, e = +stop;
  if (s < 0) s = Math.max(len + s, 0);
  if (e < 0) e = len + e;
  return [s, Math.min(e, len - 1) + 1];
}
function strGet(key) {
  const exp = mem.expires.get(key);
  if (exp && exp <= Date.now()) { mem.strings.delete(key); mem.expires.delete(key); }
  return mem.strings.has(key) ? mem.strings.get(key) : null;
}

function memExec([op, key, ...args]) {
  op = op.toUpperCase();
  const list = () => (mem.lists[key] ||= []);
  const zset = () => (mem.zsets[key] ||= new Map());
  const set = () => (mem.sets[key] ||= new Set());
  switch (op) {
    case 'GET': return strGet(key);
    case 'TYPE': return strGet(key) !== null ? 'string' : mem.lists[key]?.length ? 'list' : mem.sets[key]?.size ? 'set' : mem.zsets[key]?.size ? 'zset' : 'none';
    case 'PTTL': { if (memExec(['TYPE', key]) === 'none') return -2; const e = mem.expires.get(key); return e ? Math.max(0, e - Date.now()) : -1; }
    case 'ZRANGE': return [...zset()].sort((a, b) => a[1] - b[1]).flatMap(([m, s]) => [m, String(s)]);
    case 'MGET': return [key, ...args].map(strGet);
    case 'SADD': { const s = set(); const n = s.size; args.forEach((a) => s.add(a)); return s.size - n; }
    case 'SREM': { const s = set(); return args.reduce((n, a) => n + (s.delete(a) ? 1 : 0), 0); }
    case 'SISMEMBER': return set().has(args[0]) ? 1 : 0;
    case 'SMISMEMBER': return args.map((a) => (set().has(a) ? 1 : 0));
    case 'SMEMBERS': return [...set()];
    case 'SCARD': return set().size;
    case 'SET': {
      const [val, ...opts] = args;
      const up = opts.map((o) => o.toUpperCase());
      if (up.includes('NX') && strGet(key) !== null) return null;
      mem.strings.set(key, val);
      const ex = up.indexOf('EX');
      if (ex >= 0) mem.expires.set(key, Date.now() + +opts[ex + 1] * 1000); else mem.expires.delete(key);
      return 'OK';
    }
    case 'DEL': return [key, ...args].reduce((n, k) => {
      let hit = mem.strings.delete(k);
      for (const t of [mem.lists, mem.sets, mem.zsets]) if (k in t) { delete t[k]; hit = true; }
      return n + (hit ? 1 : 0);
    }, 0);
    case 'INCR': { const v = (+strGet(key) || 0) + 1; mem.strings.set(key, String(v)); return v; }
    case 'EXPIRE': mem.expires.set(key, Date.now() + +args[0] * 1000); return 1;
    case 'RPUSH': list().push(...args); return list().length;
    case 'LSET': { const l = list(); const i = +args[0] < 0 ? l.length + +args[0] : +args[0]; if (i < 0 || i >= l.length) throw new Error('ERR index out of range'); l[i] = args[1]; return 'OK'; }
    case 'EXISTS': return [key, ...args].filter((k) => strGet(k) !== null || mem.lists[k]?.length || mem.sets[k]?.size || mem.zsets[k]?.size).length;
    case 'LPUSH': list().unshift(...args.reverse()); return list().length;
    case 'LRANGE': { const l = list(); const [s, e] = range(args[0], args[1], l.length); return e > s ? l.slice(s, e) : []; }
    case 'LREM': {
      const l = list(); let n = 0; const max = +args[0] || Infinity;
      mem.lists[key] = l.filter((v) => (v === args[1] && n < max ? (n++, false) : true));
      return n;
    }
    case 'LTRIM': { const l = list(); const [s, e] = range(args[0], args[1], l.length); mem.lists[key] = e > s ? l.slice(s, e) : []; return 'OK'; }
    case 'ZADD': zset().set(args[1], +args[0]); return 1;
    case 'ZREMRANGEBYSCORE': {
      const lo = +args[0], hi = args[1] === '+inf' ? Infinity : +args[1];
      for (const [m, s] of zset()) if (s >= lo && s <= hi) zset().delete(m);
      return 'OK';
    }
    case 'ZRANGEBYSCORE': {
      const lo = +args[0], hi = args[1] === '+inf' ? Infinity : +args[1];
      return [...zset()].filter(([, s]) => s >= lo && s <= hi).sort((a, b) => a[1] - b[1]).map(([m]) => m);
    }
    default: throw new Error(`Unsupported command ${op}`);
  }
}

// ---------- shared helpers ----------
export function cleanChannel(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
}
export function cleanDisplayName(name) {
  return String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 32);
}
export function cleanColor(c) {
  return /^#[0-9a-f]{6}$/i.test(String(c)) ? String(c) : '#5865f2';
}
export const isImageId = (id) => /^[a-f0-9]{24}$/.test(String(id || ''));

export function parseList(arr) {
  return (arr || []).map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}
export function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { return {}; }
}

// Wraps a handler with no-cache headers and error handling.
export function route(fn) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { await fn(req, res); }
    catch (e) { res.status(500).json({ error: e.message || 'Server error' }); }
  };
}
