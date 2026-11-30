// tests/speech_rohan.test.js — 16kHz WAV encoder + Rohan agent output normalization.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../public/js/speech.js');
const R = require('../server/rohan.js');
const P = require('../public/js/parser.js');
const SH = require('../server/sheets.js');
const SL = require('../server/slack.js');
const catalogue = require('../data/catalogue.json');

test('speech: resamplePcm downsamples 48kHz to 16kHz cleanly', () => {
  const input = new Float32Array(4800);
  for (let i = 0; i < input.length; i++) input[i] = Math.sin(i / 10);
  const out = S.resamplePcm(input, 48000, 16000);
  assert.equal(out.length, 1600);
});

test('speech: encodeWavBytes builds valid 16kHz 16-bit mono RIFF WAV', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const buf = S.encodeWavBytes(samples, 16000);
  const view = new DataView(buf);
  const tag = (off) => String.fromCharCode(
    view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3)
  );
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt ');
  assert.equal(tag(36), 'data');
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16000); // 16kHz
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(buf.byteLength, 44 + samples.length * 2);
});

test('rohan: normalizeRohanOutput validates actions and sanitizes bad shapes', () => {
  const add = R.normalizeRohanOutput({
    action: 'add',
    items: [{ itemId: 'MSEAL', qty: 2, unit: 'packet', ratePaise: 3500 }],
  });
  assert.equal(add.action, 'add');
  assert.equal(add.items[0].itemId, 'MSEAL');
  assert.equal(add.items[0].qty, 2);

  const qty = R.normalizeRohanOutput({ action: 'set-item-qty', itemId: 'TAPE', qty: 4 });
  assert.deepEqual(qty, { action: 'set-item-qty', itemId: 'TAPE', qty: 4 });

  const pay = R.normalizeRohanOutput({ action: 'payment', method: 'upi' });
  assert.deepEqual(pay, { action: 'payment', method: 'upi' });

  const bad = R.normalizeRohanOutput(null);
  assert.equal(bad.action, 'reply');
});

test('rohan: buildSystemPrompt includes Rohan identity and catalogue items', () => {
  const prompt = R.buildSystemPrompt(catalogue, []);
  assert.ok(prompt.includes('Rohan'));
  assert.ok(prompt.includes('APEX10'));
  assert.ok(prompt.includes('MSEAL'));
});

test('parser: sheet & format voice commands', () => {
  assert.deepEqual(P.parseUtterance('discount column add karo'), {
    type: 'sheet-format', op: 'add-column', column: 'discount', raw: 'discount column add karo',
  });
  assert.deepEqual(P.parseUtterance('gst column hatao'), {
    type: 'sheet-format', op: 'remove-column', column: 'gst', raw: 'gst column hatao',
  });
  assert.equal(P.parseUtterance('header sky blue karo').op, 'header-color');
  assert.equal(P.parseUtterance('header sky blue karo').color, '#0ea5e9');
  assert.equal(P.parseUtterance('format hatao').op, 'reset-format');
  assert.equal(P.parseUtterance('google sheet sync karo').op, 'sync-sheets');
  assert.equal(P.parseUtterance('slack pe bhejo').op, 'send-slack');
  assert.equal(P.parseUtterance('excel download karo').op, 'export-xlsx');
});

test('rohan: normalizes sheet-format ops cleanly', () => {
  const sf = R.normalizeRohanOutput({
    action: 'sheet-format',
    ops: [
      { op: 'add-column', column: 'Discount' },
      { op: 'header-color', color: '#0ea5e9' },
      { op: 'invalid-op' },
    ],
  });
  assert.equal(sf.action, 'sheet-format');
  assert.equal(sf.ops.length, 2);
  assert.equal(sf.ops[0].op, 'add-column');
  assert.equal(sf.ops[1].color, '#0ea5e9');
});

test('sheets: parseSpreadsheetId extracts ID from URL or raw ID', () => {
  assert.equal(SH.parseSpreadsheetId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'), '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
  assert.equal(SH.parseSpreadsheetId('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'), '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
  assert.equal(SH.parseSpreadsheetId('bad'), '');
});

test('slack: getStatus returns clean OAuth status object', () => {
  const st = SL.getStatus();
  assert.equal(typeof st.configured, 'boolean');
  assert.equal(typeof st.connected, 'boolean');
  assert.ok(String(st.redirectUri).endsWith('/api/auth/slack/callback'));
});
