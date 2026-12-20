// Every write sends JSON or X-AoN-Request: 1, so the server's cross-site check (AoN Sign-In S-CSRF-2)
// accepts it even from browsers that send neither Origin nor Sec-Fetch-Site.
async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AoN-Request': '1' },
    body: JSON.stringify(body || {})
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty answer */ }
  return { res, data };
}

const panels = ['loginPanel', 'setupPanel', 'adminPanel'];
function show(id) {
  for (const p of panels) document.getElementById(p).style.display = p === id ? 'block' : 'none';
}

let setupLocal = true;
function showSetup() {
  document.getElementById('setupNotLocal').style.display = setupLocal ? 'none' : 'block';
  show('setupPanel');
}

async function checkSession() {
  const res = await fetch('/api/admin/session');
  const data = await res.json();
  setupLocal = data.setupLocal;
  if (data.isAdmin) {
    document.getElementById('whoami').textContent = data.username || '';
    document.getElementById('pwUsername').value = data.username || '';
    show('adminPanel');
    loadSettings();
  } else if (data.setupPending) {
    // The account has no password yet (first start, or after reset-password).
    showSetup();
  } else {
    show('loginPanel');
  }
}

async function login(e) {
  e.preventDefault();
  const { res, data } = await postJson('/api/admin/login', {
    username: document.getElementById('loginUsername').value.trim(),
    password: document.getElementById('loginPassword').value
  });
  if (res.ok) {
    document.getElementById('loginPassword').value = '';
    document.getElementById('loginError').textContent = '';
    checkSession();
  } else {
    document.getElementById('loginError').textContent = data.error || 'Sign-in failed';
  }
}

async function setupAccount(e) {
  e.preventDefault();
  const { res, data } = await postJson('/api/admin/setup', {
    username: document.getElementById('setupUsername').value.trim(),
    code: document.getElementById('setupCode').value,
    password: document.getElementById('setupPassword').value,
    repeat: document.getElementById('setupRepeat').value
  });
  if (res.ok) {
    for (const id of ['setupCode', 'setupPassword', 'setupRepeat']) document.getElementById(id).value = '';
    document.getElementById('setupError').textContent = '';
    checkSession();
  } else {
    document.getElementById('setupError').textContent = data.error || 'Setup failed';
  }
}

async function logout() {
  await postJson('/api/admin/logout');
  checkSession();
}

async function loadSettings() {
  const res = await fetch('/api/admin/settings');
  if (!res.ok) return checkSession();
  const s = await res.json();
  document.getElementById('curseforge_api_key').value = s.curseforge_api_key || '';
  document.getElementById('youtube_api_key').value = s.youtube_api_key || '';
  document.getElementById('github_token').value = s.github_token || '';
  document.getElementById('enable_modrinth').checked = s.enable_modrinth === '1';
  document.getElementById('enable_curseforge').checked = s.enable_curseforge === '1';
  document.getElementById('enable_planetminecraft').checked = s.enable_planetminecraft === '1';
  document.getElementById('enable_9minecraft').checked = s.enable_9minecraft === '1';
  document.getElementById('enable_betterbedrock').checked = s.enable_betterbedrock === '1';
  document.getElementById('enable_hangar').checked = s.enable_hangar === '1';
  document.getElementById('enable_spigot').checked = s.enable_spigot === '1';
  document.getElementById('enable_tlmods').checked = s.enable_tlmods === '1';
  document.getElementById('enable_minecraftskins').checked = s.enable_minecraftskins === '1';
  document.getElementById('enable_polymart').checked = s.enable_polymart === '1';
  document.getElementById('enable_github').checked = s.enable_github === '1';
  document.getElementById('enable_mcreator').checked = s.enable_mcreator === '1';
  document.getElementById('enable_mcpedude').checked = s.enable_mcpedude === '1';
  document.getElementById('enable_youtube').checked = s.enable_youtube === '1';
  document.getElementById('enable_reddit').checked = s.enable_reddit === '1';
  document.getElementById('results_per_source').value = s.results_per_source || 20;
  document.getElementById('cache_ttl_seconds').value = s.cache_ttl_seconds || 900;
  document.getElementById('enable_mods_folder').checked = s.enable_mods_folder === '1';
  refreshModsFolderStatus();
}

async function refreshModsFolderStatus() {
  const el = document.getElementById('modsFolderStatus');
  try {
    const res = await fetch('/api/mods/status');
    const s = await res.json();
    if (!s.enabled) {
      el.textContent = '';
      return;
    }
    el.textContent = s.available
      ? `✓ Mounted and writable at ${s.dir}`
      : `⚠ Not mounted or not writable at ${s.dir} — mount a volume there for this feature to work`;
    el.style.color = s.available ? 'var(--accent)' : 'var(--warn)';
  } catch (e) {
    el.textContent = '';
  }
}

async function saveSettings() {
  const body = {
    curseforge_api_key: document.getElementById('curseforge_api_key').value,
    youtube_api_key: document.getElementById('youtube_api_key').value,
    github_token: document.getElementById('github_token').value,
    enable_modrinth: document.getElementById('enable_modrinth').checked ? '1' : '0',
    enable_curseforge: document.getElementById('enable_curseforge').checked ? '1' : '0',
    enable_planetminecraft: document.getElementById('enable_planetminecraft').checked ? '1' : '0',
    enable_9minecraft: document.getElementById('enable_9minecraft').checked ? '1' : '0',
    enable_betterbedrock: document.getElementById('enable_betterbedrock').checked ? '1' : '0',
    enable_hangar: document.getElementById('enable_hangar').checked ? '1' : '0',
    enable_spigot: document.getElementById('enable_spigot').checked ? '1' : '0',
    enable_tlmods: document.getElementById('enable_tlmods').checked ? '1' : '0',
    enable_minecraftskins: document.getElementById('enable_minecraftskins').checked ? '1' : '0',
    enable_polymart: document.getElementById('enable_polymart').checked ? '1' : '0',
    enable_github: document.getElementById('enable_github').checked ? '1' : '0',
    enable_mcreator: document.getElementById('enable_mcreator').checked ? '1' : '0',
    enable_mcpedude: document.getElementById('enable_mcpedude').checked ? '1' : '0',
    enable_youtube: document.getElementById('enable_youtube').checked ? '1' : '0',
    enable_reddit: document.getElementById('enable_reddit').checked ? '1' : '0',
    results_per_source: document.getElementById('results_per_source').value,
    cache_ttl_seconds: document.getElementById('cache_ttl_seconds').value,
    enable_mods_folder: document.getElementById('enable_mods_folder').checked ? '1' : '0'
  };
  const { res } = await postJson('/api/admin/settings', body);
  const status = document.getElementById('saveStatus');
  if (res.ok) {
    status.textContent = '✓ Saved';
    status.style.color = 'var(--accent)';
    loadSettings();
  } else {
    status.textContent = 'Failed to save';
    status.style.color = 'var(--danger)';
  }
  setTimeout(() => status.textContent = '', 3000);
}

async function changePassword(e) {
  e.preventDefault();
  const status = document.getElementById('pwStatus');
  const newPassword = document.getElementById('newPassword').value;
  if (newPassword !== document.getElementById('repeatPassword').value) {
    status.textContent = 'The two new passwords do not match';
    status.style.color = 'var(--danger)';
    return;
  }
  const { res, data } = await postJson('/api/admin/change-password', {
    currentPassword: document.getElementById('currentPassword').value,
    newPassword
  });
  if (res.ok) {
    status.textContent = '✓ Password updated';
    status.style.color = 'var(--accent)';
    for (const id of ['currentPassword', 'newPassword', 'repeatPassword']) document.getElementById(id).value = '';
  } else {
    status.textContent = data.error || 'Failed';
    status.style.color = 'var(--danger)';
  }
  setTimeout(() => status.textContent = '', 4000);
}

document.getElementById('loginForm').addEventListener('submit', login);
document.getElementById('setupForm').addEventListener('submit', setupAccount);
document.getElementById('pwForm').addEventListener('submit', changePassword);
document.getElementById('showSetup').addEventListener('click', (e) => { e.preventDefault(); showSetup(); });
document.getElementById('showLogin').addEventListener('click', (e) => { e.preventDefault(); show('loginPanel'); });
checkSession();
