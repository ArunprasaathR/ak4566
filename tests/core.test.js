'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const config = require('../src/config');
const gs1 = require('../src/tagging/gs1');
const codes = require('../src/tagging/codes');
const { Ledger, replay } = require('../src/blockchain/ledger');
const { generateKeyPair } = require('../src/blockchain/crypto');
const { computeTxId } = require('../src/blockchain/transaction');
const { SupplyChainService } = require('../src/services/supplyChain');
const { ContractError } = require('../src/contracts/compliance');
const { computeAnalytics } = require('../src/services/analytics');

const D = config.DAY;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Small in-memory network with a controllable clock. */
function network() {
  let clock = Date.now() - 200 * D;
  const wallets = { system: generateKeyPair(), participants: {} };
  const ledger = new Ledger({ difficulty: 1 });
  ledger.initGenesis(wallets.system, clock);
  const svc = new SupplyChainService({ ledger, wallets, clock: () => clock });
  const reg = (name, role, extra = {}) =>
    svc.registerParticipant('SYSTEM', { name, role, licenseNo: `LIC-${name}`, licenseExpiry: day(Date.now() + 400 * D), location: 'Testville', username: name.toLowerCase(), password: 'secret1', ...extra }).participant.id;
  const ids = {
    reg: reg('Reg', 'REGULATOR'),
    mfr: reg('Mfr', 'MANUFACTURER', { companyPrefix: '8901111' }),
    dst: reg('Dst', 'DISTRIBUTOR'),
    phr: reg('Phr', 'PHARMACY'),
    phr2: reg('Phr2', 'PHARMACY'),
  };
  const advance = (days) => (clock += days * D);
  const create = (extra = {}) =>
    svc.createBatch(ids.mfr, {
      productName: 'Testamol', genericName: 'Paracetamol', strength: '500 mg', dosageForm: 'Tablet', itemReference: '12345',
      quantity: 100, mfgDate: day(clock - D), expiryDate: day(clock + 365 * D), storageMin: 15, storageMax: 25, ...extra,
    }).batch.batchId;
  return { svc, ledger, ids, advance, create, wallets };
}

const rejects = (fn, code) =>
  assert.throws(fn, (e) => e instanceof ContractError && (!code || e.code === code));

test('GS1: GTIN check digit and SGTIN-96 match the GS1 reference vector', () => {
  assert.equal(gs1.gs1CheckDigit('8061414112345'), '8');
  assert.equal(gs1.encodeSgtin96({ gtin: '80614141123458', companyPrefixLength: 7, serial: 6789, filter: 3 }), '3074257BF7194E4000001A85');
  const tag = gs1.decodeSgtin96('3074257BF7194E4000001A85');
  assert.equal(tag.gtin, '80614141123458');
  assert.equal(tag.uri, 'urn:epc:id:sgtin:0614141.812345.6789');
  assert.throws(() => gs1.decodeSgtin96('ZZ'));
});

test('full lifecycle: create → ship → receive → dispense, then consumer verifies genuine', () => {
  const { svc, ids, advance, create, ledger } = network();
  const id = create();
  advance(1);
  svc.ship(ids.mfr, id, { to: ids.dst, temperature: 20, location: 'Factory' });
  advance(1);
  svc.receive(ids.dst, id, { temperature: 21, location: 'Hub' });
  advance(1);
  svc.ship(ids.dst, id, { to: ids.phr, temperature: 20, location: 'Hub' });
  advance(1);
  svc.receive(ids.phr, id, { temperature: 20, location: 'Shop' });
  advance(1);
  svc.dispense(ids.phr, id, { count: 3 });
  assert.equal(svc.state.batches.get(id).dispensedCount, 3);
  const key = svc.privateKeyFor(ids.mfr);
  const r = svc.verify(codes.signCode('PHU1', codes.unitIdFor(id, 2), key), { location: 'Testville' });
  assert.equal(r.result, 'GENUINE');
  assert.equal(r.journey.length, 6);
  assert.ok(ledger.verifyIntegrity().valid);
});

test('smart contract blocks unauthorised custody, illegal paths and records violations on-chain', () => {
  const { svc, ids, create } = network();
  const id = create();
  rejects(() => svc.ship(ids.dst, id, { to: ids.phr, temperature: 20, location: 'Plant' }), 'UNAUTHORIZED_CUSTODY');
  rejects(() => svc.ship(ids.mfr, id, { to: ids.phr, temperature: 20, location: 'Plant' }), 'INVALID_FLOW');
  rejects(() => svc.ship(ids.mfr, id, { to: ids.dst, temperature: 40, location: 'Plant' }), 'TEMPERATURE_EXCURSION');
  assert.equal(svc.state.violations.length, 3);
  assert.equal(svc.state.batches.get(id).status, 'ACTIVE');
});

test('cold-chain excursion on arrival quarantines; regulator release restores', () => {
  const { svc, ids, create, advance } = network();
  const id = create({ storageMin: 2, storageMax: 8 });
  svc.ship(ids.mfr, id, { to: ids.dst, temperature: 5, location: 'Factory' });
  advance(1);
  svc.receive(ids.dst, id, { temperature: 12, location: 'Hub' });
  assert.equal(svc.state.batches.get(id).status, 'QUARANTINED');
  rejects(() => svc.ship(ids.dst, id, { to: ids.phr, temperature: 5, location: 'Hub' }), 'QUARANTINED_PRODUCT');
  svc.release(ids.reg, id, 'Reviewed data logger');
  assert.equal(svc.state.batches.get(id).status, 'ACTIVE');
});

test('expiry is enforced automatically and expired / recalled stock cannot be sold', () => {
  const { svc, ids, create, advance } = network();
  rejects(() => create({ expiryDate: day(Date.now() - 150 * D) }), 'SHELF_LIFE');
  const id = create({ expiryDate: day(Date.now() - 200 * D + 120 * D) });
  svc.ship(ids.mfr, id, { to: ids.dst, temperature: 20, location: 'Factory' });
  advance(1);
  svc.receive(ids.dst, id, { temperature: 20, location: 'Hub' });
  svc.ship(ids.dst, id, { to: ids.phr, temperature: 20, location: 'Hub' });
  svc.receive(ids.phr, id, { temperature: 20, location: 'Shop' });
  advance(130);
  rejects(() => svc.dispense(ids.phr, id, { count: 1 }), 'EXPIRED_PRODUCT');
  assert.deepEqual(svc.expirySweep(), [id]);
  assert.equal(svc.state.batches.get(id).status, 'EXPIRED');

  const id2 = create();
  svc.recall(ids.reg, id2, 'Contamination');
  rejects(() => svc.ship(ids.mfr, id2, { to: ids.dst, temperature: 20, location: 'Factory' }), 'RECALLED_PRODUCT');
  const r = svc.verify(codes.signCode('PHU1', codes.unitIdFor(id2, 1), svc.privateKeyFor(ids.mfr)));
  assert.equal(r.result, 'UNSAFE');
});

test('licence expiry and duplicate dispensing are blocked', () => {
  const { svc, ids, create, advance } = network();
  const id = create();
  svc.ship(ids.mfr, id, { to: ids.dst, temperature: 20, location: 'Factory' });
  svc.receive(ids.dst, id, { temperature: 20, location: 'Hub' });
  svc.setLicense(ids.reg, ids.phr2, { licenseExpiry: day(Date.now() + 400 * D), active: false });
  rejects(() => svc.ship(ids.dst, id, { to: ids.phr2, temperature: 20, location: 'Hub' }), 'UNLICENSED_PARTY');
  svc.ship(ids.dst, id, { to: ids.phr, temperature: 20, location: 'Hub' });
  svc.receive(ids.phr, id, { temperature: 20, location: 'Shop' });
  advance(1);
  svc.dispense(ids.phr, id, { serials: [5] });
  rejects(() => svc.dispense(ids.phr, id, { serials: [5] }), 'DUPLICATE_DISPENSE');
});

test('consumer verification flags forged, unknown, diverted and cloned codes', () => {
  const { svc, ids, create } = network();
  const id = create();
  const key = svc.privateKeyFor(ids.mfr);
  const otherKey = generateKeyPair().privateKey;
  assert.equal(svc.verify(codes.signCode('PHU1', codes.unitIdFor(id, 1), otherKey)).result, 'COUNTERFEIT');
  assert.equal(svc.verify(codes.signCode('PHU1', codes.unitIdFor('NOPE-123456', 1), key)).result, 'COUNTERFEIT');
  assert.equal(svc.verify(codes.signCode('PHU1', codes.unitIdFor(id, 999), key)).result, 'COUNTERFEIT');
  assert.equal(svc.verify('random text').result, 'COUNTERFEIT');
  const code = codes.signCode('PHU1', codes.unitIdFor(id, 2), key);
  assert.equal(svc.verify(code).result, 'SUSPICIOUS'); // still at manufacturer → diverted
  // URL form is accepted too
  assert.equal(svc.verify(codes.verificationUrl('http://x', code)).kind, 'UNIT');
  const results = ['Delhi', 'Agra', 'Kochi'].map((c) => svc.verify(code, { location: c }));
  assert.ok(results[2].reasons.some((r) => /copied/.test(r)));
  const a = computeAnalytics(svc);
  assert.equal(a.kpis.counterfeitScans, 4);
});

test('tampering with any record is detected by chain replay', () => {
  const { svc, ids, create, ledger } = network();
  const id = create();
  svc.ship(ids.mfr, id, { to: ids.dst, temperature: 20, location: 'Factory' });
  const blocks = JSON.parse(JSON.stringify(ledger.chain));
  assert.ok(replay(blocks).ok);

  const t1 = JSON.parse(JSON.stringify(blocks));
  t1[t1.length - 1].transactions[0].payload.temperature = 5;
  assert.match(replay(t1).error, /altered/);

  const t2 = JSON.parse(JSON.stringify(blocks));
  const tx = t2[t2.length - 1].transactions[0];
  tx.payload.temperature = 5;
  tx.id = computeTxId(tx);
  assert.equal(replay(t2).ok, false);

  const t3 = JSON.parse(JSON.stringify(blocks));
  t3.splice(3, 1);
  assert.equal(replay(t3).ok, false);

  const l2 = new Ledger({ difficulty: 1 });
  assert.throws(() => l2.load(t1), /integrity failure/);
});

test('replay of a persisted chain rebuilds identical world state', () => {
  const { svc, ids, create, ledger } = network();
  const id = create();
  svc.ship(ids.mfr, id, { to: ids.dst, temperature: 20, location: 'Factory' });
  const l2 = new Ledger({ difficulty: 1 });
  l2.load(JSON.parse(JSON.stringify(ledger.chain)));
  assert.deepEqual(l2.state.batches.get(id), svc.state.batches.get(id));
  assert.equal(l2.state.participants.size, 5);
});
