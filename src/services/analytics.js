'use strict';
/**
 * Supply-chain analytics computed from the blockchain world state:
 * KPIs, bottlenecks (dwell & transit time per stage), fraud attempts and
 * product movement.
 */
const config = require('../config');

const STAGE_ORDER = ['MANUFACTURER', 'DISTRIBUTOR', 'WHOLESALER', 'PHARMACY'];
const titleCase = (s) => s.charAt(0) + s.slice(1).toLowerCase();

function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function lastNDays(n, now) {
  const days = [];
  for (let i = n - 1; i >= 0; i--) days.push(dayKey(now - i * config.DAY));
  return days;
}

function avg(list) {
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}

function computeAnalytics(service, { days = 30 } = {}) {
  const state = service.state;
  const now = service.now();
  const batches = [...state.batches.values()];
  const participants = [...state.participants.values()];
  const role = (id) => (state.participants.get(id) || {}).role;

  // ---------------- KPIs
  const statusCounts = { ACTIVE: 0, IN_TRANSIT: 0, QUARANTINED: 0, RECALLED: 0, EXPIRED: 0, DEPLETED: 0 };
  let totalUnits = 0;
  let dispensedUnits = 0;
  let nearExpiry = 0;
  for (const b of batches) {
    statusCounts[b.status] = (statusCounts[b.status] || 0) + 1;
    totalUnits += b.quantity;
    dispensedUnits += b.dispensedCount;
    const left = (Date.parse(b.expiryDate) - now) / config.DAY;
    if (left > 0 && left <= config.NEAR_EXPIRY_DAYS && !['RECALLED', 'EXPIRED', 'DEPLETED'].includes(b.status)) nearExpiry++;
  }
  const scanResults = { GENUINE: 0, SUSPICIOUS: 0, UNSAFE: 0, COUNTERFEIT: 0 };
  for (const s of state.scans) scanResults[s.result]++;
  const fraudAttempts = scanResults.COUNTERFEIT + scanResults.SUSPICIOUS + state.violations.length;

  const kpis = {
    blocks: service.ledger.chain.length,
    transactions: service.ledger.txIndex.size,
    participants: participants.length,
    batches: batches.length,
    units: totalUnits,
    dispensedUnits,
    inTransit: statusCounts.IN_TRANSIT,
    nearExpiry,
    scans: state.scans.length,
    genuineScans: scanResults.GENUINE,
    counterfeitScans: scanResults.COUNTERFEIT,
    suspiciousScans: scanResults.SUSPICIOUS,
    violations: state.violations.length,
    fraudAttempts,
    recalled: statusCounts.RECALLED,
    quarantined: statusCounts.QUARANTINED,
  };

  // ---------------- Bottlenecks: holding time per role & transit time per route
  const holding = {}; // role -> [hours]
  const transit = {}; // "A → B" -> [hours]
  const delayedShipments = [];
  for (const b of batches) {
    let heldSince = null;
    let holderRole = null;
    for (const e of b.history) {
      if (e.type === 'CREATE_BATCH') {
        heldSince = e.timestamp;
        holderRole = 'MANUFACTURER';
      } else if (e.type === 'SHIP') {
        if (heldSince !== null && holderRole) (holding[holderRole] = holding[holderRole] || []).push((e.timestamp - heldSince) / 3600000);
        heldSince = null;
      } else if (e.type === 'RECEIVE') {
        const route = `${titleCase(role(e.from))} → ${titleCase(role(e.to))}`;
        (transit[route] = transit[route] || []).push(e.transitHours);
        heldSince = e.timestamp;
        holderRole = role(e.to);
      }
    }
    if (b.pendingTransfer) {
      const hours = (now - b.pendingTransfer.shippedAt) / 3600000;
      const route = `${titleCase(role(b.pendingTransfer.from))} → ${titleCase(role(b.pendingTransfer.to))}`;
      (transit[route] = transit[route] || []).push(hours); // stuck shipments count towards bottlenecks
      if (hours >= config.DELAYED_TRANSIT_HOURS) {
        delayedShipments.push({
          batchId: b.batchId, productName: b.productName, from: service.name(b.pendingTransfer.from), to: service.name(b.pendingTransfer.to),
          shippedAt: b.pendingTransfer.shippedAt, hours: Math.round(hours),
        });
      }
    }
  }
  const stages = [];
  for (const r of STAGE_ORDER) {
    if (holding[r]) stages.push({ stage: `${titleCase(r)} holding`, kind: 'holding', avgHours: avg(holding[r]), samples: holding[r].length });
  }
  for (const [route, list] of Object.entries(transit)) {
    stages.push({ stage: `${route} transit`, kind: 'transit', avgHours: avg(list), samples: list.length });
  }
  const sortedStages = [...stages].sort((a, b) => b.avgHours - a.avgHours);
  const bottleneck = sortedStages[0] || null;

  // ---------------- Movement & fraud time series
  const dayList = lastNDays(days, now);
  const blank = () => Object.fromEntries(dayList.map((d) => [d, 0]));
  const movement = { CREATE_BATCH: blank(), SHIP: blank(), RECEIVE: blank(), DISPENSE: blank() };
  const routeCounts = {};
  for (const b of batches) {
    for (const e of b.history) {
      const k = dayKey(e.timestamp);
      if (movement[e.type] && k in movement[e.type]) movement[e.type][k] += e.type === 'DISPENSE' ? e.count : 1;
      if (e.type === 'SHIP') {
        const key = `${service.name(e.from)} → ${service.name(e.to)}`;
        routeCounts[key] = (routeCounts[key] || 0) + 1;
      }
    }
  }
  const fraudSeries = { COUNTERFEIT: blank(), SUSPICIOUS: blank(), VIOLATION: blank() };
  const fraudByType = {};
  const fraudByLocation = {};
  for (const s of state.scans) {
    if (s.result !== 'COUNTERFEIT' && s.result !== 'SUSPICIOUS') continue;
    const k = dayKey(s.timestamp);
    if (k in fraudSeries[s.result]) fraudSeries[s.result][k]++;
    const type = s.result === 'COUNTERFEIT' ? classifyCounterfeit(s.reasons[0] || '') : 'Cloned / diverted pack';
    fraudByType[type] = (fraudByType[type] || 0) + 1;
    fraudByLocation[s.location] = (fraudByLocation[s.location] || 0) + 1;
  }
  for (const v of state.violations) {
    const k = dayKey(v.timestamp);
    if (k in fraudSeries.VIOLATION) fraudSeries.VIOLATION[k]++;
    const type = VIOLATION_LABELS[v.code] || v.code;
    fraudByType[type] = (fraudByType[type] || 0) + 1;
  }

  // ---------------- Inventory by participant (units currently held)
  const inventory = participants
    .filter((p) => p.role !== 'REGULATOR')
    .map((p) => {
      const held = batches.filter((b) => b.custodianId === p.id && !b.pendingTransfer && !['RECALLED', 'EXPIRED', 'DEPLETED'].includes(b.status));
      return { id: p.id, name: p.name, role: p.role, location: p.location, batches: held.length, units: held.reduce((a, b) => a + b.quantity - b.dispensedCount, 0) };
    })
    .sort((a, b) => STAGE_ORDER.indexOf(a.role) - STAGE_ORDER.indexOf(b.role));

  const productTotals = {};
  for (const b of batches) productTotals[b.productName] = (productTotals[b.productName] || 0) + b.quantity;

  return {
    generatedAt: now,
    kpis,
    statusCounts,
    scanResults,
    stages: sortedStages,
    bottleneck,
    delayedShipments,
    days: dayList,
    movement: Object.fromEntries(Object.entries(movement).map(([k, v]) => [k, dayList.map((d) => v[d])])),
    fraudSeries: Object.fromEntries(Object.entries(fraudSeries).map(([k, v]) => [k, dayList.map((d) => v[d])])),
    fraudByType,
    fraudByLocation,
    routes: Object.entries(routeCounts).map(([route, count]) => ({ route, count })).sort((a, b) => b.count - a.count),
    inventory,
    productTotals,
    alerts: [...state.alerts].sort((a, b) => b.timestamp - a.timestamp).slice(0, 40),
  };
}

const VIOLATION_LABELS = {
  UNAUTHORIZED_CUSTODY: 'Unauthorised custody transfer',
  UNLICENSED_PARTY: 'Unlicensed party',
  EXPIRED_PRODUCT: 'Expired product movement',
  RECALLED_PRODUCT: 'Recalled product movement',
  QUARANTINED_PRODUCT: 'Quarantined product movement',
  INVALID_FLOW: 'Illegal distribution path',
  TEMPERATURE_EXCURSION: 'Cold-chain breach',
  SHELF_LIFE: 'Shelf-life rule breach',
  IDENTITY_MISMATCH: 'Identity / tag mismatch',
  DUPLICATE_TAG: 'Cloned RFID tag',
  DUPLICATE_DISPENSE: 'Duplicate dispense',
  UNAUTHORIZED_ROLE: 'Unauthorised role action',
};

function classifyCounterfeit(reason) {
  if (/signature/i.test(reason)) return 'Forged label signature';
  if (/does not exist/i.test(reason)) return 'Unknown batch';
  if (/never produced/i.test(reason)) return 'Invalid serial number';
  return 'Unrecognised code';
}

module.exports = { computeAnalytics };
