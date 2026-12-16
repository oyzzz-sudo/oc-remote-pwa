// Zero-dependency gateway: static PWA host + reverse proxy to remote opencode serves.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, '..', 'web');
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'nodes.json'), 'utf8'));
const PORT = Number(process.env.GATEWAY_PORT || CONFIG.port || 8090);
// Absolute base a node can curl without relying on MagicDNS/TLS: the tailnet address of this
// gateway. Phones browse via https://<magicdns>:8443, but nodes whose Tailscale DNS is off
// (e.g. the NAS) cannot resolve that name — the tailnet IP always works.
function tailnetIPv4() {
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!name.toLowerCase().startsWith('tailscale')) continue;
    const v4 = (addrs || []).find((a) => a.family === 'IPv4' && !a.internal && a.address.startsWith('100.'));
    if (v4) return v4.address;
  }
  return '';
}
const NODE_URL_BASE = (process.env.GATEWAY_NODE_URL || (tailnetIPv4() ? `http://${tailnetIPv4()}:${PORT}` : '')).replace(/\/+$/, '');
if (NODE_URL_BASE) console.log(`[gateway] node download base: ${NODE_URL_BASE}`);
const SECRET = CONFIG.sessionSecret; // HMAC key for stateless session tokens
if (typeof SECRET !== 'string' || SECRET.length < 32 || /REPLACE/i.test(SECRET)) {
  console.error('[gateway] nodes.json sessionSecret is missing or still a placeholder — generate one with: openssl rand -hex 32');
  process.exit(1);
}
const USERS_PATH = path.join(__dirname, 'users.json');
const LASTVIEW_PATH = path.join(__dirname, 'lastview.json'); // per-user "what session was I looking at" — server side of truth, survives iOS localStorage loss
let lastview = {};
try { lastview = JSON.parse(fs.readFileSync(LASTVIEW_PATH, 'utf8') || '{}'); } catch {}
let lvT = null;
function saveLastview() { clearTimeout(lvT); lvT = setTimeout(() => { try { fs.writeFileSync(LASTVIEW_PATH, JSON.stringify(lastview), { mode: 0o600 }); try { fs.chmodSync(LASTVIEW_PATH, 0o600); } catch {} } catch {} }, 1000); }
// ---- web push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256, zero-dependency) ----
const VAPID_PATH = path.join(__dirname, 'vapid.json'); // gitignored: ES256 signing key
const PUSH_SUBS_PATH = path.join(__dirname, 'push-subs.json'); // gitignored: per-user push subscriptions, survives restarts
const VAPID = (() => { try { return JSON.parse(fs.readFileSync(VAPID_PATH, 'utf8')); } catch { return null; } })();
let pushSubs = {}; // { username: [{endpoint, keys:{p256dh, auth}}] }
try { pushSubs = JSON.parse(fs.readFileSync(PUSH_SUBS_PATH, 'utf8') || '{}'); } catch {}
function savePushSubs() { try { fs.writeFileSync(PUSH_SUBS_PATH, JSON.stringify(pushSubs, null, 1), { mode: 0o600 }); } catch {} }
const PUSH_NOTIFY_PATH = path.join(__dirname, 'push-notify.json'); // gitignored: per-user per-session notification allowlist
let pushNotify = {}; // { username: { "nodeId:sessionId": 1 } } — presence = notify this session
try { pushNotify = JSON.parse(fs.readFileSync(PUSH_NOTIFY_PATH, 'utf8') || '{}'); } catch {}
function savePushNotify() { try { fs.writeFileSync(PUSH_NOTIFY_PATH, JSON.stringify(pushNotify, null, 1), { mode: 0o600 }); } catch {} }
const NODES = new Map(CONFIG.nodes.map((n) => [n.id, n]));
const SESSION_TTL = 365 * 24 * 3600 * 1000; // 1 year; sliding renewal keeps active users logged in
const WEB_VER = (fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8').match(/web-v[\w.-]+/) || [''])[0]; // clients auto-reload on mismatch
const RENEW_AFTER = SESSION_TTL; // rotate the card on every authenticated response (zero user friction)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
};

// ---- user auth: scrypt password records (users.json, hot-reloaded) + HMAC session tokens ----

function loadUsers() {
  try {
    return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8')).users || {};
  } catch {
    return {};
  }
}

function scryptAsync(password, salt, keylen = 64) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

async function verifyPassword(username, password) {
  const rec = loadUsers()[username];
  if (!rec) return false;
  try {
    const test = await scryptAsync(password, Buffer.from(rec.salt, 'hex'), 64);
    const hash = Buffer.from(rec.hash, 'hex');
    return test.length === hash.length && crypto.timingSafeEqual(test, hash);
  } catch {
    return false;
  }
}

// Login brute-force guard: per IP+username sliding failure budget.
const LOGIN_WINDOW_MS = Number(process.env.GATEWAY_LOGIN_WINDOW_MS) || 5 * 60 * 1000;
const LOGIN_MAX_FAILS = Number(process.env.GATEWAY_LOGIN_MAX_FAILS) || 10;
const loginFails = new Map(); // key -> { n, first, until }
function loginBlocked(key) {
  const r = loginFails.get(key);
  if (!r) return false;
  if (r.until && r.until > Date.now()) return true;
  if (Date.now() - r.first > LOGIN_WINDOW_MS) { loginFails.delete(key); return false; }
  return false;
}
function noteLoginFail(key) {
  const now = Date.now();
  let r = loginFails.get(key);
  if (!r || now - r.first > LOGIN_WINDOW_MS) { r = { n: 0, first: now, until: 0 }; loginFails.set(key, r); }
  r.n += 1;
  if (r.n >= LOGIN_MAX_FAILS) r.until = now + LOGIN_WINDOW_MS;
  if (loginFails.size > 1000) {
    for (const [k, v] of loginFails) if (now - Math.max(v.until || 0, v.first) > LOGIN_WINDOW_MS) loginFails.delete(k);
  }
}

function issueToken(username) {
  const pv = loadUsers()[username]?.pv || 0;
  const body = Buffer.from(JSON.stringify({ u: username, pv, exp: Date.now() + SESSION_TTL })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySession(token) {
  if (!token) return [null, 'no token'];
  const dot = token.indexOf('.');
  if (dot < 1) return [null, 'malformed token'];
  const body = token.slice(0, dot), sig = token.slice(dot + 1);
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return [null, 'bad signature'];
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload.u) return [null, 'bad payload'];
    if (payload.exp <= Date.now()) return [null, 'session expired'];
    const rec = loadUsers()[payload.u];
    if (!rec) return [null, 'user removed'];
    if ((payload.pv || 0) !== (rec.pv || 0)) return [null, 'password changed — session revoked'];
    return [payload, null];
  } catch {
    return [null, 'malformed token'];
  }
}

const SESSION_COOKIE = 'ocgw_session';
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}
function sessionTokenFromReq(req) {
  const h = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  return h || parseCookies(req)[SESSION_COOKIE] || '';
}
function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https' || !!req.socket.encrypted;
}
function sessionCookie(token, req, maxAgeSec = Math.floor(SESSION_TTL / 1000)) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isSecureRequest(req) ? '; Secure' : ''}`;
}
function clearSessionCookie(req) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecureRequest(req) ? '; Secure' : ''}`;
}
function checkAuth(req) {
  return verifySession(sessionTokenFromReq(req));
}

// ---- short-lived, path-bound file URLs ----
// The viewer must not put the long-lived session token in image/video/download URLs: those URLs
// end up in history, logs and Referer headers. /api/file-url mints a capability for exactly one
// node+path for FILE_URL_TTL, and /f/<token> serves it without any user token.
const FILE_URL_TTL = 10 * 60 * 1000;
const FILE_SENSITIVE = /(?:^|\/)(?:\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.git|\.config\/gcloud|\.env(?:\.[^/]+)?|\.npmrc|\.netrc|\.bash_history|\.zsh_history|\.python_history|id_rsa|id_ed25519|id_ecdsa|id_dsa|authorized_keys|known_hosts|credentials(?:\.[^/]+)?|shadow|passwd)(?:\/|$)/i;
const FILE_ALLOW_ROOTS = (process.env.FILE_ALLOW_ROOTS
  || '/home:/Users:/tmp:/private/tmp:/private/var/folders:/var/folders:/var/tmp:/Volumes:/mnt:/media:/data:/workspace:/opt:/srv')
  .split(':').map((s) => s.replace(/\/+$/, '')).filter(Boolean);

function isAllowedFilePath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0') || p.length > 4096) return false;
  if (path.posix.normalize(p) !== p) return false; // reject .. and duplicate separators before signing
  if (FILE_SENSITIVE.test(p)) return false;
  if (/^\/vol[0-9]+(?:\/|$)/.test(p)) return true; // NAS SSD/HDD volumes
  return FILE_ALLOW_ROOTS.some((root) => p === root || p.startsWith(root + '/'));
}

function fileTokenSig(body) {
  return crypto.createHmac('sha256', SECRET).update('ocfile:' + body).digest('base64url');
}

function signFileToken(nodeId, p, ttl = FILE_URL_TTL) {
  const exp = Date.now() + ttl;
  const body = Buffer.from(JSON.stringify({ n: nodeId, p, e: exp })).toString('base64url');
  return { token: body + '.' + fileTokenSig(body), exp };
}

function verifyFileToken(token) {
  if (!token || typeof token !== 'string') return [null, 'missing'];
  const dot = token.indexOf('.');
  if (dot < 1) return [null, 'malformed'];
  const body = token.slice(0, dot), sig = token.slice(dot + 1);
  const expect = fileTokenSig(body);
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return [null, 'bad signature'];
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload.n || !payload.p || !payload.e) return [null, 'bad payload'];
    if (payload.e <= Date.now()) return [null, 'expired'];
    if (!NODES.has(payload.n)) return [null, 'unknown node'];
    if (!isAllowedFilePath(payload.p)) return [null, 'path not allowed'];
    return [payload, null];
  } catch {
    return [null, 'malformed'];
  }
}

function serveSignedFile(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJSON(res, 405, { error: { message: 'method not allowed' } });
  const [payload, err] = verifyFileToken(url.pathname.slice('/f/'.length));
  if (!payload) return sendJSON(res, 403, { error: { message: `file link ${err}` } });
  const node = NODES.get(payload.n), p = payload.p;
  const enc = p.split('/').map((s, i) => (i ? encodeURIComponent(s) : '')).join('/');
  const target = new URL(node.base + '/api/fs/read/' + enc + '?location%5Bdirectory%5D=%2F');
  const headers = {};
  for (const k of ['range', 'if-range', 'accept', 'user-agent']) if (req.headers[k]) headers[k] = req.headers[k];
  headers.authorization = `Basic ${Buffer.from(`opencode:${node.password}`).toString('base64')}`;
  const upstream = http.request(target, { method: req.method, headers }, (ur) => {
    const h = { ...ur.headers };
    delete h.connection;
    delete h['transfer-encoding'];
    if (url.searchParams.get('download') === '1') {
      h['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.posix.basename(p))}`;
    }
    h['cache-control'] = 'private, max-age=30';
    res.writeHead(ur.statusCode || 502, h);
    ur.pipe(res);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) sendJSON(res, 502, { error: { message: `upstream ${payload.n}: ${e.message}` } });
    else res.end();
  });
  upstream.setTimeout(120000, () => upstream.destroy(new Error('upstream timeout')));
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => upstream.destroy());
  upstream.end();
}

async function readBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) { const e = new Error('payload too large'); e.status = 413; throw e; }
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    const e = new Error('bad request'); e.status = 400; throw e;
  }
}

async function changePassword(res, username, oldPassword, newPassword) {
  // 403, not 401: a wrong old password is a credential failure on an otherwise valid session.
  // 401 here would make the web client treat the session as revoked and bounce the user to the login screen.
  if (!(await verifyPassword(username, oldPassword))) return sendJSON(res, 403, { error: { message: '当前密码不正确' } });
  if (typeof newPassword !== 'string' || newPassword.length < 6) return sendJSON(res, 400, { error: { message: '新密码至少 6 位' } });
  const users = loadUsers();
  const salt = crypto.randomBytes(16);
  const hash = await scryptAsync(newPassword, salt, 64);
  users[username] = { salt: salt.toString('hex'), hash: hash.toString('hex'), pv: (users[username]?.pv || 0) + 1 };
  fs.writeFileSync(USERS_PATH, JSON.stringify({ users }, null, 2) + '\n', { mode: 0o600 });
  sendJSON(res, 200, { data: { ok: true } });
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

// Diagnostics for auth rejects: method, path, reject reason, username, UA. Never logs credentials or tokens.
function logReject(req, url, reason, extra = '') {
  const ua = (req.headers['user-agent'] || '').slice(0, 50);
  console.log(`[401] ${req.method} ${url.pathname} reason=${reason}${extra} ua=${ua}`);
}

// ---- gwsnap: streaming snapshot store ----
// While relaying SSE we parse frames and accumulate every live text/reasoning part
// per session. The client polls GET /api/gwsnap/<sid> when its delta feed stalls,
// so frames lost anywhere between serve and phone are healed from this copy.
const gwsnap = new Map(); // sessionID -> { texts: {pkey:text}, reasons: {pkey:text}, ts }
const gwSeen = new Map(); // evt id -> ts: every proxied client connection taps the same frames, so dedupe before accumulating
const sessTitles = new Map(); // sessionID -> latest title from session.renamed; push body shows the human title, not a raw sid suffix
// ---- web push: RFC 8291 aes128gcm payload encryption + RFC 8292 VAPID ES256 auth, all via node:crypto ----
const b64u = (buf) => Buffer.from(buf).toString('base64url');
function vapidJwt(aud) { // one JWT per push, aud = push-service origin, 12h validity
  const unsigned = `${b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 43200, sub: VAPID.sub }))}`;
  const raw = crypto.sign('sha256', Buffer.from(unsigned), { key: crypto.createPrivateKey({ key: VAPID.privateKey, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }); // native raw r||s, no hand-rolled DER
  return `${unsigned}.${b64u(raw)}`;
}
function hkdf(ikm, salt, info, len) { return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len)); }
function encryptPushPayload(subscription, payloadStr) { // RFC 8188 aes128gcm record: salt(16) || rs(4) || idlen(1) || keyid(65=as_public) || ct+tag
  const uaPub = Buffer.from(subscription.keys.p256dh, 'base64url');
  const authSecret = Buffer.from(subscription.keys.auth, 'base64url');
  const ek = crypto.createECDH('prime256v1'); ek.generateKeys();
  const asPub = ek.getPublicKey(); // 65-byte uncompressed P-256 point = RFC keyid
  const shared = ek.computeSecret(uaPub);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]); // RFC 8291 §3.3
  const ikm = hkdf(shared, authSecret, keyInfo, 32); // HKDF-Extract(salt=auth_secret) + Expand(key_info)
  const salt = crypto.randomBytes(16);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce); // aes128gcm uses an empty AAD (RFC 8188 §2.1)
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payloadStr), Buffer.from([2])])), c.final(), c.getAuthTag()]); // trailing 0x02 = no padding
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0]), Buffer.from([asPub.length]), asPub, ct]); // rs=4096, idlen=65
}
async function sendPush(subscription, payloadStr) { // returns HTTP status; throws on network error
  const r = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${vapidJwt(new URL(subscription.endpoint).origin)}, k=${VAPID.publicKey}`,
      TTL: '43200', Urgency: 'normal', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
    },
    body: encryptPushPayload(subscription, payloadStr),
  });
  return r.status;
}
const pushSeen = new Map(); // node:eventId -> ts — suppress only a replay of the SAME SSE event; every distinct completion pushes
async function pushFeed(env, nodeId) { // session-level push: every blocked (form/permission) or terminal (done/failed) event, all nodes × all sessions
  try {
    if (!VAPID) return;
    const d = env.data || env;
    const type = env.type || d.type;
    const sid = d.sessionID || d.form?.sessionID;
    if (!sid) return;
    let kind = null, detail = null;
    if (type === 'session.execution.succeeded' || type === 'session.execution.cancelled') kind = 'done';
    else if (type === 'session.execution.failed') kind = 'failed';
    else if (type === 'form.created') { kind = 'blocked'; detail = 'form'; } // pending question card
    else if (type === 'permission.updated' || type === 'permission.ask') { kind = 'blocked'; detail = 'permission'; } // tool approval (defensive: event name unverified)
    if (!kind) return; // deltas/tool/started/retry/inbox/interrupted: never pushed (interrupted is usually the user's own tap)
    const seenKey = env.id ? `${nodeId}:${env.id}` : ''; // event-id dedupe only: each distinct completion pushes, even within seconds
    if (seenKey) {
      if (pushSeen.has(seenKey)) return;
      pushSeen.set(seenKey, Date.now());
      if (pushSeen.size > 4096) { const now = Date.now(); for (const [k, t] of pushSeen) { if (now - t > 300000 || pushSeen.size > 8192) pushSeen.delete(k); } }
    }
    const key = `${nodeId}:${sid}`;
    const targets = []; // only actual recipients count; no-subscription events simply skip this push
    for (const [user, subs] of Object.entries(pushSubs)) {
      // New sessions are opt-in: done/failed only for explicitly enabled sessions. Blocked is the exception:
      // a session waiting for an answer or permission must be able to pull the user back even when not enabled.
      if (kind !== 'blocked' && !pushNotify[user]?.[key]) continue;
      for (const sub of subs) targets.push({ user, sub });
    }
    if (!targets.length) return;
    const title = kind === 'done' ? '执行完成' : kind === 'failed' ? '执行失败' : detail === 'form' ? '等你回答问题' : '等你确认权限';
    let label = sessTitles.get(sid) || '';
    if (!label) { // cache miss (gateway restarted before the rename event, or title not generated yet): ask the node once
      try { label = (await gwFetch(nodeId, `/session/${sid}`, {}, 4000)).data?.title || ''; } catch {}
    }
    const body = `${NODES.get(nodeId)?.name || nodeId} · ${label || ('会话 ' + sid.slice(-6))}`;
    const payload = JSON.stringify({ nodeID: nodeId, sid, kind, detail, title, body });
    for (const { user, sub } of targets) {
      sendPush(sub, payload).then((st) => {
        if (st === 404 || st === 410) { // subscription dead (app reinstalled / endpoint expired): prune so we stop paying for it
          pushSubs[user] = pushSubs[user].filter((s) => s.endpoint !== sub.endpoint);
          savePushSubs();
        } else if (st >= 300) console.error(`[push] ${st} user=${user} sid=${sid.slice(-6)}`);
      }).catch((e) => console.error(`[push] user=${user}: ${e.message}`));
    }
  } catch {}
}
function noteSessionTitle(env) { // cache session.renamed so push bodies use the same title the TUI/web shows
  const d = env.data || env;
  const type = env.type || d.type;
  if (type !== 'session.renamed' || !d.sessionID || typeof d.title !== 'string') return;
  if (d.title) sessTitles.set(d.sessionID, d.title); else sessTitles.delete(d.sessionID);
}
function gwsnapFeed(env) {
  try {
    if (env.id) {
      if (gwSeen.has(env.id)) return;
      gwSeen.set(env.id, Date.now());
      if (gwSeen.size > 4096) { const now = Date.now(); for (const [k, t] of gwSeen) { if (now - t > 300000 || gwSeen.size > 8192) gwSeen.delete(k); } }
    }
    const d = env.data || env;
    const type = env.type || d.type;
    const sid = d.sessionID;
    if (!sid) return;
    if (type === 'session.execution.succeeded' || type === 'session.execution.failed' || type === 'session.execution.cancelled') return gwsnap.delete(sid);
    let a = gwsnap.get(sid);
    if (!a) { a = { texts: {}, reasons: {}, ts: 0 }; gwsnap.set(sid, a); }
    a.ts = Date.now();
    const key = (d.assistantMessageID || '') + ':' + (d.ordinal ?? ''); // same key the client derives
    if (type === 'session.text.delta') a.texts[key] = (a.texts[key] || '') + (d.delta || '');
    else if (type === 'session.text.ended') { if (typeof d.text === 'string') a.texts[key] = d.text; }
    else if (type === 'session.reasoning.delta') a.reasons[key] = (a.reasons[key] || '') + (d.delta || '');
    else if (type === 'session.reasoning.ended') { if (typeof d.text === 'string') a.reasons[key] = d.text; }
    if (gwsnap.size > 64) { const now = Date.now(); for (const [k, v] of gwsnap) if (now - v.ts > 600000) gwsnap.delete(k); } // prune stale streams
  } catch {}
}

// Proxy a request to a node's opencode serve, injecting its Basic Auth.
const TRASH_DIR = path.join(__dirname, '..', 'trash'); // NAS ~/apps/opencode-gateway/trash/ — non-empty deleted sessions land here before removal (7-day retention)
async function trashGuard(nodeId, req, url) { // returns true when the DELETE may proceed; false = caller replies 503 and nothing is deleted
  const rest = url.pathname.slice(`/api/${nodeId}`.length) || '/';
  const m = rest.match(/^\/session\/([^/]+)$/);
  if (!m) return true; // not a session deletion: pass through untouched
  const sid = m[1];
  const node = NODES.get(nodeId);
  if (!node) return true;
  const auth = Buffer.from(`opencode:${node.password}`).toString('base64');
  const gh = { authorization: `Basic ${auth}` };
  const get = (p) => new Promise((resolve, reject) => {
    const r = http.request(new URL(node.base + '/api' + p), { headers: gh }, (ur) => {
      let d = ''; ur.on('data', (c) => { d += c; }); ur.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(d); } });
    });
    r.on('error', reject);
    r.setTimeout(8000, () => r.destroy(new Error('trash backup fetch timeout')));
    r.end();
  });
  try {
    const full = (await get(`/session/${sid}/message?limit=200&order=desc`)).data || [];
    // Hollow shells (only model-switched/system events) hold no conversation: nothing to preserve.
    if (!Array.isArray(full) || !full.some((m) => m && (m.type === 'user' || m.type === 'assistant'))) return true;
    const session = await get(`/session/${sid}`);
    fs.mkdirSync(TRASH_DIR, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(TRASH_DIR, 0o700); } catch {}
    const f = path.join(TRASH_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}_${nodeId}_${sid.slice(0, 24)}.json`);
    fs.writeFileSync(f, JSON.stringify({ node: nodeId, sid, deletedAt: new Date().toISOString(), session, messages: full }, null, 2), { mode: 0o600 });
    console.log(`[trash] backed up ${nodeId}/${sid} -> ${f}`);
    return true;
  } catch (e) {
    console.error(`[trash] backup FAILED for ${nodeId}/${sid}: ${e.message} — DELETE not forwarded`);
    return false;
  }
}
setInterval(() => { // trash retention: 7 days
  try {
    const cut = Date.now() - 7 * 86400000;
    for (const f of fs.readdirSync(TRASH_DIR)) { const st = fs.statSync(path.join(TRASH_DIR, f)); if (st.mtimeMs < cut) fs.unlinkSync(path.join(TRASH_DIR, f)); }
  } catch {}
}, 3600000).unref();

function proxy(nodeId, req, res, url) {
  const node = NODES.get(nodeId);
  if (!node) return sendJSON(res, 404, { error: { message: `unknown node: ${nodeId}` } });
  if (req.method === 'POST') console.log(`[proxy] ${nodeId} ${url.pathname} len=${req.headers['content-length'] || '-'} ua=${(req.headers['user-agent'] || '').slice(0, 40)}`);

  // Strip "/api/<nodeId>" prefix; remainder (starting with "/") maps to upstream /api/.
  const rest = url.pathname.slice(`/api/${nodeId}`.length) || '/';
  const target = new URL(node.base + '/api' + rest + url.search);

  const headers = { ...req.headers };
  delete headers.host;
  delete headers.authorization; // replace client token with node Basic Auth
  delete headers.connection;
  const auth = Buffer.from(`opencode:${node.password}`).toString('base64');
  headers.authorization = `Basic ${auth}`;

  const upstream = http.request(target, { method: req.method, headers }, (ur) => {
    const h = { ...ur.headers };
    delete h.connection;
    delete h['transfer-encoding'];
    if (req.method === 'POST') console.log(`[proxy] -> ${ur.statusCode} ${nodeId}${rest}`); // status codes: reply failures were previously invisible
    res.writeHead(ur.statusCode || 502, h);
    if ((ur.headers['content-type'] || '').includes('text/event-stream')) {
      // SSE: forward chunks + inject gateway heartbeats as real data frames, so the
      // client's EventSource sees them and its watchdog can kill zombie tunnels fast
      // (upstream comment pings ": heartbeat" are invisible to EventSource)
      const hb = setInterval(() => { if (!res.writableEnded) res.write('data: {"type":"gw.hb"}\n\n'); }, 10000);
      // Upstream stall watchdog: serve comments every 15s, so >32s of total upstream
      // silence (e.g. Tailscale half-open stall NAS<->mac) means frames are stuck —
      // our own gw.hb frames keep the CLIENT watchdog calm, so only the gateway can
      // see this. Cut the client stream: its ES reconnects fresh and gwsnap heals the gap.
      let lastUp = Date.now();
      const upWatch = setInterval(() => {
        if (res.writableEnded) { clearInterval(upWatch); return; }
        if (Date.now() - lastUp > 32000) {
          clearInterval(upWatch); clearInterval(hb);
          upstream.destroy(); if (!res.writableEnded) res.end();
        }
      }, 5000);
      const dec = new TextDecoder(); let sbuf = '';
      ur.on('data', (c) => {
        if (res.writableEnded) return;
        lastUp = Date.now();
        res.write(c);
        // tap the stream: complete SSE frames feed the gwsnap snapshot store (stall healing)
        sbuf += dec.decode(c, { stream: true });
        let nl;
        while ((nl = sbuf.indexOf('\n\n')) >= 0) {
          const frame = sbuf.slice(0, nl); sbuf = sbuf.slice(nl + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ') || line[6] !== '{') continue; // skip comments/heartbeats
            try { const ev = JSON.parse(line.slice(6)); noteSessionTitle(ev); gwsnapFeed(ev); pushFeed(ev, nodeId); } catch {}
          }
        }
      });
      ur.on('end', () => { clearInterval(hb); clearInterval(upWatch); res.end(); });
      ur.on('error', () => { clearInterval(hb); clearInterval(upWatch); res.end(); });
      res.on('close', () => { clearInterval(hb); clearInterval(upWatch); });
    } else ur.pipe(res);
  });
  upstream.on('error', (err) => {
    if (!res.headersSent) sendJSON(res, 502, { error: { message: `upstream ${nodeId}: ${err.message}` } });
    else res.end();
  });
  req.on('error', () => upstream.destroy());
  res.on('close', () => upstream.destroy()); // client gone: drop upstream (SSE cleanup)
  req.pipe(upstream);
}

// Provider usage snapshot via opusage.mjs (optional module — see its header comment + README).
// GW_KEYS_HOME overrides HOME for the child process: for containers that mount the
// credential files read-only somewhere other than the real user home.
let usageCache = null, usageAt = 0;
function usageData() { // promise-based snapshot, 60s cache; shared by /api/usage and the pull-resolve model picker
  if (usageCache && Date.now() - usageAt < 60000) return Promise.resolve(usageCache);
  return new Promise((resolve, reject) => {
    const home = process.env.GW_KEYS_HOME || os.homedir();
    const child = spawn('node', [path.join(__dirname, 'opusage.mjs'), '--json'], { env: { ...process.env, HOME: home }, timeout: 15000 });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', (e) => reject(new Error('usage spawn: ' + e.message)));
    child.on('close', (code) => {
      try {
        const j = JSON.parse(out);
        usageCache = j; usageAt = Date.now();
        resolve(j);
      } catch { reject(new Error(`usage exited ${code}: ${out.slice(0, 200) || 'no output'}`)); }
    });
  });
}
function usage(res) {
  usageData().then((j) => { if (!res.writableEnded) sendJSON(res, 200, { data: j }); })
    .catch((e) => { if (!res.writableEnded) sendJSON(res, 502, { error: { message: e.message } }); });
}

// Concurrent health probe of all nodes (GET /api/info with short timeout).
function health(res) {
  const jobs = [...NODES.entries()].map(([id, node]) => new Promise((resolve) => {
    const started = Date.now();
    const auth = Buffer.from(`opencode:${node.password}`).toString('base64');
    const req = http.request(`${node.base}/api/info`, { method: 'GET', headers: { authorization: `Basic ${auth}` }, timeout: 3500 }, (ur) => {
      let body = '';
      ur.on('data', (c) => { body += c; });
      ur.on('end', () => { const ok = ur.statusCode === 200; nodeHealth.set(id, { ok, at: Date.now() }); resolve([id, { ok, latency: Date.now() - started }]); });
    });
    req.on('timeout', () => { req.destroy(); resolve([id, { ok: false, latency: Date.now() - started }]); });
    req.on('error', () => resolve([id, { ok: false, latency: Date.now() - started }]));
    req.end();
  }));
  Promise.all(jobs).then((entries) => sendJSON(res, 200, { data: Object.fromEntries(entries) }));
}

// ---- relay orchestration: server-side handoff+pickup, immune to phone suspension ----
const relayJobs = new Map(); // jobId -> job record
const nodeHealth = new Map(); // nodeId -> {ok, at}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gwFetch(nodeId, p, opts = {}, timeoutMs = 15000) { // gateway-side call to a node's serve with its Basic auth
  const n = NODES.get(nodeId);
  if (!n) throw new Error(`unknown node ${nodeId}`);
  const auth = Buffer.from(`opencode:${n.password}`).toString('base64');
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(n.base + '/api' + p, { ...opts, headers: { ...(opts.headers || {}), authorization: `Basic ${auth}`, 'content-type': 'application/json' }, signal: ac.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${nodeId}${p} -> ${r.status}`);
    return j;
  } finally { clearTimeout(t); }
}

const isBusy = (s) => { const t = (s && s.time) || {}; return !!(t.busy && (!t.idle || t.busy > t.idle)); };
const gwIdle = async (nodeId, sid) => isBusy((await gwFetch(nodeId, `/session/${sid}`).catch(() => ({}))).data);

// extract last user instruction + latest progress text from a session's messages (relayContinue snapshot)
async function msgSnapshot(nodeId, sid) {
  try {
    const j = await gwFetch(nodeId, `/session/${sid}/message`, {}, 10000);
    const list = Array.isArray(j) ? j : (j.data || []);
    let instr = '', prog = '';
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i], info = m.info || m;
      const parts = m.parts || info.parts || [];
      const text = (Array.isArray(parts) ? parts : []).map((p) => p.text || '').join(' ').trim();
      if (!text) continue;
      const role = info.role || m.role || '';
      if (!prog && role !== 'user') prog = text;
      if (!instr && role === 'user') { instr = text; break; }
    }
    const cut = (s) => (s || '').replace(/\s+/g, ' ').slice(0, 280);
    return (instr ? '最近指令：' + cut(instr) : '') + (prog ? '\n当前进展：' + cut(prog) : '');
  } catch { return ''; }
}

async function runRelay(job) {
  const { mode, target, src, srcNode } = job;
  const srcName = NODES.get(srcNode)?.name || srcNode, tgtName = NODES.get(target)?.name || target;
  try {
    job.phase = 'pull-gate'; // shared-repo gate: the target must be conflict-free current before any handoff runs
    const gate = await pullNodeRepos(target);
    const gateBad = gate.filter((r) => !r.ok);
    if (gateBad.length) {
      job.status = 'blocked'; job.phase = 'pull-conflict'; job.pull = gate;
      console.log(`[relay] pull gate blocked ${target}: ${gateBad.map((r) => r.repo).join(',')}`);
      return;
    }
    job.reload = await reloadAfterPull(target, gate); // apply a pulled opencode.json before the handoff session is created
    if (mode === 'full') {
      job.phase = 'stop-source'; // interrupt a running task, then hand off
      if (isBusy((await gwFetch(srcNode, `/session/${src}`)).data)) {
        await gwFetch(srcNode, `/session/${src}/interrupt`, { method: 'POST', body: '{}' }).catch(() => {});
        for (let t0 = Date.now(); Date.now() - t0 < 10000; await sleep(800)) {
          if (!(await gwIdle(srcNode, src))) break;
        }
      }
      job.phase = 'handoff';
      await gwFetch(srcNode, `/session/${src}/prompt`, { method: 'POST', body: JSON.stringify({ text: `接力任务到 ${tgtName}：请立即执行 handoff——把当前任务状态写成交接笔记（目标/已完成/下一步/已知坑，标题注明 ${srcName}→${tgtName}）提交到共享记忆库并 push，完成后一句话确认即可，不要继续执行任务本身。` }) });
      job.phase = 'wait-source';
      let started = false; // wait until the turn actually starts, else the idle check would pass too early
      for (let t0 = Date.now(); Date.now() - t0 < 20000 && !started; await sleep(1000)) started = !(await gwIdle(srcNode, src).catch(() => false));
      let done = false; // then wait for it to finish (180s cap)
      for (let t0 = Date.now(); Date.now() - t0 < 180000; await sleep(3000)) {
        if (await gwIdle(srcNode, src).catch(() => false)) { done = true; break; }
      }
      if (!done) job.warn = '源端 handoff 180s 未确认（笔记可能未写完），已继续 pickup；可切回源端查看';
      job.phase = 'pull-handoff'; // the handoff note was pushed by the source AFTER the gate pull — sync it programmatically instead of relying on the pickup agent
      const handoff = await pullNodeRepos(target);
      const handoffBad = handoff.filter((r) => !r.ok);
      if (handoffBad.length) {
        job.status = 'blocked'; job.phase = 'pull-conflict'; job.pull = handoff;
        console.log(`[relay] handoff pull blocked ${target}: ${handoffBad.map((r) => r.repo).join(',')}`);
        return;
      }
      job.reload = await reloadAfterPull(target, handoff);
    } else {
      job.phase = 'snapshot';
    }
    job.phase = 'create-session';
    const snap = mode === 'continue' ? await msgSnapshot(srcNode, src) : '';
    let title = ''; // target session inherits the source title
    try { title = (await gwFetch(srcNode, `/session/${src}`)).data.title || ''; } catch {}
    const created = await gwFetch(target, '/session', { method: 'POST', body: JSON.stringify(title ? { title } : {}) });
    job.newSession = created.data.id;
    job.phase = 'pickup';
    const pickup = mode === 'full'
      ? 'pickup：共享库已由系统程序化同步，直接读 handoff/ 目录下最新交接笔记，用中文汇报任务现状（目标/已完成/下一步），等我确认后再继续执行。'
      : `接力自 ${srcName}：源端有一个任务仍在运行，不要打断它。请先把该任务的说明与状态写入 handoff 交接笔记（标题注明 ${srcName}→${tgtName}，并标注「源任务仍在运行」）提交到共享记忆库并 push。任务快照：\n${snap || '（未能提取任务详情，请结合共享记忆库 handoff/ 笔记与源端会话了解）'}\n然后评估该任务能否从本机接管或需要等待源端完成，用中文汇报你的计划，等我确认。`;
    await gwFetch(target, `/session/${job.newSession}/prompt`, { method: 'POST', body: JSON.stringify({ text: pickup }) }, 30000);
    job.status = 'done'; job.phase = 'done';
    console.log(`[relay] ${mode} ${srcNode}/${src} -> ${target}/${job.newSession}`);
  } catch (e) {
    job.status = 'failed'; job.error = String(e.message || e);
    console.log(`[relay] failed ${mode}: ${job.error}`);
  }
}

// rolling health probe so /api/nodes carries an online flag (relay menu greys out offline terminals)
function probeAll() {
  for (const [id, node] of NODES) {
    const auth = Buffer.from(`opencode:${node.password}`).toString('base64');
    const req = http.request(`${node.base}/api/info`, { method: 'GET', headers: { authorization: `Basic ${auth}` }, timeout: 3500 }, (ur) => { ur.resume(); nodeHealth.set(id, { ok: ur.statusCode === 200, at: Date.now() }); });
    req.on('timeout', () => { req.destroy(); nodeHealth.set(id, { ok: false, at: Date.now() }); });
    req.on('error', () => nodeHealth.set(id, { ok: false, at: Date.now() }));
    req.end();
  }
}

// ---- switch gate: mechanical pull of shared repos on a node, via its serve /api/shell ----
// Single-user sequential usage + hook-enforced push means the bare repo is always current,
// so one pull at switch time replaces any polling. Conflict -> optional AI resolve (model
// picked by quota: GLM unless yellow/red, else DeepSeek) or explicit rollback.
const PULL_REPOS = ['memory', 'findings'];
const lastPulls = new Map(); // node -> results of the most recent gate (rollback uses the captured base hashes)
const REPO_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const GLM_YELLOW = 70, GLM_RED = 90, DS_FLOOR = 5; // % of worst subscription window / DeepSeek balance floor (CNY)
const GLM_MODEL = { id: 'glm-5.3-flash', providerID: 'zhipu' };
const DS_MODEL = { id: 'deepseek-flash', providerID: 'deepseek' };

function sanitizeRepos(repos) { // repo names go into shell commands: strict charset, no paths, no metacharacters
  if (repos == null) return PULL_REPOS;
  if (!Array.isArray(repos) || !repos.length || repos.length > 4) return null;
  const list = [];
  for (const r of repos) { if (typeof r !== 'string' || !REPO_RE.test(r)) return null; list.push(r); }
  return list;
}

async function shellRun(nodeId, command, timeoutMs = 30000) { // run a command on a node, resolve {status, exit, output}
  const started = await gwFetch(nodeId, '/shell', { method: 'POST', body: JSON.stringify({ command }) }, 15000);
  const sid = started?.data?.id;
  if (!sid) throw new Error(`${nodeId}: shell id missing`);
  const t0 = Date.now();
  let st = {};
  while (Date.now() - t0 < timeoutMs) {
    await sleep(700);
    st = (await gwFetch(nodeId, `/shell/${sid}`).catch(() => ({}))).data || {};
    if (st.status && st.status !== 'running') break;
  }
  let output = '';
  try { output = ((await gwFetch(nodeId, `/shell/${sid}/output`, {}, 10000)).data || {}).output || ''; } catch {}
  return { status: st.status || 'unknown', exit: st.exit, output };
}

async function pullOneRepo(nodeId, repo) { // one repo: capture base, pull --rebase --autostash, classify the outcome
  const baseRaw = await shellRun(nodeId, `git -C ~/Developer/${repo} rev-parse HEAD`, 10000).catch(() => ({}));
  const base = (baseRaw.output || '').trim().split('\n').filter(Boolean).pop() || '';
  const r = await shellRun(nodeId, `git -C ~/Developer/${repo} pull --rebase --autostash 2>&1; echo "__PULL_RC=$?"`, 45000);
  const out = r.output || '';
  const mrc = out.match(/__PULL_RC=(\d+)/);
  const exit = mrc ? parseInt(mrc[1], 10) : 124; // no rc echo = shell timed out or died
  const ok = exit === 0;
  const conflict = !ok && /CONFLICT|could not apply|already a rebase|rebase-merge in progress|unmerged|Resolve all conflicts/i.test(out);
  return { repo, ok, exit, conflict, base, output: out.replace(/\s*__PULL_RC=\d+\s*$/, '').trim().slice(-400) };
}
async function pullNodeRepos(nodeId, repos = PULL_REPOS) {
  const results = [];
  for (const repo of repos) results.push(await pullOneRepo(nodeId, repo));
  lastPulls.set(nodeId, results);
  return results;
}
async function runPullJob(job) { // job-mode pull: the phone polls /api/relay/jobs and shows per-repo progress
  try {
    if (nodeHealth.get(job.node) && nodeHealth.get(job.node).ok === false) { job.status = 'failed'; job.error = (NODES.get(job.node)?.name || job.node) + ' 离线，暂不可切换'; return; }
    const results = [];
    for (const repo of job.repos) {
      job.phase = 'pull:' + repo;
      results.push(await pullOneRepo(job.node, repo));
    }
    lastPulls.set(job.node, results);
    job.results = results;
    job.phase = 'reload-config';
    job.reload = await reloadAfterPull(job.node, results); // apply a pulled config before the client is allowed to switch
    job.status = 'done'; job.phase = 'done';
  } catch (e) { job.status = 'failed'; job.error = String(e.message || e); }
}

// The vault keeps ~/.config/opencode/opencode.json as a symlink into ~/Developer/memory/config/opencode,
// so a pull rewrites the real file in a directory OpenCode's config watcher does not watch: the native
// hot reload never fires. POST /api/location/reload is the only safe way to apply it (a serve restart is
// off-limits). Best-effort only: a stale config must never block a switch, and permission rules still
// need a serve restart (documented gap in opencode-permission-hotreload).
async function reloadNodeConfig(nodeId, memoryBase) {
  try {
    const sha = /^[0-9a-f]{7,40}$/.test(memoryBase || '') ? memoryBase : ''; // only echo a validated hash into the shell
    if (sha) {
      const d = await shellRun(nodeId, `git -C ~/Developer/memory diff --name-only ${sha} HEAD -- config/opencode 2>/dev/null; echo "__CFG_RC=$?"`, 10000).catch(() => ({}));
      const changed = (d.output || '').replace(/__CFG_RC=\d+\s*$/, '').trim();
      if (!changed) return { skipped: true }; // config unchanged in this pull: no reload churn
    }
    await gwFetch(nodeId, '/location/reload', { method: 'POST' }, 10000);
    return { reloaded: true };
  } catch (e) {
    console.log(`[reload] ${nodeId}: ${e.message || e}`);
    return { error: String(e.message || e) };
  }
}
async function reloadAfterPull(nodeId, results) {
  const mem = (results || []).find((r) => r.repo === 'memory');
  if (!mem || !mem.ok) return null;
  return reloadNodeConfig(nodeId, mem.base);
}

async function rollbackRepos(nodeId, results) { // restore each repo to its exact pre-pull state (rebase abort + hard reset to captured base + stash pop)
  const out = [];
  for (const r of results || lastPulls.get(nodeId) || []) {
    const base = r.base || 'HEAD';
    const cmd = `cd ~/Developer/${r.repo} && git rebase --abort 2>/dev/null; git reset --hard ${base} 2>/dev/null; git stash pop 2>/dev/null; echo "__RB_RC=$?"`;
    const rr = await shellRun(nodeId, cmd, 20000).catch((e) => ({ output: String(e.message || e) }));
    out.push({ repo: r.repo, output: (rr.output || '').trim().slice(-200) });
  }
  return out;
}

function pickResolveModel() { // GLM unless its worst subscription window is yellow/red, else DeepSeek if balance allows, else null (switch must be blocked)
  return usageData().then((u) => {
    const q = u && u.quota;
    const limits = q && !q.error && Array.isArray(q.limits) ? q.limits : [];
    const worst = limits.reduce((m, l) => Math.max(m, Number(l && l.percentage) || 0), 0);
    const ds = u && u.deepseekBalance;
    const dsOk = !!(ds && !ds.error && typeof ds.total === 'number' && ds.total > DS_FLOOR);
    if (limits.length && worst < GLM_YELLOW) return { model: GLM_MODEL, label: `GLM Flash（窗口用量 ${worst}%）` };
    if (dsOk) return { model: DS_MODEL, label: `DeepSeek（GLM 窗口用量 ${worst}%）` };
    throw new Error(`无可选模型：GLM ${limits.length ? `窗口 ${worst}%（黄线 ${GLM_YELLOW}%）` : '用量未知'}，DeepSeek ${ds ? (ds.error ? '余额未知' : '余额不足') : '不可用'}（红线 ${GLM_RED}%/余额下限 ¥${DS_FLOOR}）`);
  });
}

async function runPullResolve(job) { // drive an agent session on the node to merge the conflicts; verify by re-pulling
  const { node, repos } = job;
  try {
    job.phase = 'pick-model';
    const pick = await pickResolveModel();
    job.model = pick.label;
    job.phase = 'create-session';
    const created = await gwFetch(node, '/session', { method: 'POST', body: JSON.stringify({ title: '共享库冲突自动解决' }) });
    const sid = created.data.id;
    job.session = sid;
    await gwFetch(node, `/session/${sid}/model`, { method: 'POST', body: JSON.stringify({ model: pick.model }) });
    job.phase = 'prompt';
    const text = `系统任务（网关自动触发，非对话）：共享库 git pull --rebase --autostash 发生冲突，请逐个修复以下库：${repos.map((r) => '~/Developer/' + r).join('、')}。
对每个库：
1. git status 判断冲突形态（rebase 进行中 / stash pop 冲突 / 已干净则跳过）；
2. 打开冲突文件，遵守 AGENTS.md 全局约定解决：保留两边语义，禁止丢弃任一方改动，md 文件做内容级手工合并；
3. 收尾：若在 rebase 中则 git add -A && git rebase --continue，否则 git add -A && git commit -m "resolve: pull conflict auto-merge"（post-commit hook 通常会自动 push；若 commit 后远端仍落后，直接 git push 补推）；
4. 全部完成后逐库运行 git status --porcelain 确认干净，用中文一句话汇报每库状态，不要做任何其他事。`;
    await gwFetch(node, `/session/${sid}/prompt`, { method: 'POST', body: JSON.stringify({ text }) }, 8000).catch(() => {}); // serve may hold this POST until the turn ends — aborting the HTTP wait never aborts the agent
    const sentAt = Date.now();
    job.phase = 'wait-agent';
    let done = false; // turn finished when the session went idle after our prompt was sent (busy-first is NOT required: serve may return from the POST only after the whole turn)
    for (let t0 = Date.now(); Date.now() - t0 < 420000; await sleep(2000)) {
      const s = (await gwFetch(node, `/session/${sid}`).catch(() => ({}))).data || {};
      const t = s.time || {};
      const busy = !!(t.busy && (!t.idle || t.busy > t.idle));
      if (!busy && (t.idle || 0) > sentAt) { done = true; break; }
    }
    if (!done) { job.status = 'failed'; job.error = 'agent 420s 未完成冲突解决'; return; }
    job.phase = 'verify';
    const verify = await pullNodeRepos(node, repos);
    job.results = verify;
    job.phase = 'reload-config';
    job.reload = await reloadAfterPull(node, verify);
    const stillBad = verify.filter((r) => !r.ok);
    job.status = stillBad.length ? 'failed' : 'done';
    if (stillBad.length) job.error = '复验仍有失败：' + stillBad.map((r) => r.repo + '#' + r.exit).join(',');
    console.log(`[pull-resolve] ${node} ${job.status} model=${pick.model.id}`);
  } catch (e) {
    job.status = 'failed'; job.error = String(e.message || e);
    console.log(`[pull-resolve] failed ${node}: ${job.error}`);
  }
}

function serveStatic(req, res, url) {
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(WEB_DIR, file);
  if (!full.startsWith(WEB_DIR)) return sendJSON(res, 403, { error: { message: 'forbidden' } });
  fs.readFile(full, (err, buf) => {
    if (err) return sendJSON(res, 404, { error: { message: 'not found' } });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': (file === '/index.html' || file === '/sw.js') ? 'no-cache' : 'max-age=300',
    });
    res.end(buf);
  });
}

// ---- arbitrary file upload: phone -> gateway (disk) -> node downloads via curl ----
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads'); // volume-mounted: /app/uploads on NAS host
const MAX_UPLOAD = 200 * 1024 * 1024;
const UPLOAD_RETENTION_MS = (Number(process.env.UPLOAD_RETENTION_DAYS) || 7) * 86400000;
const ensureUploadDir = () => { try { fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 }); try { fs.chmodSync(UPLOAD_DIR, 0o700); } catch {} } catch {} };
function pruneUploads() {
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (!/^u[0-9a-f]{16}_/.test(f)) continue;
      const p = path.join(UPLOAD_DIR, f);
      try { fs.chmodSync(p, 0o600); } catch {}
      try { if (now - fs.statSync(p).mtimeMs > UPLOAD_RETENTION_MS) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}
setTimeout(pruneUploads, 0).unref();
setInterval(pruneUploads, 3600000).unref();

function uploadFile(req, res, url) { // raw body stream; ?name= original filename; returns {id} usable at /files/<id>
  const name = (url.searchParams.get('name') || 'file').slice(0, 120).replace(/[\\/\x00-\x1f]/g, '_');
  const len = Number(req.headers['content-length']);
  if (!Number.isInteger(len) || len <= 0) return sendJSON(res, 400, { error: { message: 'missing or invalid content-length' } });
  if (len > MAX_UPLOAD) return sendJSON(res, 413, { error: { message: '文件超过 200MB 上限' } });
  ensureUploadDir();
  const id = crypto.randomBytes(8).toString('hex'); // unguessable id = download capability (no auth on /files/)
  const safe = `u${id}_${name}`;
  const dest = path.join(UPLOAD_DIR, safe);
  const out = fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 });
  let n = 0, done = false;
  const fail = (code, message) => {
    if (done) return;
    done = true;
    try { req.unpipe(out); } catch {}
    try { out.destroy(); } catch {}
    try { fs.unlinkSync(dest); } catch {}
    if (!res.headersSent && !res.writableEnded) sendJSON(res, code, { error: { message } });
  };
  req.on('data', (c) => { // defend even if content-length lied or body is oversized
    n += c.length;
    if (n > MAX_UPLOAD) return fail(413, '文件超过 200MB 上限');
    if (n > len) return fail(400, '上传长度超过声明值');
  });
  req.on('aborted', () => fail(400, 'upload aborted'));
  req.on('error', () => fail(400, 'read failed'));
  req.on('close', () => { if (!done && !req.complete) fail(400, 'upload aborted'); });
  req.pipe(out);
  out.on('error', () => fail(500, 'write failed'));
  out.on('finish', () => {
    if (done) return;
    if (n !== len) return fail(400, '上传长度与声明不一致');
    done = true;
    console.log(`[upload] ${id} ${n}B`);
    sendJSON(res, 200, { data: { id, name, size: n, url: `/files/${id}`, ...(NODE_URL_BASE ? { nodeUrl: `${NODE_URL_BASE}/files/${id}` } : {}) } });
  });
}

const ASR_PROMPT = '以下是普通话的句子。';
// Speech-to-text backends, tried in order (first success wins), fully env-configured — no
// hardcoded hosts. See README "Voice input" for the why behind this two-tier design:
//   1. doubao — Volcengine seed-asr flash cloud API: high zh accuracy, ~0.1x realtime,
//      ~0.8 CNY/h of audio, zero local CPU. Enabled only when the API key file exists
//      (DOUBAO_ASR_KEY_FILE, default ~/.volc_asr_key, chmod 600, never commit).
//   2. whisper — any whisper-compatible /asr endpoint (faster-whisper or onerahmet
//      openai-whisper-asr-webservice) as the local/offline fallback. Enabled when
//      ASR_WHISPER_BASE is set (e.g. http://127.0.0.1:9001); ASR_WHISPER_EXTRA appends
//      extra query params to the transcribe call.
// With neither configured, /api/asr fails with a clear error; everything else keeps working.
// Timeouts scale with audio length: duration estimated from body bytes assuming a conservative low voice bitrate (>=16kbps), which over-estimates real duration = safe side.
const ASR_BACKENDS = (() => {
  const backends = [];
  const doubaoKey = process.env.DOUBAO_ASR_KEY_FILE || path.join(os.homedir(), '.volc_asr_key');
  if (fs.existsSync(doubaoKey)) backends.push({ name: 'doubao', keyFile: doubaoKey, rt: 0.15, overhead: 3000, min: 5000, max: 30000 }); // seed-asr flash, ~0.1x realtime + network
  if (process.env.ASR_WHISPER_BASE) backends.push({ name: 'whisper', base: process.env.ASR_WHISPER_BASE.replace(/\/+$/, ''), token: process.env.ASR_WHISPER_TOKEN || '', extra: process.env.ASR_WHISPER_EXTRA || '&beam_size=1', rt: 0.6, overhead: 6000, min: 8000, max: 300000 }); // greedy beam=1: same zh accuracy as beam5, measured ~0.4x realtime on medium/int8
  if (!backends.length) console.log('[asr] no backend configured (DOUBAO_ASR_KEY_FILE / ASR_WHISPER_BASE) — voice input disabled');
  return backends;
})();

const DOUBAO_API = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash';
const DOUBAO_FMT = { 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3' }; // webm/opus unsupported by seedasr -> backend fails fast, falls to the whisper backend

function bumpAsrUsage(ms) { // fire-and-forget cumulative doubao usage (billed audio ms) for the usage panel
  if (!ms) return;
  const f = path.join(__dirname, 'asr-usage.json');
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  cur.ms = (Number(cur.ms) || 0) + ms;
  cur.count = (Number(cur.count) || 0) + 1;
  cur.at = new Date().toISOString();
  fs.writeFile(f, JSON.stringify(cur), () => {});
}

async function doubaoCall(b, buf, ct, timeout) { // seed-asr flash: base64 audio in JSON, real status in X-Api-Status-Code header (HTTP is always 200)
  const fmt = DOUBAO_FMT[String(ct || '').split(';')[0].trim().toLowerCase()];
  if (!fmt) throw new Error(`unsupported format ${ct} for doubao`);
  const key = fs.readFileSync(b.keyFile, 'utf8').trim();
  const r = await fetch(DOUBAO_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': key, 'X-Api-Resource-Id': 'volc.seedasr.auc', 'X-Api-Request-Id': crypto.randomUUID(), 'X-Api-Sequence': '-1' },
    body: JSON.stringify({ user: { uid: 'opencode-gateway' }, audio: { format: fmt, data: buf.toString('base64') }, request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true } }),
    signal: AbortSignal.timeout(timeout),
  });
  const status = r.headers.get('x-api-status-code');
  const j = await r.json();
  if (status !== '20000000') throw new Error(`doubao status ${status}: ${JSON.stringify(j).slice(0, 140)}`);
  return { text: String(j.result?.text || '').trim(), ms: Number(j.audio_info?.duration || 0) };
}

function asrTimeout(b, bytes) { // per-backend dynamic timeout: est duration * realtime factor + decode/network overhead, clamped
  const estSec = (bytes * 8) / 16000; // conservative: assumes >=16kbps voice codec, over-estimates real duration = safe side
  return Math.min(b.max, Math.max(b.min, Math.round(estSec * 1000 * b.rt + b.overhead)));
}

async function asrCall(b, mkfd, timeout, audio, ct) { // one attempt; doubao is a native cloud call, the rest are whisper-compatible /asr endpoints
  if (b.name === 'doubao') {
    const o = await doubaoCall(b, audio, ct, timeout);
    bumpAsrUsage(o.ms); // billed audio time, accumulate for the usage panel
    return o;
  }
  const headers = b.token ? { Authorization: `Bearer ${b.token}` } : {};
  const r = await fetch(b.base + '/asr?task=transcribe&language=zh&output=json&initial_prompt=' + encodeURIComponent(ASR_PROMPT) + (b.extra || ''), { method: 'POST', body: mkfd(), headers, signal: AbortSignal.timeout(timeout) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || j.detail || r.status);
  return j;
}

async function asrTranscribe(req, res) { // POST /api/asr — raw audio body -> configured backends in order -> {text}
  const ct = req.headers['content-type'] || 'audio/webm';
  const MAX_AUDIO = 30 * 1048576;
  const len = parseInt(req.headers['content-length'] || '0', 10);
  if (len > MAX_AUDIO) return sendJSON(res, 413, { error: { message: '音频超过 30MB 上限' } });
  const chunks = []; let n = 0, done = false;
  req.on('data', (c) => { n += c.length; if (n > MAX_AUDIO && !done) { done = true; req.destroy(); } else chunks.push(c); });
  req.on('error', () => { if (!done) { done = true; sendJSON(res, 400, { error: { message: 'read failed' } }); } });
  req.on('end', async () => {
    if (done) return;
    try {
      const t0 = Date.now();
      const audio = Buffer.concat(chunks); // one buffer for doubao; FormData rebuilt per attempt below (fetch consumes the body)
      const mkfd = () => { const fd = new FormData(); fd.append('audio_file', new Blob([audio], { type: ct }), 'audio'); return fd; };
      let j = null, backend = '';
      console.log(`[asr] request ${n}B ct=${ct} from ${req.socket.remoteAddress}`);
      for (const b of ASR_BACKENDS) {
        const to = asrTimeout(b, n); // conservative cutoff derived from voice length
        const t1 = Date.now();
        try { j = await asrCall(b, mkfd, to, audio, ct); backend = b.name; console.log(`[asr] OK via ${b.name} in ${Date.now() - t1}ms (cutoff ${to / 1000}s) chars=${String(j.text || '').length}`); break; }
        catch (e) { console.log(`[asr] ${b.name} failed after ${Date.now() - t1}ms (cutoff ${to / 1000}s): ${e.message}`); }
      }
      if (!j) throw new Error('所有识别后端均不可用');
      console.log(`[asr] done via ${backend}, total ${Date.now() - t0}ms`);
      sendJSON(res, 200, { data: { text: j.text || '' }, via: backend });
    } catch (e) { sendJSON(res, 502, { error: { message: '语音识别失败: ' + e.message } }); }
  });
}

function serveUpload(req, res, url) { // GET /files/<16-hex-id> — no auth: random id is the capability
  const id = url.pathname.slice('/files/'.length).replace(/[^a-f0-9]/g, '').slice(0, 16);
  if (!id) return sendJSON(res, 404, { error: { message: 'not found' } });
  ensureUploadDir();
  const hit = fs.readdirSync(UPLOAD_DIR).find((f) => f.startsWith(`u${id}_`));
  if (!hit) return sendJSON(res, 404, { error: { message: 'not found' } });
  const orig = hit.slice(18); // 'u' + 16 hex + '_' = 18 chars
  const full = path.join(UPLOAD_DIR, hit);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(orig).toLowerCase()] || 'application/octet-stream',
    'Content-Length': fs.statSync(full).size,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(orig)}`,
  });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/f/')) return serveSignedFile(req, res, url);
  if (url.pathname.startsWith('/files/')) return serveUpload(req, res, url);
  if (url.pathname.startsWith('/api/')) {
    // Auth endpoints are reachable without a session.
    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      return readBody(req).then(async ({ username, password }) => {
        const clientKey = `${req.socket.remoteAddress || 'unknown'}|${typeof username === 'string' ? username : ''}`;
        if (loginBlocked(clientKey)) return sendJSON(res, 429, { error: { message: '尝试次数过多，请稍后再试' } });
        if (typeof username === 'string' && typeof password === 'string' && await verifyPassword(username, password)) {
          loginFails.delete(clientKey);
          const token = issueToken(username);
          res.setHeader('Set-Cookie', sessionCookie(token, req));
          sendJSON(res, 200, { data: { token, username } });
        } else {
          noteLoginFail(clientKey);
          logReject(req, url, 'bad credentials', ` user=${username || '-'}`);
          sendJSON(res, 401, { error: { message: '用户名或密码错误' } });
        }
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', clearSessionCookie(req));
      return sendJSON(res, 200, { data: { ok: true } });
    }
    const [auth, authErr] = checkAuth(req);
    if (url.pathname === '/api/auth/password' && req.method === 'POST') {
      // Identity via session token OR username+oldPassword (the change itself proves ownership).
      return readBody(req).then(async ({ username, oldPassword, newPassword }) => {
        const pwKey = `pw|${req.socket.remoteAddress || 'unknown'}|${typeof username === 'string' ? username : ''}`;
        if (!auth && loginBlocked(pwKey)) return sendJSON(res, 429, { error: { message: '尝试次数过多，请稍后再试' } });
        const user = auth ? auth.u
          : (typeof username === 'string' && typeof oldPassword === 'string' && await verifyPassword(username, oldPassword) ? username : null);
        if (!user) {
          if (!auth) noteLoginFail(pwKey);
          logReject(req, url, auth ? 'ok-auth-but-wrong-old-password' : authErr, ` user=${username || '-'}`);
          return sendJSON(res, 401, { error: { message: `unauthorized (${auth ? '当前密码不正确' : authErr})` } });
        }
        if (!auth) loginFails.delete(pwKey);
        await changePassword(res, user, oldPassword, newPassword);
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/push/receipt') { // unauthenticated telemetry: SW push-event-fired beacon from the device (proves delivery reached the SW; body ignored, timestamp is the signal)
      console.log(`[push-receipt] push event reached device SW at ${new Date().toISOString()}`);
      res.writeHead(204); res.end();
      return;
    }
    if (!auth) {
      logReject(req, url, authErr);
      return sendJSON(res, 401, { error: { message: `unauthorized (${authErr})` } });
    }
    const reqToken = sessionTokenFromReq(req);
    if (auth.exp - Date.now() < RENEW_AFTER) { // sliding renewal: rotate the card + HttpOnly cookie for SSE
      const nt = issueToken(auth.u);
      res.setHeader('X-Renewed-Token', nt);
      res.setHeader('Set-Cookie', sessionCookie(nt, req));
    } else if (reqToken && !parseCookies(req)[SESSION_COOKIE]) {
      res.setHeader('Set-Cookie', sessionCookie(reqToken, req)); // migrate header-only sessions to the cookie used by EventSource
    }
    if (url.pathname === '/api/lastview' && req.method === 'POST') {
      // durable per-user last-browse record: the phone's localStorage can roll back when iOS kills the PWA before flush
      return readBody(req).then(({ node, session }) => {
        if (typeof node === 'string' && typeof session === 'string' && NODES.has(node)) {
          lastview[auth.u] = { node, session, ts: Date.now() };
          saveLastview();
        }
        return sendJSON(res, 200, { data: { ok: true } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/lastview' && req.method === 'GET') {
      return sendJSON(res, 200, { data: lastview[auth.u] || null });
    }
    if (url.pathname === '/api/push/vapid') {
      return sendJSON(res, 200, { data: { key: VAPID?.publicKey || null } });
    }
    if (url.pathname === '/api/push/subscribe' && req.method === 'POST') { // store per-user; exact-endpoint dedupe makes re-subscribing idempotent
      return readBody(req).then(({ subscription }) => {
        if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return sendJSON(res, 400, { error: { message: 'bad subscription' } });
        const list = (pushSubs[auth.u] = (pushSubs[auth.u] || []).filter((s) => s.endpoint !== subscription.endpoint));
        list.push(subscription);
        savePushSubs();
        return sendJSON(res, 200, { data: { ok: true, count: list.length } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/push/unsubscribe' && req.method === 'POST') {
      return readBody(req).then(({ endpoint }) => {
        if (typeof endpoint === 'string') {
          pushSubs[auth.u] = (pushSubs[auth.u] || []).filter((s) => s.endpoint !== endpoint);
          savePushSubs();
        }
        return sendJSON(res, 200, { data: { ok: true } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/push/prefs' && req.method === 'GET') { // per-user per-session notification allowlist: { "node:sid": 1 }
      return sendJSON(res, 200, { data: { enabled: pushNotify[auth.u] || {} } });
    }
    if (url.pathname === '/api/push/prefs' && req.method === 'POST') {
      return readBody(req).then(({ node: nid, session: sid, enabled, muted }) => {
        if (typeof nid !== 'string' || typeof sid !== 'string' || !NODES.has(nid)) return sendJSON(res, 400, { error: { message: 'bad request' } });
        if (typeof enabled !== 'boolean') enabled = typeof muted === 'boolean' ? !muted : null; // v178 clients sent the old mute flag; invert it once
        if (typeof enabled !== 'boolean') return sendJSON(res, 400, { error: { message: 'bad request' } });
        const map = (pushNotify[auth.u] = pushNotify[auth.u] || {});
        const k = `${nid}:${sid}`;
        if (enabled) map[k] = 1; else delete map[k];
        savePushNotify();
        return sendJSON(res, 200, { data: { enabled: map } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/health') return health(res);
    if (url.pathname === '/api/usage') return usage(res);
    if (url.pathname === '/api/upload' && req.method === 'POST') return uploadFile(req, res, url);
    if (url.pathname === '/api/file-url' && req.method === 'POST') {
      return readBody(req).then(({ node: nid, path: p }) => {
        if (!NODES.has(nid) || !isAllowedFilePath(p)) return sendJSON(res, 403, { error: { message: '该路径不允许读取' } });
        const s = signFileToken(nid, p);
        return sendJSON(res, 200, { data: { url: `/f/${s.token}`, exp: s.exp } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/asr' && req.method === 'POST') return asrTranscribe(req, res);
    if (url.pathname === '/api/nodes') {
      return sendJSON(res, 200, { ver: WEB_VER, data: CONFIG.nodes.map(({ id, name }) => ({ id, name, online: nodeHealth.get(id)?.ok === true })) });
    }
    if (url.pathname === '/api/pull' && req.method === 'POST') { // switch gate, job-mode: per-repo phases stream to the phone via /api/relay/jobs
      return readBody(req).then(({ node, repos }) => {
        const list = sanitizeRepos(repos);
        if (!NODES.has(node) || !list) return sendJSON(res, 400, { error: { message: 'bad pull request' } });
        const job = { id: crypto.randomBytes(6).toString('hex'), type: 'pull', node, repos: list, phase: 'queued', status: 'running', ts: Date.now() };
        relayJobs.set(job.id, job);
        runPullJob(job); // fire-and-forget: the chain lives here, not in the phone
        return sendJSON(res, 200, { data: { id: job.id } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/pull/resolve' && req.method === 'POST') { // job-based: an agent merges the conflicts, quota decides the model
      return readBody(req).then(({ node, repos }) => {
        const list = sanitizeRepos(repos);
        if (!NODES.has(node) || !list) return sendJSON(res, 400, { error: { message: 'bad pull request' } });
        const job = { id: crypto.randomBytes(6).toString('hex'), type: 'pull-resolve', node, repos: list, phase: 'queued', status: 'running', ts: Date.now() };
        relayJobs.set(job.id, job);
        runPullResolve(job);
        return sendJSON(res, 200, { data: { id: job.id } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/pull/rollback' && req.method === 'POST') { // decline path: restore every repo to its exact pre-pull state
      return readBody(req).then(({ node }) => {
        if (!NODES.has(node)) return sendJSON(res, 400, { error: { message: 'bad pull request' } });
        return rollbackRepos(node).then((out) => sendJSON(res, 200, { data: { results: out } }))
          .catch((e) => sendJSON(res, 502, { error: { message: String(e.message || e) } }));
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/relay' && req.method === 'POST') {
      return readBody(req).then(({ mode, target, src, srcNode }) => {
        if (!NODES.has(target) || !NODES.has(srcNode) || !src || target === srcNode) return sendJSON(res, 400, { error: { message: 'bad relay request' } });
        if ([...relayJobs.values()].some((j) => j.status === 'running' && j.src === src)) return sendJSON(res, 409, { error: { message: '该会话已有接力在进行' } });
        const job = { id: crypto.randomBytes(6).toString('hex'), mode: mode === 'continue' ? 'continue' : 'full', target, src, srcNode, phase: 'queued', status: 'running', ts: Date.now() };
        relayJobs.set(job.id, job);
        runRelay(job); // fire-and-forget: the chain lives here, not in the phone
        sendJSON(res, 200, { data: { id: job.id, mode: job.mode } });
      }).catch(() => sendJSON(res, 400, { error: { message: 'bad request' } }));
    }
    if (url.pathname === '/api/relay/jobs' && req.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) { const j = relayJobs.get(id); return sendJSON(res, 200, j ? { data: j } : { error: { message: 'no such job' } }); }
      for (const [k, j] of relayJobs) if (j.status !== 'running' && Date.now() - j.ts > 3600000) relayJobs.delete(k);
      return sendJSON(res, 200, { data: [...relayJobs.values()] });
    }
    if (url.pathname.startsWith('/api/gwsnap/')) {
      const a = gwsnap.get(url.pathname.slice('/api/gwsnap/'.length));
      return sendJSON(res, 200, a ? { texts: a.texts, reasons: a.reasons, ts: a.ts } : { texts: {}, reasons: {} });
    }
    const m = url.pathname.match(/^\/api\/([^/]+)(\/.*)?$/);
    if (m && NODES.has(m[1])) {
      if (req.method === 'DELETE') return trashGuard(m[1], req, url).then((ok) => { if (!ok) return sendJSON(res, 503, { error: { message: '删除前备份失败（回收站保护），未执行删除' } }); proxy(m[1], req, res, url); });
      return proxy(m[1], req, res, url);
    }
    return sendJSON(res, 404, { error: { message: 'no route' } });
  }
  serveStatic(req, res, url);
});

server.listen(PORT, '0.0.0.0', () => { probeAll(); setInterval(probeAll, 30000); console.log(`gateway listening on :${PORT}`); });
