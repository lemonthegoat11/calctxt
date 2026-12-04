import crypto from 'node:crypto';
import { cmd, pipeline } from './_store.js';

export const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days
const COLORS = ['#5865f2', '#eb459e', '#ed4245', '#f0b232', '#23a55a', '#00a8fc', '#9b59b6', '#e67e22', '#1abc9c'];

export const userKey = (username) => `chat:user:${username}`;

// OWNER_USERNAME (env var, set on Render/Vercel) always makes that account the owner,
// no matter who signed up first. When it's set, nobody else can be owner.
const OWNER = String(process.env.OWNER_USERNAME || '').trim().toLowerCase().replace(/^@/, '');

export function applyOwner(user) {
  if (!OWNER || !user) return user;
  // formerNames: the owner keeps owner powers after changing their username in the app
  if (user.username === OWNER || (user.formerNames || []).includes(OWNER)) { user.role = 'owner'; user.banned = false; }
  else if (user.role === 'owner') user.role = null;
  return user;
}

/* ---------- username changes ----------
   When someone changes their username, each old name is "reserved": chat:reserved:<old> = <current name>.
   Nobody else can sign up with it, and anything still pointing at the old name (old messages,
   other logged-in devices) gets looked up through it. */
export const reservedKey = (u) => `chat:reserved:${u}`;

// Current username for a name that might be an old one (or null if unknown).
export async function resolveUsername(name) {
  if (!name) return null;
  const [raw, moved] = await pipeline([['EXISTS', userKey(name)], ['GET', reservedKey(name)]]);
  if (+raw) return name;
  return moved || null;
}

// Every name an account has gone by: [current, ...former].
export async function allNamesOf(name) {
  const current = await resolveUsername(cleanUsername(name));
  if (!current) return [];
  const raw = await cmd('GET', userKey(current));
  if (!raw) return [current];
  return [current, ...(JSON.parse(raw).formerNames || [])];
}

export function parseUser(raw) {
  return applyOwner(JSON.parse(raw));
}

export function cleanUsername(u) {
  const s = String(u || '').trim().toLowerCase();
  return /^[a-z0-9_.]{3,20}$/.test(s) ? s : null;
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

export function verifyPassword(password, salt, hash) {
  const a = crypto.scryptSync(password, salt, 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function randomColor() {
  return COLORS[crypto.randomInt(COLORS.length)];
}

export async function createSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  await cmd('SET', `chat:sess:${token}`, username, 'EX', SESSION_TTL);
  return token;
}

export function getToken(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer ([a-f0-9]{64})$/);
  return m ? m[1] : null;
}

export async function getSessionUser(req) {
  const token = getToken(req);
  if (!token) return null;
  const username = await cmd('GET', `chat:sess:${token}`);
  if (!username) return null;
  let raw = await cmd('GET', userKey(username));
  if (!raw) {
    // this device logged in before a username change: follow it to the new name
    const moved = await cmd('GET', reservedKey(username));
    if (moved) {
      raw = await cmd('GET', userKey(moved));
      if (raw) await cmd('SET', `chat:sess:${token}`, moved, 'EX', SESSION_TTL);
    }
  }
  if (!raw) return null;
  return parseUser(raw);
}

export const BANNED_MSG = 'You have been banned from this server.';
// Site roles, highest first: owner > coowner (co-owner) > admin. All three are "staff".
export const ROLE_RANK = { owner: 3, coowner: 2, admin: 1 };
export const rankOf = (u) => (u && ROLE_RANK[u.role]) || 0;
export const isStaff = (u) => rankOf(u) > 0;

/* ---------- device bans ----------
   Browsers can't read real hardware IDs, so a "device" is a random ID the page keeps in
   localStorage + a cookie and sends as X-Device. IP addresses are not used or stored. */
export function deviceId(req) {
  const d = String(req.headers['x-device'] || '').toLowerCase();
  return /^[a-f0-9]{32}$/.test(d) ? d : null;
}
const devKey = (d) => 'chat:bdev:' + d;

// True if this request comes from a device that's banned.
export async function isBlocked(req) {
  const d = deviceId(req);
  if (!d) return false;
  return !!(await cmd('GET', devKey(d)));
}

// Remember the last few devices a user used, so they can be device banned later.
export async function trackUser(user, req) {
  const d = deviceId(req);
  const devs = user.seenDevices || [];
  const hadIps = 'seenIps' in user; // left over from the old IP bans: drop it
  if ((!d || devs.includes(d)) && !hadIps) return;
  if (d && !devs.includes(d)) devs.unshift(d);
  user.seenDevices = devs.slice(0, 5);
  delete user.seenIps;
  await saveUser(user);
}

// Keys to write for a device ban of this user.
export function userBanKeys(user) {
  return (user.seenDevices || []).map(devKey);
}

/* ---------- applications ----------
   New accounts start "pending" and must fill out an application that an admin approves.
   Accounts from before this feature have no status and count as approved. Staff are always approved. */
export function statusOf(user) {
  if (isStaff(user)) return 'approved';
  return user.status || 'approved';
}

// What the logged-in user gets back about themselves.
export function meView(u) {
  return { ...fullProfile(u), status: statusOf(u), applied: !!u.application, formerNames: u.formerNames || [] };
}

// Returns the logged-in user, or sends 401/403 and returns null.
// allowPending: let not-yet-approved users through (only for /api/me and /api/apply).
export async function requireUser(req, res, { allowPending = false } = {}) {
  const user = await getSessionUser(req);
  if (!user) { res.status(401).json({ error: 'Not logged in' }); return null; }
  if (user.banned) { res.status(403).json({ error: BANNED_MSG, banned: true }); return null; }
  // Staff are never locked out by a device ban (e.g. you shared a computer with someone you banned).
  if (!isStaff(user) && (await isBlocked(req))) { res.status(403).json({ error: BANNED_MSG, banned: true }); return null; }
  const status = statusOf(user);
  if (status !== 'approved' && !allowPending) {
    res.status(403).json({
      error: status === 'denied' ? 'Your application was denied.' : 'Your application is waiting for approval.',
      pending: true, status, applied: !!user.application,
    });
    return null;
  }
  await trackUser(user, req);
  return user;
}

export async function saveUser(user) {
  await cmd('SET', userKey(user.username), JSON.stringify(user));
}

export function publicUser(u) {
  return { username: u.username, displayName: u.displayName || u.username, color: u.color, avatar: u.avatar || null, role: u.role || null };
}

// What shows on someone's profile card (bio isn't sent with every poll to keep it small).
export function fullProfile(u) {
  return { ...publicUser(u), bio: u.bio || '', created: u.created || null };
}

export function cleanBio(s) {
  return String(s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 190);
}

// Look up public profiles for a list of usernames. Old usernames (from before someone
// renamed) map to that person's current profile, so old messages show their new name/picture.
export async function getProfiles(usernames) {
  const names = [...new Set(usernames.filter(Boolean))];
  if (!names.length) return {};
  const [raws] = await pipeline([['MGET', ...names.map(userKey)]]);
  const out = {};
  const missing = [];
  raws.forEach((raw, i) => {
    if (!raw) { missing.push(names[i]); return; }
    try { out[names[i]] = publicUser(parseUser(raw)); } catch {}
  });
  if (missing.length) {
    const [moved] = await pipeline([['MGET', ...missing.map(reservedKey)]]);
    const found = missing.map((n, i) => [n, moved[i]]).filter(([, m]) => m);
    if (found.length) {
      const [raws2] = await pipeline([['MGET', ...found.map(([, m]) => userKey(m))]]);
      found.forEach(([old], i) => { if (raws2[i]) try { out[old] = publicUser(parseUser(raws2[i])); } catch {} });
    }
  }
  return out;
}
