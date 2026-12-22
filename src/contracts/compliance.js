'use strict';
/**
 * PharmaCompliance smart contract.
 *
 * Every transaction submitted to the ledger is executed by this contract. A
 * transaction is either rejected (ContractError) or applied to the world
 * state. Because the ledger replays the whole chain through this contract on
 * start-up and on every integrity check, the rules are enforced for every
 * historical record too, not just for new ones.
 */
const config = require('../config');
const { decodeSgtin96, isValidGtin14 } = require('../tagging/gs1');
const { unitIdFor } = require('../tagging/codes');

class ContractError extends Error {
  constructor(message, { violation = false, code = 'VALIDATION' } = {}) {
    super(message);
    this.name = 'ContractError';
    this.violation = violation; // true => a compliance breach worth recording on-chain
    this.code = code;
    this.status = 422;
  }
}

const fail = (message, code = 'VALIDATION') => {
  throw new ContractError(message, { code });
};
const violate = (message, code) => {
  throw new ContractError(message, { violation: true, code });
};

const SCAN_RESULTS = ['GENUINE', 'SUSPICIOUS', 'UNSAFE', 'COUNTERFEIT'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- helpers ----------
function dateMs(value, field) {
  if (typeof value !== 'string' || !DATE_RE.test(value) || Number.isNaN(Date.parse(value))) {
    fail(`${field} must be a valid date (YYYY-MM-DD)`);
  }
  return Date.parse(value);
}

function text(value, field, { min = 1, max = 200, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return '';
    fail(`${field} is required`);
  }
  if (typeof value !== 'string') fail(`${field} must be text`);
  const v = value.trim();
  if (v.length < min || v.length > max) fail(`${field} must be ${min}-${max} characters`);
  return v;
}

function num(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${field} must be a number`);
  return value;
}

function signer(state, tx) {
  const p = state.participants.get(tx.from);
  if (!p) fail(`Unknown participant ${tx.from}`, 'UNKNOWN_PARTICIPANT');
  return p;
}

function requireRole(p, roles, action) {
  if (!roles.includes(p.role)) {
    violate(`${p.role} "${p.name}" is not permitted to ${action}`, 'UNAUTHORIZED_ROLE');
  }
}

function licenseProblem(p, ts) {
  if (!p.active) return `licence of ${p.name} is suspended`;
  if (Date.parse(p.licenseExpiry) <= ts) return `licence of ${p.name} expired on ${p.licenseExpiry}`;
  return null;
}

function requireLicensed(p, ts) {
  const problem = licenseProblem(p, ts);
  if (problem) violate(`Compliance: ${problem}`, 'UNLICENSED_PARTY');
}

function requireBatch(state, batchId) {
  const b = state.batches.get(batchId);
  if (!b) fail(`Batch ${batchId} is not registered on the blockchain`, 'UNKNOWN_BATCH');
  return b;
}

function isExpired(batch, ts) {
  return ts >= Date.parse(batch.expiryDate);
}

function daysLeft(batch, ts) {
  return (Date.parse(batch.expiryDate) - ts) / config.DAY;
}

function blockStatus(batch, ts, action) {
  if (batch.status === 'RECALLED') violate(`Batch ${batch.batchId} has been recalled and cannot ${action}`, 'RECALLED_PRODUCT');
  if (batch.status === 'QUARANTINED') violate(`Batch ${batch.batchId} is quarantined and cannot ${action}`, 'QUARANTINED_PRODUCT');
  if (batch.status === 'EXPIRED' || isExpired(batch, ts)) violate(`Batch ${batch.batchId} expired on ${batch.expiryDate} and cannot ${action}`, 'EXPIRED_PRODUCT');
  if (batch.status === 'DEPLETED') fail(`Batch ${batch.batchId} has no remaining units`, 'DEPLETED');
}

function history(batch, tx, ctx, extra = {}) {
  batch.history.push({ type: tx.type, txId: tx.id, blockIndex: ctx.blockIndex, timestamp: tx.timestamp, actor: tx.from, ...extra });
}

function alert(state, tx, ctx, severity, category, message, batchId = null) {
  state.alerts.push({ severity, category, message, batchId, timestamp: tx.timestamp, txId: tx.id, blockIndex: ctx.blockIndex });
}

function inRange(batch, t) {
  return t >= batch.storageMin && t <= batch.storageMax;
}

// ---------- transaction handlers ----------
const handlers = {
  GENESIS(state, tx, ctx) {
    if (ctx.blockIndex !== 0) fail('GENESIS is only allowed in block 0');
    state.systemPublicKey = tx.payload.systemPublicKey;
    state.network = tx.payload.network;
  },

  REGISTER_PARTICIPANT(state, tx) {
    if (tx.from !== 'SYSTEM') {
      const regulator = signer(state, tx);
      requireRole(regulator, ['REGULATOR'], 'register participants');
      requireLicensed(regulator, tx.timestamp);
    }
    const p = tx.payload || {};
    if (typeof p.id !== 'string' || !/^[A-Z]{3}-\d{3}$/.test(p.id)) fail('Participant id must look like ABC-123');
    if (state.participants.has(p.id)) fail(`Participant ${p.id} already exists`);
    if (!config.ROLES.includes(p.role)) fail(`Role must be one of ${config.ROLES.join(', ')}`);
    const name = text(p.name, 'Name', { min: 2, max: 120 });
    const licenseNo = text(p.licenseNo, 'Licence number', { min: 3, max: 60 });
    dateMs(p.licenseExpiry, 'Licence expiry');
    const location = text(p.location, 'Location', { min: 2, max: 120 });
    if (typeof p.publicKey !== 'string' || !p.publicKey.includes('BEGIN PUBLIC KEY')) fail('A PEM public key is required');
    let companyPrefix = null;
    if (p.role === 'MANUFACTURER') {
      if (typeof p.companyPrefix !== 'string' || !/^\d{6,12}$/.test(p.companyPrefix)) fail('Manufacturers need a 6-12 digit GS1 company prefix');
      for (const other of state.participants.values()) {
        if (other.companyPrefix === p.companyPrefix) fail(`GS1 company prefix ${p.companyPrefix} is already assigned to ${other.name}`);
      }
      companyPrefix = p.companyPrefix;
    }
    state.participants.set(p.id, {
      id: p.id, name, role: p.role, licenseNo, licenseExpiry: p.licenseExpiry, location, companyPrefix,
      publicKey: p.publicKey, active: true, registeredAt: tx.timestamp, registeredBy: tx.from, txId: tx.id,
    });
  },

  SET_LICENSE(state, tx, ctx) {
    const regulator = signer(state, tx);
    requireRole(regulator, ['REGULATOR'], 'change licences');
    requireLicensed(regulator, tx.timestamp);
    const { participantId, licenseExpiry, active } = tx.payload || {};
    const target = state.participants.get(participantId);
    if (!target) fail(`Unknown participant ${participantId}`);
    dateMs(licenseExpiry, 'Licence expiry');
    if (typeof active !== 'boolean') fail('active must be true or false');
    target.licenseExpiry = licenseExpiry;
    target.active = active;
    alert(state, tx, ctx, active ? 'INFO' : 'HIGH', 'LICENCE',
      `Licence of ${target.name} ${active ? `set valid until ${licenseExpiry}` : 'suspended'} by ${regulator.name}`);
  },

  CREATE_BATCH(state, tx, ctx) {
    const mfr = signer(state, tx);
    requireRole(mfr, ['MANUFACTURER'], 'register medicine batches');
    requireLicensed(mfr, tx.timestamp);
    const p = tx.payload || {};
    if (typeof p.batchId !== 'string' || !/^[A-Z0-9-]{6,40}$/.test(p.batchId)) fail('Batch id must be 6-40 characters (A-Z, 0-9, -)');
    if (state.batches.has(p.batchId)) fail(`Batch ${p.batchId} already exists`);
    const productName = text(p.productName, 'Product name', { min: 2, max: 120 });
    const genericName = text(p.genericName, 'Generic name', { max: 120, optional: true });
    const strength = text(p.strength, 'Strength', { max: 40 });
    const dosageForm = text(p.dosageForm, 'Dosage form', { max: 40 });

    if (!isValidGtin14(p.gtin)) fail('GTIN must be a valid 14-digit GTIN with check digit');
    if (p.gtin.slice(1, 1 + mfr.companyPrefix.length) !== mfr.companyPrefix) {
      violate(`GTIN ${p.gtin} does not belong to the GS1 company prefix of ${mfr.name}`, 'IDENTITY_MISMATCH');
    }
    let tag;
    try {
      tag = decodeSgtin96(p.epc);
    } catch (e) {
      fail(`RFID tag invalid: ${e.message}`);
    }
    if (tag.gtin !== p.gtin || tag.companyPrefix !== mfr.companyPrefix) violate('RFID EPC does not encode this product / manufacturer', 'IDENTITY_MISMATCH');
    if (state.epcIndex.has(tag.epc)) violate(`RFID tag ${tag.epc} is already attached to another batch (cloned tag)`, 'DUPLICATE_TAG');

    const mfg = dateMs(p.mfgDate, 'Manufacturing date');
    const exp = dateMs(p.expiryDate, 'Expiry date');
    if (mfg > tx.timestamp) fail('Manufacturing date cannot be in the future');
    if (exp <= mfg) fail('Expiry date must be after the manufacturing date');
    const shelf = (exp - tx.timestamp) / config.DAY;
    if (shelf < config.MIN_SHELF_LIFE_AT_RELEASE_DAYS) {
      violate(`Batch must have at least ${config.MIN_SHELF_LIFE_AT_RELEASE_DAYS} days of shelf life at release (has ${Math.floor(shelf)})`, 'SHELF_LIFE');
    }
    if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > config.MAX_QUANTITY_PER_BATCH) {
      fail(`Quantity must be a whole number between 1 and ${config.MAX_QUANTITY_PER_BATCH}`);
    }
    const storageMin = num(p.storageMin, 'Minimum storage temperature');
    const storageMax = num(p.storageMax, 'Maximum storage temperature');
    if (storageMin >= storageMax || storageMin < -80 || storageMax > 50) fail('Storage temperature range is invalid');

    const batch = {
      batchId: p.batchId, productName, genericName, strength, dosageForm, gtin: p.gtin, epc: tag.epc,
      rfidUri: tag.uri, mfgDate: p.mfgDate, expiryDate: p.expiryDate, quantity: p.quantity, storageMin, storageMax,
      manufacturerId: mfr.id, custodianId: mfr.id, status: 'ACTIVE', pendingTransfer: null, dispensedCount: 0,
      recall: null, quarantine: null, createdAt: tx.timestamp, createdTx: tx.id, createdBlock: ctx.blockIndex, history: [],
    };
    history(batch, tx, ctx, { location: mfr.location, quantity: p.quantity });
    state.batches.set(batch.batchId, batch);
    state.epcIndex.set(tag.epc, batch.batchId);
  },

  SHIP(state, tx, ctx) {
    const sender = signer(state, tx);
    const p = tx.payload || {};
    const batch = requireBatch(state, p.batchId);
    if (batch.custodianId !== sender.id) {
      violate(`${sender.name} is not the current custodian of ${batch.batchId} (unauthorised transfer attempt)`, 'UNAUTHORIZED_CUSTODY');
    }
    if (batch.pendingTransfer) fail(`Batch ${batch.batchId} is already in transit`);
    requireLicensed(sender, tx.timestamp);
    blockStatus(batch, tx.timestamp, 'be shipped');
    const receiver = state.participants.get(p.to);
    if (!receiver) fail(`Unknown receiver ${p.to}`);
    if (receiver.id === sender.id) fail('Cannot ship to yourself');
    const allowed = config.ALLOWED_FLOWS[sender.role] || [];
    if (!allowed.includes(receiver.role)) {
      violate(`Illegal distribution path: ${sender.role} → ${receiver.role}`, 'INVALID_FLOW');
    }
    const problem = licenseProblem(receiver, tx.timestamp);
    if (problem) violate(`Compliance: cannot ship to unlicensed party – ${problem}`, 'UNLICENSED_PARTY');
    if (daysLeft(batch, tx.timestamp) < config.MIN_SHELF_LIFE_FOR_SHIPMENT_DAYS) {
      violate(`Batch has less than ${config.MIN_SHELF_LIFE_FOR_SHIPMENT_DAYS} days of shelf life and cannot enter distribution`, 'SHELF_LIFE');
    }
    const temperature = num(p.temperature, 'Dispatch temperature');
    if (!inRange(batch, temperature)) {
      violate(`Temperature excursion at dispatch: ${temperature}°C outside ${batch.storageMin}–${batch.storageMax}°C`, 'TEMPERATURE_EXCURSION');
    }
    const location = text(p.location, 'Location', { min: 2, max: 120 });
    const notes = text(p.notes, 'Notes', { max: 300, optional: true });

    batch.status = 'IN_TRANSIT';
    batch.pendingTransfer = { from: sender.id, to: receiver.id, shippedAt: tx.timestamp, txId: tx.id };
    history(batch, tx, ctx, { from: sender.id, to: receiver.id, temperature, location, notes });
  },

  RECEIVE(state, tx, ctx) {
    const receiver = signer(state, tx);
    const p = tx.payload || {};
    const batch = requireBatch(state, p.batchId);
    if (!batch.pendingTransfer) fail(`Batch ${batch.batchId} has no pending shipment`);
    if (batch.pendingTransfer.to !== receiver.id) {
      violate(`${receiver.name} is not the intended recipient of ${batch.batchId} (interception attempt)`, 'UNAUTHORIZED_CUSTODY');
    }
    requireLicensed(receiver, tx.timestamp);
    const temperature = num(p.temperature, 'Arrival temperature');
    const location = text(p.location, 'Location', { min: 2, max: 120 });
    const { from, shippedAt } = batch.pendingTransfer;
    batch.custodianId = receiver.id;
    batch.pendingTransfer = null;
    const excursion = !inRange(batch, temperature);
    if (batch.status === 'IN_TRANSIT') {
      if (excursion) {
        batch.status = 'QUARANTINED';
        batch.quarantine = { reason: `Cold-chain excursion: ${temperature}°C on arrival (allowed ${batch.storageMin}–${batch.storageMax}°C)`, at: tx.timestamp, txId: tx.id };
        alert(state, tx, ctx, 'HIGH', 'COLD_CHAIN', `${batch.productName} (${batch.batchId}) auto-quarantined: ${temperature}°C on arrival at ${receiver.name}`, batch.batchId);
      } else {
        batch.status = 'ACTIVE';
      }
    }
    history(batch, tx, ctx, { from, to: receiver.id, temperature, location, transitHours: (tx.timestamp - shippedAt) / 3600000, excursion });
  },

  DISPENSE(state, tx, ctx) {
    const pharmacy = signer(state, tx);
    requireRole(pharmacy, ['PHARMACY'], 'dispense medicines to patients');
    const p = tx.payload || {};
    const batch = requireBatch(state, p.batchId);
    if (batch.custodianId !== pharmacy.id || batch.pendingTransfer) {
      violate(`${pharmacy.name} does not hold batch ${batch.batchId}`, 'UNAUTHORIZED_CUSTODY');
    }
    requireLicensed(pharmacy, tx.timestamp);
    blockStatus(batch, tx.timestamp, 'be dispensed');
    const serials = p.serials;
    if (!Array.isArray(serials) || serials.length < 1 || serials.length > config.MAX_UNITS_PER_DISPENSE) {
      fail(`Dispense between 1 and ${config.MAX_UNITS_PER_DISPENSE} units at a time`);
    }
    const seen = new Set();
    for (const s of serials) {
      if (!Number.isInteger(s) || s < 1 || s > batch.quantity) fail(`Serial ${s} is outside this batch (1-${batch.quantity})`);
      if (seen.has(s)) fail(`Serial ${s} listed twice`);
      seen.add(s);
      const existing = state.units.get(unitIdFor(batch.batchId, s));
      if (existing && existing.dispensedAt) violate(`Unit ${unitIdFor(batch.batchId, s)} was already dispensed (possible duplicate/cloned pack)`, 'DUPLICATE_DISPENSE');
    }
    for (const s of serials) {
      const unit = state.getOrCreateUnit(unitIdFor(batch.batchId, s), batch.batchId, s);
      unit.dispensedAt = tx.timestamp;
      unit.pharmacyId = pharmacy.id;
      unit.dispenseTx = tx.id;
      unit.dispenseBlock = ctx.blockIndex;
    }
    batch.dispensedCount += serials.length;
    if (batch.dispensedCount >= batch.quantity) batch.status = 'DEPLETED';
    const sorted = [...serials].sort((a, b) => a - b);
    history(batch, tx, ctx, { count: serials.length, firstSerial: sorted[0], lastSerial: sorted[sorted.length - 1], location: pharmacy.location });
  },

  RECALL(state, tx, ctx) {
    const actor = signer(state, tx);
    const p = tx.payload || {};
    const batch = requireBatch(state, p.batchId);
    const isOwnManufacturer = actor.role === 'MANUFACTURER' && batch.manufacturerId === actor.id;
    if (actor.role !== 'REGULATOR' && !isOwnManufacturer) {
      violate(`${actor.name} is not authorised to recall ${batch.batchId}`, 'UNAUTHORIZED_ROLE');
    }
    if (batch.status === 'RECALLED') fail('Batch is already recalled');
    const reason = text(p.reason, 'Recall reason', { min: 3, max: 300 });
    batch.status = 'RECALLED';
    batch.recall = { reason, by: actor.id, at: tx.timestamp, txId: tx.id };
    history(batch, tx, ctx, { reason });
    alert(state, tx, ctx, 'CRITICAL', 'RECALL', `${batch.productName} (${batch.batchId}) recalled by ${actor.name}: ${reason}`, batch.batchId);
  },

  RELEASE(state, tx, ctx) {
    const actor = signer(state, tx);
    requireRole(actor, ['REGULATOR'], 'release quarantined batches');
    requireLicensed(actor, tx.timestamp);
    const p = tx.payload || {};
    const batch = requireBatch(state, p.batchId);
    if (batch.status !== 'QUARANTINED') fail('Only quarantined batches can be released');
    const reason = text(p.reason, 'Release justification', { min: 3, max: 300 });
    batch.status = batch.pendingTransfer ? 'IN_TRANSIT' : 'ACTIVE';
    batch.quarantine = { ...batch.quarantine, releasedAt: tx.timestamp, releasedBy: actor.id, releaseReason: reason };
    history(batch, tx, ctx, { reason });
    alert(state, tx, ctx, 'INFO', 'RELEASE', `${batch.batchId} released from quarantine by ${actor.name}`, batch.batchId);
  },

  EXPIRE(state, tx, ctx) {
    if (tx.from !== 'SYSTEM') fail('Only the contract authority can expire batches');
    const batch = requireBatch(state, (tx.payload || {}).batchId);
    if (!isExpired(batch, tx.timestamp)) fail('Batch has not reached its expiry date');
    if (['EXPIRED', 'RECALLED', 'DEPLETED'].includes(batch.status)) fail('Batch is already out of circulation');
    batch.status = 'EXPIRED';
    history(batch, tx, ctx, { reason: `Expiry date ${batch.expiryDate} reached – automatically blocked by smart contract` });
    alert(state, tx, ctx, 'MEDIUM', 'EXPIRY', `${batch.productName} (${batch.batchId}) expired and was blocked from sale`, batch.batchId);
  },

  SCAN(state, tx, ctx) {
    if (tx.from !== 'SYSTEM') fail('Only the contract authority can record verification scans');
    const p = tx.payload || {};
    if (!SCAN_RESULTS.includes(p.result)) fail('Invalid scan result');
    const entry = {
      code: String(p.code || '').slice(0, 300), kind: p.kind || 'UNKNOWN', batchId: p.batchId || null, unitId: p.unitId || null,
      result: p.result, reasons: Array.isArray(p.reasons) ? p.reasons.map(String) : [], location: String(p.location || 'Unknown').slice(0, 120),
      timestamp: tx.timestamp, txId: tx.id, blockIndex: ctx.blockIndex,
    };
    state.scans.push(entry);
    // Only scans of authentic (signature-valid) unit labels are attached to the unit's scan history.
    if (entry.unitId && p.authentic === true && state.batches.has(entry.batchId)) {
      state.getOrCreateUnit(entry.unitId, entry.batchId, p.serial).scans.push({ timestamp: tx.timestamp, location: entry.location, result: entry.result });
    }
    if (entry.result === 'COUNTERFEIT' || entry.result === 'SUSPICIOUS') {
      alert(state, tx, ctx, entry.result === 'COUNTERFEIT' ? 'CRITICAL' : 'HIGH', 'FRAUD_SCAN',
        `${entry.result} product scanned in ${entry.location}: ${entry.reasons[0] || ''}`, entry.batchId);
    }
  },

  VIOLATION(state, tx, ctx) {
    if (tx.from !== 'SYSTEM') fail('Only the contract authority can record violations');
    const p = tx.payload || {};
    const entry = {
      attemptedType: String(p.attemptedType), actorId: String(p.actorId), batchId: p.batchId || null,
      code: String(p.code), reason: String(p.reason), timestamp: tx.timestamp, txId: tx.id, blockIndex: ctx.blockIndex,
    };
    state.violations.push(entry);
    const actor = state.participants.get(entry.actorId);
    alert(state, tx, ctx, 'HIGH', 'VIOLATION', `Blocked ${entry.attemptedType} by ${actor ? actor.name : entry.actorId}: ${entry.reason}`, entry.batchId);
  },
};

function execute(state, tx, ctx) {
  const handler = handlers[tx.type];
  if (!handler) fail(`Unknown transaction type ${tx.type}`);
  handler(state, tx, ctx);
}

module.exports = { execute, ContractError, isExpired, daysLeft, licenseProblem, TX_TYPES: Object.keys(handlers) };
