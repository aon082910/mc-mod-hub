const Database = require('better-sqlite3');
const path = require('path');
const { isLegacySha256, matchesOldHash, toSpecScrypt } = require('./services/password');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const db = new Database(path.join(DATA_DIR, 'modhub.sqlite'));

db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS search_cache (
    cache_key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  -- AoN Sign-In Spec accounts. password_hash '' means "no password yet": claim it with the setup code
  -- from the log (S-SETUP-1).
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'admin',
    created_at INTEGER NOT NULL
  );
  -- Browser sessions: only the SHA-256 of the token is stored (S-SESS-3).
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);
db.pragma('foreign_keys = ON');

const DEFAULTS = {
  curseforge_api_key: '',
  youtube_api_key: '',
  enable_modrinth: '1',
  enable_curseforge: '1',
  enable_youtube: '1',
  enable_reddit: '1',
  enable_planetminecraft: '1',
  enable_9minecraft: '1',
  enable_betterbedrock: '1',
  enable_hangar: '1',
  enable_spigot: '1',
  enable_tlmods: '1',
  enable_minecraftskins: '1',
  enable_polymart: '1',
  enable_github: '1',
  enable_mcreator: '1',
  enable_mcpedude: '1',
  github_token: '',
  results_per_source: '20',
  cache_ttl_seconds: '900',
  enable_mods_folder: '0'
};

function init() {
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULTS)) {
    insert.run(k, v);
  }
  createFirstAccount();
}

// The default account name (S-ACCT-1). Changing AUTH_USERNAME later does not rename an existing account.
const AUTH_USERNAME = (process.env.AUTH_USERNAME || '').trim() || 'aon0829';

// Makes the one admin account the first time this version starts.
//
// New install: the account has no password; the setup code in the log claims it (S-SETUP-*).
//
// Upgrade from 1.11 or older (one shared admin password in settings.admin_password_hash):
// - a scrypt hash is carried over to the account (converted to the spec's $scrypt$ string), so the
//   same password keeps working and is re-hashed to argon2id at the next sign-in (S-PASS-2, S-PASS-3);
// - an unsalted SHA-256 hash (before 1.10) is carried over as is and re-hashed the same way;
// - the hash is NOT carried over when it holds the old default "admin", or the value of the
//   ADMIN_PASSWORD variable (that one sits in plain text in the container settings). The account then
//   has no password and is claimed with the setup code, like a new install.
// The old admin_password_hash and session_secret settings are removed. ADMIN_PASSWORD, SESSION_SECRET
// and TRUST_PROXY are not read any more (server/index.js logs a warning when they are set).
function createFirstAccount() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;
  const old = getSetting('admin_password_hash') || '';
  let hash = '';
  let note = 'new install: the account has no password yet';
  if (old) {
    const exposed = matchesOldHash('admin', old)
      || (process.env.ADMIN_PASSWORD ? matchesOldHash(process.env.ADMIN_PASSWORD, old) : false);
    if (exposed) {
      note = 'the old admin password was the default "admin" or the ADMIN_PASSWORD variable, so it was not kept';
    } else if (isLegacySha256(old)) {
      hash = old;
      note = 'the old admin password was kept; it is re-hashed at the next sign-in';
    } else if (toSpecScrypt(old)) {
      hash = toSpecScrypt(old);
      note = 'the old admin password was kept; it is re-hashed at the next sign-in';
    } else {
      note = 'the old admin password hash was not readable, so it was not kept';
    }
  }
  db.transaction(() => {
    db.prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
      .run(AUTH_USERNAME, hash, 'admin', Math.floor(Date.now() / 1000));
    db.prepare("DELETE FROM settings WHERE key IN ('admin_password_hash', 'session_secret')").run();
  })();
  console.log(`mc-mod-hub: created admin account "${AUTH_USERNAME}" (${note}).`);
}

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : undefined;
}

function getAllSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

init();

module.exports = { db, getSetting, getAllSettings, setSetting };
