'use strict';
/**
 * Application service: turns user actions into signed blockchain transactions,
 * records compliance violations on-chain, generates QR/RFID tags and performs
 * consumer verification.
 */
const crypto = require('crypto');
const config = require('../config');
const { createTransaction } = require('../blockchain/transaction');
const { generateKeyPair, hashPassword, checkPassword } = require('../blockchain/crypto');
const { ContractError, isExpired, daysLeft } = require('../contracts/compliance');
const { buildGtin14, encodeSgtin96, decodeSgtin96 } = require('../tagging/gs1');
const codes = require('../tagging/codes');

class ServiceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const ROLE_PREFIX = { REGULATOR: 'REG', MANUFACTURER: 'MFR', DISTRIBUTOR: 'DST', WHOLESALER: 'WHL', PHARMACY: 'PHR' };
const RESULT_RANK = { GENUINE: 0, SUSPICIOUS: 1, UNSAFE: 2, COUNTERFEIT: 3 };
const TX_LABELS = {
  CREATE_BATCH: 'Manufactured & tagged',
  SHIP: 'Shipped',
  RECEIVE: 'Received',
  DISPENSE: 'Dispensed to patient',
  RECALL: 'Recalled',
  RELEASE: 'Released from quarantine',
  EXPIRE: 'Expired (auto-blocked)',
};

function toNum(v) {
  if (v === undefined || v === null || v === '') return undefined;
  return typeof v === 'number' ? v : Number(v);
}

function yymmdd(ts) {
  const d = new Date(ts);
  return String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}

class SupplyChainService {
  constructor({ ledger, wallets, clock = () => Date.now(), onWalletsChange = () => {} }) {
    this.ledger = ledger;
    this.wallets = wallets; // { system: {publicKey, privateKey}, participants: { id: {username, salt, hash, privateKey} } }
    this.clock = clock;
    this.onWalletsChange = onWalletsChange;
  }

  get state() {
    return this.ledger.state;
  }

  now() {
    return Math.max(this.clock(), this.ledger.lastBlock.timestamp);
  }

  // ---------------------------------------------------------------- core
  privateKeyFor(id) {
    if (id === 'SYSTEM') return this.wallets.system.privateKey;
    const w = this.wallets.participants[id];
    if (!w) throw new ServiceError(`No wallet for ${id}`, 500);
    return w.privateKey;
  }

  submit(from, type, payload) {
    const tx = createTransaction({ type, from, payload, timestamp: this.now() }, this.privateKeyFor(from));
    try {
      const block = this.ledger.submit(tx);
      return { tx, block };
    } catch (err) {
      if (err instanceof ContractError && err.violation && from !== 'SYSTEM') {
        this.submit('SYSTEM', 'VIOLATION', {
          attemptedType: type,
          actorId: from,
          batchId: payload && payload.batchId ? payload.batchId : null,
          code: err.code,
          reason: err.message,
        });
        err.violationLogged = true;
      }
      throw err;
    }
  }

  participant(id) {
    const p = this.state.participants.get(id);
    if (!p) throw new ServiceError(`Unknown participant ${id}`, 404);
    return p;
  }

  batch(batchId) {
    const b = this.state.batches.get(batchId);
    if (!b) throw new ServiceError(`Batch ${batchId} not found`, 404);
    return b;
  }

  // ---------------------------------------------------------------- identity
  authenticate(username, password) {
    const entry = Object.entries(this.wallets.participants).find(([, w]) => w.username === String(username || '').toLowerCase());
    if (!entry) return null;
    const [id, w] = entry;
    if (!checkPassword(password, w.salt, w.hash)) return null;
    return this.state.participants.get(id) || null;
  }

  nextParticipantId(role) {
    const prefix = ROLE_PREFIX[role];
    if (!prefix) throw new ServiceError('Invalid role');
    let n = 1;
    while (this.state.participants.has(`${prefix}-${String(n).padStart(3, '0')}`)) n++;
    return `${prefix}-${String(n).padStart(3, '0')}`;
  }

  registerParticipant(actorId, data) {
    const username = String(data.username || '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,30}$/.test(username)) throw new ServiceError('Username must be 3-30 characters (a-z, 0-9, _ . -)');
    if (Object.values(this.wallets.participants).some((w) => w.username === username)) throw new ServiceError('Username already taken');
    if (typeof data.password !== 'string' || data.password.length < 6) throw new ServiceError('Password must be at least 6 characters');
    const id = this.nextParticipantId(data.role);
    const keys = generateKeyPair();
    const payload = {
      id,
      name: data.name,
      role: data.role,
      licenseNo: data.licenseNo,
      licenseExpiry: data.licenseExpiry,
      location: data.location,
      publicKey: keys.publicKey,
    };
    if (data.role === 'MANUFACTURER') payload.companyPrefix = String(data.companyPrefix || '');
    const result = this.submit(actorId, 'REGISTER_PARTICIPANT', payload);
    const { salt, hash } = hashPassword(data.password);
    this.wallets.participants[id] = { username, salt, hash, privateKey: keys.privateKey };
    this.onWalletsChange(this.wallets);
    return { participant: this.state.participants.get(id), ...result };
  }

  setLicense(actorId, participantId, { licenseExpiry, active }) {
    return this.submit(actorId, 'SET_LICENSE', { participantId, licenseExpiry, active: active === true || active === 'true' });
  }

  // ---------------------------------------------------------------- tagging & batches
  createBatch(mfrId, data) {
    const mfr = this.participant(mfrId);
    if (mfr.role !== 'MANUFACTURER' || !mfr.companyPrefix) {
      // Let the contract reject and log it as a violation.
      return this.submit(mfrId, 'CREATE_BATCH', { batchId: 'INVALID-ROLE', productName: data.productName });
    }
    let gtin = data.gtin ? String(data.gtin).trim() : '';
    if (!gtin) {
      try {
        gtin = buildGtin14(mfr.companyPrefix, String(data.itemReference || '').trim());
      } catch (e) {
        throw new ServiceError(e.message);
      }
    }
    const ts = this.now();
    let batchId;
    do {
      batchId = `${mfr.id.replace('-', '')}-${yymmdd(ts)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    } while (this.state.batches.has(batchId));

    // RFID: SGTIN-96 EPC with a per-manufacturer serial number.
    let serial = [...this.state.batches.values()].filter((b) => b.manufacturerId === mfr.id).length + 1;
    let epc;
    try {
      do {
        epc = encodeSgtin96({ gtin, companyPrefixLength: mfr.companyPrefix.length, serial });
        serial++;
      } while (this.state.epcIndex.has(epc));
    } catch (e) {
      throw new ServiceError(`Cannot encode RFID tag: ${e.message}`);
    }

    const payload = {
      batchId,
      productName: data.productName,
      genericName: data.genericName || '',
      strength: data.strength,
      dosageForm: data.dosageForm,
      gtin,
      epc,
      mfgDate: data.mfgDate,
      expiryDate: data.expiryDate,
      quantity: toNum(data.quantity),
      storageMin: toNum(data.storageMin),
      storageMax: toNum(data.storageMax),
    };
    const result = this.submit(mfrId, 'CREATE_BATCH', payload);
    return { batch: this.state.batches.get(batchId), ...result };
  }

  ship(actorId, batchId, { to, temperature, location, notes }) {
    return this.submit(actorId, 'SHIP', { batchId, to, temperature: toNum(temperature), location, notes: notes || '' });
  }

  receive(actorId, batchId, { temperature, location }) {
    return this.submit(actorId, 'RECEIVE', { batchId, temperature: toNum(temperature), location });
  }

  dispense(actorId, batchId, { serials, count }) {
    let list;
    if (Array.isArray(serials) && serials.length) {
      list = serials.map((s) => toNum(s));
    } else {
      const n = toNum(count);
      if (!Number.isInteger(n) || n < 1) throw new ServiceError('Provide a unit count or a list of serial numbers');
      const batch = this.batch(batchId);
      list = [];
      for (let s = 1; s <= batch.quantity && list.length < n; s++) {
        const unit = this.state.units.get(codes.unitIdFor(batchId, s));
        if (!unit || !unit.dispensedAt) list.push(s);
      }
      if (!list.length) list = [1]; // let the contract produce the proper error
    }
    return this.submit(actorId, 'DISPENSE', { batchId, serials: list });
  }

  recall(actorId, batchId, reason) {
    return this.submit(actorId, 'RECALL', { batchId, reason });
  }

  release(actorId, batchId, reason) {
    return this.submit(actorId, 'RELEASE', { batchId, reason });
  }

  /** Smart-contract automation: block every batch that has passed its expiry date. */
  expirySweep() {
    const ts = this.now();
    const expired = [];
    for (const b of this.state.batches.values()) {
      if (isExpired(b, ts) && !['EXPIRED', 'RECALLED', 'DEPLETED'].includes(b.status)) {
        this.submit('SYSTEM', 'EXPIRE', { batchId: b.batchId });
        expired.push(b.batchId);
      }
    }
    return expired;
  }

  // ---------------------------------------------------------------- labels
  async batchLabel(batchId, baseUrl) {
    const b = this.batch(batchId);
    const code = codes.signCode(codes.BATCH_PREFIX, b.batchId, this.privateKeyFor(b.manufacturerId));
    const url = codes.verificationUrl(baseUrl, code);
    return { batchId, code, url, epc: b.epc, rfidUri: b.rfidUri, qr: await codes.qrDataUrl(url, 260) };
  }

  async unitLabels(batchId, baseUrl, offset = 0, limit = 24) {
    const b = this.batch(batchId);
    const key = this.privateKeyFor(b.manufacturerId);
    const start = Math.max(1, Math.floor(offset) + 1);
    const end = Math.min(b.quantity, start + Math.min(100, Math.max(1, Math.floor(limit))) - 1);
    const labels = [];
    for (let s = start; s <= end; s++) {
      const unitId = codes.unitIdFor(batchId, s);
      const code = codes.signCode(codes.UNIT_PREFIX, unitId, key);
      const url = codes.verificationUrl(baseUrl, code);
      const unit = this.state.units.get(unitId);
      labels.push({ serial: s, unitId, code, url, dispensed: !!(unit && unit.dispensedAt), qr: await codes.qrDataUrl(url, 180) });
    }
    return { batchId, quantity: b.quantity, offset: start - 1, labels };
  }

  rfidLookup(epc) {
    let tag;
    try {
      tag = decodeSgtin96(epc);
    } catch (e) {
      throw new ServiceError(e.message);
    }
    const batchId = this.state.epcIndex.get(tag.epc);
    return { tag, registered: !!batchId, batch: batchId ? this.describeBatch(this.state.batches.get(batchId)) : null };
  }

  /** Sample codes for demonstrating the consumer app (enabled unless DEMO_MODE=false). */
  demoCodes(baseUrl) {
    const batches = [...this.state.batches.values()];
    const sign = (b, serial) => codes.signCode(codes.UNIT_PREFIX, codes.unitIdFor(b.batchId, serial), this.privateKeyFor(b.manufacturerId));
    const firstUnit = (b, pred) => {
      for (let s = 1; s <= b.quantity; s++) {
        const u = this.state.units.get(codes.unitIdFor(b.batchId, s));
        if (pred(u)) return s;
      }
      return null;
    };
    const out = [];
    const add = (label, expected, code) => code && out.push({ label, expected, code, url: codes.verificationUrl(baseUrl, code) });
    const genuine = batches.find((b) => b.status === 'ACTIVE' && this.participant(b.custodianId).role === 'PHARMACY' && b.dispensedCount > 0);
    if (genuine) add('Genuine pack sold by a pharmacy', 'GENUINE', sign(genuine, firstUnit(genuine, (u) => u && u.dispensedAt && u.scans.length < 2)));
    const recalled = batches.find((b) => b.status === 'RECALLED');
    if (recalled) add('Pack from a recalled batch', 'UNSAFE', sign(recalled, 1));
    const expired = batches.find((b) => b.status === 'EXPIRED');
    if (expired) add('Expired pack', 'UNSAFE', sign(expired, 1));
    const quarantined = batches.find((b) => b.status === 'QUARANTINED');
    if (quarantined) add('Pack from a quarantined (cold-chain breach) batch', 'UNSAFE', sign(quarantined, 1));
    const diverted = batches.find((b) => b.status === 'ACTIVE' && ['DISTRIBUTOR', 'MANUFACTURER'].includes(this.participant(b.custodianId).role));
    if (diverted) add('Pack still at distributor (diverted)', 'SUSPICIOUS', sign(diverted, diverted.quantity));
    const cloned = [...this.state.units.values()].find((u) => u.scans.length > config.CLONE_SCAN_THRESHOLD);
    if (cloned) add('Cloned pack code seen in many cities', 'SUSPICIOUS', sign(this.state.batches.get(cloned.batchId), cloned.serial));
    if (genuine) add('Forged label (copied ID, fake signature)', 'COUNTERFEIT', `${codes.UNIT_PREFIX}.${codes.unitIdFor(genuine.batchId, 7)}.${crypto.randomBytes(64).toString('base64url')}`);
    add('Batch that does not exist', 'COUNTERFEIT', `${codes.UNIT_PREFIX}.MFR001-260101-DEAD-U000042.${crypto.randomBytes(64).toString('base64url')}`);
    return out;
  }

  // ---------------------------------------------------------------- views
  name(id) {
    if (id === 'SYSTEM') return 'Smart Contract';
    const p = this.state.participants.get(id);
    return p ? p.name : id;
  }

  publicParticipant(p) {
    if (!p) return null;
    const ts = this.now();
    return {
      id: p.id, name: p.name, role: p.role, licenseNo: p.licenseNo, licenseExpiry: p.licenseExpiry, location: p.location,
      companyPrefix: p.companyPrefix, active: p.active, licenseValid: p.active && Date.parse(p.licenseExpiry) > ts,
      registeredAt: p.registeredAt, txId: p.txId,
    };
  }

  describeEvent(e) {
    const actor = this.state.participants.get(e.actor);
    return {
      ...e,
      label: TX_LABELS[e.type] || e.type,
      actorName: this.name(e.actor),
      actorRole: actor ? actor.role : 'SYSTEM',
      actorLocation: actor ? actor.location : null,
      fromName: e.from ? this.name(e.from) : undefined,
      toName: e.to ? this.name(e.to) : undefined,
    };
  }

  describeBatch(b, { withHistory = true } = {}) {
    const ts = this.now();
    const custodian = this.state.participants.get(b.custodianId);
    const left = daysLeft(b, ts);
    const out = {
      ...b,
      manufacturerName: this.name(b.manufacturerId),
      custodianName: this.name(b.custodianId),
      custodianRole: custodian ? custodian.role : null,
      pendingToName: b.pendingTransfer ? this.name(b.pendingTransfer.to) : null,
      remaining: b.quantity - b.dispensedCount,
      daysToExpiry: Math.floor(left),
      nearExpiry: left > 0 && left <= config.NEAR_EXPIRY_DAYS,
      history: withHistory ? b.history.map((e) => this.describeEvent(e)) : undefined,
    };
    if (!withHistory) delete out.history;
    return out;
  }

  // ---------------------------------------------------------------- consumer verification
  verify(input, { location } = {}) {
    const code = codes.extractCode(input);
    if (!code) throw new ServiceError('Scan a QR code or enter the code printed on the pack');
    if (code.length > 300) throw new ServiceError('Code is too long');
    const where = String(location || '').trim().slice(0, 120) || 'Unknown';
    const ts = this.now();

    const reasons = [];
    let result = 'GENUINE';
    const raise = (level, reason) => {
      reasons.push(reason);
      if (RESULT_RANK[level] > RESULT_RANK[result]) result = level;
    };

    const parsed = codes.parseCode(code);
    let batch = null;
    let unit = null;
    let authentic = false;
    let scanCount = 0;

    if (!parsed) {
      raise('COUNTERFEIT', 'Code format is not a PharmaChain code – this label was not issued by a registered manufacturer');
    } else {
      batch = this.state.batches.get(parsed.batchId) || null;
      if (!batch) {
        raise('COUNTERFEIT', `Batch ${parsed.batchId} does not exist on the blockchain`);
      } else if (parsed.kind === 'UNIT' && (parsed.serial < 1 || parsed.serial > batch.quantity)) {
        raise('COUNTERFEIT', `Serial ${parsed.serial} was never produced (batch has ${batch.quantity} units)`);
        batch = null;
      } else {
        const mfr = this.state.participants.get(batch.manufacturerId);
        authentic = codes.verifyCodeSignature(parsed.prefix, parsed.id, parsed.signature, mfr.publicKey);
        if (!authentic) {
          raise('COUNTERFEIT', `Digital signature does not match ${mfr.name}'s on-chain key – forged label`);
        } else {
          if (batch.status === 'RECALLED') raise('UNSAFE', `Batch recalled: ${batch.recall.reason}`);
          if (batch.status === 'EXPIRED' || isExpired(batch, ts)) raise('UNSAFE', `Expired on ${batch.expiryDate} – do not consume`);
          if (batch.status === 'QUARANTINED') raise('UNSAFE', 'Batch is quarantined after a cold-chain breach and is not cleared for sale');

          if (parsed.kind === 'UNIT') {
            unit = this.state.units.get(parsed.id) || null;
            const prior = unit ? unit.scans : [];
            scanCount = prior.length + 1;
            const places = new Set(
              [...prior.map((s) => s.location), where].map((l) => l.toLowerCase()).filter((l) => l && l !== 'unknown')
            );
            if (scanCount > config.CLONE_SCAN_THRESHOLD || places.size >= config.CLONE_LOCATION_THRESHOLD) {
              raise('SUSPICIOUS', `This pack code has been scanned ${scanCount} times in ${places.size} different places – the label may have been copied`);
            }
            if (!unit || !unit.dispensedAt) {
              const custodian = this.state.participants.get(batch.custodianId);
              if (batch.pendingTransfer || !custodian || custodian.role !== 'PHARMACY') {
                raise('SUSPICIOUS', 'This pack has not yet reached a licensed pharmacy – it may have been diverted from the supply chain');
              } else {
                reasons.push(`In stock at ${custodian.name}; not yet recorded as sold`);
              }
            }
          } else if (batch.pendingTransfer) {
            reasons.push(`Batch currently in transit to ${this.name(batch.pendingTransfer.to)}`);
          }
        }
      }
    }
    if (result === 'GENUINE') reasons.unshift('Signature verified against the manufacturer key recorded on the blockchain');

    const { tx, block } = this.submit('SYSTEM', 'SCAN', {
      code: code.slice(0, 300),
      kind: parsed ? parsed.kind : 'UNKNOWN',
      batchId: parsed ? parsed.batchId : null,
      unitId: parsed && parsed.kind === 'UNIT' ? parsed.id : null,
      serial: parsed && parsed.kind === 'UNIT' ? parsed.serial : null,
      authentic,
      result,
      reasons,
      location: where,
    });

    const response = {
      result,
      reasons,
      kind: parsed ? parsed.kind : 'UNKNOWN',
      scannedAt: tx.timestamp,
      location: where,
      record: { blockIndex: block.index, blockHash: block.hash, txId: tx.id },
    };
    if (batch && authentic) {
      const mfr = this.state.participants.get(batch.manufacturerId);
      const u = this.state.units.get(parsed.id);
      response.product = {
        productName: batch.productName, genericName: batch.genericName, strength: batch.strength, dosageForm: batch.dosageForm,
        gtin: batch.gtin, batchId: batch.batchId, mfgDate: batch.mfgDate, expiryDate: batch.expiryDate, status: batch.status,
        storage: `${batch.storageMin}–${batch.storageMax} °C`, epc: batch.epc,
      };
      response.manufacturer = { name: mfr.name, location: mfr.location, licenseNo: mfr.licenseNo };
      if (parsed.kind === 'UNIT') {
        response.unit = {
          unitId: parsed.id, serial: parsed.serial, scanCount,
          dispensedAt: u && u.dispensedAt ? u.dispensedAt : null,
          pharmacy: u && u.pharmacyId ? this.name(u.pharmacyId) : null,
        };
      }
      response.journey = batch.history
        .filter((e) => e.type !== 'DISPENSE' || (u && e.txId === u.dispenseTx))
        .map((e) => this.describeEvent(e));
    }
    return response;
  }
}

module.exports = { SupplyChainService, ServiceError, TX_LABELS };
