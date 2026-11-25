const express = require('express');
const router = express.Router();
const { getAllSettings, setSetting, getSetting } = require('../db');
const { hashPassword, verifyPassword, isLegacyHash } = require('../services/password');

const MIN_PASSWORD = 8;

// Login throttle: 5 wrong passwords from one address locks it for 15 minutes.
const fails = new Map();
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
function lockedFor(ip) {
  const f = fails.get(ip);
  if (!f) return 0;
  if (Date.now() - f.last > LOCK_MS) { fails.delete(ip); return 0; }
  return f.count >= MAX_FAILS ? LOCK_MS - (Date.now() - f.last) : 0;
}
function noteFail(ip) {
  const f = fails.get(ip) || { count: 0, last: 0 };
  f.count += 1; f.last = Date.now();
  fails.set(ip, f);
  if (fails.size > 1000) for (const [k, v] of fails) if (Date.now() - v.last > LOCK_MS) fails.delete(k);
}

const PUBLIC_SETTINGS_ONLY_ON_LOGIN = ['admin_password_hash'];

function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}

router.post('/login', (req, res) => {
  const { password } = req.body || {};
  if (!password) return res.status(400).json({ error: 'Password required' });
  if (typeof password !== 'string' || password.length > 200) return res.status(400).json({ error: 'Password required' });
  const wait = lockedFor(req.ip);
  if (wait) {
    res.set('Retry-After', String(Math.ceil(wait / 1000)));
    return res.status(429).json({ error: 'Too many failed logins. Try again in a few minutes.' });
  }
  const stored = getSetting('admin_password_hash');
  if (verifyPassword(password, stored)) {
    fails.delete(req.ip);
    if (isLegacyHash(stored)) setSetting('admin_password_hash', hashPassword(password)); // upgrade old SHA-256
    req.session = { isAdmin: true }; // fresh session object on login
    return res.json({ ok: true });
  }
  noteFail(req.ip);
  return res.status(401).json({ error: 'Incorrect password' });
});

router.post('/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

router.get('/session', (req, res) => {
  const isAdmin = !!(req.session && req.session.isAdmin);
  // Tell a logged-in admin when the password is still the old built-in default.
  const defaultPassword = isAdmin && verifyPassword('admin', getSetting('admin_password_hash'));
  res.json({ isAdmin, defaultPassword });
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

router.post('/change-password', requireAuth, (req, res) => {
  const { newPassword } = req.body || {};
  if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD || newPassword.length > 200) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });
  }
  if (newPassword === 'admin') return res.status(400).json({ error: 'Choose a different password' });
  setSetting('admin_password_hash', hashPassword(newPassword));
  res.json({ ok: true });
});

module.exports = { router, requireAuth };
