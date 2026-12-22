'use strict';
const crypto = require('crypto');

const CURVE = 'secp256k1';

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** Deterministic JSON serialisation (sorted keys) so hashes are reproducible. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return (
    '{' +
    Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableStringify(value[k]))
      .join(',') +
    '}'
  );
}

function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: CURVE,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

function sign(privateKey, message) {
  return crypto
    .sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
}

function verify(publicKey, message, signature) {
  try {
    return crypto.verify(
      'sha256',
      Buffer.from(message),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(String(signature), 'base64url')
    );
  } catch {
    return false;
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function checkPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = {
  sha256,
  stableStringify,
  generateKeyPair,
  sign,
  verify,
  hashPassword,
  checkPassword,
  randomToken,
};
