'use strict';
const path = require('path');
const os = require('os');
const express = require('express');
const config = require('./src/config');
const { openSystem } = require('./src/bootstrap');
const { createApiRouter } = require('./src/api');

function createServer(system) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }));
  app.use('/api', createApiRouter(system));
  app.get('/vendor/chart.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js')));
  app.get('/vendor/jsQR.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'jsqr', 'dist', 'jsQR.js')));
  app.use(express.static(path.join(__dirname, 'public')));
  return app;
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

if (require.main === module) {
  let system;
  try {
    system = openSystem();
  } catch (e) {
    console.error(`\n✖ ${e.message}`);
    console.error('  The stored blockchain failed verification. Run "npm run seed" to rebuild the demo network.\n');
    process.exit(1);
  }
  const { ledger, service } = system;

  // Smart-contract automation: expire batches past their expiry date.
  const sweep = () => {
    try {
      const expired = service.expirySweep();
      if (expired.length) console.log(`Smart contract expired ${expired.length} batch(es): ${expired.join(', ')}`);
    } catch (e) {
      console.error('Expiry sweep failed:', e.message);
    }
  };
  sweep();
  setInterval(sweep, config.EXPIRY_SWEEP_INTERVAL_MS).unref();

  createServer(system).listen(config.PORT, () => {
    console.log(`\nPharmaChain running – ${ledger.chain.length} blocks, ${ledger.txIndex.size} transactions verified.`);
    console.log(`  Local:    http://localhost:${config.PORT}`);
    for (const ip of lanAddresses()) console.log(`  Network:  http://${ip}:${config.PORT}`);
    console.log('');
  });
}

module.exports = { createServer };
