'use strict';
const crypto = require('crypto');
const { sha256, stableStringify, sign, verify } = require('./crypto');

function computeTxId(tx) {
  return sha256(
    stableStringify({ type: tx.type, from: tx.from, payload: tx.payload, timestamp: tx.timestamp, nonce: tx.nonce })
  );
}

/** Build and sign a transaction with the sender's private key. */
function createTransaction({ type, from, payload, timestamp }, privateKey) {
  // Random nonce makes every transaction unique, even identical actions in the same millisecond.
  const body = { type, from, payload, timestamp, nonce: crypto.randomBytes(8).toString('hex') };
  const id = computeTxId(body);
  return { id, ...body, signature: sign(privateKey, id) };
}

function verifyTransaction(tx, publicKey) {
  if (!tx || typeof tx !== 'object') return { ok: false, reason: 'Malformed transaction' };
  if (computeTxId(tx) !== tx.id) return { ok: false, reason: 'Transaction hash mismatch (contents altered)' };
  if (!publicKey) return { ok: false, reason: `Unknown signer "${tx.from}"` };
  if (!verify(publicKey, tx.id, tx.signature)) return { ok: false, reason: 'Invalid digital signature' };
  return { ok: true };
}

module.exports = { computeTxId, createTransaction, verifyTransaction };
