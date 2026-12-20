// MC Mod Hub's use of the AoN Sign-In Spec 2.0.1 (vendored module in lib/aon-signin, rules in its SPEC.md).
// Everything about who is signed in lives here: trusted proxies, the first-login setup code, the
// sign-in rate limit, sessions and the cross-site write check. Rule IDs (S-...) point at the spec.

const signin = require('./lib/aon-signin/index.js');
const { db } = require('./db');

const { Proxies, SetupCode, Limiter, fromNode, newToken, hashToken, sessionCookie, SESSION_MAX_AGE } = signin;

// S-NET-1: TRUSTED_PROXIES, empty by default. Forwarding headers from any other peer are ignored, so
// cloudflared on the Unraid host (connecting from 127.0.0.1 or 172.17.x) never makes a request local.
const parsed = Proxies.parse(process.env.TRUSTED_PROXIES);
const proxies = parsed.proxies;
const badProxies = parsed.bad;

// Extra full origins allowed to write with the session cookie (S-CSRF-1, S-CSRF-4).
const corsOrigins = String(process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

// S-SETUP-2..9: one code at a time, printed only to the log. No method returns it (S-SETUP-8).
const setup = new SetupCode((code) => {
  console.log(`mc-mod-hub: first login setup code ${code} (open /admin.html from your local network and choose "Set a password with a setup code"; it works once)`);
}, { start: false });

// S-RATE-1: sign-in and setup failures, per client address and username (10 in 15 minutes).
const limiter = new Limiter();

// Accounts with no password yet. Read from the database every time, never cached (S-SETUP-7), so a
// reset-password run from another process is noticed.
function unclaimedCount() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE password_hash = ''").get().n;
}

// Makes and logs a new setup code when an account waits for one and no code is waiting. Called at
// start, by /healthz (the Docker health check, every 30 seconds) and on every /api/admin request.
function ensureSetupCode() {
  if (unclaimedCount() > 0) setup.ensure();
}

// Request facts from the socket, never from req.ip (Express "trust proxy" is off).
function clientOf(req) {
  return proxies.clientOf(fromNode(req));
}

// Secure cookie when the request came over HTTPS (S-SESS-2). COOKIE_SECURE=1 still forces it, as in
// 1.11, for HTTPS set-ups whose proxy is not in TRUSTED_PROXIES.
function secureCookie(req) {
  return proxies.isHttps(fromNode(req)) || process.env.COOKIE_SECURE === '1';
}

// ---- Sessions (S-SESS-*) --------------------------------------------------------------------------

// A new name: the signed cookie of 1.11 ("mcmodhub_session") is simply ignored.
const COOKIE = 'mcmodhub_sid';

function readCookie(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i >= 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}

const now = () => Math.floor(Date.now() / 1000);

// A new random token at every sign-in (S-SESS-5); only its SHA-256 is stored (S-SESS-3).
function startSession(req, res, user) {
  const token = newToken();
  const t = now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(t);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), user.id, t, t + SESSION_MAX_AGE);
  res.setHeader('Set-Cookie', sessionCookie(COOKIE, token, secureCookie(req), SESSION_MAX_AGE));
  req.session = { userId: user.id, username: user.username, role: user.role, tokenHash: hashToken(token) };
}

function endSession(req, res) {
  if (req.session && req.session.tokenHash) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.session.tokenHash);
  res.setHeader('Set-Cookie', sessionCookie(COOKIE, '', secureCookie(req), 0));
  req.session = { userId: null };
}

// S-SESS-4: a password change ends every other session of that user.
// S-ACCT-5: ADMIN_PASSWORD (1.11 and older) was a plain-text password in the container settings. At every start
// while it is set: if it still opens the admin account, that password is cleared (the setup code in the log claims
// the account again) and sessions end; otherwise the account keeps its password. Either way the log says to remove
// the variable. A new password is never made from it.
async function checkOldPasswordVariable() {
  const value = process.env.ADMIN_PASSWORD;
  if (!value) return;
  const { verifyStored } = require('./services/password');
  const users = db.prepare("SELECT id, username, password_hash FROM users WHERE role = 'admin' AND password_hash != ''").all();
  for (const u of users) {
    if (!(await verifyStored(signin, value, u.password_hash)).ok) continue;
    const r = db.prepare('UPDATE users SET password_hash = \'\' WHERE id = ? AND password_hash = ?').run(u.id, u.password_hash);
    if (r.changes === 1) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      console.log(`mc-mod-hub: the password of "${u.username}" was the ADMIN_PASSWORD value, so it is cleared. Claim the account with the setup code in this log and remove ADMIN_PASSWORD from the container settings.`);
    }
  }
}

/** True when the password equals ADMIN_PASSWORD (S-ACCT-5: the next start would clear it again). */
function isOldPasswordVariable(pw) {
  return Boolean(process.env.ADMIN_PASSWORD) && pw === process.env.ADMIN_PASSWORD;
}

function endOtherSessions(userId, keepHash) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepHash || '');
}

// Sets req.session = { userId, username, role, tokenHash } from the cookie ({ userId: null } when
// signed out). A session of an account with no password (after reset-password) is not accepted.
function sessionMiddleware(req, res, next) {
  req.session = { userId: null };
  const token = readCookie(req);
  if (token) {
    const h = hashToken(token);
    const row = db.prepare(`
      SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.password_hash != ''
    `).get(h, now());
    if (row) req.session = { userId: row.id, username: row.username, role: row.role, tokenHash: h };
  }
  next();
}

// S-CSRF-4, 1, 6, 2: every write to /api. Same-origin browser requests pass on Origin or
// Sec-Fetch-Site; scripts that send neither must send JSON or X-AoN-Request: 1.
function writeGuard(req, res, next) {
  if (proxies.checkWrite(fromNode(req), corsOrigins)) return next();
  res.status(403).json({ error: 'Cross-origin request refused' });
}

// S-LOG-1: sign-in results with time, username, client address and reason. Never passwords or codes.
function logSignin(event, username, client, reason) {
  const extra = reason ? ` reason=${reason}` : '';
  console.log(`mc-mod-hub: ${new Date().toISOString()} ${event} user=${JSON.stringify(String(username).slice(0, 64))} client=${client}${extra}`);
}

module.exports = {
  checkOldPasswordVariable,
  isOldPasswordVariable,
  signin,
  proxies,
  badProxies,
  corsOrigins,
  setup,
  limiter,
  unclaimedCount,
  ensureSetupCode,
  clientOf,
  startSession,
  endSession,
  endOtherSessions,
  sessionMiddleware,
  writeGuard,
  logSignin,
};
