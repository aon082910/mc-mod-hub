// Run with Node 20+: npm test. Starts the real server on a temp data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { hashPassword, verifyPassword, isLegacyHash } = require('../server/services/password');
const { hostAllowed, isPrivateIp, safeJarName } = require('../server/services/safeDownload');

const root = path.resolve(__dirname, '..');

test('password hashes are salted scrypt, and old SHA-256 hashes still verify', () => {
  const a = hashPassword('correct horse');
  const b = hashPassword('correct horse');
  assert.match(a, /^scrypt\$/);
  assert.notEqual(a, b);
  assert.ok(verifyPassword('correct horse', a));
  assert.ok(!verifyPassword('wrong', a));
  const legacy = crypto.createHash('sha256').update('admin').digest('hex');
  assert.ok(isLegacyHash(legacy) && verifyPassword('admin', legacy) && !verifyPassword('x', legacy));
});

test('download guard: host allowlist, private addresses, file names', () => {
  assert.ok(hostAllowed('cdn.modrinth.com') && hostAllowed('edge.forgecdn.net') && hostAllowed('github.com'));
  assert.ok(!hostAllowed('evil.example') && !hostAllowed('modrinth.com.evil.example') && !hostAllowed('notgithub.com'));
  for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.144', '169.254.169.254', '172.16.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
    assert.ok(isPrivateIp(ip), ip);
  }
  assert.ok(!isPrivateIp('8.8.8.8'));
  assert.equal(safeJarName('Sodium-1.2.jar'), 'Sodium-1.2.jar');
  assert.equal(safeJarName('a/b.jar'), 'b.jar'); // path part is dropped, never used
  for (const bad of ['evil.exe', '.jar', 'x.jar.sh', '']) {
    assert.throws(() => safeJarName(bad), /Invalid filename/, bad);
  }
});

test('front end URL helpers refuse javascript: and escape quotes', () => {
  const src = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8').replace(/\r\n/g, '\n'); // a Windows checkout has CRLF
  const grab = (n) => {
    const a = src.indexOf(`function ${n}(`);
    return src.slice(a, src.indexOf('\n}\n', a) + 3);
  };
  const code = `${grab('escapeHtml')}${grab('safeUrl')}${grab('safeImg')}; return { safeUrl, safeImg };`;
  const { safeUrl, safeImg } = new Function(code)();
  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.equal(safeUrl('data:text/html,x'), '#');
  assert.equal(safeUrl('https://a.example/x?a=1&b="2"'), 'https://a.example/x?a=1&amp;b=&quot;2&quot;');
  assert.equal(safeImg('javascript:x'), '');
  assert.ok(!src.includes('updateInstalledMod(${JSON'), 'no JSON in onclick attributes');
});

function boot({ adminPassword, seed } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-data-'));
  const modsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-mods-'));
  const port = 19000 + Math.floor(Math.random() * 900);
  if (seed) { // create the database the way an old version left it
    const db = new Database(path.join(dataDir, 'modhub.sqlite'));
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
    seed(db);
    db.close();
  }
  const env = { ...process.env, PORT: String(port), DATA_DIR: dataDir, MODS_DIR: modsDir };
  delete env.ADMIN_PASSWORD;
  if (adminPassword) env.ADMIN_PASSWORD = adminPassword;
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: root, env });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';
  const api = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined
    });
    const sc = r.headers.getSetCookie();
    if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  const ready = (async () => {
    for (let i = 0; i < 80; i++) {
      try { await fetch(base + '/healthz'); return; } catch { await new Promise((r) => setTimeout(r, 150)); }
    }
    throw new Error('server did not start');
  })();
  return { api, ready, out: () => out, stop: () => proc.kill(), dataDir, modsDir };
}

test('first start without ADMIN_PASSWORD generates a random password, prints it once, and "admin" fails', async () => {
  const s = boot();
  try {
    await s.ready;
    const m = /Admin password is: (\S+)/.exec(s.out());
    assert.ok(m && m[1].length >= 10, 'password printed in log');
    assert.equal((await s.api('POST', '/api/admin/login', { password: 'admin' })).status, 401);
    assert.equal((await s.api('POST', '/api/admin/login', { password: m[1] })).status, 200);
  } finally { s.stop(); }
});

test('old SHA-256 install: still logs in, hash upgrades to scrypt, default-password warning shows', async () => {
  const legacy = crypto.createHash('sha256').update('admin').digest('hex');
  const s = boot({ seed: (db) => db.prepare("INSERT INTO settings VALUES ('admin_password_hash', ?)").run(legacy) });
  try {
    await s.ready;
    assert.equal((await s.api('POST', '/api/admin/login', { password: 'admin' })).status, 200);
    assert.equal((await s.api('GET', '/api/admin/session')).json.defaultPassword, true);
    const db = new Database(path.join(s.dataDir, 'modhub.sqlite'), { readonly: true });
    assert.match(db.prepare("SELECT value FROM settings WHERE key='admin_password_hash'").get().value, /^scrypt\$/);
    db.close();
    assert.equal((await s.api('POST', '/api/admin/change-password', { newPassword: 'short' })).status, 400);
    assert.equal((await s.api('POST', '/api/admin/change-password', { newPassword: 'a-better-pass' })).status, 200);
    assert.equal((await s.api('GET', '/api/admin/session')).json.defaultPassword, false);
  } finally { s.stop(); }
});

test('login lockout, cross-origin refusal, install and update refuse bad input', async () => {
  const s = boot({ adminPassword: 'right-password' });
  try {
    await s.ready;
    // Cross-origin POST is refused before anything runs.
    assert.equal((await s.api('POST', '/api/admin/login', { password: 'right-password' }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await s.api('POST', '/api/admin/login', { password: 'right-password' })).status, 200);
    assert.equal((await s.api('POST', '/api/admin/settings', { enable_mods_folder: '1' })).status, 200);
    const inst = (b) => s.api('POST', '/api/mods/install', b);
    let r = await inst({ source: 'curseforge', downloadUrl: 'http://127.0.0.1:1/x.jar', filename: 'x.jar' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /host not allowed/);
    r = await inst({ source: 'curseforge', downloadUrl: 'http://169.254.169.254/latest/meta-data', filename: 'x.jar' });
    assert.match(r.json.error, /host not allowed/);
    r = await inst({ source: 'curseforge', downloadUrl: 'file:///etc/passwd', filename: 'x.jar' });
    assert.match(r.json.error, /http or https|Invalid/);
    r = await inst({ source: 'curseforge', downloadUrl: 'https://edge.forgecdn.net/a.jar', filename: 'evil.exe' });
    assert.match(r.json.error, /Invalid filename/);
    r = await s.api('POST', '/api/mods/update', { oldFilename: 'nope.jar', downloadUrl: 'https://edge.forgecdn.net/a.jar', newFilename: 'a.jar' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /not a \.jar in the mods folder/);
    assert.deepEqual(fs.readdirSync(s.modsDir), [], 'nothing written to the mods folder');
    const h = await s.api('GET', '/healthz');
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    // 5 wrong passwords lock the address.
    await s.api('POST', '/api/admin/logout');
    for (let i = 0; i < 5; i++) assert.equal((await s.api('POST', '/api/admin/login', { password: 'bad' + i })).status, 401);
    assert.equal((await s.api('POST', '/api/admin/login', { password: 'right-password' })).status, 429);
  } finally { s.stop(); }
});
