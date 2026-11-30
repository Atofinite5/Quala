// tests/matcher.test.js — normalise, transliterate, Levenshtein, billing paise maths.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/matcher.js');
const B = require('../public/js/billing.js');
const catalogue = require('../data/catalogue.json');

test('catalogue has ~40 items with paise rates', () => {
  assert.ok(catalogue.length >= 39 && catalogue.length <= 45, 'got ' + catalogue.length);
  for (const it of catalogue) {
    assert.ok(Number.isInteger(it.rate_paise), it.id + ' rate must be integer paise');
    assert.ok(it.rate_paise > 0);
    assert.ok(Array.isArray(it.aliases) && it.aliases.length > 0);
  }
});

test('normalizeText strips punctuation and lowercases', () => {
  assert.equal(M.normalizeText('Asian Paint, Ek Dabba!'), 'asian paint ek dabba');
});

test('transliterate Devanagari to Roman', () => {
  assert.equal(M.transliterate('चावल'), 'chavl');
  assert.equal(M.normalizeText('चावल'), 'chavl');
});

test('levenshtein distances', () => {
  assert.equal(M.levenshtein('brush', 'brush'), 0);
  assert.equal(M.levenshtein('brush', 'brash'), 1);
  assert.equal(M.levenshtein('paint', 'pant'), 1);
  assert.equal(M.levenshtein('', 'abc'), 3);
});

test('scoreText: exact = 1, substring high, junk low', () => {
  assert.equal(M.scoreText('brush', 'brush'), 1);
  assert.ok(M.scoreText('brush', 'paint brush 4 inch') >= 0.9);
  assert.ok(M.scoreText('xyzqq', 'paint brush') < 0.4);
});

test('matchProduct: every demo phrase product finds a match', () => {
  const phrases = ['asian paint', 'm-seal', 'wire', 'switch', 'chawal', 'tape', 'brush'];
  for (const p of phrases) {
    const c = M.matchProduct(p, catalogue);
    assert.ok(c.length && c[0].score >= 0.6, p + ' should match, got ' + JSON.stringify(c.slice(0, 1)));
  }
});

test('matchProduct: "em seal" mishearing finds M-Seal', () => {
  const c = M.matchProduct('em seal', catalogue);
  assert.equal(c[0].item.id, 'MSEAL');
});

test('matchProduct: "esian paint" finds Asian Paint items first', () => {
  const c = M.matchProduct('esian paint', catalogue);
  assert.ok(c[0].item.name.startsWith('Asian Paint'));
});

test('isAmbiguous: clear match is not ambiguous', () => {
  const c = M.matchProduct('m-seal', catalogue);
  assert.equal(M.isAmbiguous(c), false);
});

test('billing: paise maths, no floats', () => {
  const lines = [
    { qty: 1, ratePaise: 240000, gstPct: 18 }, // Apex 10kg Rs 2400
    { qty: 2, ratePaise: 3500, gstPct: 18 },   // M-Seal x2 Rs 35
  ];
  const t = B.totals(lines);
  assert.equal(t.subtotalPaise, 247000);
  assert.equal(t.gstPaise, Math.round(240000 * 0.18) + Math.round(7000 * 0.18));
  assert.equal(t.totalPaise, t.subtotalPaise + t.gstPaise);
  assert.equal(B.formatPaise(240000), '₹2,400.00');
  assert.equal(B.formatPaise(54000), '₹540.00');
  assert.equal(B.upiAmount(54000), '540.00');
  assert.equal(B.upiAmount(54050), '540.50');
});

test('billing: fractional qty (dedh kilo) rounds once', () => {
  const lines = [{ qty: 1.5, ratePaise: 5500, gstPct: 0 }];
  assert.equal(B.lineAmount(lines[0]), 8250);
  assert.equal(B.formatPaise(8250), '₹82.50');
});

test('billing: rupees in words for TTS total', () => {
  assert.equal(B.rupeesInWords(540), 'paanch sau chaalees');
  assert.equal(B.rupeesInWords(260), 'do sau saath');
  assert.equal(B.speakTotal(54000), 'Kul paanch sau chaalees rupaye hua.');
});

test('UPI string format', () => {
  const U = require('../public/js/upi.js');
  const s = U.buildUpiString({ vpa: 'bolobill@upi', shopName: 'Bolo Bill', amountPaise: 54000 });
  assert.equal(s, 'upi://pay?pa=bolobill%40upi&pn=Bolo%20Bill&am=540.00&cu=INR');
});

test('matchProduct: Hinglish connectors & spelling variants (tuvar ki daal, sarso ka tel, chini)', () => {
  const dal = M.matchProduct('tuvar ki daal', catalogue);
  assert.equal(dal[0].item.id, 'DAL');
  assert.ok(dal[0].score >= 0.9);
  assert.equal(M.matchProduct('sarso ka tel', catalogue)[0].item.id, 'TEL');
  assert.equal(M.matchProduct('chai ki patti', catalogue)[0].item.id, 'CHAI');
  assert.equal(M.matchProduct('chini', catalogue)[0].item.id, 'CHEENI');
});

test('matcher QA regression: garbled "ekkil og túrk í dal" does NOT false-match Nails or Salt', () => {
  const c = M.matchProduct('ekkil og túrk í dal', catalogue);
  const nails = c.find((x) => x.item.id === 'NAILS');
  assert.ok(!nails || nails.score < 0.4, 'substring "kil" inside "ekkil" must not match Nails');
  const namak = c.find((x) => x.item.id === 'NAMAK');
  assert.ok(!namak || namak.score < 0.4, 'unrelated Namak must not clear match threshold');
});

test('matcher QA regression: tuver key dal & m-seal resolve cleanly without ambiguity', () => {
  const dal = M.matchProduct('tuver key dal', catalogue);
  assert.equal(dal[0].item.id, 'DAL');
  assert.ok(dal[0].score >= 0.65);
  assert.equal(M.isAmbiguous(dal), false);

  const mseal = M.matchProduct('m-seal', catalogue);
  assert.equal(mseal[0].item.id, 'MSEAL');
  assert.ok(mseal[0].score >= 0.9);
  assert.equal(M.isAmbiguous(mseal), false);
});
