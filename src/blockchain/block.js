'use strict';
const { sha256, stableStringify } = require('./crypto');

function merkleRoot(ids) {
  if (!ids.length) return sha256('');
  let level = ids.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      next.push(sha256(left + right));
    }
    level = next;
  }
  return level[0];
}

function computeBlockHash(block) {
  return sha256(
    stableStringify({
      index: block.index,
      timestamp: block.timestamp,
      previousHash: block.previousHash,
      merkleRoot: block.merkleRoot,
      nonce: block.nonce,
      difficulty: block.difficulty,
    })
  );
}

/** Proof-of-work: find a nonce whose block hash starts with `difficulty` zeros. */
function mineBlock({ index, timestamp, previousHash, transactions, difficulty }) {
  const header = {
    index,
    timestamp,
    previousHash,
    merkleRoot: merkleRoot(transactions.map((t) => t.id)),
    difficulty,
  };
  const target = '0'.repeat(difficulty);
  let nonce = 0;
  let hash = computeBlockHash({ ...header, nonce });
  while (!hash.startsWith(target)) {
    nonce += 1;
    hash = computeBlockHash({ ...header, nonce });
  }
  return { ...header, nonce, hash, transactions };
}

/** Structural checks for a single block relative to its predecessor. */
function validateBlockStructure(block, previous) {
  if (computeBlockHash(block) !== block.hash) return 'Block hash does not match its contents';
  if (!block.hash.startsWith('0'.repeat(block.difficulty))) return 'Block does not satisfy proof-of-work';
  if (merkleRoot(block.transactions.map((t) => t.id)) !== block.merkleRoot) return 'Merkle root mismatch';
  if (previous) {
    if (block.index !== previous.index + 1) return 'Block index out of sequence';
    if (block.previousHash !== previous.hash) return 'Previous-hash link broken';
    if (block.timestamp < previous.timestamp) return 'Block timestamp earlier than previous block';
  } else if (block.index !== 0 || block.previousHash !== '0'.repeat(64)) {
    return 'Invalid genesis block';
  }
  for (const tx of block.transactions) {
    if (tx.timestamp > block.timestamp) return `Transaction ${tx.id.slice(0, 12)} is newer than its block`;
  }
  return null;
}

module.exports = { merkleRoot, computeBlockHash, mineBlock, validateBlockStructure };
