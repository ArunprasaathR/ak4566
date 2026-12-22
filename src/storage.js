'use strict';
const fs = require('fs');
const path = require('path');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function loadJSON(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Atomic write: write to a temp file then rename over the target. */
function saveJSON(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function paths(dataDir) {
  return {
    chain: path.join(dataDir, 'chain.json'),
    wallets: path.join(dataDir, 'wallets.json'),
  };
}

module.exports = { ensureDir, loadJSON, saveJSON, paths };
