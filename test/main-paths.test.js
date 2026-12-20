// Main-path tests: admin sign-in and sign-out, settings read and update, password change,
// the mods folder listing and the public read routes. No test here calls a third-party site.
// Run with Node 22.12+: npm test. Starts the real server on a temp data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, newPassword, USER } = require('./helpers');

// security.test.js uses ports 19000-19799 and signin.test.js 21000-21799; node --test runs files in
// parallel, so stay clear of them.
let s, modsDir, password;
const api = (method, url, body, { auth = true } = {}) => s.api(method, url, body, { jar: auth });

test.before(async () => {
  s = await boot({ portBase: 20000 });
  modsDir = s.modsDir;
  password = await s.claim();
});
test.after(() => { s.stop(); });

test('admin routes need a sign-in', async () => {
  const anon = { auth: false };
  assert.equal((await api('GET', '/api/admin/session', undefined, anon)).json.isAdmin, false);
  assert.equal((await api('GET', '/api/admin/settings', undefined, anon)).status, 401);
  assert.equal((await api('POST', '/api/admin/settings', { results_per_source: '1' }, anon)).status, 401);
  assert.equal((await api('POST', '/api/admin/change-password', { currentPassword: 'x', newPassword: 'attacker-password' }, anon)).status, 401);
  assert.equal((await api('GET', '/api/mods/installed', undefined, anon)).status, 401);
  assert.equal((await api('POST', '/api/mods/install', { source: 'modrinth', slug: 'x' }, anon)).status, 401);
  // A made-up session cookie is not accepted.
  const r = await s.api('GET', '/api/admin/settings', undefined, { jar: false, headers: { cookie: 'mcmodhub_sid=' + 'A'.repeat(43) } });
  assert.equal(r.status, 401);
});

test('sign-in, session, sign-out', async () => {
  await api('POST', '/api/admin/logout');
  assert.equal((await api('POST', '/api/admin/login', {})).status, 400);
  assert.equal((await api('POST', '/api/admin/login', { username: USER, password: 'wrong-password' })).status, 401);
  assert.equal((await api('POST', '/api/admin/login', { username: 'nobody', password })).status, 401);
  assert.equal((await api('POST', '/api/admin/login', { username: USER, password })).status, 200);
  assert.deepEqual((await api('GET', '/api/admin/session')).json, { isAdmin: true, username: USER, setupPending: false, setupLocal: true });
  assert.equal((await api('GET', '/api/admin/settings')).status, 200);

  const before = s.cookie;
  assert.equal((await api('POST', '/api/admin/logout')).status, 200);
  assert.equal((await api('GET', '/api/admin/session')).json.isAdmin, false);
  // The old token is gone from the server, not just from the browser.
  assert.equal((await s.api('GET', '/api/admin/settings', undefined, { jar: false, headers: { cookie: before } })).status, 401);

  assert.equal((await api('POST', '/api/admin/login', { username: USER, password })).status, 200);
  assert.notEqual(s.cookie, before, 'a new token at every sign-in');
});

test('settings read back without secrets', async () => {
  const r = await api('GET', '/api/admin/settings');
  assert.equal(r.status, 200);
  assert.equal('admin_password_hash' in r.json, false);
  assert.equal('session_secret' in r.json, false);
  assert.equal(r.json.results_per_source, '20');
  assert.equal(r.json.enable_mods_folder, '0');
  assert.equal(r.json.curseforge_api_key_set, false);
});

test('settings update: values change, keys are masked, the mask does not wipe a key, other keys are ignored', async () => {
  const u = await api('POST', '/api/admin/settings', {
    results_per_source: '5', curseforge_api_key: 'cf-test-key', enable_reddit: '0', admin_password_hash: 'x', session_secret: 'y'
  });
  assert.equal(u.status, 200);
  let st = (await api('GET', '/api/admin/settings')).json;
  assert.equal(st.results_per_source, '5');
  assert.equal(st.enable_reddit, '0');
  assert.equal(st.curseforge_api_key, '••••••••');
  assert.equal(st.curseforge_api_key_set, true);

  // Saving the form again with the masked placeholder keeps the stored key.
  await api('POST', '/api/admin/settings', { curseforge_api_key: '••••••••', results_per_source: '6' });
  st = (await api('GET', '/api/admin/settings')).json;
  assert.equal(st.curseforge_api_key_set, true);
  assert.equal(st.results_per_source, '6');
  assert.ok(!s.log.includes('cf-test-key'), 'keys never logged');

  // Clearing a key works.
  await api('POST', '/api/admin/settings', { curseforge_api_key: '' });
  assert.equal((await api('GET', '/api/admin/settings')).json.curseforge_api_key_set, false);
});

test('change password: needs the current one and 12+ characters, ends other sessions', async () => {
  const other = await s.api('POST', '/api/admin/login', { username: USER, password }, { jar: false });
  const otherCookie = other.setCookie[0].split(';')[0];
  const next = newPassword();
  assert.equal((await api('POST', '/api/admin/change-password', { currentPassword: password, newPassword: 'short-pass' })).status, 400);
  assert.equal((await api('POST', '/api/admin/change-password', { currentPassword: 'wrong', newPassword: next })).status, 401);
  assert.equal((await api('POST', '/api/admin/change-password', { currentPassword: password, newPassword: next })).status, 200);
  // This browser stays signed in; the other one is signed out (S-SESS-4).
  assert.equal((await api('GET', '/api/admin/settings')).status, 200);
  assert.equal((await s.api('GET', '/api/admin/settings', undefined, { jar: false, headers: { cookie: otherCookie } })).status, 401);
  await api('POST', '/api/admin/logout');
  assert.equal((await api('POST', '/api/admin/login', { username: USER, password })).status, 401);
  assert.equal((await api('POST', '/api/admin/login', { username: USER, password: next })).status, 200);
  password = next;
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

  const sr = await api('GET', '/api/search?q=', undefined, { auth: false });
  assert.deepEqual(sr.json, { results: [], errors: [] });
  assert.equal((await api('GET', '/healthz', undefined, { auth: false })).json.ok, true);
});
