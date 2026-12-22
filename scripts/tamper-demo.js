'use strict';
/**
 * Demonstrates tamper detection WITHOUT modifying the real data:
 * loads a copy of the chain in memory, alters records the way an attacker
 * would, and shows that full re-validation catches every change.
 */
const config = require('../src/config');
const { loadJSON, paths } = require('../src/storage');
const { replay } = require('../src/blockchain/ledger');
const { computeBlockHash, mineBlock } = require('../src/blockchain/block');

const file = paths(config.DATA_DIR).chain;
const original = loadJSON(file);
if (!original) {
  console.error('No chain found. Start the server or run "npm run seed" first.');
  process.exit(1);
}
const clone = () => JSON.parse(JSON.stringify(original));
const report = (title, blocks) => {
  const r = replay(blocks);
  console.log(`\n▶ ${title}`);
  console.log(r.ok ? '  ✔ chain valid' : `  ✖ REJECTED at block #${r.blockIndex}: ${r.error}`);
};

report('Original chain', original);

// 1. Change a recorded temperature to hide a cold-chain breach.
{
  const chain = clone();
  const block = chain.find((b) => b.transactions.some((t) => t.type === 'RECEIVE'));
  block.transactions.find((t) => t.type === 'RECEIVE').payload.temperature = 5;
  report(`Attack 1: edit RECEIVE temperature in block #${block.index}`, chain);
}

// 2. Same edit but the attacker also recomputes the tx id, Merkle root and re-mines that block.
{
  const chain = clone();
  const idx = chain.findIndex((b) => b.transactions.some((t) => t.type === 'CREATE_BATCH'));
  const tx = chain[idx].transactions[0];
  tx.payload.expiryDate = '2035-01-01';
  const { computeTxId } = require('../src/blockchain/transaction');
  tx.id = computeTxId(tx);
  chain[idx] = mineBlock({ index: idx, timestamp: chain[idx].timestamp, previousHash: chain[idx].previousHash, transactions: [tx], difficulty: chain[idx].difficulty });
  report(`Attack 2: extend expiry date in block #${idx} and re-mine it`, chain);
}

// 3. Delete a block (e.g. hide a recall).
{
  const chain = clone();
  const idx = chain.findIndex((b) => b.transactions.some((t) => t.type === 'RECALL'));
  if (idx > 0) {
    chain.splice(idx, 1);
    report(`Attack 3: delete the RECALL block #${idx}`, chain);
  }
}

// 4. Forge a transaction signed with someone else's identity.
{
  const chain = clone();
  const last = chain[chain.length - 1];
  const fake = JSON.parse(JSON.stringify(last.transactions[0]));
  fake.from = 'REG-001';
  fake.type = 'RELEASE';
  fake.payload = { batchId: 'ANY', reason: 'forged' };
  chain.push({ ...last, index: last.index + 1, previousHash: last.hash, transactions: [fake] });
  chain[chain.length - 1].hash = computeBlockHash(chain[chain.length - 1]);
  report('Attack 4: append a transaction impersonating the regulator', chain);
}
console.log('\nThe real data file was not modified.\n');
