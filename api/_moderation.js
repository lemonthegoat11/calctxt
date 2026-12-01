import { cmd, pipeline } from './_store.js';
import { isStaff, saveUser, userBanKeys, deviceId, BANNED_MSG } from './_auth.js';

/* ---------- racial slur filter ----------
   Blocks messages and names containing racial slurs, including common disguises
   (n1gg3r, n.i.g.g.e.r, n i g g e r, repeated letters, accents). The pattern list is
   stored base64-encoded so this file isn't a wall of slurs; decode it to read or edit.
   Each pattern: { re, sub } — sub:true also matches inside a longer word, sub:false only whole words. */
const ENCODED = 'W3sicmUiOiJuK2krZ3syLH0oPzplK3IrfHUraCt8YStoKnxhK3orfGUrcit6K3xsK2UrdCt8citvKykiLCJzdWIiOnRydWV9LHsicmUiOiJebitpK2crYStbaHN6XSokIiwic3ViIjpmYWxzZX0seyJyZSI6Il5uK2krZytlK3IrcyokIiwic3ViIjpmYWxzZSwibm90RXhhY3QiOiJuaWdlciJ9LHsicmUiOiJrK2kraytlK3M/JCIsInN1YiI6ZmFsc2V9LHsicmUiOiJ3K2UrdCtiK2ErYytrKyIsInN1YiI6dHJ1ZX0seyJyZSI6ImIrZSthK24rZStyKyIsInN1YiI6dHJ1ZX0seyJyZSI6InIrYStnK2grZSthK2QrIiwic3ViIjp0cnVlfSx7InJlIjoidCtvK3crZStsK2grZSthK2QrIiwic3ViIjp0cnVlfSx7InJlIjoiaitpK2crYStiK28rbysiLCJzdWIiOnRydWV9LHsicmUiOiJwK28rcitjK2grbStvK24raytlK3krIiwic3ViIjp0cnVlfSx7InJlIjoiait1K24rZytsK2UrYit1K24rbit5KyIsInN1YiI6dHJ1ZX0seyJyZSI6Il5zK3AraStjK2s/cz8kIiwic3ViIjpmYWxzZX0seyJyZSI6Il5nK28rbytrK3M/JCIsInN1YiI6ZmFsc2V9LHsicmUiOiJeYytoK2krbitrKyg/OnN8eXxpZXMpPyQiLCJzdWIiOmZhbHNlfSx7InJlIjoiXnArYStrK2krcz8kIiwic3ViIjpmYWxzZX0seyJyZSI6Il5rK3kraytlK3M/JCIsInN1YiI6ZmFsc2V9XQ==';
const PATTERNS = JSON.parse(Buffer.from(ENCODED, 'base64').toString('utf8'))
  .map((p) => ({ ...p, rx: new RegExp(p.re) }));
// Readable names for the patterns above (same order), shown to the owner/admins in the Admin Panel.
const LABELS_ENCODED = 'WyJuaWdnZXIgKHBsdXMgbmlnZ2EvLWFoLy1hei8tdWgvLWxldCBlbmRpbmdzIGFuZCB3b3JkcyBjb250YWluaW5nIGl0KSIsIm5pZ2dhIC8gbmlnZ2FzIiwibmlnZXIgKGFzIGEgbWlzc3BlbGxpbmc7IHRoZSBjb3VudHJ5IE5pZ2VyIGlzIGFsbG93ZWQpIiwia2lrZSIsIndldGJhY2siLCJiZWFuZXIiLCJyYWdoZWFkIiwidG93ZWxoZWFkIiwiamlnYWJvbyIsInBvcmNoIG1vbmtleSIsImp1bmdsZSBidW5ueSIsInNwaWMgLyBzcGljayIsImdvb2siLCJjaGluayIsInBha2kiLCJreWtlIl0=';
export const BUILTIN_WORDS = JSON.parse(Buffer.from(LABELS_ENCODED, 'base64').toString('utf8'));
// Real words that look like a match: "snigger", "niggard(ly)".
const SAFE_WORD = /^(?:snigg|niggard)/;

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'i', '¡': 'i', '€': 'e', '£': 'l' };

function normalize(s) {
  return String(s || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')       // accents
    .replace(/[​-‏⁠﻿­]/g, '')        // invisible characters
    .toLowerCase()
    .replace(/[!|¡]+(?![a-z0-9@$])/g, ' ')                     // "!" at the end of a word is punctuation, not an "i"
    .replace(/[0134578 9@$!|¡€£]/g, (c) => LEET[c] ?? c).replace(/ +/g, ' ');
}

function tokenHit(tok) {
  if (!tok || SAFE_WORD.test(tok)) return false;
  return PATTERNS.some((p) => p.rx.test(tok) && !(p.notExact && tok === p.notExact));
}
function subHit(str) {
  if (!str || SAFE_WORD.test(str)) return false;
  return PATTERNS.some((p) => p.sub && p.rx.test(str));
}

// The words of a text plus the extra combinations disguised words hide in.
function candidates(norm) {
  const words = norm.split(/[^a-z0-9]+/).map((w) => w.replace(/[^a-z]/g, '')).filter(Boolean);
  const checks = [...words];
  for (let i = 0; i < words.length - 1; i++) checks.push(words[i] + words[i + 1]);
  let run = '';
  for (const w of [...words, '']) {
    if (w.length === 1) run += w;
    else { if (run.length >= 3) checks.push(run); run = ''; }
  }
  return checks;
}

export function hasSlur(text, { name = false } = {}) {
  const norm = normalize(text);
  if (!norm.trim()) return false;
  const words = norm.split(/[^a-z0-9]+/).map((w) => w.replace(/[^a-z]/g, '')).filter(Boolean);
  const checks = [...words];
  // adjacent pairs catch split slurs ("porch monkey", "nig ger")
  // (skipped when either half is a real look-alike word, so "spicy snigger" isn't flagged)
  for (let i = 0; i < words.length - 1; i++) {
    if (!SAFE_WORD.test(words[i]) && !SAFE_WORD.test(words[i + 1])) checks.push(words[i] + words[i + 1]);
  }
  // runs of single letters catch spaced-out ones ("n i g g e r", "n.i.g.g.e.r")
  let run = '';
  for (const w of [...words, '']) {
    if (w.length === 1) run += w;
    else { if (run.length >= 3) checks.push(run); run = ''; }
  }
  if (checks.some(tokenHit)) return true;
  // names often have no spaces at all ("xXslurXx"): also look inside the whole thing
  if (name && subHit(norm.replace(/[^a-z]/g, ''))) return true;
  return false;
}

/* ---------- your own blocked words (edited in the Admin Panel) ----------
   Stored in Redis as chat:blockwords = [{ word, strike }]. Racial slurs above are always blocked on top of these. */
export const MAX_BLOCKWORDS = 200;
let wordCache = { at: 0, list: [] };

function compileWord(e) {
  const clean = normalize(e.word).replace(/[^a-z ]/g, ' ').trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  const parts = clean.split(' ');
  // each letter may repeat ("fuuuck"); words in a phrase may be split by anything ("bad_word", "bad. word")
  const body = parts.map((p) => p.split('').map((c) => `${c}+`).join('')).join('[^a-z]*');
  return {
    ...e,
    letters: clean.replace(/ /g, '').length,
    phrase: parts.length > 1,
    whole: new RegExp(`^${body}(?:s|es)?$`),            // a single word, allowing plurals
    inside: new RegExp(body),                            // anywhere (for names / phrases)
    bounded: new RegExp(`(?:^|[^a-z])${body}(?:s|es)?(?=$|[^a-z])`),
  };
}

export async function getBlockWords(force = false) {
  if (!force && Date.now() - wordCache.at < 10_000) return wordCache.list;
  let list = [];
  try { list = JSON.parse((await cmd('GET', 'chat:blockwords')) || '[]'); } catch {}
  wordCache = { at: Date.now(), list: list.map(compileWord).filter(Boolean) };
  return wordCache.list;
}
export function clearBlockWordCache() { wordCache.at = 0; }

// Returns the first blocked-word entry found in any of the texts, or null.
function findBlockedWord(texts, list, name) {
  if (!list.length) return null;
  for (const t of texts) {
    const norm = normalize(t);
    if (!norm.trim()) continue;
    const spaced = norm.replace(/[^a-z]+/g, ' ');
    const letters = norm.replace(/[^a-z]/g, '');
    const checks = candidates(norm);
    for (const e of list) {
      const hit = e.phrase ? e.bounded.test(` ${spaced} `) : checks.some((c) => e.whole.test(c));
      // names often have no spaces ("xXwordXx"), so look inside them too; skipped for very short
      // words so that blocking "ass" doesn't also block a name like "classic"
      if (hit || (name && e.letters >= 4 && e.inside.test(letters))) return e;
    }
  }
  return null;
}

/* ---------- strikes & automatic bans ---------- */
export const MAX_STRIKES = 3;
const STRIKE_WINDOW = 24 * 3600;

async function strike(key) {
  const [n] = await pipeline([['INCR', key], ['EXPIRE', key, STRIKE_WINDOW]]);
  return +n;
}

// Bans a user and every device they've used (like a "Device ban" from the Admin Panel).
export async function autoBan(user, reason) {
  if (isStaff(user)) return;
  const keys = userBanKeys(user);
  if (keys.length) await pipeline(keys.map((k) => ['SET', k, user.username]));
  Object.assign(user, { banned: true, banType: 'device', banKeys: keys, role: null, banReason: reason, bannedBy: 'auto', bannedAt: Date.now() });
  await saveUser(user);
  await pipeline([['SREM', 'chat:pending', user.username], ['LPUSH', 'chat:modlog', JSON.stringify({ ts: Date.now(), user: user.username, action: 'auto-ban', reason })], ['LTRIM', 'chat:modlog', 0, 199]]);
}

/**
 * If any of `texts` contains a racial slur, or a word from your Blocked words list: refuse it.
 * Slurs (and blocked words marked "strike") add a strike; the 3rd strike within 24h bans automatically.
 * Sends the response and returns true when blocked.
 * `user` may be null (e.g. signing up): then strikes count against the device.
 */
export async function blockSlurs(req, res, user, texts, { what = 'message', name = false } = {}) {
  texts = texts.filter((t) => t !== undefined && t !== null);
  const slur = texts.some((t) => hasSlur(t, { name }));
  const custom = slur ? null : findBlockedWord(texts, await getBlockWords(), name);
  if (!slur && !custom) return false;
  const thing = what === 'message' ? 'That message was not sent' : `That ${what} isn't allowed`;
  const why = slur ? "racial slurs aren't allowed here" : 'it contains a blocked word';
  if (custom && !custom.strike) {
    res.status(400).json({ error: `${thing}: ${why}.`, blocked: true });
    return true;
  }
  const dev = deviceId(req);
  const key = user ? `chat:strikes:${user.username}` : dev ? `chat:strikes:dev:${dev}` : null;
  const n = key ? await strike(key) : 1;
  await pipeline([
    ['LPUSH', 'chat:modlog', JSON.stringify({ ts: Date.now(), user: user?.username || null, action: 'blocked', what, strike: n })],
    ['LTRIM', 'chat:modlog', 0, 199],
  ]);
  const label = slur ? 'racial slurs' : 'blocked words';
  if (n >= MAX_STRIKES && !(user && isStaff(user))) {
    if (user) await autoBan(user, `Tried to post ${label} ${n} times`);
    else if (dev) await cmd('SET', `chat:bdev:${dev}`, `(auto: ${label} at sign-up)`);
    res.status(403).json({ error: `${BANNED_MSG} (Automatic: ${label}.)`, banned: true });
    return true;
  }
  const left = MAX_STRIKES - n;
  const warning = user && isStaff(user)
    ? '' // owner/admins are never auto-banned
    : ` Warning ${n} of ${MAX_STRIKES}${left > 0 ? `; ${left} more and you'll be banned automatically` : ''}.`;
  res.status(400).json({ error: `${thing}: ${why}.${warning}`, strike: n });
  return true;
}
