const crypto = require('crypto');

// New hashes: "scrypt$<salt hex>$<hash hex>". Old installs stored a bare
// unsalted SHA-256 hex digest (64 chars); those still verify, and the login
// route upgrades them to scrypt on the next successful login.
const KEYLEN = 64;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function isLegacyHash(stored) {
  return /^[0-9a-f]{64}$/.test(stored || '');
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function verifyPassword(pw, stored) {
  if (!stored) return false;
  if (isLegacyHash(stored)) {
    return safeEqual(crypto.createHash('sha256').update(String(pw)).digest('hex'), stored);
  }
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(String(pw), Buffer.from(parts[1], 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

module.exports = { hashPassword, verifyPassword, isLegacyHash };
