const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 1e5, pingInterval: 25000, pingTimeout: 20000 });
const PORT = process.env.PORT || 3000;
const rooms = new Map();
const invites = new Map();
const attempts = new Map();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ADMIN_COOKIE = 'akash_admin';
const INVITE_TTL = 10 * 60 * 1000;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(self)');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; media-src 'self' blob:");
  next();
});
app.use((req, res, next) => {
  const blocked = ['/server.js','/package.json','/README.md','/Dockerfile','/.env','/.env.example'];
  if (blocked.includes(req.path) || req.path.endsWith('.zip')) return res.sendStatus(404);
  next();
});
app.use(express.static(__dirname, { extensions: ['html'], index: 'index.html', dotfiles: 'deny' }));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'Akash Sharing Portal V2' }));

function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function sign(value) { return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('hex'); }
function validAdmin(req) {
  if (!SESSION_SECRET) return false;
  const raw = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(ADMIN_COOKIE + '='));
  if (!raw) return false;
  let token;
  try { token = decodeURIComponent(raw.slice(ADMIN_COOKIE.length + 1)); } catch { return false; }
  const parts = token.split('.');
  return !!(parts[0] && parts[1] && Number(parts[0]) > Date.now() && safeEqual(sign(parts[0]), parts[1]));
}
function rateLimit(key, max) {
  const now = Date.now(); const item = attempts.get(key) || { count: 0, start: now };
  if (now - item.start > 60000) { item.count = 0; item.start = now; }
  item.count++; attempts.set(key, item); return item.count <= max;
}
function cleanToken(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{30,80}$/.test(value) ? value : ''; }
function leaveRoom(socket) {
  const id = socket.data.roomId; if (!id) return;
  const room = rooms.get(id);
  if (room) {
    room.members.delete(socket.id);
    for (const peerId of room.members) io.to(peerId).emit('peer:left');
    if (!room.members.size) rooms.delete(id);
  }
  socket.leave(id); delete socket.data.roomId;
}
function closeInvite(token, reason) {
  const invite = invites.get(token); if (!invite) return;
  if (invite.guestId) io.to(invite.guestId).emit('invite:closed', { reason });
  io.to(invite.ownerId).emit('invite:closed', { reason });
  invites.delete(token);
}
function pairPhones(invite) {
  const roomId = crypto.randomBytes(18).toString('hex');
  rooms.set(roomId, { members: new Set([invite.ownerId, invite.guestId]), createdAt: Date.now() });
  for (const id of [invite.ownerId, invite.guestId]) {
    const peerId = id === invite.ownerId ? invite.guestId : invite.ownerId;
    const peer = io.sockets.sockets.get(id);
    if (peer) {
      peer.join(roomId); peer.data.roomId = roomId;
      peer.emit('invite:accepted');
      peer.emit('peer:ready', { peerId });
    }
  }
}
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'admin.html')));
app.post('/admin/login', (req, res) => {
  if (!rateLimit('admin:' + req.ip, 5)) return res.status(429).json({ ok: false, error: 'Too many attempts. Try again in one minute.' });
  if (!ADMIN_PASSWORD || !SESSION_SECRET) return res.status(503).json({ ok: false, error: 'Set ADMIN_PASSWORD and SESSION_SECRET in Render environment variables first.' });
  if (!safeEqual(req.body?.password || '', ADMIN_PASSWORD)) return res.status(401).json({ ok: false, error: 'Incorrect password.' });
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  res.setHeader('Set-Cookie', ADMIN_COOKIE + '=' + encodeURIComponent(expires + '.' + sign(expires)) + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800');
  res.json({ ok: true });
});
app.post('/admin/logout', (_req, res) => {
  res.setHeader('Set-Cookie', ADMIN_COOKIE + '=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/admin/api/status', (req, res) => {
  if (!validAdmin(req)) return res.status(401).json({ ok: false });
  res.json({
    ok: true, activeRooms: rooms.size, connectedPhones: io.engine.clientsCount,
    pendingRequests: [...invites.values()].filter(v => v.status === 'pending').length,
    activeLinks: [...invites.values()].filter(v => v.expiresAt > Date.now()).length,
    uptimeSeconds: Math.floor(process.uptime())
  });
});
app.get('/rtc-config', (_req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URLS && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({ urls: process.env.TURN_URLS.split(',').map(v => v.trim()).filter(Boolean), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  }
  res.json({ iceServers });
});

io.on('connection', socket => {
  socket.on('invite:create', (_data, callback) => {
    const reply = typeof callback === 'function' ? callback : () => {};
    if (!rateLimit('invite:' + socket.handshake.address, 10)) return reply({ ok: false, error: 'Too many links created. Wait one minute.' });
    if (socket.data.inviteToken) closeInvite(socket.data.inviteToken, 'replaced');
    if (socket.data.roomId) leaveRoom(socket);
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + INVITE_TTL;
    invites.set(token, { ownerId: socket.id, guestId: null, status: 'waiting', expiresAt });
    socket.data.inviteToken = token;
    const proto = (socket.handshake.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
    reply({ ok: true, link: proto + '://' + socket.handshake.headers.host + '/?invite=' + token, expiresAt });
  });
  socket.on('invite:request', (data, callback) => {
    const reply = typeof callback === 'function' ? callback : () => {};
    const token = cleanToken(data?.token); const invite = token && invites.get(token);
    if (!invite || invite.expiresAt < Date.now() || invite.status !== 'waiting') {
      if (token && invite) closeInvite(token, 'expired');
      return reply({ ok: false, error: 'This sharing link is invalid, expired, or already used.' });
    }
    if (invite.ownerId === socket.id) return reply({ ok: false, error: 'Open this link on the other phone.' });
    if (!io.sockets.sockets.has(invite.ownerId)) { closeInvite(token, 'owner-offline'); return reply({ ok: false, error: 'The first phone is offline. Ask it to create a new link.' }); }
    if (invite.guestId && invite.guestId !== socket.id) return reply({ ok: false, error: 'A request is already waiting.' });
    invite.guestId = socket.id; invite.status = 'accepted';
    pairPhones(invite); invites.delete(token);
    delete socket.data.pendingInvite; delete io.sockets.sockets.get(invite.ownerId).data.inviteToken;
    reply({ ok: true, connected: true });
  });
  socket.on('invite:approve', (data, callback) => {
    const reply = typeof callback === 'function' ? callback : () => {};
    const token = cleanToken(data?.requestId); const invite = token && invites.get(token);
    if (!invite || invite.ownerId !== socket.id || invite.status !== 'pending' || invite.expiresAt < Date.now()) return reply({ ok: false, error: 'This request is no longer available.' });
    const guest = io.sockets.sockets.get(invite.guestId);
    if (!guest) { closeInvite(token, 'guest-offline'); return reply({ ok: false, error: 'The other phone disconnected.' }); }
    if (socket.data.roomId) leaveRoom(socket);
    if (guest.data.roomId) leaveRoom(guest);
    pairPhones(invite); invites.delete(token);
    delete socket.data.inviteToken; delete guest.data.pendingInvite;
    reply({ ok: true });
  });
  socket.on('invite:deny', (data, callback) => {
    const reply = typeof callback === 'function' ? callback : () => {};
    const token = cleanToken(data?.requestId); const invite = token && invites.get(token);
    if (!invite || invite.ownerId !== socket.id || invite.status !== 'pending') return reply({ ok: false });
    io.to(invite.guestId).emit('invite:denied');
    const guest = io.sockets.sockets.get(invite.guestId); if (guest) delete guest.data.pendingInvite;
    invites.delete(token); delete socket.data.inviteToken; reply({ ok: true });
  });
  socket.on('signal', data => {
    const roomId = socket.data.roomId; const room = roomId && rooms.get(roomId);
    if (!room || room.members.size !== 2 || !data || !['description','candidate'].includes(data.type)) return;
    const p = data.payload;
    if (!p || (data.type === 'description' && (!['offer','answer'].includes(p.type) || typeof p.sdp !== 'string' || p.sdp.length > 50000))) return;
    if (data.type === 'candidate' && JSON.stringify(p).length > 5000) return;
    socket.to(roomId).emit('signal', { type: data.type, payload: p });
  });
  socket.on('location:share', data => {
    const id = socket.data.roomId; const room = id && rooms.get(id);
    if (!room || room.members.size !== 2 || !data || !Number.isFinite(data.latitude) || !Number.isFinite(data.longitude)) return;
    if (Math.abs(data.latitude) > 90 || Math.abs(data.longitude) > 180) return;
    socket.to(id).emit('location:received', { latitude: data.latitude, longitude: data.longitude, accuracy: Number.isFinite(data.accuracy) ? Math.max(0, data.accuracy) : null, sharedAt: Date.now() });
  });
  socket.on('room:leave', () => leaveRoom(socket));
  socket.on('disconnect', () => {
    if (socket.data.inviteToken) closeInvite(socket.data.inviteToken, 'owner-offline');
    if (socket.data.pendingInvite) {
      const token = socket.data.pendingInvite; const invite = invites.get(token);
      if (invite && invite.guestId === socket.id) {
        invite.guestId = null; invite.status = 'waiting';
        io.to(invite.ownerId).emit('invite:request-cancelled');
      }
    }
    leaveRoom(socket);
  });
});
setInterval(() => {
  const now = Date.now();
  for (const [token, invite] of invites) if (invite.expiresAt <= now) closeInvite(token, 'expired');
  for (const [key, value] of attempts) if (now - value.start > 120000) attempts.delete(key);
}, 30000).unref();

server.listen(PORT, '0.0.0.0', () => console.log('Akash Sharing Portal V2 listening on ' + PORT));
