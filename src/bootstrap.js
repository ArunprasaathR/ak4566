'use strict';
const fs = require('fs');
const config = require('./config');
const { Ledger } = require('./blockchain/ledger');
const { SupplyChainService } = require('./services/supplyChain');
const { loadJSON, saveJSON, paths } = require('./storage');
const { seedDemoData } = require('./seed');

/** Load the persisted blockchain (seeding demo data on first run) and build the service. */
function openSystem({ dataDir = config.DATA_DIR, difficulty = config.DIFFICULTY, log = console.log } = {}) {
  const p = paths(dataDir);
  if (!fs.existsSync(p.chain) || !fs.existsSync(p.wallets)) {
    log('No blockchain found – generating demo network (this takes a few seconds)...');
    seedDemoData({ dataDir, difficulty, log });
  }
  const wallets = loadJSON(p.wallets);
  const blocks = loadJSON(p.chain);
  const ledger = new Ledger({ difficulty, onBlock: (_block, l) => saveJSON(p.chain, l.chain) });
  ledger.load(blocks); // throws if any block or transaction was tampered with
  const service = new SupplyChainService({ ledger, wallets, onWalletsChange: (w) => saveJSON(p.wallets, w) });
  return { ledger, service };
}

module.exports = { openSystem };
