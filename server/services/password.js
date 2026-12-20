const crypto = require('crypto');

// Password formats from MC Mod Hub 1.10 and 1.11, kept only so existing installs can migrate to the
// AoN Sign-In Spec (argon2id, server/lib/aon-signin). New hashes are never made here.
//
//   "scrypt$<salt hex>$<hash hex>"   Node scryptSync defaults: N=16384 (ln=14), r=8, p=1, 64-byte key
//   bare SHA-256 hex (64 chars)       unsalted, from versions before 1.10
//
// The scrypt format is converted to the spec's "$scrypt$ln=14,r=8,p=1$<salt>$<key>" string (S-PASS-2),
// so the shared verify() reads it. Unsalted SHA-256 has no spec format: verifyStored() checks it here.
// Both are re-hashed to argon2id at the next successful sign-in (S-PASS-3).

const OLD_SCRYPT = /^scrypt\$([0-9a-f]+)\$([0-9a-f]+)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

function isLegacySha256(stored) {
  return SHA256_HEX.test(stored || '');
}

function safeEqual(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Synchronous check against an old-format hash. Used once, while migrating, to find passwords that
// must not be carried over (the old default "admin", or the plain-text ADMIN_PASSWORD).
function matchesOldHash(pw, stored) {
  if (typeof pw !== 'string' || !stored) return false;
  if (isLegacySha256(stored)) {
    return safeEqual(crypto.createHash('sha256').update(pw).digest(), Buffer.from(stored, 'hex'));
  }
  const m = OLD_SCRYPT.exec(stored);
  if (!m) return false;
  const want = Buffer.from(m[2], 'hex');
  if (want.length === 0) return false;
  return safeEqual(crypto.scryptSync(pw, Buffer.from(m[1], 'hex'), want.length), want);
}

const b64 = (buf) => buf.toString('base64').replace(/=+$/, '');

// "scrypt$<salt hex>$<hash hex>" -> "$scrypt$ln=14,r=8,p=1$<salt b64>$<key b64>", or null.
function toSpecScrypt(stored) {
  const m = OLD_SCRYPT.exec(stored || '');
  if (!m) return null;
  return `$scrypt$ln=14,r=8,p=1$${b64(Buffer.from(m[1], 'hex'))}$${b64(Buffer.from(m[2], 'hex'))}`;
}

// Checks pw against a stored hash: anything the shared module reads, plus unsalted SHA-256.
// Returns { ok, needsRehash } like signin.verify.
async function verifyStored(signin, pw, stored) {
  if (isLegacySha256(stored)) {
    if (typeof pw !== 'string') return { ok: false, needsRehash: false };
    const ok = safeEqual(crypto.createHash('sha256').update(pw).digest(), Buffer.from(stored, 'hex'));
    return { ok, needsRehash: ok };
  }
  return signin.verify(pw, stored);
}

module.exports = { isLegacySha256, matchesOldHash, toSpecScrypt, verifyStored };
