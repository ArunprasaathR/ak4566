'use strict';
const config = require('../config');
const { WorldState } = require('../state');
const contract = require('../contracts/compliance');
const { mineBlock, validateBlockStructure } = require('./block');
const { createTransaction, verifyTransaction } = require('./transaction');

const ZERO_HASH = '0'.repeat(64);

function signerKey(state, tx) {
  if (tx.type === 'GENESIS') return tx.payload && tx.payload.systemPublicKey;
  if (tx.from === 'SYSTEM') return state.systemPublicKey;
  const p = state.participants.get(tx.from);
  return p ? p.publicKey : null;
}

/** Verify signature + run the smart contract for one transaction. */
function applyTransaction(state, txIndex, tx, blockIndex) {
  if (txIndex.has(tx.id)) throw new contract.ContractError('Duplicate transaction (replay attack)', { code: 'REPLAY' });
  const sig = verifyTransaction(tx, signerKey(state, tx));
  if (!sig.ok) throw new contract.ContractError(sig.reason, { code: 'BAD_SIGNATURE' });
  contract.execute(state, tx, { blockIndex });
  txIndex.set(tx.id, blockIndex);
}

/**
 * Re-validates an entire chain from genesis: hashes, proof-of-work, merkle
 * roots, hash links, signatures and every smart-contract rule.
 */
function replay(blocks) {
  const state = new WorldState();
  const txIndex = new Map();
  let previous = null;
  for (const block of blocks) {
    const structural = validateBlockStructure(block, previous);
    if (structural) return { ok: false, blockIndex: block.index, error: structural, state, txIndex };
    for (const tx of block.transactions) {
      try {
        applyTransaction(state, txIndex, tx, block.index);
      } catch (e) {
        return { ok: false, blockIndex: block.index, txId: tx.id, error: e.message, state, txIndex };
      }
    }
    previous = block;
  }
  if (!blocks.length) return { ok: false, blockIndex: 0, error: 'Chain is empty', state, txIndex };
  return { ok: true, state, txIndex };
}

class Ledger {
  constructor({ difficulty = config.DIFFICULTY, onBlock = null } = {}) {
    this.difficulty = difficulty;
    this.onBlock = onBlock;
    this.chain = [];
    this.state = new WorldState();
    this.txIndex = new Map();
  }

  /** Create a fresh chain whose genesis block publishes the contract authority key. */
  initGenesis(systemKeys, timestamp = Date.now()) {
    const tx = createTransaction(
      {
        type: 'GENESIS',
        from: 'SYSTEM',
        payload: { network: 'PharmaChain Track & Trace', systemPublicKey: systemKeys.publicKey },
        timestamp,
      },
      systemKeys.privateKey
    );
    const block = mineBlock({ index: 0, timestamp, previousHash: ZERO_HASH, transactions: [tx], difficulty: this.difficulty });
    this.state = new WorldState();
    this.txIndex = new Map();
    applyTransaction(this.state, this.txIndex, tx, 0);
    this.chain = [block];
    if (this.onBlock) this.onBlock(block, this);
    return block;
  }

  /** Load a persisted chain; throws if it fails validation. */
  load(blocks) {
    const result = replay(blocks);
    if (!result.ok) {
      const err = new Error(`Blockchain integrity failure at block #${result.blockIndex}: ${result.error}`);
      err.integrity = result;
      throw err;
    }
    this.chain = blocks;
    this.state = result.state;
    this.txIndex = result.txIndex;
  }

  get lastBlock() {
    return this.chain[this.chain.length - 1];
  }

  /** Execute a signed transaction through the smart contract and seal it in a new block. */
  submit(tx) {
    const index = this.chain.length;
    const previous = this.lastBlock;
    if (tx.timestamp < previous.timestamp) {
      throw new contract.ContractError('Transaction timestamp is older than the chain head', { code: 'STALE' });
    }
    // The contract validates fully before mutating state, so a rejection leaves state untouched.
    applyTransaction(this.state, this.txIndex, tx, index);
    const block = mineBlock({
      index,
      timestamp: Math.max(tx.timestamp, previous.timestamp),
      previousHash: previous.hash,
      transactions: [tx],
      difficulty: this.difficulty,
    });
    this.chain.push(block);
    if (this.onBlock) this.onBlock(block, this);
    return block;
  }

  verifyIntegrity() {
    const started = Date.now();
    const result = replay(this.chain);
    return {
      valid: result.ok,
      blocks: this.chain.length,
      transactions: result.txIndex.size,
      error: result.ok ? null : result.error,
      blockIndex: result.ok ? null : result.blockIndex,
      checkedInMs: Date.now() - started,
    };
  }

  findTransaction(txId) {
    const blockIndex = this.txIndex.get(txId);
    if (blockIndex === undefined) return null;
    const block = this.chain[blockIndex];
    return { block: { index: block.index, hash: block.hash, timestamp: block.timestamp }, tx: block.transactions.find((t) => t.id === txId) };
  }
}

module.exports = { Ledger, replay, ZERO_HASH };
