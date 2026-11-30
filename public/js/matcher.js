// matcher.js — pure functions, no Node-only APIs. Works in browser + node:test.
// Normalise Hinglish/Devanagari, Levenshtein fuzzy match, score in [0,1].
(function (root) {
  'use strict';

  // Small Devanagari -> Roman map (written by hand for this project).
  var DEVA_MAP = {
    'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai',
    'ओ': 'o', 'औ': 'au', 'ं': 'n', 'ः': 'h', 'ँ': 'n',
    'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
    'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
    'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
    'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
    'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
    'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
    'क्ष': 'ksh', 'त्र': 'tr', 'ज्ञ': 'gy',
    'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai',
    'ो': 'o', 'ौ': 'au', '्': '', 'ृ': 'ri', '०': '0', '१': '1', '२': '2', '३': '3',
    '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9'
  };

  function transliterate(text) {
    if (!text) return '';
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      out += (ch in DEVA_MAP) ? DEVA_MAP[ch] : ch;
    }
    return out;
  }

  function normalizeText(text) {
    if (!text) return '';
    var s = String(text).toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    s = transliterate(s);
    s = s.replace(/[^a-z0-9\s\-]/g, ' '); // strip punctuation, keep hyphens
    s = s.replace(/-+/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function levenshtein(a, b) {
    a = a || ''; b = b || '';
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) {
        var cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[b.length];
  }

  function stripConnectors(s) {
    var tokens = s.split(' ').filter(Boolean);
    if (tokens.length <= 1) return s;
    var filtered = tokens.filter(function (t) {
      return t !== 'ka' && t !== 'ki' && t !== 'key' && t !== 'ke' && t !== 'ko' && t !== 'wala' && t !== 'wali' && t !== 'wale';
    });
    return filtered.length ? filtered.join(' ') : s;
  }

  function phonetic(s) {
    return stripConnectors(s)
      .replace(/aa/g, 'a')
      .replace(/ee/g, 'i')
      .replace(/oo/g, 'u')
      .replace(/uu/g, 'u')
      .replace(/sh/g, 's');
  }

  function hasWholePhrase(haystack, needle) {
    if (!haystack || !needle) return false;
    return (' ' + haystack + ' ').indexOf(' ' + needle + ' ') !== -1;
  }

  function scoreRaw(q, c) {
    if (!q || !c) return 0;
    if (q === c) return 1;
    if (hasWholePhrase(c, q)) return 0.95; // query matches whole phrase inside alias
    if (hasWholePhrase(q, c)) return 0.9;  // alias matches whole phrase inside query
    var qt = q.split(' '), ct = c.split(' ');
    var total = 0;
    for (var i = 0; i < qt.length; i++) {
      var best = 0;
      for (var j = 0; j < ct.length; j++) {
        var d = levenshtein(qt[i], ct[j]);
        var maxLen = Math.max(qt[i].length, ct[j].length);
        var s = maxLen ? 1 - d / maxLen : 0;
        var allowed = (d === 0) || (maxLen >= 4 && d <= 2) || (maxLen === 3 && d === 1);
        if (allowed && s > best) best = s;
      }
      total += best;
    }
    var tokenScore = total / qt.length;
    // Small penalty when query has many extra tokens the candidate lacks.
    var coverage = qt.length / Math.max(ct.length, qt.length);
    return Math.round(tokenScore * (0.7 + 0.3 * coverage) * 1000) / 1000;
  }

  // Token-level score: best per-token match averaged, with exact-substring & Hinglish phonetic bonus.
  function scoreText(query, candidate) {
    var q = normalizeText(query);
    var c = normalizeText(candidate);
    if (!q || !c) return 0;
    var direct = scoreRaw(q, c);
    if (direct === 1) return 1;
    var pq = phonetic(q);
    var pc = phonetic(c);
    var phScore = scoreRaw(pq, pc);
    return Math.max(direct, phScore);
  }

  // Match a product phrase against the catalogue. Returns candidates sorted desc.
  function matchProduct(query, catalogue) {
    var results = [];
    var q = normalizeText(query);
    if (!q || !catalogue) return results;
    for (var i = 0; i < catalogue.length; i++) {
      var item = catalogue[i];
      var names = [item.name].concat(item.aliases || []);
      var best = 0;
      for (var k = 0; k < names.length; k++) {
        var s = scoreText(q, names[k]);
        if (s > best) best = s;
      }
      if (best > 0) results.push({ item: item, score: best });
    }
    results.sort(function (a, b) { return b.score - a.score; });
    return results;
  }

  function isAmbiguous(candidates) {
    if (!candidates || !candidates.length) return false;
    if (candidates[0].score < 0.70) return true;
    if (candidates.length > 1 && (candidates[0].score - candidates[1].score) < 0.08) return true;
    return false;
  }

  var api = { transliterate: transliterate, normalizeText: normalizeText, levenshtein: levenshtein, scoreText: scoreText, matchProduct: matchProduct, isAmbiguous: isAmbiguous };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloMatcher = api;
})(typeof window !== 'undefined' ? window : globalThis);
