# Calculator (secretly a chat app)

Opens as a normal working calculator. Type **14789325+33** and press **=** to unlock a
Discord-style group chat.

**Features:** accounts (username + password), profile pictures, display names and name colors,
photo attachments (button, paste or drag-and-drop), channels, an online list, and live messages.

- **Lock it again:** press **Esc**, or the red lock button at the bottom-left. The chat is wiped from the screen and the calculator comes back. You stay logged in, so next time 14789325+33 takes you straight back in.
- **Channel links:** every channel has its own address, like `/channels/<server>/<channel>`. Back/Forward
  move between channels, and opening a channel link takes you to that channel after you unlock.
- **Reloading** keeps you in the chat on the same channel (that tab only). Locking, logging out, a new tab or
  reopening the browser all go back to the calculator, and the address bar shows plain `/` while it's locked.
- **Log out / change password / bio:** click your name at the bottom-left.
- **Change username:** click your name → **Change username**, type the new one and your password. Your messages, servers,
  channels, owner/admin status and strikes move with you, and you stay logged in on every device. Your old name stays
  reserved (nobody else can sign up with it; you can switch back). Once every 10 minutes. If you're the owner through
  `OWNER_USERNAME`, you stay owner after renaming (you can also update that setting in Render to the new name).
- **See someone's profile:** click their name or picture on a message, or in the Online list. It shows their bio and when they joined.
- The tab title and icon always say "Calculator".

## Direct messages, unread dots & @mentions

- **DMs:** the chat-bubble icon at the top of the left rail. Start one with **+** (type a username) or from someone's
  profile (**💬 Message**). Only the two of you can see a DM; it isn't in the Admin Panel search. You can delete your own
  DM messages. The phone and camera buttons at the top of a DM start a call.
- **Unread:** a white dot next to a server, and a bold channel name, means messages you haven't seen. The dot is
  **blue** when those unread messages include an @mention of you. It disappears once you've read them and comes back
  when there's something new. The DM icon shows how
  many conversations have something new. Opening a channel marks it read.
- **@mentions:** type `@` in the message box to pick someone (arrow keys + Enter, or click). Mentions show in blue; messages
  that mention you get a yellow bar. A red number on a channel/server is how many times you were mentioned there.
  Only people who can see that channel get the mention.
- The browser tab still just says "Calculator" (no unread count), so the disguise holds.

## Voice & video calls

- Click someone's name (on a message or in the Online list), then **📞 Voice call** or **🎥 Video call**.
  They get a ringing popup with **Accept** / **Decline**. It rings for 40 seconds.
- In a call: **mute**, **camera on/off** (video calls), **minimize** (shrinks to a small bar so you can keep chatting), and **hang up**.
- Calls are 1-on-1 and **peer-to-peer**: the audio and video go straight between the two browsers. The server
  only passes the short setup messages, so calls don't use your Render bandwidth or Upstash storage.
- Locking (Esc or the lock button), logging out, or closing the tab hangs up right away. Nobody can ring you while the calculator is showing.
- The browser asks for microphone/camera permission the first time. Calls need the `https://` address (Render gives you that).
- **If calls ring but never connect** ("Couldn't connect the call"), one of you is on a strict network (some school/work
  Wi-Fi or mobile data). Fix it with a free TURN relay: sign up at e.g. metered.ca → TURN server, then in Render → **Environment** add
  `TURN_URL` (e.g. `turn:global.relay.metered.ca:80,turns:global.relay.metered.ca:443`), `TURN_USERNAME`, and `TURN_CREDENTIAL`.

## Applications (who gets in)

- After someone types the unlock code and makes an account, they have to fill out an application:
  **Why do you want CalcTxt?**, **What will you use it for?**, and a required box agreeing **not to leak it to people who can't be trusted**.
- Until an admin approves them, they can't see or do anything in the app (the server blocks it, not just the screen).
  Their screen says "Application sent!" and lets them in by itself within ~15 seconds of being approved.
- The owner and admins see a **red number** on the gold shield when applications are waiting. Open the Admin Panel to read
  them and click **Approve** or **Deny**. Denied people see "Application denied". You can still approve them later from the member list.
- Accounts made before this feature, the owner, and admins never have to apply.

## Slur filter & message search

- **Racial slurs are blocked automatically** in messages, usernames, display names, bios, server names,
  channel names, topics and applications. It catches disguised versions too (n1gg3r, n.i.g.g.e.r, spaced
  letters, repeated letters, accents) without blocking innocent words like Niger, snigger or despicable.
- **3 strikes:** each try gets a warning ("Warning 1 of 3"). The 3rd try within 24 hours **device bans** the
  person automatically. They show as **auto-banned** in the Admin Panel with the reason. Unbanning resets their strikes.
  Signing up with a slur username counts against the device, so the 3rd try blocks that device.
  The owner and admins are blocked from posting slurs too, but never auto-banned.
- **Search messages** (Admin Panel → Search messages): type a word, or `@username` for everything someone sent.
  It searches every saved message in Home, not just the last 100. **Find racial slurs** lists every message
  containing one (including ones sent before the filter existed), each with a **Delete** button.
  **Delete all their messages** wipes everything one person sent in Home.
- **Your own blocked words:** Admin Panel → **Blocked words**. Type a word or phrase and click **Add**; click **×** to remove it.
  Tick **Also counts as a strike** if trying to send it should count toward the 3-strike auto-ban; otherwise it's just refused.
  Works like the slur filter (catches capitals, repeated letters, symbols like 3 for E, spaced-out letters, plurals) and
  applies to messages and names. Changes take effect within ~10 seconds, no redeploy needed. Up to 200 words.
- **See the built-in list:** Admin Panel → Blocked words → **Built-in** → **Show words** (blurred until you click it).
  It lives in `api/_moderation.js` (stored encoded so the code file isn't a wall of slurs; the comment there explains how to edit it).

## Roles

| Role | Who sets it | Can |
| --- | --- | --- |
| **Owner** | `OWNER_USERNAME` in Render (or first account) | Everything. Can't be banned or changed. |
| **Co-owner** | Owner only (Admin Panel → **Make co-owner**) | Everything except: change co-owners, or touch the owner. Can make/remove admins and ban admins. |
| **Admin** | Owner or a co-owner (**Make admin**) | Ban/unban members, approve applications, search/delete messages, blocked words, sign-ups. |

Nobody can act on someone of the same or higher rank. The **OWNER / CO-OWNER / ADMIN** badges show next to people's
names everywhere (Home, every other server, DMs). In other servers, whoever created that server also gets a green
**SERVER OWNER** badge.

## Announcements

- The owner and co-owners: Admin Panel → **Announcement** → type a message, pick how long (1 hour, 1 day, 1 week, or
  until you remove it) → **Post announcement**.
- It appears at the top center of everyone's screen within a few seconds (inside the chat only, never over the
  calculator). Each person can close it with ×; a new announcement shows again. **Remove** takes it down for everyone.
- One announcement at a time: posting a new one replaces the old one.

## Moderation

- **Set yourself as owner:** in Render → your service → **Environment**, add `OWNER_USERNAME` = your username
  (on Vercel: Settings → Environment Variables, then redeploy). That account is always the owner and can't be banned;
  nobody else can be owner while it's set. If you don't set it, the first account ever made becomes the owner.
- The owner and admins get a gold shield button on the left. It opens the **Admin Panel**:
  - **Ban / Unban** anyone. Banned people are kicked out within seconds and can't log back in. When you ban, pick:
    - **Normal ban**: only that account.
    - **Device ban**: also blocks the last 5 browsers/devices they used, so they can't make new accounts or use
      other ones from there. Other people on the same Wi-Fi aren't affected. IP addresses aren't used or stored.
      Clearing browser data or switching browsers gets around it (websites can't read real hardware IDs). Unban lifts it.
  - **Make admin / Remove admin** (owner only). Admins can ban regular members; only the owner can ban admins. Nobody can ban the owner.
  - **Allow new sign-ups** switch: turn it off so banned people can't just make a new account.
- Click someone's name, then **Admin Panel** on their profile, to jump to them in the Admin Panel.
- Hover a message for the trash button. Anyone can delete their own messages; channel managers and admins can delete any message in that channel.
- The owner/admin powers above are site-wide (bans work everywhere), but they **can't see inside other people's servers**.

## Servers

- **Home** (the top icon on the left) is the original chat. Everyone is in it.
- **Make a server:** click the green **+** on the left rail, type a name, **Create**. You get an invite link right away.
- **Invite people:** click the server name at the top of the channel list, then **Copy** the invite link
  (looks like `https://your-app.onrender.com/?invite=AbC123xy`). The link opens the calculator, so they still need the unlock code.
  After unlocking and logging in, they get a "Join server?" popup. They can also paste the link into **+** → **Join**.
- **You only see servers you're in.** Nobody else can see a server's channels, messages, or members, not even the site owner.
- **Server owners** (click the server name) can rename it, set an icon, reset the invite link (the old one stops working),
  **Kick** members (they can rejoin with the link) or **Ban** them (they can't rejoin), and delete the server.
  Only the server owner can make channels in their server. Members can **Leave**.
- Limits: own up to 10 servers, be in up to 100, 1,000 members per server.

## Channels

- In Home, anyone can create a channel with **+**. In other servers, only the server owner can. Tick **Private channel** to make it invite-only.
- Whoever creates a channel manages it: hover it and click the gear (or the gear in the top bar) to
  set a topic, add or remove people, switch private on/off, or delete it.
- Private channels are hidden from everyone who isn't in them, except whoever runs that server (Home: the site owner/admins).
- `#general` is always public and only whoever runs that server can change it.

## Deploy to Render

1. Put this folder in a GitHub repo.
2. On render.com: **New → Web Service**, connect the repo.
   - Runtime: **Node** · Build command: `npm install` · Start command: `npm start` · Instance type: **Free**
3. **Required for accounts to last:** sign up free at upstash.com, create a **Redis** database, then copy its
   **REST URL** and **REST token** into Render → your service → **Environment** as
   `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
4. Deploy. You get a URL like `https://your-app.onrender.com`.

Without step 3, everything (accounts, messages, photos) is kept in memory and wiped whenever the server restarts.
Render's free tier sleeps after ~15 min with no visitors and takes ~30-60 s to wake up on the next visit.

## Deploy to Vercel

1. Import the repo on vercel.com with default settings.
2. **Storage** tab → **Create Database** → **Upstash for Redis** → connect it to the project.
3. Redeploy.

## Run locally

Requires Node 18+.

```bash
npm start
```

Open http://localhost:3000.

## Files

| File | What it does |
| --- | --- |
| `index.html` | Calculator disguise + login screen + the whole chat UI |
| `api/auth.js` | Register / log in / log out |
| `api/me.js` | Get or update your profile (name, color, picture, password) |
| `api/upload.js` | Uploads a photo (shrunk in the browser first) |
| `api/img.js` | Serves uploaded photos |
| `api/poll.js` | New messages, channels, who's online, profiles (polled every 2s) |
| `api/send.js` | Posts a message |
| `api/apply.js` | Sends a new account's application |
| `api/_rename.js` | Moves an account to a new username |
| `api/dm.js` | Opens/creates a DM with someone |
| `api/_unread.js` | Unread tracking, @mentions, DM storage |
| `api/_moderation.js` | Slur filter, strikes and automatic bans |
| `api/call.js` | Starts/answers/ends calls and passes WebRTC setup messages |
| `api/_calls.js` | Call storage and TURN/STUN settings |
| `api/servers.js` | Create / join / leave / delete servers, invites, kick & ban |
| `api/_servers.js` | Server storage and who's in which server |
| `api/channels.js` | Create / update / delete channels, manage members |
| `api/admin.js` | Admin Panel: bans, admins, sign-up switch |
| `api/delete.js` | Deletes a message |
| `api/_channels.js` | Channel settings and who can see/manage them |
| `api/_auth.js` | Password hashing (scrypt) and login sessions |
| `api/_store.js` | Redis (Upstash REST) helper, with an in-memory fallback |
| `dev-server.js` | The server `npm start` runs (used locally and on Render) |

## Things to know

- **Changing the unlock code:** edit `const SECRET = '14789325+33'` in `index.html`.
- **Version number:** the small label in the app's top-right corner (not shown on the calculator) comes from
  `const APP_VERSION = 'V3.7'` in `index.html`.
- **Upstash usage:** the free plan allows 500k commands a month. On Render, the server keeps a copy of what it has
  read in memory and only asks Upstash for things it hasn't seen yet, while still saving every change to Upstash right
  away. An idle open chat uses ~0 commands instead of ~26,000 an hour. "Who's online" and call ringing live only in
  memory. **If you edit data by hand in the Upstash console** (e.g. renaming a channel there), restart the service in
  Render (or redeploy) so it picks up your edit. To turn the memory copy off, add `UPSTASH_CACHE` = `off` in Render.
- **New API files work automatically:** `dev-server.js` runs any `api/<name>.js` it finds, so you never have to edit a
  list when a feature adds a file, but you do have to upload that file to GitHub. Bump it with each update: small changes +0.1, big features next whole number.
- **The disguise isn't secret.** The unlock code is in the page source. Accounts protect the chat itself: you have to log in to read or post.
- **Anyone who finds the URL can make an account.** There's no invite system.
- **Photos:** shrunk to max 1600px before upload, avatars to 256px. Anyone with a photo's link can view it (links are random and unguessable). Upstash's free plan holds 256 MB, roughly 1,000+ photos.
- **Passwords** are hashed with scrypt. After 10 wrong attempts, logging in to that username is blocked for 15 minutes. There's no "forgot password", so don't forget it.
- Keeps the last 500 messages per channel and up to 50 channels.
