// AoN Sign-In Spec 1.0.2 behaviour of MC Mod Hub: who counts as local (cloudflared on the Unraid host
// must not), the setup code rules, reset-password, and a trusted reverse proxy.
// Run with Node 22.12+: npm test. Ports 21000-21799.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { boot, newPassword, root, USER } = require('./helpers');

const PORTS = 21000;

test('cloudflared-style requests (127.0.0.1 with forwarding headers) are not local: setup refused', async () => {
  const s = await boot({ portBase: PORTS });
  try {
    const code = await s.waitForCode();
    const pw = newPassword();
    const body = { username: USER, code, password: pw, repeat: pw };
    for (const h of [{ 'cf-connecting-ip': '203.0.113.9' }, { 'x-forwarded-for': '203.0.113.9' }, { 'x-forwarded-for': '192.168.1.20' }, { forwarded: 'for=10.0.0.2' }]) {
      const r = await s.api('POST', '/api/admin/setup', body, { headers: h });
      assert.equal(r.status, 403, JSON.stringify(h));
      assert.equal((await s.api('GET', '/api/admin/session', undefined, { headers: h })).json.setupLocal, false);
    }
    assert.match(s.log, /setup refused user="aon0829" client=127\.0\.0\.1 reason=not local/);
    // Password sign-in still works through the tunnel once the account has a password.
    assert.equal((await s.api('POST', '/api/admin/setup', body)).status, 200, 'the code was not used up');
    await s.api('POST', '/api/admin/logout');
    const r = await s.api('POST', '/api/admin/login', { username: USER, password: pw }, { headers: { 'cf-connecting-ip': '203.0.113.9', origin: s.base } });
    assert.equal(r.status, 200);
  } finally { s.stop(); }
});

test('setup code: bad passwords keep it, 5 wrong codes make a new one, it works once', async () => {
  const s = await boot({ portBase: PORTS, env: { AUTH_USERNAME: 'joseph' } });
  try {
    let code = await s.waitForCode();
    assert.match(s.log, /created admin account "joseph"/);
    const pw = newPassword();
    // S-SETUP-9: a too-short password or a repeat that does not match does not use up the code.
    assert.equal((await s.api('POST', '/api/admin/setup', { username: 'joseph', code, password: 'too-short', repeat: 'too-short' })).status, 400);
    assert.equal((await s.api('POST', '/api/admin/setup', { username: 'joseph', code, password: pw, repeat: pw + 'x' })).status, 400);
    assert.equal((await s.api('POST', '/api/admin/setup', { username: USER, code, password: pw, repeat: pw })).status, 401, 'wrong username');
    // S-SETUP-5: the fifth wrong code makes and logs a new one.
    for (let i = 0; i < 5; i++) {
      assert.equal((await s.api('POST', '/api/admin/setup', { username: 'joseph', code: 'AAAA-BBBB-CCCC-DDDD', password: pw, repeat: pw })).status, 401);
    }
    assert.equal((await s.api('POST', '/api/admin/setup', { username: 'joseph', code, password: pw, repeat: pw })).status, 401, 'old code is gone');
    code = await s.waitForCode(1);
    // S-SETUP-4: lower case, spaces, O for 0 and I/L for 1 are accepted.
    const typed = code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l');
    assert.equal((await s.api('POST', '/api/admin/setup', { username: 'joseph', code: typed, password: pw, repeat: pw })).status, 200);
    assert.equal((await s.api('POST', '/api/admin/setup', { username: 'joseph', code, password: pw, repeat: pw })).status, 404, 'nothing waits for a code now');
    assert.equal((await s.api('GET', '/api/admin/session')).json.username, 'joseph');
  } finally { s.stop(); }
});

test('setup tries are rate limited per address and username', async () => {
  const s = await boot({ portBase: PORTS });
  try {
    await s.waitForCode();
    const pw = newPassword();
    // Wrong usernames do not touch the code, so 10 of them reach the limit without renewing it.
    for (let i = 0; i < 10; i++) {
      assert.equal((await s.api('POST', '/api/admin/setup', { username: 'someone', code: 'AAAA-BBBB-CCCC-DDDD', password: pw, repeat: pw })).status, 401);
    }
    assert.equal((await s.api('POST', '/api/admin/setup', { username: 'someone', code: 'AAAA-BBBB-CCCC-DDDD', password: pw, repeat: pw })).status, 429);
    await s.claim(); // another username is a different key
  } finally { s.stop(); }
});

test('reset-password clears the password, ends sessions, and the server logs a new code', async () => {
  const s = await boot({ portBase: PORTS });
  try {
    await s.claim();
    assert.equal((await s.api('GET', '/api/admin/settings')).status, 200);
    const r = spawnSync(process.execPath, ['server/cli.js', 'reset-password'], { cwd: root, env: { ...process.env, DATA_DIR: s.dataDir }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /The password of "aon0829" is cleared and its sessions are ended/);
    assert.doesNotMatch(r.stdout, /[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/, 'the command prints no code');
    assert.equal((await s.api('GET', '/api/admin/settings')).status, 401, 'session ended');
    // The health check notices the cleared password and logs a new code (S-SETUP-7).
    await s.api('GET', '/healthz');
    const code = await s.waitForCode(1);
    const pw = newPassword();
    assert.equal((await s.api('POST', '/api/admin/setup', { username: USER, code, password: pw, repeat: pw })).status, 200);
    assert.equal(spawnSync(process.execPath, ['server/cli.js', 'reset-password', 'nobody'], { cwd: root, env: { ...process.env, DATA_DIR: s.dataDir } }).status, 1);
    assert.equal(spawnSync(process.execPath, ['server/cli.js'], { cwd: root, env: { ...process.env, DATA_DIR: s.dataDir } }).status, 2);
  } finally { s.stop(); }
});

test('TRUSTED_PROXIES: client address from X-Forwarded-For, Secure cookie on HTTPS', async () => {
  const s = await boot({ portBase: PORTS, env: { TRUSTED_PROXIES: '127.0.0.1' } });
  try {
    const code = await s.waitForCode();
    const pw = newPassword();
    const body = { username: USER, code, password: pw, repeat: pw };
    // An internet client through the trusted proxy is not local.
    assert.equal((await s.api('POST', '/api/admin/setup', body, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 403);
    // A LAN client through the trusted proxy is local; HTTPS at the proxy gives a Secure cookie.
    const r = await s.api('POST', '/api/admin/setup', body, { headers: { 'x-forwarded-for': '192.168.1.20', 'x-forwarded-proto': 'https' } });
    assert.equal(r.status, 200, r.text);
    assert.match(r.setCookie[0], /; Secure$/);
    assert.match(s.log, /setup ok user="aon0829" client=192\.168\.1\.20/);
    await s.api('POST', '/api/admin/logout');
    // The rate limit counts the real client, not the proxy.
    for (let i = 0; i < 10; i++) {
      await s.api('POST', '/api/admin/login', { username: USER, password: 'bad' + i }, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    }
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw }, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 429);
    assert.equal((await s.api('POST', '/api/admin/login', { username: USER, password: pw }, { headers: { 'x-forwarded-for': '203.0.113.10' } })).status, 200);
  } finally { s.stop(); }
});

