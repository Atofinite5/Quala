// demo.js — clickable demo phrases. They go through the SAME handleUtterance
// code path as real speech, so the demo works with no mic at all.
(function (root) {
  'use strict';
  var PHRASES = [
    'Asian Paint ek dabba, do packet M-Seal',
    'nahi, teen',
    'Asian Paint ek dabba',
    'twenty meter wire, paanch switch',
    'last wala hatao',
    'M-Seal hatao',
    'chawal kitne ka?',
    'bill bana do',
    'cash mila'
  ];
  var api = { PHRASES: PHRASES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloDemo = api;
})(typeof window !== 'undefined' ? window : globalThis);
