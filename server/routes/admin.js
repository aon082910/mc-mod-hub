const express = require('express');
const router = express.Router();
const { db, getAllSettings, setSetting } = require('../db');
const { verifyStored } = require('../services/password');
const {
  signin, setup, limiter, unclaimedCount, ensureSetupCode, clientOf, isOldPasswordVariable,
  startSession, endSession, endOtherSessions, logSignin,
} = require('../signin');

const { checkPolicy, hashPassword, verifyDummy, limitKey, SetupBusyError } = signin;

// Express 4 does not catch a rejected promise: pass it to the error handler instead of crashing.
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Admin routes (settings, mods folder install and update) need a signed-in admin.
function requireAuth(req, res, next) {
  if (req.session && req.session.userId && req.session.role === 'admin') return next();
  return res.status(401).json({ error: 'Not authenticated' });
}

// While the account waits for its setup code, every admin request re-reads that state from the
// database and makes a code if none is waiting (S-SETUP-7).
router.use((req, res, next) => {
  ensureSetupCode();
  next();
});

// The message for a refused new password (S-PASS-4), or null when it is allowed.
function policyError(pw) {
  if (typeof pw !== 'string' || pw === '') return 'Password required';
  const err = checkPolicy(pw);
  if (err) return `Password: ${err.message}`;
  if (isOldPasswordVariable(pw)) return 'Password: choose a password other than the ADMIN_PASSWORD value (remove that variable from the container settings)';
  return null;
}

// What the admin page needs to know. Never includes the setup code (S-SETUP-3).
// isAdmin is also read by the search page (public/app.js) to show the install buttons.
router.get('/session', (req, res) => {
  const isAdmin = !!(req.session && req.session.userId && req.session.role === 'admin');
  res.json({
    isAdmin,
    username: isAdmin ? req.session.username : undefined,
    setupPending: unclaimedCount() > 0,
    setupLocal: clientOf(req).local,
  });
});

router.post('/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }
  const { client } = clientOf(req);
  const key = limitKey(client, username);
  if (limiter.blocked(key)) {
    logSignin('sign-in refused', username, client, 'rate-limited');
    res.set('Retry-After', '900');
    return res.status(429).json({ error: 'Too many failed logins. Try again in 15 minutes.' });
  }
  const user = db.prepare('SELECT id, username, role, password_hash FROM users WHERE username = ?').get(username);
  let result = { ok: false, needsRehash: false };
  // S-PASS-5: an unknown user, or one with no password yet, costs the same time as a real check.
  if (user && user.password_hash) result = await verifyStored(signin, password, user.password_hash);
  else await verifyDummy(password);
  if (!result.ok) {
    limiter.fail(key);
    logSignin('sign-in failed', username, client, user ? (user.password_hash ? 'wrong password' : 'no password yet') : 'unknown user');
    return res.status(401).json({ error: 'Wrong username or password' }); // S-RATE-3: same answer for every case
  }
  // S-PASS-3: move scrypt and SHA-256 hashes from 1.11 and older to argon2id.
  if (result.needsRehash) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?')
      .run(await hashPassword(password), user.id, user.password_hash);
  }
  limiter.success(key);
  startSession(req, res, user);
  logSignin('sign-in ok', user.username, client);
  res.json({ ok: true, username: user.username });
}));

// First login (S-SETUP-*): the account with no password is claimed with the setup code from the log,
// only from the local network (S-SETUP-6). The code is used up only when the new password is saved
// (S-SETUP-9): a too-short password or a repeat that does not match keeps the code valid.
router.post('/setup', wrap(async (req, res) => {
  const { username, code, password, repeat } = req.body || {};
  if (unclaimedCount() === 0) return res.status(404).json({ error: 'No account is waiting for a setup code.' });
  const { client, local } = clientOf(req);
  if (!local) {
    logSignin('setup refused', typeof username === 'string' ? username : '', client, 'not local');
    return res.status(403).json({ error: 'Setup is only possible from the local network.' });
  }
  if (typeof username !== 'string' || typeof code !== 'string' || !username || !code) {
    return res.status(400).json({ error: 'Username and setup code required' });
  }
  const key = limitKey(client, username);
  if (limiter.blocked(key)) {
    logSignin('setup refused', username, client, 'rate-limited');
    res.set('Retry-After', '900');
    return res.status(429).json({ error: 'Too many failed tries. Try again in 15 minutes.' });
  }
  const user = db.prepare("SELECT id, username, role FROM users WHERE username = ? AND password_hash = ''").get(username);
  if (!user) {
    limiter.fail(key);
    logSignin('setup failed', username, client, 'no such account waiting');
    return res.status(401).json({ error: 'Wrong username or setup code.' });
  }
  let claimed;
  try {
    claimed = await setup.use(code, async () => {
      const bad = policyError(password);
      if (bad) throw Object.assign(new Error(bad), { status: 400 });
      if (password !== repeat) throw Object.assign(new Error('The two passwords do not match'), { status: 400 });
      const hash = await hashPassword(password);
      const r = db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ''").run(hash, user.id);
      if (r.changes !== 1) throw Object.assign(new Error('This account was claimed already'), { status: 409 });
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    });
  } catch (err) {
    // Not a wrong try: the code stays valid and the limiter does not count it.
    if (err instanceof SetupBusyError) return res.status(409).json({ error: 'Another setup is running. Try again in a moment.' });
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  if (!claimed) {
    limiter.fail(key);
    logSignin('setup failed', username, client, 'wrong code');
    return res.status(401).json({ error: 'Wrong username or setup code.' });
  }
  limiter.success(key);
  startSession(req, res, user);
  logSignin('setup ok', user.username, client);
  res.json({ ok: true, username: user.username });
}));

router.post('/logout', (req, res) => {
  endSession(req, res);
  res.json({ ok: true });
});

router.get('/settings', requireAuth, (req, res) => {
  const settings = getAllSettings();
  // Never send the password hash back to the client.
  const safe = { ...settings };
  delete safe.admin_password_hash;
  delete safe.session_secret;
  // Mask secret keys but tell the frontend whether one is set.
  safe.curseforge_api_key_set = !!settings.curseforge_api_key;
  safe.youtube_api_key_set = !!settings.youtube_api_key;
  safe.github_token_set = !!settings.github_token;
  safe.curseforge_api_key = settings.curseforge_api_key ? '••••••••' : '';
  safe.youtube_api_key = settings.youtube_api_key ? '••••••••' : '';
  safe.github_token = settings.github_token ? '••••••••' : '';
  res.json(safe);
});

const MASKED_KEYS = ['curseforge_api_key', 'youtube_api_key', 'github_token'];

const EDITABLE_KEYS = [
  'curseforge_api_key', 'youtube_api_key', 'github_token',
  'enable_modrinth', 'enable_curseforge', 'enable_youtube', 'enable_reddit',
  'enable_planetminecraft', 'enable_9minecraft', 'enable_betterbedrock',
  'enable_hangar', 'enable_spigot', 'enable_tlmods', 'enable_minecraftskins',
  'enable_polymart', 'enable_github', 'enable_mcreator', 'enable_mcpedude',
  'results_per_source', 'cache_ttl_seconds', 'enable_mods_folder'
];

router.post('/settings', requireAuth, (req, res) => {
  const body = req.body || {};
  for (const key of EDITABLE_KEYS) {
    if (body[key] === undefined) continue;
    // Skip masked placeholder values so saving the form without touching
    // the key field doesn't wipe out an already-configured API key.
    if (MASKED_KEYS.includes(key) && body[key] === '••••••••') continue;
    setSetting(key, body[key]);
  }
  res.json({ ok: true });
});

// Needs the current password. Ends every other session of the account (S-SESS-4).
router.post('/change-password', requireAuth, wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const bad = policyError(newPassword);
  if (bad) return res.status(400).json({ error: `New ${bad.charAt(0).toLowerCase()}${bad.slice(1)}` });
  const user = db.prepare('SELECT id, username, password_hash FROM users WHERE id = ?').get(req.session.userId);
  if (!user || !(await verifyStored(signin, String(currentPassword || ''), user.password_hash)).ok) {
    return res.status(401).json({ error: 'Current password is wrong' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(newPassword), user.id);
  endOtherSessions(user.id, req.session.tokenHash);
  logSignin('password changed', user.username, clientOf(req).client);
  res.json({ ok: true });
}));

module.exports = { router, requireAuth };
