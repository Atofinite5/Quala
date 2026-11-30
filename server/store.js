// store.js — JSON-file persistence. No database, no native builds.
// Bills live in data/bills.json; catalogue overrides live in
// data/catalogue.override.json (seed in data/catalogue.json is never overwritten).
const fs = require('fs');
const path = require('path');

const SEED_DIR = path.join(__dirname, '..', 'data');
const DATA_DIR = process.env.VERCEL ? '/tmp/quala-data' : SEED_DIR;
const SEED_PATH = path.join(SEED_DIR, 'catalogue.json');
const OVERRIDE_PATH = path.join(DATA_DIR, 'catalogue.override.json');
const BILLS_PATH = path.join(DATA_DIR, 'bills.json');

function ensureDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { /* ignore */ }
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDir();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function loadCatalogue() {
  const seed = readJson(SEED_PATH, []);
  const override = readJson(OVERRIDE_PATH, null);
  return override && Array.isArray(override) && override.length ? override : seed;
}

function saveCatalogue(items) {
  if (!Array.isArray(items)) throw new Error('catalogue must be an array');
  writeJson(OVERRIDE_PATH, items);
  return items;
}

function loadBills() {
  return readJson(BILLS_PATH, []);
}

function saveBills(bills) {
  writeJson(BILLS_PATH, bills);
  return bills;
}

// Save a bill, decrement stock for each line, return the saved bill.
function recordBill(bill, catalogue) {
  const bills = loadBills();
  const saved = Object.assign({}, bill, {
    id: 'B' + Date.now().toString(36).toUpperCase() + bills.length,
    createdAt: new Date().toISOString(),
  });
  bills.push(saved);
  saveBills(bills);
  // Decrement stock (never below 0) and persist as an override.
  if (Array.isArray(catalogue)) {
    let changed = false;
    for (const line of saved.lines || []) {
      const item = catalogue.find((c) => c.id === line.itemId);
      if (item && typeof item.stock === 'number') {
        item.stock = Math.max(0, item.stock - line.qty);
        changed = true;
      }
    }
    if (changed) saveCatalogue(catalogue);
  }
  return saved;
}

module.exports = { loadCatalogue, saveCatalogue, loadBills, saveBills, recordBill, DATA_DIR };
