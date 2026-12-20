#!/usr/bin/env node
// MC Mod Hub commands run on the machine itself (AoN Sign-In S-SETUP-7).
//
//   docker exec mc-mod-hub mc-mod-hub reset-password [username]
//   (outside Docker, from the repo folder: node server/cli.js reset-password [username])
//
// reset-password clears the account's password and ends all of its sessions. It cannot print a setup
// code: the code lives only in the running server's memory. The server notices the cleared password
// (on its next health check, within 30 seconds, or admin page request) and prints a new setup code to
// its log. Without a username it resets the first admin account.

const fs = require('fs');
const path = require('path');

function usage() {
  console.log('Usage: mc-mod-hub reset-password [username]');
  process.exit(2);
}

// docker exec runs as root by default. Become the owner of the database first, so any file SQLite
// creates (the -wal and -shm files) stays writable for the server, which runs as PUID:PGID.
function dropRoot() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  let st;
  try { st = fs.statSync(path.join(dataDir, 'modhub.sqlite')); } catch { return; }
  if (st.uid === 0) return;
  process.setgid(st.gid);
  process.setuid(st.uid);
}

function resetPassword(username) {
  const { db } = require('./db');
  const user = username
    ? db.prepare('SELECT id, username FROM users WHERE username = ?').get(username)
    : db.prepare("SELECT id, username FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  if (!user) {
    console.error(username ? `No account named "${username}".` : 'No admin account found.');
    process.exit(1);
  }
  db.transaction(() => {
    db.prepare("UPDATE users SET password_hash = '' WHERE id = ?").run(user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  })();
  console.log(`The password of "${user.username}" is cleared and its sessions are ended.`);
  console.log('The server log shows a new setup code within a minute (Unraid: Docker > mc-mod-hub > Logs).');
  console.log('Open /admin.html from your local network, choose "Set a password with a setup code",');
  console.log('and enter the username, the code and a new password.');
}

const [cmd, arg] = process.argv.slice(2);
if (cmd !== 'reset-password') usage();
dropRoot();
resetPassword(arg);
