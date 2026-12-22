'use strict';
/**
 * Signed product codes printed as QR codes.
 *   Unit label :  PHU1.<unitId>.<signature>
 *   Batch label:  PHB1.<batchId>.<signature>
 * The signature is an ECDSA (secp256k1) signature made with the manufacturer's
 * private key, so anyone holding the on-chain public key can detect forged labels.
 */
const QRCode = require('qrcode');
const { sign, verify } = require('../blockchain/crypto');

const UNIT_PREFIX = 'PHU1';
const BATCH_PREFIX = 'PHB1';

function unitIdFor(batchId, serial) {
  return `${batchId}-U${String(serial).padStart(6, '0')}`;
}

function parseUnitId(unitId) {
  const m = /^(.+)-U(\d{6})$/.exec(unitId);
  return m ? { batchId: m[1], serial: Number(m[2]) } : null;
}

function signCode(prefix, id, privateKey) {
  return `${prefix}.${id}.${sign(privateKey, `${prefix}|${id}`)}`;
}

function verifyCodeSignature(prefix, id, signature, publicKey) {
  return verify(publicKey, `${prefix}|${id}`, signature);
}

/** Accepts a raw code or a verification URL containing ?code=... */
function extractCode(input) {
  const raw = String(input || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      const c = new URL(raw).searchParams.get('code');
      if (c) return c.trim();
    } catch {
      /* fall through */
    }
  }
  return raw;
}

function parseCode(code) {
  const parts = code.split('.');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  const [prefix, id, signature] = parts;
  if (prefix === UNIT_PREFIX) {
    const unit = parseUnitId(id);
    return unit ? { kind: 'UNIT', prefix, id, signature, ...unit } : null;
  }
  if (prefix === BATCH_PREFIX) return { kind: 'BATCH', prefix, id, signature, batchId: id };
  return null;
}

function verificationUrl(baseUrl, code) {
  return `${baseUrl.replace(/\/$/, '')}/verify.html?code=${encodeURIComponent(code)}`;
}

function qrDataUrl(text, width = 220) {
  return QRCode.toDataURL(text, { errorCorrectionLevel: 'M', margin: 1, width });
}

module.exports = {
  UNIT_PREFIX,
  BATCH_PREFIX,
  unitIdFor,
  parseUnitId,
  signCode,
  verifyCodeSignature,
  extractCode,
  parseCode,
  verificationUrl,
  qrDataUrl,
};
