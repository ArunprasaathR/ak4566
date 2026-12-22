'use strict';
const path = require('path');

const DAY = 24 * 60 * 60 * 1000;

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  DATA_DIR: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
  // Number of leading hex zeros required for a block hash (proof-of-work).
  DIFFICULTY: Number(process.env.POW_DIFFICULTY) || 3,

  // ---- Smart-contract compliance rules ----
  MIN_SHELF_LIFE_AT_RELEASE_DAYS: 90, // a new batch must have >= 90 days before expiry
  MIN_SHELF_LIFE_FOR_SHIPMENT_DAYS: 30, // cannot ship a batch with < 30 days of shelf life left
  MAX_QUANTITY_PER_BATCH: 100000,
  MAX_UNITS_PER_DISPENSE: 500,

  // ---- Analytics / fraud detection ----
  NEAR_EXPIRY_DAYS: 60,
  CLONE_SCAN_THRESHOLD: 5, // a unit scanned more than this many times is suspicious
  CLONE_LOCATION_THRESHOLD: 3, // a unit scanned in this many distinct places is suspicious
  DELAYED_TRANSIT_HOURS: 72,

  EXPIRY_SWEEP_INTERVAL_MS: 10 * 60 * 1000,
  TOKEN_TTL_MS: 8 * 60 * 60 * 1000,

  ROLES: ['REGULATOR', 'MANUFACTURER', 'DISTRIBUTOR', 'WHOLESALER', 'PHARMACY'],
  // Which role may hand custody of a batch to which other role.
  ALLOWED_FLOWS: {
    MANUFACTURER: ['DISTRIBUTOR'],
    DISTRIBUTOR: ['WHOLESALER', 'PHARMACY'],
    WHOLESALER: ['PHARMACY'],
  },
  DAY,
};
