import { cmd, pipeline, route, cleanChannel, parseList, ONLINE_WINDOW_MS, ANNOUNCE_KEY, parseAnnouncement } from './_store.js';
import { requireUser, isStaff, getProfiles } from './_auth.js';
import { parseChannel, canView, channelInfo } from './_channels.js';
import { ringKey, getCall } from './_calls.js';
import { MAIN, MAIN_SERVER, loadServer, chanListKey, chanKey, msgsKey, memKey, serverInfo, userServers } from './_servers.js';
import {
  DM, isDmId, dmKey, parseDm, dmMsgsKey, lastKey, readKey, mentionKey, markOf,
  parseRead, parseMentions, bumpRead, saveRead, unreadForServers, dmList,
} from './_unread.js';

const DM_INFO = { id: DM, name: 'Direct Messages', icon: null, owner: null, invite: null, isOwner: false, canCreateChannels: false };

// GET /api/poll?server=ID&channel=general&after=<ts>&rail=1&focus=1
// Returns new messages, the channels you can see (with unread/mention counts), who's online, profiles,
// and (when rail=1) the servers you're in with their unread dots and your unread DM count.
// server=dm: your DM list, and the messages of DM <channel>.
// focus=1 (you're looking at the page) marks the open channel as read.
export default route(async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;
  const isDm = req.query.server === DM;
  const server = isDm ? null : await loadServer(res, req.query.server, me);
  if (!isDm && !server) return;

  const sid = isDm ? DM : server.id;
  const channel = isDm ? (isDmId(req.query.channel) ? req.query.channel : '') : cleanChannel(req.query.channel) || 'general';
  const after = Number(req.query.after) || 0;
  const now = Date.now();

  const out = await pipeline([
    ['LRANGE', isDm ? (channel ? dmMsgsKey(channel) : 'chat:none') : msgsKey(sid, channel), -100, -1],
    ['LRANGE', isDm ? 'chat:none' : chanListKey(sid), 0, -1],
    ['ZADD', 'chat:online', now, me.username],
    ['ZREMRANGEBYSCORE', 'chat:online', 0, now - ONLINE_WINDOW_MS],
    ['ZRANGEBYSCORE', 'chat:online', now - ONLINE_WINDOW_MS, '+inf'],
    ['GET', ringKey(me.username)],
    ['GET', readKey(me.username)],
    ['LRANGE', mentionKey(me.username), 0, 99],
    ['GET', ANNOUNCE_KEY],
  ]);
  const announcement = parseAnnouncement(out[8]);
  const read = parseRead(out[6]);
  const mentions = parseMentions(out[7]);
  let readChanged = false;

  // Someone calling you right now?
  let incomingCall = null;
  if (out[5]) {
    const c = await getCall(out[5]);
    if (c && c.state === 'ringing' && c.to === me.username) incomingCall = { id: c.id, from: c.from, video: c.video };
  }
  const onlineAll = out[4] || [];
  let body;

  if (isDm) {
    const dm = channel ? parseDm(await cmd('GET', dmKey(channel))) : null;
    const allowed = !!dm && dm.users.includes(me.username);
    const recent = allowed ? parseList(out[0]) : [];
    if (allowed && req.query.focus && recent.length) readChanged = bumpRead(read, markOf(DM, channel), recent[recent.length - 1].ts);
    const dms = await dmList(me, read);
    const partner = allowed ? dm.users.find((u) => u !== me.username) : null;
    const online = onlineAll.filter((u) => u === me.username || u === partner);
    const users = await getProfiles([...dms.map((d) => d.with), ...recent.map((m) => m.user), me.username, partner, incomingCall?.from].filter(Boolean));
    body = {
      server: DM_INFO, channel, noAccess: !!channel && !allowed,
      messages: recent.filter((m) => m.ts >= after), ids: recent.map((m) => m.id), oldest: recent.length ? recent[0].ts : 0,
      channels: [], dms, online, users, incomingCall, now,
    };
  } else {
    const names = ['general', ...out[1].filter((c) => c !== 'general')];
    // channel settings, newest-message times, and which online people are in this server
    const second = [['MGET', ...names.map((n) => chanKey(sid, n))], ['MGET', ...names.map((n) => lastKey(sid, n))]];
    if (sid !== MAIN && onlineAll.length) second.push(['SMISMEMBER', memKey(sid), ...onlineAll]);
    const [metaRaws, lasts, inServer] = await pipeline(second);
    const online = sid === MAIN ? onlineAll : onlineAll.filter((_, i) => inServer && inServer[i]);

    const chans = names.map((n, i) => parseChannel(n, metaRaws[i]));
    const current = chans.find((c) => c.name === channel);
    const allowed = !!current && canView(current, me, server);
    const recent = allowed ? parseList(out[0]) : [];
    if (allowed && req.query.focus) readChanged = bumpRead(read, markOf(sid, channel), lasts[names.indexOf(channel)]);

    const unread = {};
    const visible = [];
    chans.forEach((c, i) => {
      if (!canView(c, me, server)) return;
      visible.push(c);
      const mark = read[markOf(sid, c.name)] || 0;
      unread[c.name] = {
        u: +(lasts[i] || 0) > mark,
        m: mentions.filter((x) => x.s === sid && x.c === c.name && x.ts > mark).length,
      };
    });

    const wanted = [...new Set([...recent.map((m) => m.user), ...online, ...visible.flatMap((c) => [c.owner, ...c.members]), incomingCall?.from].filter(Boolean))];
    const users = await getProfiles(wanted); // also maps old usernames to their new profile
    body = {
      server: serverInfo(server, me), channel, noAccess: !allowed,
      messages: recent.filter((m) => m.ts >= after),
      // ids of the latest messages, so clients can drop ones that were deleted
      ids: recent.map((m) => m.id), oldest: recent.length ? recent[0].ts : 0,
      channels: visible.map((c) => channelInfo(c, me, server)),
      unread, online, users, incomingCall, now,
    };
  }

  body.announcement = announcement;
  if (readChanged) await saveRead(me.username, read);
  if (isStaff(me)) body.pendingApps = (await pipeline([['SCARD', 'chat:pending']]))[0] || 0;
  if (req.query.rail) {
    const mine = await userServers(me.username);
    body.servers = [serverInfo(MAIN_SERVER, me), ...mine.map((s) => serverInfo(s, me))];
    const per = await unreadForServers(me, [MAIN_SERVER, ...mine], read, mentions);
    body.serverUnread = Object.fromEntries(Object.entries(per).map(([id, v]) => [id, { u: v.u, m: v.m }]));
    body.dmUnread = (body.dms || (await dmList(me, read))).filter((d) => d.u).length;
  }
  res.status(200).json(body);
});
