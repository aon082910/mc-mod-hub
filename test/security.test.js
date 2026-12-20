// Run with Node 22.12+: npm test. Starts the real server on a temp data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const signin = require('../server/lib/aon-signin/index.js');
const { matchesOldHash, toSpecScrypt, isLegacySha256 } = require('../server/services/password');
const { hostAllowed, isPrivateIp, safeJarName } = require('../server/services/safeDownload');
const { boot, newPassword, USER } = require('./helpers');

const root = path.resolve(__dirname, '..');
const PORTS = 19000; // 19000-19799; main-paths and signin tests use other ranges

// The hash formats of 1.10/1.11 (scrypt, hex) and older (unsalted SHA-256), made the way those versions did.
function oldScrypt(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
const oldSha256 = (pw) => crypto.createHash('sha256').update(pw).digest('hex');

test('old scrypt hashes convert to the spec format and verify; SHA-256 is recognised', async () => {
  const old = oldScrypt('correct horse battery');
  const spec = toSpecScrypt(old);
  assert.match(spec, /^\$scrypt\$ln=14,r=8,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
  assert.deepEqual(await signin.verify('correct horse battery', spec), { ok: true, needsRehash: true });
  assert.equal((await signin.verify('wrong', spec)).ok, false);
  assert.ok(matchesOldHash('correct horse battery', old) && !matchesOldHash('wrong', old));
  const sha = oldSha256('admin');
  assert.ok(isLegacySha256(sha) && matchesOldHash('admin', sha) && !matchesOldHash('x', sha));
  assert.equal(toSpecScrypt(sha), null);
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

test('new install: no password, setup code only in the log, ADMIN_PASSWORD ignored', async () => {
  const s = await boot({ portBase: PORTS, env: { ADMIN_PASSWORD: 'not-used-any-more' } });
  try {
    const code = await s.waitForCode();
    assert.match(s.log, /created admin account "aon0829" \(new install/);
    assert.match(s.log, /ADMIN_PASSWORD is set but no longer used/);
    assert.ok(!s.log.includes('not-used-any-more'), 'the variable value is never logged');
    let r = await s.api('GET', '/api/admin/session');
    assert.deepEqual(r.json, { isAdmin: false, setupPending: true, setupLocal: true });
    assert.ok(!r.text.includes(code), 'the code is never in an HTTP answer');
    for (const password of ['admin', 'not-used-any-more']) {
      assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password })).status, 401);
    }
    const db = s.db();
    assert.equal(db.prepare('SELECT password_hash FROM users WHERE username = ?').get(USER).password_hash, '');
    db.close();
    await s.claim();
    r = await s.api('GET', '/api/admin/session');
    assert.equal(r.json.isAdmin, true);
    assert.equal(r.json.username, USER);
  } finally { s.stop(); }
});

test('upgrade from 1.11 (scrypt): same password works as aon0829, is re-hashed to argon2id, settings and keys survive', async () => {
  const pw = newPassword();
  const s = await boot({
    portBase: PORTS,
    seed: (db) => {
      const put = db.prepare('INSERT INTO settings VALUES (?, ?)');
      put.run('admin_password_hash', oldScrypt(pw));
      put.run('session_secret', crypto.randomBytes(32).toString('hex'));
      put.run('curseforge_api_key', 'cf-test-key');
      put.run('github_token', 'gh-test-token');
      put.run('enable_reddit', '0');
      put.run('results_per_source', '7');
    },
  });
  try {
    assert.match(s.log, /created admin account "aon0829" \(the old admin password was kept/);
    assert.equal(s.codes.length, 0, 'no setup code: the account has a password');
    assert.ok(!s.log.includes('cf-test-key') && !s.log.includes('gh-test-token'), 'keys never logged');
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: 'admin' })).status, 401);
    const r = await s.api('POST', '/api/admin/login', { username: USER, password: pw });
    assert.equal(r.status, 200, r.text);
    assert.match(r.setCookie[0], /^mcmodhub_sid=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax$/);
    const db = s.db();
    assert.match(db.prepare('SELECT password_hash FROM users').get().password_hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    const keys = db.prepare('SELECT key FROM settings').all().map((x) => x.key);
    assert.ok(!keys.includes('admin_password_hash') && !keys.includes('session_secret'));
    // Only the token's SHA-256 is stored (S-SESS-3).
    const token = s.cookie.split('=')[1];
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?').get(crypto.createHash('sha256').update(token).digest('hex')).n, 1);
    db.close();
    const st = (await s.api('GET', '/api/admin/settings')).json;
    assert.equal(st.curseforge_api_key_set, true);
    assert.equal(st.github_token_set, true);
    assert.equal(st.github_token, '••••••••');
    assert.equal(st.enable_reddit, '0');
    assert.equal(st.results_per_source, '7');
    // Signs in again with the new argon2id hash.
    await s.api('POST', '/api/admin/logout');
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw })).status, 200);
  } finally { s.stop(); }
});

test('upgrade: SHA-256 hash is kept and re-hashed, but "admin" and the ADMIN_PASSWORD value are cleared', async () => {
  const pw = newPassword();
  let s = await boot({ portBase: PORTS, seed: (db) => db.prepare("INSERT INTO settings VALUES ('admin_password_hash', ?)").run(oldSha256(pw)) });
  try {
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw })).status, 200);
    const db = s.db();
    assert.match(db.prepare('SELECT password_hash FROM users').get().password_hash, /^\$argon2id\$/);
    db.close();
  } finally { s.stop(); }

  s = await boot({ portBase: PORTS, seed: (db) => db.prepare("INSERT INTO settings VALUES ('admin_password_hash', ?)").run(oldSha256('admin')) });
  try {
    assert.match(s.log, /default "admin" or the ADMIN_PASSWORD variable, so it was not kept/);
    await s.waitForCode();
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: 'admin' })).status, 401);
  } finally { s.stop(); }

  s = await boot({
    portBase: PORTS,
    env: { ADMIN_PASSWORD: pw },
    seed: (db) => db.prepare("INSERT INTO settings VALUES ('admin_password_hash', ?)").run(oldScrypt(pw)),
  });
  try {
    await s.waitForCode();
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw })).status, 401);
    assert.ok(!s.log.includes(pw));
  } finally { s.stop(); }
});

test('ADMIN_PASSWORD at every start: a matching password is cleared, another is kept (AoN Sign-In S-ACCT-5)', async () => {
  let s = await boot({ portBase: PORTS });
  const dataDir = s.dataDir;
  let pw;
  try { pw = await s.claim(); } finally { s.stop(); }
  await new Promise((r) => setTimeout(r, 300));

  // Another value: the password is kept, the log asks to remove the variable.
  s = await boot({ portBase: PORTS, dataDir, env: { ADMIN_PASSWORD: newPassword() } });
  try {
    assert.match(s.log, /ADMIN_PASSWORD is set but no longer used/);
    assert.doesNotMatch(s.log, /so it is cleared/);
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw })).status, 200);
  } finally { s.stop(); }
  await new Promise((r) => setTimeout(r, 300));

  // The same value: the password is cleared and the setup code claims the account again, but not with that value.
  s = await boot({ portBase: PORTS, dataDir, env: { ADMIN_PASSWORD: pw } });
  try {
    assert.match(s.log, /was the ADMIN_PASSWORD value, so it is cleared/);
    assert.ok(!s.log.includes(pw));
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw })).status, 401);
    const code = await s.waitForCode();
    const r = await s.api('POST', '/api/admin/setup', { username: USER, code, password: pw, repeat: pw });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /other than the ADMIN_PASSWORD value/);
    await s.claim();
  } finally { s.stop(); }
});

test('rate limit at 10, cross-site writes refused, install and update refuse bad input', async () => {
  const s = await boot({ portBase: PORTS });
  try {
    const pw = await s.claim();
    // Cross-site writes are refused before anything runs (S-CSRF-4, S-CSRF-1, S-CSRF-2).
    assert.equal((await s.api('POST', '/api/admin/settings', { enable_mods_folder: '1' }, { headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await s.api('POST', '/api/admin/settings', { enable_mods_folder: '1' }, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await s.api('POST', '/api/admin/settings', { enable_mods_folder: '1' }, { headers: { 'sec-fetch-site': 'same-site' } })).status, 403);
    assert.equal((await s.api('POST', '/api/admin/logout', undefined, { raw: true })).status, 403, 'no Origin, no JSON, no X-AoN-Request');
    assert.equal((await s.api('POST', '/api/admin/settings', { enable_mods_folder: '1' }, { headers: { origin: s.base, 'sec-fetch-site': 'same-origin' } })).status, 200);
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
    // 10 wrong passwords block this address and username for 15 minutes (S-RATE-1).
    await s.api('POST', '/api/admin/logout');
    for (let i = 0; i < 10; i++) assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: 'bad' + i })).status, 401);
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw })).status, 429);
    assert.match(s.log, /sign-in failed user="aon0829" client=127\.0\.0\.1 reason=wrong password/);
    assert.ok(!s.log.includes(pw), 'passwords never logged');
  } finally { s.stop(); }
});
