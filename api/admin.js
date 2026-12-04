import { cmd, pipeline, route, readBody, cleanChannel, ANNOUNCE_KEY, parseAnnouncement } from './_store.js';
import {
  requireUser, isStaff, userKey, cleanUsername, publicUser, saveUser, parseUser, userBanKeys, statusOf, getProfiles,
  allNamesOf, rankOf, ROLE_RANK,
} from './_auth.js';
import { hasSlur, MAX_BLOCKWORDS, clearBlockWordCache, BUILTIN_WORDS } from './_moderation.js';

// Every saved message in every Home channel, newest first, as { channel, raw, msg }.
async function allHomeMessages() {
  const names = ['general', ...(await cmd('LRANGE', 'chat:channels', 0, -1)).filter((c) => c !== 'general')];
  const lists = await pipeline(names.map((n) => ['LRANGE', `chat:msgs:${n}`, 0, -1]));
  const out = [];
  names.forEach((channel, i) => (lists[i] || []).forEach((raw) => {
    try { out.push({ channel, raw, msg: JSON.parse(raw) }); } catch {}
  }));
  return out.sort((a, b) => b.msg.ts - a.msg.ts);
}

// GET  /api/admin                 -> { users: [...], signupsOpen }
// GET  /api/admin?search=word     -> { results } messages in Home channels containing the word ("@name" = by that user)
// GET  /api/admin?slurs=1         -> { results } messages in Home channels that contain racial slurs
// POST /api/admin  { action: "ban" | "unban" | "approve" | "deny", username, mode?: "normal" | "device" }
//                  { action: "promote" | "demote", username }               make / remove an admin (owner, co-owner)
//                  { action: "makeCoowner" | "removeCoowner", username }    (owner only)
//                  { action: "signups", open: true | false }
//                  { action: "deleteMessage", channel, id }    { action: "purgeUser", username }
// Owner: everything. Co-owners: everything except changing co-owners or touching the owner.
// Admins: ban/unban regular members, approve applications, sign-ups, search/delete messages.
// Nobody can act on someone of the same or higher rank.
export default route(async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;
  if (!isStaff(me)) return res.status(403).json({ error: 'Admins only' });

  if (req.method === 'GET' && (req.query.search !== undefined || req.query.slurs)) {
    const q = String(req.query.search || '').trim().toLowerCase();
    const byUser = q.startsWith('@') ? cleanUsername(q.slice(1)) : null;
    if (!req.query.slurs && !q) return res.status(200).json({ results: [] });
    const all = await allHomeMessages();
    // a person's messages include ones sent under their old usernames
    const names = new Set(byUser ? await allNamesOf(byUser) : cleanUsername(q) ? await allNamesOf(q) : []);
    if (byUser) names.add(byUser);
    const hits = all.filter(({ msg }) => {
      if (req.query.slurs) return hasSlur(msg.text || '');
      if (byUser) return names.has(msg.user);
      return names.has(msg.user) || String(msg.text || '').toLowerCase().includes(q);
    }).slice(0, 300);
    const profiles = await getProfiles(hits.map((h) => h.msg.user));
    return res.status(200).json({
      results: hits.map(({ channel, msg }) => ({ channel, ...msg, profile: profiles[msg.user] || null })),
      total: hits.length,
    });
  }

  if (req.method === 'POST') {
    const b = readBody(req);

    if (b.action === 'deleteMessage') {
      const channel = cleanChannel(b.channel) || 'general';
      const key = `chat:msgs:${channel}`;
      const raw = (await cmd('LRANGE', key, 0, -1)).find((s) => { try { return JSON.parse(s).id === b.id; } catch { return false; } });
      if (!raw) return res.status(404).json({ error: 'Message not found (maybe already deleted)' });
      await cmd('LREM', key, 1, raw);
      return res.status(200).json({ ok: true });
    }

    if (b.action === 'purgeUser') {
      const username = cleanUsername(b.username);
      if (!username) return res.status(400).json({ error: 'No such user' });
      const names = new Set([username, ...(await allNamesOf(username))]);
      const mine = (await allHomeMessages()).filter((m) => names.has(m.msg.user));
      if (mine.length) await pipeline(mine.map((m) => ['LREM', `chat:msgs:${m.channel}`, 1, m.raw]));
      return res.status(200).json({ ok: true, deleted: mine.length });
    }

    if (b.action === 'announce' || b.action === 'clearAnnounce') {
      // Site-wide announcement banner: owner and co-owners only.
      if (rankOf(me) < ROLE_RANK.coowner) return res.status(403).json({ error: 'Only the owner or a co-owner can post announcements' });
      if (b.action === 'clearAnnounce') {
        await cmd('DEL', ANNOUNCE_KEY);
      } else {
        const text = String(b.text || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f]/g, '').trim().slice(0, 300);
        if (!text) return res.status(400).json({ error: 'Write something to announce' });
        const hours = [1, 24, 168].includes(+b.hours) ? +b.hours : 0; // 0 = until removed
        const a = { id: Date.now().toString(36), text, by: me.username, byName: me.displayName || me.username, ts: Date.now(), until: hours ? Date.now() + hours * 3600_000 : null };
        await cmd('SET', ANNOUNCE_KEY, JSON.stringify(a));
      }
    } else if (b.action === 'signups') {
      await cmd('SET', 'chat:signups', b.open ? 'open' : 'closed');
    } else if (b.action === 'blockwords') {
      // Replace the whole Blocked words list: [{ word, strike }]
      const seen = new Set();
      const list = (Array.isArray(b.words) ? b.words : [])
        .map((w) => ({ word: String(w?.word || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40), strike: !!w?.strike }))
        .filter((w) => w.word && /[a-z0-9]/i.test(w.word) && !seen.has(w.word.toLowerCase()) && seen.add(w.word.toLowerCase()));
      if (list.length > MAX_BLOCKWORDS) return res.status(400).json({ error: `Up to ${MAX_BLOCKWORDS} blocked words` });
      await cmd('SET', 'chat:blockwords', JSON.stringify(list));
      clearBlockWordCache();
    } else {
      const username = cleanUsername(b.username);
      const raw = username && (await cmd('GET', userKey(username)));
      if (!raw) return res.status(404).json({ error: 'No such user' });
      const target = parseUser(raw);
      if (target.username === me.username) return res.status(400).json({ error: "You can't do that to yourself" });
      if (target.role === 'owner') return res.status(403).json({ error: "The owner can't be changed" });
      // You can only act on people ranked below you (owner > co-owner > admin > member).
      if (rankOf(target) >= rankOf(me)) {
        return res.status(403).json({ error: target.role === 'coowner' ? 'Only the owner can do that to a co-owner' : "You can't do that to someone with the same rank as you" });
      }

      if (b.action === 'ban' || b.action === 'unban') {
        // Lift any old device (or old-style IP) ban first (only keys that still point at this user).
        const oldKeys = target.banKeys || [];
        if (oldKeys.length) {
          const owners = await cmd('MGET', ...oldKeys);
          const mine = oldKeys.filter((k, i) => owners[i] === target.username);
          if (mine.length) await cmd('DEL', ...mine);
        }
        target.banKeys = [];
        target.banType = null;
        target.banReason = null;
        target.bannedBy = me.username;
        target.banned = b.action === 'ban';
        if (!target.banned) await cmd('DEL', `chat:strikes:${target.username}`); // fresh start after an unban
        if (target.banned) {
          target.role = null;
          await cmd('SREM', 'chat:pending', target.username);
          target.banType = 'normal';
          if (b.mode === 'device') {
            // Block every device they've recently used, so new accounts from there are blocked too.
            const keys = userBanKeys(target);
            if (keys.length) await pipeline(keys.map((k) => ['SET', k, target.username]));
            target.banKeys = keys;
            target.banType = 'device';
          }
        }
      } else if (b.action === 'approve' || b.action === 'deny') {
        target.status = b.action === 'approve' ? 'approved' : 'denied';
        target.reviewedBy = me.username;
        await cmd('SREM', 'chat:pending', target.username);
      } else if (['promote', 'demote', 'makeCoowner', 'removeCoowner'].includes(b.action)) {
        // admins: made/removed by the owner or a co-owner. co-owners: only by the owner.
        const coowner = b.action === 'makeCoowner' || b.action === 'removeCoowner';
        if (coowner && me.role !== 'owner') return res.status(403).json({ error: 'Only the owner can change co-owners' });
        if (!coowner && rankOf(me) < ROLE_RANK.coowner) return res.status(403).json({ error: 'Only the owner or a co-owner can change admins' });
        if (target.banned) return res.status(400).json({ error: 'Unban them first' });
        target.role = { promote: 'admin', demote: null, makeCoowner: 'coowner', removeCoowner: 'admin' }[b.action];
        if (target.role) { target.status = 'approved'; await cmd('SREM', 'chat:pending', target.username); }
      } else {
        return res.status(400).json({ error: 'Unknown action' });
      }
      await saveUser(target);
    }
  }

  const [names, signups, wordsRaw, annRaw] = await pipeline([['LRANGE', 'chat:userlist', 0, -1], ['GET', 'chat:signups'], ['GET', 'chat:blockwords'], ['GET', ANNOUNCE_KEY]]);
  const announcement = parseAnnouncement(annRaw);
  let blockWords = [];
  try { blockWords = JSON.parse(wordsRaw || '[]'); } catch {}
  const unique = [...new Set(names)];
  const raws = unique.length ? (await pipeline([['MGET', ...unique.map(userKey)]]))[0] : [];
  const users = raws.filter(Boolean).map((r) => {
    const u = parseUser(r);
    return {
      ...publicUser(u), banned: !!u.banned, banType: u.banned ? u.banType || 'normal' : null, created: u.created,
      banReason: u.banned ? u.banReason || null : null, autoBanned: !!u.banned && u.bannedBy === 'auto',
      status: statusOf(u), application: u.application || null,
    };
  });
  res.status(200).json({ users, signupsOpen: signups !== 'closed', blockWords, builtinWords: BUILTIN_WORDS, announcement });
});
