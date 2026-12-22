'use strict';
/**
 * Generates a realistic demo blockchain covering ~110 days of supply-chain
 * activity: participants, tagged batches, shipments, dispensing, a recall,
 * cold-chain quarantines, expiries, blocked compliance violations and
 * consumer scans (genuine, counterfeit and cloned).
 *
 * Every record goes through the same service + smart contract used by the
 * live application, so the generated chain is fully valid.
 */
const crypto = require('crypto');
const config = require('./config');
const { Ledger } = require('./blockchain/ledger');
const { generateKeyPair } = require('./blockchain/crypto');
const { SupplyChainService } = require('./services/supplyChain');
const { ContractError } = require('./contracts/compliance');
const codes = require('./tagging/codes');
const { saveJSON, paths, ensureDir } = require('./storage');

const H = 3600 * 1000;
const D = config.DAY;
const DEMO_PASSWORD = 'password123';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function mulberry32(seed) {
  return function rand() {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCTS = {
  'MFR-001': [
    { productName: 'Pyrexol 500', genericName: 'Paracetamol', strength: '500 mg', dosageForm: 'Tablet', itemReference: '10001', storageMin: 15, storageMax: 25, shelfMonths: 24 },
    { productName: 'Amoxisun 250', genericName: 'Amoxicillin', strength: '250 mg', dosageForm: 'Capsule', itemReference: '10002', storageMin: 15, storageMax: 25, shelfMonths: 24 },
    { productName: 'GlarSun 100', genericName: 'Insulin Glargine', strength: '100 IU/ml', dosageForm: 'Injection', itemReference: '10003', storageMin: 2, storageMax: 8, shelfMonths: 18 },
    { productName: 'Atorsun 10', genericName: 'Atorvastatin', strength: '10 mg', dosageForm: 'Tablet', itemReference: '10004', storageMin: 15, storageMax: 25, shelfMonths: 30 },
  ],
  'MFR-002': [
    { productName: 'Metcore 500', genericName: 'Metformin', strength: '500 mg', dosageForm: 'Tablet', itemReference: '20001', storageMin: 15, storageMax: 25, shelfMonths: 36 },
    { productName: 'Azicore 500', genericName: 'Azithromycin', strength: '500 mg', dosageForm: 'Tablet', itemReference: '20002', storageMin: 15, storageMax: 25, shelfMonths: 24 },
    { productName: 'HepaShield B', genericName: 'Hepatitis B Vaccine (rDNA)', strength: '20 mcg/ml', dosageForm: 'Injection', itemReference: '20003', storageMin: 2, storageMax: 8, shelfMonths: 24 },
    { productName: 'Cetricore 10', genericName: 'Cetirizine', strength: '10 mg', dosageForm: 'Tablet', itemReference: '20004', storageMin: 15, storageMax: 25, shelfMonths: 36 },
  ],
};

function seedDemoData({ dataDir = config.DATA_DIR, difficulty = config.DIFFICULTY, log = console.log } = {}) {
  const realNow = Date.now();
  const S = realNow - 110 * D; // simulation start
  const rand = mulberry32(2026);
  const between = (a, b) => a + (b - a) * rand();
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const round1 = (n) => Math.round(n * 10) / 10;

  let clock = S - 2 * D;
  const wallets = { system: generateKeyPair(), participants: {} };
  const ledger = new Ledger({ difficulty });
  ledger.initGenesis(wallets.system, clock);
  const service = new SupplyChainService({ ledger, wallets, clock: () => clock });

  // ------------------------------------------------------------ participants
  const people = [
    { username: 'regulator', name: 'Central Drug Regulatory Authority', role: 'REGULATOR', licenseNo: 'CDRA/GOV/0001', licenseExpiry: '2031-12-31', location: 'New Delhi' },
    { username: 'sunrise', name: 'Sunrise Pharmaceuticals Ltd', role: 'MANUFACTURER', licenseNo: 'MFG/TS/2019/0457', licenseExpiry: day(realNow + 800 * D), location: 'Hyderabad', companyPrefix: '8901234' },
    { username: 'medicore', name: 'Medicore Laboratories', role: 'MANUFACTURER', licenseNo: 'MFG/GJ/2017/1123', licenseExpiry: day(realNow + 600 * D), location: 'Ahmedabad', companyPrefix: '8905678' },
    { username: 'primelog', name: 'PrimeLogistics Distribution', role: 'DISTRIBUTOR', licenseNo: 'WD/MH/2020/7781', licenseExpiry: day(realNow + 700 * D), location: 'Mumbai' },
    { username: 'swiftmed', name: 'SwiftMed Distributors', role: 'DISTRIBUTOR', licenseNo: 'WD/TN/2021/3345', licenseExpiry: day(realNow + 500 * D), location: 'Chennai' },
    { username: 'healthbridge', name: 'HealthBridge Wholesale', role: 'WHOLESALER', licenseNo: 'WS/KA/2018/5521', licenseExpiry: day(realNow + 400 * D), location: 'Bengaluru' },
    { username: 'citycare', name: 'CityCare Pharmacy', role: 'PHARMACY', licenseNo: 'RP/KA/2022/9912', licenseExpiry: day(realNow + 900 * D), location: 'Bengaluru' },
    { username: 'greencross', name: 'GreenCross Pharmacy', role: 'PHARMACY', licenseNo: 'RP/TN/2020/4410', licenseExpiry: day(realNow + 300 * D), location: 'Chennai' },
    { username: 'mediquick', name: 'MediQuick Pharmacy', role: 'PHARMACY', licenseNo: 'RP/MH/2016/2208', licenseExpiry: day(realNow - 40 * D), location: 'Pune' },
  ];
  for (const p of people) {
    service.registerParticipant('SYSTEM', { ...p, password: DEMO_PASSWORD });
    clock += 5 * 60 * 1000;
  }
  const loc = (id) => service.state.participants.get(id).location;

  // ------------------------------------------------------------ event scheduler
  const events = [];
  const at = (time, label, fn) => events.push({ time: Math.round(time), seq: events.length, label, fn });
  const refs = {};
  const tempFor = (prod) => (prod.storageMin < 10 ? round1(between(3, 7)) : round1(between(18, 24)));

  /** Schedule a full batch journey: create -> hops -> dispensing. */
  function journey(key, { mfr, product, createAt, quantity, route, dispenseChunks = 0, expiryDate, mfgDate }) {
    let t = createAt;
    at(t, `create ${key}`, () => {
      const { batch } = service.createBatch(mfr, {
        ...product,
        quantity,
        mfgDate: mfgDate || day(createAt - between(1, 4) * D),
        expiryDate: expiryDate || day(createAt + product.shelfMonths * 30 * D),
      });
      refs[key] = batch.batchId;
    });
    let holder = mfr;
    for (const hop of route) {
      t += between(...hop.hold) * D;
      const from = holder;
      at(t, `ship ${key}`, () => service.ship(from, refs[key], { to: hop.to, temperature: tempFor(product), location: loc(from) }));
      if (hop.stuck) return;
      t += between(...hop.transit) * H;
      at(t, `receive ${key}`, () =>
        service.receive(hop.to, refs[key], { temperature: hop.arrivalTemp ?? tempFor(product), location: loc(hop.to) })
      );
      if (hop.releaseAfterDays) {
        t += hop.releaseAfterDays * D;
        at(t, `release ${key}`, () =>
          service.release('REG-001', refs[key], 'Stability data and data-logger trace reviewed; product within validated excursion budget')
        );
      }
      holder = hop.to;
    }
    for (let i = 0; i < dispenseChunks; i++) {
      t += between(0.8, 4) * D;
      const pharmacy = holder;
      at(t, `dispense ${key}`, () => service.dispense(pharmacy, refs[key], { count: Math.round(between(15, 70)) }));
    }
  }

  const hold = { 'MFR-001': [0.8, 2.5], 'MFR-002': [1, 3], 'DST-001': [1, 2.5], 'DST-002': [3.5, 6.5], 'WHL-001': [0.8, 2] };
  const transit = { toDist: [20, 36], toWhl: [10, 20], toPhr: [6, 28], whlToPhr: [3, 9] };

  // ---- regular traffic
  for (let i = 0; i < 16; i++) {
    const mfr = i % 2 === 0 ? 'MFR-001' : 'MFR-002';
    const product = PRODUCTS[mfr][Math.floor(i / 2) % 4];
    const dist = mfr === 'MFR-001' ? 'DST-001' : 'DST-002';
    const viaWholesaler = i % 3 === 0;
    const pharmacy = mfr === 'MFR-001' ? 'PHR-001' : pick(['PHR-001', 'PHR-002']);
    const route = [{ to: dist, hold: hold[mfr], transit: transit.toDist }];
    if (viaWholesaler) {
      route.push({ to: 'WHL-001', hold: hold[dist], transit: transit.toWhl });
      route.push({ to: 'PHR-001', hold: hold['WHL-001'], transit: transit.whlToPhr });
    } else {
      route.push({ to: pharmacy, hold: hold[dist], transit: transit.toPhr });
    }
    journey(`G${i}`, {
      mfr, product, route,
      createAt: S + 2 * D + i * 6.5 * D + between(0, 1) * D,
      quantity: Math.round(between(4, 12)) * 100,
      dispenseChunks: Math.round(between(2, 6)),
    });
  }

  // ---- special scenarios
  journey('EXPIRED', {
    mfr: 'MFR-001', product: PRODUCTS['MFR-001'][3], createAt: S + 1 * D, quantity: 300,
    mfgDate: day(S - 500 * D), expiryDate: day(realNow - 3 * D),
    route: [{ to: 'DST-001', hold: [1, 2], transit: transit.toDist }, { to: 'PHR-001', hold: [1, 2], transit: transit.toPhr }],
    dispenseChunks: 2,
  });
  journey('MEDIQUICK', {
    mfr: 'MFR-001', product: PRODUCTS['MFR-001'][0], createAt: S + 5 * D, quantity: 500,
    route: [{ to: 'DST-001', hold: [1, 2], transit: transit.toDist }, { to: 'PHR-003', hold: [1, 2], transit: [10, 16] }],
    dispenseChunks: 3,
  });
  journey('NEAR_EXPIRY', {
    mfr: 'MFR-002', product: PRODUCTS['MFR-002'][3], createAt: S + 10 * D, quantity: 600,
    expiryDate: day(realNow + 45 * D),
    route: [{ to: 'DST-002', hold: [1, 2], transit: transit.toDist }, { to: 'PHR-002', hold: [3, 5], transit: transit.toPhr }],
    dispenseChunks: 3,
  });
  journey('RECALLED', {
    mfr: 'MFR-002', product: PRODUCTS['MFR-002'][1], createAt: S + 15 * D, quantity: 800,
    route: [{ to: 'DST-002', hold: [1, 2], transit: transit.toDist }, { to: 'PHR-002', hold: [3, 5], transit: transit.toPhr }],
    dispenseChunks: 3,
  });
  at(S + 60 * D, 'recall', () => service.recall('REG-001', refs.RECALLED, 'Failed dissolution test in regulatory sampling (NSQ alert 2026/0912)'));
  journey('COLD_FAIL', {
    mfr: 'MFR-001', product: PRODUCTS['MFR-001'][2], createAt: S + 20 * D, quantity: 400,
    route: [{ to: 'DST-001', hold: [1, 2], transit: transit.toDist }, { to: 'PHR-001', hold: [1, 2], transit: transit.toPhr, arrivalTemp: 14.6 }],
  });
  journey('COLD_RELEASED', {
    mfr: 'MFR-002', product: PRODUCTS['MFR-002'][2], createAt: S + 30 * D, quantity: 500,
    route: [
      { to: 'DST-002', hold: [1, 2], transit: transit.toDist, arrivalTemp: 9.4, releaseAfterDays: 2 },
      { to: 'PHR-002', hold: [1, 2], transit: transit.toPhr },
    ],
    dispenseChunks: 4,
  });
  journey('STUCK', {
    mfr: 'MFR-001', product: PRODUCTS['MFR-001'][1], createAt: realNow - 12 * D, quantity: 700,
    route: [{ to: 'DST-001', hold: [1, 1.5], transit: [20, 24] }, { to: 'PHR-001', hold: [1, 1.5], transit: [0, 0], stuck: true }],
  });

  // Stock currently sitting at a manufacturer and a distributor (ready for live demo actions).
  journey('AT_DIST', {
    mfr: 'MFR-002', product: PRODUCTS['MFR-002'][0], createAt: realNow - 5 * D, quantity: 1000,
    route: [{ to: 'DST-002', hold: [1, 1.5], transit: [20, 26] }],
  });
  journey('AT_MFR', { mfr: 'MFR-001', product: PRODUCTS['MFR-001'][0], createAt: realNow - 2 * D, quantity: 800, route: [] });
  journey('AT_MFR_COLD', { mfr: 'MFR-002', product: PRODUCTS['MFR-002'][2], createAt: realNow - 1.5 * D, quantity: 300, route: [] });

  // ---- blocked compliance violations (recorded on-chain by the contract)
  const findBatch = (fn) => [...service.state.batches.values()].find(fn);
  const attempt = (time, label, fn) => at(time, label, () => {
    try {
      fn();
    } catch (e) {
      if (!(e instanceof ContractError)) throw e;
    }
  });
  attempt(S + 40 * D, 'violation: not custodian', () =>
    service.ship('DST-001', refs.RECALLED, { to: 'PHR-001', temperature: 20, location: 'Mumbai' }));
  attempt(S + 50 * D, 'violation: pharmacy reselling', () =>
    service.ship('PHR-001', refs.EXPIRED, { to: 'DST-001', temperature: 21, location: 'Bengaluru' }));
  attempt(S + 61 * D, 'violation: dispense recalled', () => service.dispense('PHR-002', refs.RECALLED, { count: 10 }));
  attempt(S + 70 * D, 'violation: interception', () => {
    const b = findBatch((x) => x.pendingTransfer && x.pendingTransfer.to !== 'DST-002');
    if (b) service.receive('DST-002', b.batchId, { temperature: 20, location: 'Chennai' });
  });
  attempt(realNow - 1 * D, 'violation: hot dispatch', () => {
    const b = refs.AT_DIST && service.state.batches.get(refs.AT_DIST);
    if (b) service.ship(b.custodianId, b.batchId, { to: 'PHR-002', temperature: 31.5, location: loc(b.custodianId) });
  });
  attempt(realNow - 25 * D, 'violation: ship to unlicensed', () => {
    const b = findBatch((x) => x.custodianId === 'DST-001' && !x.pendingTransfer && x.status === 'ACTIVE');
    if (b) service.ship('DST-001', b.batchId, { to: 'PHR-003', temperature: 20, location: 'Mumbai' });
  });
  attempt(realNow - 20 * D, 'violation: unlicensed dispense', () => service.dispense('PHR-003', refs.MEDIQUICK, { count: 5 }));
  attempt(realNow - 15 * D, 'violation: wholesaler creating batch', () =>
    service.createBatch('WHL-001', { productName: 'Pyrexol 500', strength: '500 mg', dosageForm: 'Tablet' }));
  attempt(realNow - 8 * D, 'violation: duplicate dispense', () => {
    const b = findBatch((x) => x.custodianId === 'PHR-001' && x.status === 'ACTIVE' && x.dispensedCount > 2);
    if (b) service.dispense('PHR-001', b.batchId, { serials: [1, 2] });
  });

  // ---- consumer scans
  const unitCode = (batchId, serial) => {
    const b = service.state.batches.get(batchId);
    return codes.signCode(codes.UNIT_PREFIX, codes.unitIdFor(batchId, serial), wallets.participants[b.manufacturerId].privateKey);
  };
  const dispensedUnits = () => [...service.state.units.values()].filter((u) => u.dispensedAt);
  const fakeSig = () => crypto.randomBytes(64).toString('base64url');

  for (let i = 0; i < 34; i++) {
    at(S + 25 * D + between(0, 84) * D, 'genuine scan', () => {
      const units = dispensedUnits().filter((u) => service.state.batches.get(u.batchId).status !== 'RECALLED');
      if (!units.length) return;
      const u = pick(units);
      service.verify(unitCode(u.batchId, u.serial), { location: rand() < 0.85 ? loc(u.pharmacyId) : 'Unknown' });
    });
  }
  const fraudCities = ['Delhi', 'Kolkata', 'Lucknow', 'Patna', 'Jaipur', 'Mumbai', 'Indore', 'Hyderabad'];
  for (let i = 0; i < 9; i++) {
    at(S + 30 * D + between(0, 78) * D, 'forged label scan', () => {
      const b = pick([...service.state.batches.values()]);
      service.verify(`${codes.UNIT_PREFIX}.${codes.unitIdFor(b.batchId, Math.ceil(rand() * b.quantity))}.${fakeSig()}`, { location: pick(fraudCities) });
    });
  }
  for (let i = 0; i < 5; i++) {
    at(S + 35 * D + between(0, 72) * D, 'unknown batch scan', () =>
      service.verify(`${codes.UNIT_PREFIX}.MFR001-${day(S + i * 9 * D).replace(/-/g, '').slice(2)}-FA${i}E-U00${1000 + i * 37}.${fakeSig()}`, { location: pick(fraudCities) }));
  }
  ['https://cheap-meds.example/check?id=88213', 'MED-QR-0099812', 'PHX9.AZI-500-LOT7781.fakeSignature', 'GENUINE-PRODUCT-123'].forEach((c, i) =>
    at(S + 40 * D + i * 15 * D + between(0, 5) * D, 'garbage code scan', () => service.verify(c, { location: pick(fraudCities) })));

  // A cloned pack label circulating across several cities.
  const cloneCities = ['Delhi', 'Delhi', 'Noida', 'Kanpur', 'Lucknow', 'Patna', 'Kolkata'];
  cloneCities.forEach((city, i) =>
    at(realNow - 16 * D + i * 1.3 * D, 'clone scan', () => {
      if (!refs.CLONE_UNIT) {
        const u = dispensedUnits().find((x) => service.state.batches.get(x.batchId).status === 'ACTIVE');
        if (!u) return;
        refs.CLONE_UNIT = u;
      }
      service.verify(unitCode(refs.CLONE_UNIT.batchId, refs.CLONE_UNIT.serial), { location: city });
    }));
  // A pack diverted from a distributor's warehouse turns up at a retail counter.
  at(realNow - 6 * D, 'diverted scan', () => {
    const b = findBatch((x) => ['DISTRIBUTOR', 'WHOLESALER'].includes(service.state.participants.get(x.custodianId).role) && x.status === 'ACTIVE');
    if (b) service.verify(unitCode(b.batchId, b.quantity), { location: 'Indore' });
  });
  // Patients scanning recalled medicine.
  [S + 64 * D, S + 75 * D].forEach((t) =>
    at(t, 'recalled scan', () => {
      const u = dispensedUnits().find((x) => x.batchId === refs.RECALLED);
      if (u) service.verify(unitCode(u.batchId, u.serial), { location: 'Chennai' });
    }));

  // Daily smart-contract expiry sweep.
  for (let t = S; t < realNow; t += D) at(t + 23.5 * H, 'expiry sweep', () => service.expirySweep());

  // ------------------------------------------------------------ run timeline
  events.sort((a, b) => a.time - b.time || a.seq - b.seq);
  const cutoff = realNow - 10 * 60 * 1000;
  for (const ev of events) {
    if (ev.time > cutoff) continue;
    clock = ev.time;
    try {
      ev.fn();
    } catch (e) {
      if (e instanceof ContractError || e.status) log(`  (seed) skipped "${ev.label}": ${e.message}`);
      else throw e;
    }
  }
  clock = realNow;
  service.expirySweep();

  // ------------------------------------------------------------ persist
  ensureDir(dataDir);
  const p = paths(dataDir);
  saveJSON(p.chain, ledger.chain);
  saveJSON(p.wallets, wallets);
  return { ledger, service, people, password: DEMO_PASSWORD };
}

module.exports = { seedDemoData, DEMO_PASSWORD };
