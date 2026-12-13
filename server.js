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
const attempts = new Map();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ADMIN_COOKIE = 'akash_admin';

app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(self)');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://cdn.socket.io; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; media-src 'self' blob:");
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'Akash Sharing Portal V2' }));

function timingSafeEqualText(a, b) {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function sign(value) { return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('hex'); }
function validAdmin(req) {
  if (!SESSION_SECRET) return false;
  const raw = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(ADMIN_COOKIE + '='));
  if (!raw) return false;
  let token;
  try { token = decodeURIComponent(raw.slice(ADMIN_COOKIE.length + 1)); } catch { return false; }
  const [expires, mac] = token.split('.');
  if (!expires || !mac || Number(expires) < Date.now()) return false;
  return timingSafeEqualText(sign(expires), mac);
}
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.post('/admin/login', (req, res) => {
  if (!allowedAttempt('admin:' + (req.ip || req.socket.remoteAddress || 'unknown'))) return res.status(429).json({ ok: false, error: 'অনেকবার চেষ্টা হয়েছে। এক মিনিট পরে চেষ্টা করুন।' });
  if (!ADMIN_PASSWORD || !SESSION_SECRET) return res.status(503).json({ ok: false, error: 'হোস্টিংয়ে ADMIN_PASSWORD ও SESSION_SECRET সেট করা হয়নি।' });
  if (!timingSafeEqualText(req.body?.password || '', ADMIN_PASSWORD)) return res.status(401).json({ ok: false, error: 'পাসওয়ার্ড সঠিক নয়।' });
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=${encodeURIComponent(expires + '.' + sign(expires))}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`);
  res.json({ ok: true });
});
app.post('/admin/logout', (_req, res) => { res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`); res.json({ ok: true }); });
app.get('/admin/api/status', (req, res) => {
  if (!validAdmin(req)) return res.status(401).json({ ok: false });
  res.json({ ok: true, activeRooms: rooms.size, connectedPhones: io.engine.clientsCount, uptimeSeconds: Math.floor(process.uptime()) });
});
app.get('/rtc-config', (_req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URLS && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({ urls: process.env.TURN_URLS.split(',').map(x => x.trim()).filter(Boolean), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  }
  res.json({ iceServers });
});

const makeCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();
const cleanCode = value => typeof value === 'string' ? value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8) : '';
function allowedAttempt(key) {
  const now = Date.now(); const old = attempts.get(key) || { count: 0, start: now };
  if (now - old.start > 60_000) { old.count = 0; old.start = now; }
  old.count++; attempts.set(key, old);
  return old.count <= 8;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of attempts) if (now - v.start > 120_000) attempts.delete(k); }, 60_000).unref();

io.on('connection', socket => {
  socket.on('room:create', (_data, callback) => {
    if (socket.data.room) leaveRoom(socket);
    let code = makeCode(); while (rooms.has(code)) code = makeCode();
    rooms.set(code, { members: new Set([socket.id]), createdAt: Date.now() });
    socket.join(code); socket.data.room = code;
    if (typeof callback === 'function') callback({ ok: true, code });
  });
  socket.on('room:join', (data, callback) => {
    const reply = typeof callback === 'function' ? callback : () => {};
    const ip = socket.handshake.address || 'unknown';
    if (!allowedAttempt(ip)) return reply({ ok: false, error: 'অনেকবার চেষ্টা হয়েছে। এক মিনিট পরে চেষ্টা করুন।' });
    const code = cleanCode(data?.code); const room = rooms.get(code);
    if (!room) return reply({ ok: false, error: 'রুম কোডটি পাওয়া যায়নি।' });
    if (room.members.has(socket.id)) return reply({ ok: true });
    if (room.members.size >= 2) return reply({ ok: false, error: 'রুমে ইতিমধ্যে দুইজন যুক্ত আছেন।' });
    if (socket.data.room) leaveRoom(socket);
    const existingPeerId = [...room.members][0];
    room.members.add(socket.id); socket.join(code); socket.data.room = code;
    socket.to(code).emit('peer:ready', { peerId: socket.id });
    socket.emit('peer:ready', { peerId: existingPeerId });
    reply({ ok: true });
  });
  socket.on('signal', data => {
    const code = socket.data.room; const room = code && rooms.get(code);
    if (!room || room.members.size !== 2 || !data || !['description', 'candidate'].includes(data.type)) return;
    const payload = data.payload;
    if (!payload || (data.type === 'description' && (!['offer', 'answer'].includes(payload.type) || typeof payload.sdp !== 'string' || payload.sdp.length > 50000))) return;
    if (data.type === 'candidate' && JSON.stringify(payload).length > 5000) return;
    socket.to(code).emit('signal', { type: data.type, payload });
  });
  socket.on('location:share', data => {
    const code = socket.data.room; const room = code && rooms.get(code);
    if (!room || room.members.size !== 2 || !data || !Number.isFinite(data.latitude) || !Number.isFinite(data.longitude)) return;
    if (Math.abs(data.latitude) > 90 || Math.abs(data.longitude) > 180) return;
    socket.to(code).emit('location:received', { latitude: data.latitude, longitude: data.longitude, accuracy: Number.isFinite(data.accuracy) ? Math.max(0, data.accuracy) : null, sharedAt: Date.now() });
  });
  socket.on('room:leave', () => leaveRoom(socket));
  socket.on('disconnect', () => leaveRoom(socket));
});
function leaveRoom(socket) {
  const code = socket.data.room; if (!code) return;
  const room = rooms.get(code);
  if (room) { room.members.delete(socket.id); socket.to(code).emit('peer:left'); if (room.members.size === 0) rooms.delete(code); }
  socket.leave(code); delete socket.data.room;
}
server.listen(PORT, '0.0.0.0', () => console.log(`Akash Sharing Portal V2 listening on ${PORT}`));
