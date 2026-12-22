'use strict';
const express = require('express');
const config = require('./config');
const { SessionStore, requireAuth, bearer } = require('./auth');
const { computeAnalytics } = require('./services/analytics');
const { ContractError } = require('./contracts/compliance');

function baseUrl(req) {
  return process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
}

function blockSummary(block) {
  return {
    index: block.index,
    hash: block.hash,
    previousHash: block.previousHash,
    merkleRoot: block.merkleRoot,
    timestamp: block.timestamp,
    nonce: block.nonce,
    difficulty: block.difficulty,
    txCount: block.transactions.length,
    types: block.transactions.map((t) => t.type),
  };
}

function createApiRouter({ service, ledger }) {
  const router = express.Router();
  const sessions = new SessionStore();
  const auth = (roles) => requireAuth(sessions, service, roles);
  const result = ({ tx, block }) => ({ txId: tx.id, blockIndex: block.index, blockHash: block.hash });

  // ------------------------------------------------------------ auth
  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    const participant = service.authenticate(username, password);
    if (!participant) return res.status(401).json({ error: 'Invalid username or password' });
    res.json({ token: sessions.create(participant.id), participant: service.publicParticipant(participant) });
  });
  router.post('/auth/logout', (req, res) => {
    sessions.destroy(bearer(req));
    res.json({ ok: true });
  });
  router.get('/auth/me', auth(), (req, res) => res.json({ participant: service.publicParticipant(req.participant) }));

  // ------------------------------------------------------------ participants
  router.get('/participants', (req, res) => {
    res.json([...service.state.participants.values()].map((p) => service.publicParticipant(p)));
  });
  router.post('/participants', auth(), (req, res) => {
    const out = service.registerParticipant(req.participant.id, req.body || {});
    res.status(201).json({ participant: service.publicParticipant(out.participant), ...result(out) });
  });
  router.post('/participants/:id/license', auth(), (req, res) => {
    const out = service.setLicense(req.participant.id, req.params.id, req.body || {});
    res.json({ participant: service.publicParticipant(service.participant(req.params.id)), ...result(out) });
  });

  // ------------------------------------------------------------ batches
  router.get('/batches', (req, res) => {
    const { scope, status, q } = req.query;
    let me = null;
    if (scope === 'mine' || scope === 'incoming') {
      const id = sessions.resolve(bearer(req));
      me = id && service.state.participants.get(id);
      if (!me) return res.status(401).json({ error: 'Please sign in' });
    }
    let list = [...service.state.batches.values()];
    if (scope === 'mine') list = list.filter((b) => b.custodianId === me.id && !b.pendingTransfer);
    if (scope === 'incoming') list = list.filter((b) => b.pendingTransfer && b.pendingTransfer.to === me.id);
    if (scope === 'outgoing') {
      const id = sessions.resolve(bearer(req));
      list = list.filter((b) => b.pendingTransfer && b.pendingTransfer.from === id);
    }
    if (status) list = list.filter((b) => b.status === status);
    if (q) {
      const needle = String(q).toLowerCase();
      list = list.filter((b) => [b.batchId, b.productName, b.genericName, b.gtin, b.epc].some((v) => String(v).toLowerCase().includes(needle)));
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    res.json(list.map((b) => service.describeBatch(b, { withHistory: false })));
  });
  router.get('/batches/:id', (req, res) => res.json(service.describeBatch(service.batch(req.params.id))));
  router.post('/batches', auth(), (req, res) => {
    const out = service.createBatch(req.participant.id, req.body || {});
    res.status(201).json({ batch: service.describeBatch(out.batch), ...result(out) });
  });
  router.post('/batches/:id/ship', auth(), (req, res) => res.json(result(service.ship(req.participant.id, req.params.id, req.body || {}))));
  router.post('/batches/:id/receive', auth(), (req, res) => res.json(result(service.receive(req.participant.id, req.params.id, req.body || {}))));
  router.post('/batches/:id/dispense', auth(), (req, res) => res.json(result(service.dispense(req.participant.id, req.params.id, req.body || {}))));
  router.post('/batches/:id/recall', auth(), (req, res) => res.json(result(service.recall(req.participant.id, req.params.id, (req.body || {}).reason))));
  router.post('/batches/:id/release', auth(), (req, res) => res.json(result(service.release(req.participant.id, req.params.id, (req.body || {}).reason))));
  router.get('/batches/:id/label', async (req, res) => res.json(await service.batchLabel(req.params.id, baseUrl(req))));
  router.get('/batches/:id/units', auth(), async (req, res) => {
    const batch = service.batch(req.params.id);
    const me = req.participant;
    if (me.role !== 'REGULATOR' && me.id !== batch.manufacturerId && me.id !== batch.custodianId) {
      return res.status(403).json({ error: 'Only the manufacturer, current custodian or regulator can print unit labels' });
    }
    res.json(await service.unitLabels(req.params.id, baseUrl(req), Number(req.query.offset) || 0, Number(req.query.limit) || 24));
  });

  // ------------------------------------------------------------ RFID & verification
  router.get('/rfid/:epc', (req, res) => res.json(service.rfidLookup(req.params.epc)));
  router.post('/verify', (req, res) => {
    const { code, location } = req.body || {};
    res.json(service.verify(code, { location }));
  });

  router.get('/demo/codes', (req, res) => {
    if (process.env.DEMO_MODE === 'false') return res.status(404).json({ error: 'Demo mode disabled' });
    res.json(service.demoCodes(baseUrl(req)));
  });

  // ------------------------------------------------------------ blockchain explorer
  router.get('/chain/stats', (req, res) => {
    const last = ledger.lastBlock;
    res.json({ height: ledger.chain.length, transactions: ledger.txIndex.size, difficulty: ledger.difficulty, lastBlock: blockSummary(last), network: service.state.network });
  });
  router.get('/chain/blocks', (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const before = req.query.before !== undefined ? Number(req.query.before) : ledger.chain.length;
    const start = Math.max(0, before - limit);
    res.json(ledger.chain.slice(start, before).reverse().map(blockSummary));
  });
  router.get('/chain/blocks/:index', (req, res) => {
    const block = ledger.chain[Number(req.params.index)];
    if (!block) return res.status(404).json({ error: 'Block not found' });
    res.json(block);
  });
  router.get('/chain/tx/:id', (req, res) => {
    const found = ledger.findTransaction(req.params.id);
    if (!found) return res.status(404).json({ error: 'Transaction not found' });
    res.json(found);
  });
  router.get('/chain/verify', (req, res) => res.json(ledger.verifyIntegrity()));

  // ------------------------------------------------------------ analytics
  router.get('/analytics', (req, res) => res.json(computeAnalytics(service, { days: Math.min(120, Number(req.query.days) || 30) })));
  router.get('/violations', (req, res) =>
    res.json([...service.state.violations].reverse().map((v) => ({ ...v, actorName: service.name(v.actorId) }))));
  router.get('/scans', (req, res) => res.json([...service.state.scans].reverse().slice(0, Number(req.query.limit) || 100)));
  router.get('/config', (req, res) =>
    res.json({
      roles: config.ROLES,
      allowedFlows: config.ALLOWED_FLOWS,
      rules: {
        minShelfLifeAtReleaseDays: config.MIN_SHELF_LIFE_AT_RELEASE_DAYS,
        minShelfLifeForShipmentDays: config.MIN_SHELF_LIFE_FOR_SHIPMENT_DAYS,
        maxUnitsPerDispense: config.MAX_UNITS_PER_DISPENSE,
        cloneScanThreshold: config.CLONE_SCAN_THRESHOLD,
        cloneLocationThreshold: config.CLONE_LOCATION_THRESHOLD,
      },
    }));

  // ------------------------------------------------------------ errors
  router.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (err instanceof ContractError) {
      return res.status(422).json({ error: err.message, code: err.code, violationLogged: !!err.violationLogged });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return router;
}

module.exports = { createApiRouter };
