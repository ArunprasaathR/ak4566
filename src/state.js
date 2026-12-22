'use strict';
/**
 * World state derived by replaying every transaction on the chain.
 * It is never persisted directly: the blockchain is the single source of truth.
 */
class WorldState {
  constructor() {
    this.network = null;
    this.systemPublicKey = null;
    this.participants = new Map(); // id -> participant
    this.batches = new Map(); // batchId -> batch
    this.epcIndex = new Map(); // RFID EPC -> batchId
    this.units = new Map(); // unitId -> { dispensedAt, scans, ... }
    this.scans = []; // consumer verification log
    this.violations = []; // rejected compliance attempts
    this.alerts = []; // notable events for the dashboard
  }

  getOrCreateUnit(unitId, batchId, serial) {
    let unit = this.units.get(unitId);
    if (!unit) {
      unit = { unitId, batchId, serial, dispensedAt: null, pharmacyId: null, dispenseTx: null, scans: [] };
      this.units.set(unitId, unit);
    }
    return unit;
  }
}

module.exports = { WorldState };
