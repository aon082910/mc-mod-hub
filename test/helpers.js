// Shared test helpers: start the real server on a temp data folder, read its log (the setup code is
// only ever printed there, AoN Sign-In S-SETUP-8), and make requests with a cookie jar.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const CODE_RE = /setup code ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/g;
const USER = 'aon0829';

// A random password for a throwaway test server (no password is written into the tests).
function newPassword() {
  return 'pw-' + crypto.randomBytes(12).toString('base64url');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Starts the server. portBase keeps the test files apart (node --test runs them in parallel).
// seed(db) creates the database the way an old version left it, before the server starts.
async function boot({ portBase, env = {}, seed, dataDir } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-data-'));
  const modsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-mods-'));
  if (seed) {
    const db = new Database(path.join(dir, 'modhub.sqlite'));
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
    seed(db);
    db.close();
  }
  const port = portBase + Math.floor(Math.random() * 800);
  const fullEnv = { ...process.env, PORT: String(port), DATA_DIR: dir, MODS_DIR: modsDir, ...env };
  for (const k of ['ADMIN_PASSWORD', 'SESSION_SECRET', 'TRUST_PROXY', 'TRUSTED_PROXIES', 'CORS_ORIGINS', 'AUTH_USERNAME', 'COOKIE_SECURE']) {
    if (!(k in env)) delete fullEnv[k];
  }
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: root, env: fullEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const s = { port, base: `http://127.0.0.1:${port}`, dataDir: dir, modsDir, proc, log: '', codes: [], cookie: '' };
  // Always drain both pipes, or the child stalls once a pipe buffer fills.
  proc.stdout.on('data', (d) => {
    s.log += d.toString();
    s.codes = [...s.log.matchAll(CODE_RE)].map((m) => m[1]);
  });
  proc.stderr.on('data', (d) => { s.log += d.toString(); });
  s.stop = () => proc.kill();

  // Waits until the log holds more than `after` setup codes and returns the newest.
  s.waitForCode = async (after = 0) => {
    for (let i = 0; i < 100; i++) {
      if (s.codes.length > after) return s.codes[s.codes.length - 1];
      await sleep(50);
    }
    throw new Error('no setup code in the log:\n' + s.log);
  };

  // Request helper with a cookie jar. JSON bodies send Content-Type: application/json; requests
  // without a body send X-AoN-Request: 1 (S-CSRF-2) unless raw is set, so a test can send exactly
  // the headers it wants. jar: false sends no cookie and keeps none.
  s.api = async (method, url, body, { headers = {}, raw = false, jar = true } = {}) => {
    const h = {};
    if (body !== undefined && !raw) h['content-type'] = 'application/json';
    if (body === undefined && !raw && method !== 'GET') h['x-aon-request'] = '1';
    if (jar && s.cookie) h.cookie = s.cookie;
    Object.assign(h, headers);
    const r = await fetch(s.base + url, {
      method,
      headers: h,
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const setCookie = r.headers.getSetCookie();
    if (jar && setCookie.length) {
      const c = setCookie[0].split(';')[0];
      s.cookie = c.endsWith('=') ? '' : c;
    }
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers, setCookie };
  };

  // Claims the unclaimed account with the newest setup code and signs in. Returns the password.
  s.claim = async (username = USER) => {
    const code = await s.waitForCode();
    const password = newPassword();
    const r = await s.api('POST', '/api/admin/setup', { username, code, password, repeat: password });
    if (r.status !== 200) throw new Error(`claim failed: ${r.status} ${r.text}`);
    return password;
  };

  s.db = () => new Database(path.join(dir, 'modhub.sqlite'), { readonly: true });

  for (let i = 0; i < 100; i++) {
    try { await fetch(s.base + '/healthz'); return s; } catch { await sleep(100); }
    if (proc.exitCode !== null) break;
  }
  proc.kill();
  throw new Error('server did not start:\n' + s.log);
}

module.exports = { boot, newPassword, sleep, root, USER };
