// Main-path tests: admin login and logout, settings read and update, password change,
// the mods folder listing and the public read routes. No test here calls a third-party site.
// Run with Node 20+: npm test. Starts the real server on a temp data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
// security.test.js uses ports 19000-19899; node --test runs files in parallel, so stay clear of them.
const port = 20000 + Math.floor(Math.random() * 900);
const base = `http://127.0.0.1:${port}`;
const PASSWORD = 'first-admin-pass';
let proc, modsDir;
let cookie = '';

async function api(method, url, body, { auth = true } = {}) {
  const r = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth && cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const sc = r.headers.getSetCookie();
  if (auth && sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}

test.before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-main-data-'));
  modsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-main-mods-'));
  const env = { ...process.env, PORT: String(port), DATA_DIR: dataDir, MODS_DIR: modsDir, ADMIN_PASSWORD: PASSWORD };
  delete env.SESSION_SECRET;
  proc = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try { await fetch(base + '/healthz'); return; } catch { await new Promise((r) => setTimeout(r, 150)); }
  }
  throw new Error('server did not start');
});
test.after(() => { proc.kill(); });

test('admin routes need a login', async () => {
  assert.equal((await api('GET', '/api/admin/session')).json.isAdmin, false);
  assert.equal((await api('GET', '/api/admin/settings')).status, 401);
  assert.equal((await api('POST', '/api/admin/settings', { results_per_source: '1' })).status, 401);
  assert.equal((await api('POST', '/api/admin/change-password', { newPassword: 'attacker-pass' })).status, 401);
  assert.equal((await api('GET', '/api/mods/installed')).status, 401);
  assert.equal((await api('POST', '/api/mods/install', { source: 'modrinth', slug: 'x' })).status, 401);
});

test('login, session, logout', async () => {
  assert.equal((await api('POST', '/api/admin/login', {})).status, 400);
  assert.equal((await api('POST', '/api/admin/login', { password: 'wrong-pass' })).status, 401);
  assert.equal((await api('POST', '/api/admin/login', { password: PASSWORD })).status, 200);
  assert.deepEqual((await api('GET', '/api/admin/session')).json, { isAdmin: true, defaultPassword: false });
  assert.equal((await api('GET', '/api/admin/settings')).status, 200);

  assert.equal((await api('POST', '/api/admin/logout')).status, 200);
  assert.equal((await api('GET', '/api/admin/session')).json.isAdmin, false);
  assert.equal((await api('GET', '/api/admin/settings')).status, 401);

  assert.equal((await api('POST', '/api/admin/login', { password: PASSWORD })).status, 200);
});

test('settings read back without the password hash or session secret', async () => {
  const s = await api('GET', '/api/admin/settings');
  assert.equal(s.status, 200);
  assert.equal('admin_password_hash' in s.json, false);
  assert.equal('session_secret' in s.json, false);
  assert.equal(s.json.results_per_source, '20');
  assert.equal(s.json.enable_mods_folder, '0');
  assert.equal(s.json.curseforge_api_key_set, false);
});

test('settings update: values change, keys are masked, the mask does not wipe a key, other keys are ignored', async () => {
  const u = await api('POST', '/api/admin/settings', {
    results_per_source: '5', curseforge_api_key: 'cf-test-key', enable_reddit: '0', admin_password_hash: 'x', session_secret: 'y'
  });
  assert.equal(u.status, 200);
  let s = (await api('GET', '/api/admin/settings')).json;
  assert.equal(s.results_per_source, '5');
  assert.equal(s.enable_reddit, '0');
  assert.equal(s.curseforge_api_key, '••••••••');
  assert.equal(s.curseforge_api_key_set, true);

  // Saving the form again with the masked placeholder keeps the stored key.
  await api('POST', '/api/admin/settings', { curseforge_api_key: '••••••••', results_per_source: '6' });
  s = (await api('GET', '/api/admin/settings')).json;
  assert.equal(s.curseforge_api_key_set, true);
  assert.equal(s.results_per_source, '6');

  // admin_password_hash and session_secret are not editable: the old password still works.
  await api('POST', '/api/admin/logout');
  assert.equal((await api('POST', '/api/admin/login', { password: PASSWORD })).status, 200);

  // Clearing a key works.
  await api('POST', '/api/admin/settings', { curseforge_api_key: '' });
  assert.equal((await api('GET', '/api/admin/settings')).json.curseforge_api_key_set, false);
});

test('change password: the new one works, the old one stops working', async () => {
  assert.equal((await api('POST', '/api/admin/change-password', { newPassword: 'admin' })).status, 400);
  assert.equal((await api('POST', '/api/admin/change-password', { newPassword: 'second-admin-pass' })).status, 200);
  await api('POST', '/api/admin/logout');
  assert.equal((await api('POST', '/api/admin/login', { password: PASSWORD })).status, 401);
  assert.equal((await api('POST', '/api/admin/login', { password: 'second-admin-pass' })).status, 200);
});

test('mods folder: off by default, then lists the .jar files once turned on', async () => {
  assert.equal((await api('GET', '/api/mods/status')).json.enabled, false);
  assert.equal((await api('GET', '/api/mods/installed')).status, 400);

  // Turn off the hash-lookup sources so the scan stays offline.
  await api('POST', '/api/admin/settings', { enable_mods_folder: '1', enable_modrinth: '0', enable_curseforge: '0' });
  const st = (await api('GET', '/api/mods/status')).json;
  assert.equal(st.enabled, true);
  assert.equal(st.available, true);

  fs.writeFileSync(path.join(modsDir, 'Example-1.0.jar'), 'not a real jar');
  fs.writeFileSync(path.join(modsDir, 'notes.txt'), 'ignored');
  const inst = await api('GET', '/api/mods/installed');
  assert.equal(inst.status, 200, inst.text);
  assert.deepEqual(inst.json.items.map((i) => [i.filename, i.matched]), [['Example-1.0.jar', false]]);
  assert.deepEqual(inst.json.errors, []);
});

test('public read routes: categories list, and an empty search returns nothing without calling out', async () => {
  const c = await api('GET', '/api/categories', undefined, { auth: false });
  assert.equal(c.status, 200);
  assert.ok(c.json.categories.length > 0);
  for (const cat of c.json.categories) assert.ok(cat.key && cat.label, JSON.stringify(cat));

  const s = await api('GET', '/api/search?q=', undefined, { auth: false });
  assert.deepEqual(s.json, { results: [], errors: [] });
  assert.equal((await api('GET', '/healthz', undefined, { auth: false })).json.ok, true);
});
