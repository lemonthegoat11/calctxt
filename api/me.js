import { cmd, route, readBody, cleanDisplayName, cleanColor, isImageId } from './_store.js';
import {
  requireUser, saveUser, fullProfile, hashPassword, verifyPassword, cleanUsername, userKey, parseUser, cleanBio, meView,
  resolveUsername, reservedKey, getToken,
} from './_auth.js';
import { blockSlurs } from './_moderation.js';
import { renameUser, RENAME_COOLDOWN_MS } from './_rename.js';

// GET  /api/me           -> your profile
// GET  /api/me?u=name    -> someone else's profile (name, picture, bio, member since)
// POST /api/me  { displayName?, color?, avatar? (image id or null), bio?, currentPassword?, newPassword? }
// POST /api/me  { action: "rename", username, password }  -> change your username
export default route(async (req, res) => {
  // Not-yet-approved users may read their own status (GET /api/me) but nothing else.
  const ownOnly = req.method === 'GET' && !req.query?.u;
  const user = await requireUser(req, res, { allowPending: ownOnly });
  if (!user) return;
  if (ownOnly) return res.status(200).json({ user: meView(user) });

  if (req.method === 'GET' && req.query?.u) {
    const name = await resolveUsername(cleanUsername(req.query.u)); // old usernames lead to the person's current profile
    const raw = name && (await cmd('GET', userKey(name)));
    if (!raw) return res.status(404).json({ error: 'No such user' });
    const other = parseUser(raw);
    return res.status(200).json({ user: { ...fullProfile(other), banned: !!other.banned } });
  }

  if (req.method === 'POST') {
    const b = readBody(req);

    if (b.action === 'rename') {
      const newName = cleanUsername(b.username);
      if (!newName) return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers, _ or .' });
      if (newName === user.username) return res.status(400).json({ error: "That's already your username" });
      if (!verifyPassword(String(b.password || ''), user.salt, user.hash)) return res.status(400).json({ error: 'Password is wrong' });
      const wait = (user.renamedAt || 0) + RENAME_COOLDOWN_MS - Date.now();
      if (wait > 0) return res.status(429).json({ error: `You can change your username again in ${Math.ceil(wait / 60000)} min.` });
      if (await blockSlurs(req, res, user, [b.username], { what: 'username', name: true })) return;
      // someone else's old name is reserved for them; your own old names you can take back
      const reservedFor = await cmd('GET', reservedKey(newName));
      if (reservedFor && !(user.formerNames || []).includes(newName)) return res.status(409).json({ error: 'That username is taken' });
      if (!(await renameUser(user, newName, getToken(req)))) return res.status(409).json({ error: 'That username is taken' });
      return res.status(200).json({ user: meView(parseUser(JSON.stringify(user))) });
    }

    if (await blockSlurs(req, res, user, [b.displayName], { what: 'name', name: true })) return;
    if (await blockSlurs(req, res, user, [b.bio], { what: 'bio' })) return;
    if (b.displayName !== undefined) user.displayName = cleanDisplayName(b.displayName) || user.username;
    if (b.color !== undefined) user.color = cleanColor(b.color);
    if (b.avatar !== undefined) user.avatar = isImageId(b.avatar) ? b.avatar : null;
    if (b.bio !== undefined) user.bio = cleanBio(b.bio);
    if (b.newPassword !== undefined) {
      if (!verifyPassword(String(b.currentPassword || ''), user.salt, user.hash)) {
        return res.status(400).json({ error: 'Current password is wrong' });
      }
      const pw = String(b.newPassword);
      if (pw.length < 6 || pw.length > 100) return res.status(400).json({ error: 'New password must be at least 6 characters' });
      Object.assign(user, hashPassword(pw));
    }
    await saveUser(user);
  }

  res.status(200).json({ user: meView(user) });
});
