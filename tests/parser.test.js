// tests/parser.test.js — at least 15 utterances, plus number words, Devanagari, commands.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../public/js/parser.js');
const catalogue = require('../data/catalogue.json');
const M = require('../public/js/matcher.js');

test('demo phrase 1: two segments, Hindi numbers', () => {
  const r = P.parseUtterance('Asian Paint ek dabba, do packet M-Seal');
  assert.equal(r.type, 'add');
  assert.equal(r.segments.length, 2);
  assert.equal(r.segments[0].productText, 'asian paint');
  assert.equal(r.segments[0].qty, 1);
  assert.equal(r.segments[0].unit, 'dabba');
  assert.equal(r.segments[1].qty, 2);
  assert.equal(r.segments[1].unit, 'packet');
  assert.equal(r.segments[1].productText, 'm-seal');
});

test('demo phrase 2: nahi, teen = set last qty 3', () => {
  const r = P.parseUtterance('nahi, teen');
  assert.equal(r.type, 'set-last-qty');
  assert.equal(r.qty, 3);
});

test('demo phrase 3: single ambiguous item', () => {
  const r = P.parseUtterance('Asian Paint ek dabba');
  assert.equal(r.type, 'add');
  assert.equal(r.segments[0].qty, 1);
  assert.equal(r.segments[0].unit, 'dabba');
});

test('demo phrase 4: English number + meter unit', () => {
  const r = P.parseUtterance('twenty meter wire, paanch switch');
  assert.equal(r.type, 'add');
  assert.equal(r.segments[0].qty, 20);
  assert.equal(r.segments[0].unit, 'meter');
  assert.equal(r.segments[0].productText, 'wire');
  assert.equal(r.segments[1].qty, 5);
  assert.equal(r.segments[1].productText, 'switch');
});

test('demo phrase 5: last wala hatao', () => {
  assert.equal(P.parseUtterance('last wala hatao').type, 'remove-last');
});

test('demo phrase 6: remove by name', () => {
  const r = P.parseUtterance('M-Seal hatao');
  assert.equal(r.type, 'remove-item');
  assert.equal(r.productText, 'm-seal');
});

test('demo phrase 7: price-only query adds nothing', () => {
  const r = P.parseUtterance('chawal kitne ka?');
  assert.equal(r.type, 'price-query');
  assert.equal(r.productText, 'chawal');
});

test('demo phrase 8: settle', () => {
  assert.equal(P.parseUtterance('bill bana do').type, 'settle');
  assert.equal(P.parseUtterance('total karo').type, 'settle');
});

test('demo phrase 9: cash mila = payment', () => {
  const r = P.parseUtterance('cash mila');
  assert.equal(r.type, 'payment');
  assert.equal(r.method, 'cash');
  assert.equal(P.parseUtterance('upi mila').method, 'upi');
});

test('number words: dedh, dhai, sau, paav, aadha, sawa', () => {
  assert.equal(P.parseSegment('dedh kilo chawal').qty, 1.5);
  assert.equal(P.parseSegment('dhai kilo dal').qty, 2.5);
  assert.equal(P.parseSegment('sau nag screw').qty, 100);
  assert.equal(P.parseSegment('paav kilo cheeni').qty, 0.25);
  assert.equal(P.parseSegment('aadha kilo atta').qty, 0.5);
  assert.equal(P.parseSegment('sawa kilo chawal').qty, 1.25);
});

test('number words: twenty five, do sau', () => {
  assert.equal(P.parseSegment('twenty five meter wire').qty, 25);
  assert.equal(P.parseSegment('do sau nag keel').qty, 200);
});

test('rate override: rate 240 and 20 rupees', () => {
  assert.equal(P.parseSegment('asian paint rate 240').ratePaise, 24000);
  assert.equal(P.parseSegment('brush 20 rupees').ratePaise, 2000);
  assert.equal(P.parseSegment('tape price bees rupaye').ratePaise, 2000);
  const multi = P.parseSegment('asian paint do sau rupaye');
  assert.equal(multi.ratePaise, 20000);
  assert.equal(multi.productText, 'asian paint');
});

test('corrections: tape teen kar do, rate 25 karo, decimal qty', () => {
  const q = P.parseUtterance('tape teen kar do');
  assert.equal(q.type, 'set-item-qty');
  assert.equal(q.qty, 3);
  const qDec = P.parseUtterance('chawal 1.5 kar do');
  assert.equal(qDec.type, 'set-item-qty');
  assert.equal(qDec.qty, 1.5);
  assert.equal(qDec.productText, 'chawal');
  const rt = P.parseUtterance('rate 25 karo');
  assert.equal(rt.type, 'set-rate');
  assert.equal(rt.ratePaise, 2500);
});

test('cancel-all needs confirmation; haan confirms', () => {
  assert.equal(P.parseUtterance('sab cancel').type, 'cancel-all');
  assert.equal(P.parseUtterance('haan').type, 'confirm-yes');
  assert.equal(P.parseUtterance('nahi').type, 'confirm-no');
});

test('Devanagari input is cleaned and segmented', () => {
  const r = P.parseUtterance('चावल एक किलो');
  assert.equal(r.type, 'add');
  assert.equal(r.segments[0].qty, 1);
  // Devanagari digits
  assert.equal(P.parseSegment('२ किलो चावल').qty, 2);
});

test('choice words: bare ek, tractor wala', () => {
  assert.equal(P.parseUtterance('ek').type, 'choice');
  assert.equal(P.parseUtterance('do').choice, 2);
  const w = P.parseUtterance('tractor wala');
  assert.equal(w.type, 'choice-word');
});

test('noise gate: low confidence, too short, no signal', () => {
  assert.equal(P.noiseGate('hello', 0.4, false).drop, true);
  assert.equal(P.noiseGate('brush', null, true).drop, true); // 1 word
  assert.equal(P.noiseGate('blah blah blah', null, false).drop, true);
  assert.equal(P.noiseGate('asian paint ek dabba', 0.9, true).drop, false);
  assert.equal(P.hasSignal('asian paint ek dabba'), true);
  assert.equal(P.hasSignal('blah blah'), false);
});

test('matcher: mishearing "esian paint" still finds Asian Paint', () => {
  const c = M.matchProduct('esian paint', catalogue);
  assert.ok(c.length > 0);
  assert.ok(c[0].item.name.includes('Asian Paint'));
  assert.ok(c[0].score >= 0.6);
});

test('matcher: Apex vs Tractor is ambiguous on purpose', () => {
  const c = M.matchProduct('asian paint', catalogue);
  assert.ok(c.length >= 2);
  assert.ok(M.isAmbiguous(c), 'top two should be close / low score for bare "asian paint"');
});

test('matcher: Devanagari chawal matches Chawal', () => {
  const c = M.matchProduct('चावल', catalogue);
  assert.ok(c.length > 0);
  assert.ok(c[0].item.name.includes('Chawal'));
});

test('parser + matcher: bhaiyya tuvar ki daal do kilo de do', () => {
  const r = P.parseUtterance('bhaiyya tuvar ki daal do kilo de do');
  assert.equal(r.type, 'add');
  assert.equal(r.segments[0].qty, 2);
  assert.equal(r.segments[0].unit, 'kilo');
  assert.equal(r.segments[0].productText, 'tuvar ki daal');
  assert.equal(M.matchProduct(r.segments[0].productText, catalogue)[0].item.id, 'DAL');
});

test('parser + matcher QA regression: Whisper comma-fragmented "ek, kilo, tuver, key, dal, or do, packet, M-Seal."', () => {
  const r = P.parseUtterance('ek, kilo, tuver, key, dal, or do, packet, M-Seal.');
  assert.equal(r.type, 'add');
  assert.equal(r.segments.length, 2);
  assert.equal(r.segments[0].qty, 1);
  assert.equal(r.segments[0].unit, 'kilo');
  assert.equal(M.matchProduct(r.segments[0].productText, catalogue)[0].item.id, 'DAL');
  assert.equal(r.segments[1].qty, 2);
  assert.equal(r.segments[1].unit, 'packet');
  assert.equal(M.matchProduct(r.segments[1].productText, catalogue)[0].item.id, 'MSEAL');
});

test('parser + matcher QA regression: "Ek kilo tuvar ki dal, or du packet M-Seal."', () => {
  const r = P.parseUtterance('Ek kilo tuvar ki dal, or du packet M-Seal.');
  assert.equal(r.type, 'add');
  assert.equal(r.segments.length, 2);
  assert.equal(r.segments[0].qty, 1);
  assert.equal(M.matchProduct(r.segments[0].productText, catalogue)[0].item.id, 'DAL');
  assert.equal(r.segments[1].qty, 2);
  assert.equal(M.matchProduct(r.segments[1].productText, catalogue)[0].item.id, 'MSEAL');
});
