'use strict';
const config = require('../src/config');
const { seedDemoData } = require('../src/seed');

const started = Date.now();
console.log('Building demo PharmaChain network...');
const { ledger, service, people, password } = seedDemoData({ dataDir: config.DATA_DIR });
const s = service.state;
console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(`  Blocks: ${ledger.chain.length}  Batches: ${s.batches.size}  Scans: ${s.scans.length}  Violations: ${s.violations.length}`);
console.log(`\nDemo accounts (password for all: ${password}):`);
for (const p of people) console.log(`  ${p.username.padEnd(13)} ${p.role.padEnd(13)} ${p.name}`);
console.log('');
