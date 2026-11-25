// Downloads a mod file into the mods folder. The URL can come from the browser (CurseForge, Spigot and
// update requests), so it is checked before anything is fetched:
//   * http(s) only, host must be a known mod host (ALLOWED_HOST_SUFFIXES);
//   * every redirect hop must resolve to a public internet address (no LAN, loopback, cloud metadata);
//   * size cap, streamed to a temp file, must be a zip/jar, then renamed into place (atomic).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const crypto = require('crypto');
const fetch = require('node-fetch');

const ALLOWED_HOST_SUFFIXES = [
  'modrinth.com', 'forgecdn.net', 'curseforge.com', 'papermc.io',
  'spiget.org', 'spigotmc.org', 'github.com', 'githubusercontent.com'
];
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 60000;
const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._+()\[\]-]{0,200}\.jar$/i;

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::' || l.startsWith('fe80') || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('ff')) return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    return m ? isPrivateIp(m[1]) : false;
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n))) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || a >= 224;
}

function hostAllowed(hostname) {
  const h = hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some(s => h === s || h.endsWith('.' + s));
}

async function assertPublic(u) {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error('Download host could not be resolved');
  if (addrs.some(a => isPrivateIp(a.address))) throw new Error('Download host is not a public internet address');
}

/** Returns a safe plain filename ending in .jar, or throws. */
function safeJarName(filename) {
  const name = path.basename(String(filename || ''));
  if (!FILENAME_RE.test(name) || name.includes('..')) throw new Error('Invalid filename: only plain .jar names are allowed');
  return name;
}

function checkInitialUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('Invalid download URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Download URL must be http or https');
  if (!hostAllowed(u.hostname)) throw new Error(`Download host not allowed: ${u.hostname}`);
  return u;
}

async function openStream(rawUrl) {
  let u = checkInitialUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(u);
    const res = await fetch(u.toString(), { redirect: 'manual', timeout: TIMEOUT_MS });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      res.body.destroy();
      if (!loc) throw new Error('Download redirect without a target');
      u = new URL(loc, u);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Download redirect to a non-http URL');
      continue;
    }
    if (!res.ok) { res.body.destroy(); throw new Error(`Download failed: ${res.status}`); }
    return res;
  }
  throw new Error('Too many download redirects');
}

async function downloadToDir(dir, filename, url) {
  const safeName = safeJarName(filename);
  const res = await openStream(url);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_BYTES) { res.body.destroy(); throw new Error('File too large'); }

  const tmp = path.join(dir, `.${safeName}.${crypto.randomBytes(6).toString('hex')}.part`);
  const out = fs.createWriteStream(tmp, { flags: 'wx' });
  let total = 0;
  let head = Buffer.alloc(0);
  try {
    await new Promise((resolve, reject) => {
      res.body.on('data', chunk => {
        total += chunk.length;
        if (head.length < 4) head = Buffer.concat([head, chunk]).subarray(0, 4);
        if (total > MAX_BYTES) { res.body.destroy(new Error('File too large')); return; }
        if (!out.write(chunk)) { res.body.pause(); out.once('drain', () => res.body.resume()); }
      });
      res.body.on('end', () => out.end(resolve));
      res.body.on('error', reject);
      out.on('error', reject);
    });
    // A jar is a zip: it starts with "PK\x03\x04" (or "PK\x05\x06" for an empty archive).
    if (total < 22 || head[0] !== 0x50 || head[1] !== 0x4b) throw new Error('Downloaded file is not a valid .jar');
    await fsp.rename(tmp, path.join(dir, safeName));
    return safeName;
  } catch (e) {
    out.destroy();
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}

module.exports = { downloadToDir, safeJarName, hostAllowed, isPrivateIp, FILENAME_RE };
