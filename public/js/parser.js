// parser.js — Hinglish utterance -> structured intent. Pure functions, no Node APIs.
// Handles Hindi + English number words, units, rates, and voice commands.
(function (root) {
  'use strict';

  var HINDI_NUMBERS = {
    ek: 1, do: 2, du: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chah: 6,
    saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, gyarha: 11, barah: 12, terah: 13,
    chaudah: 14, pandrah: 15, solah: 16, satrah: 17, atharah: 18, atharha: 18,
    unnees: 19, bees: 20, tees: 30, chalees: 40, chaalees: 40, pachaas: 50,
    saath: 60, sattar: 70, assi: 80, nabbe: 90, sau: 100, dedh: 1.5, dhai: 2.5,
    paav: 0.25, pav: 0.25, aadha: 0.5, adha: 0.5, paune: 0.75, sawa: 1.25,
    pachees: 25, pachchees: 25, pachas: 50, ek: 1
  };
  var ENGLISH_NUMBERS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
    forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
    hundred: 100, half: 0.5, oneandhalf: 1.5
  };
  var TENS_EN = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

  var UNITS = {
    kilo: 'kilo', kg: 'kilo', 'किलो': 'kilo', litre: 'litre', liter: 'litre', ltr: 'litre',
    nag: 'nag', piece: 'nag', pieces: 'nag', dabba: 'dabba', box: 'dabba',
    patti: 'patti', strip: 'patti', roll: 'roll', packet: 'packet', pkt: 'packet',
    meter: 'meter', metre: 'meter', mtr: 'meter', bora: 'bora', bag: 'bora', kgm: 'kilo'
  };

  // Devanagari digits -> ASCII digits, for parser input.
  function devaDigits(s) {
    var map = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
    return String(s || '').replace(/[०-९]/g, function (c) { return map[c]; });
  }

  function cleanText(text) {
    var s = String(text || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return devaDigits(s)
      .replace(/([^0-9]|^)\./g, '$1 ')
      .replace(/\.([^0-9]|$)/g, ' $1')
      .replace(/[?!,;:]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  // Parse a run of number tokens starting at index i. Returns {value, next} or null.
  // Handles: "20", "2.5", "twenty five", "do sau" (200), "dedh", "ek".
  function parseNumberAt(tokens, i) {
    var t = tokens[i];
    if (/^\d+(\.\d+)?$/.test(t)) return { value: parseFloat(t), next: i + 1 };
    if (t in HINDI_NUMBERS) {
      var v = HINDI_NUMBERS[t];
      // "do sau" = 2 * 100, "teen sau" = 300. "sau" alone = 100.
      if (tokens[i + 1] === 'sau' && v < 20) return { value: v * 100, next: i + 2 };
      return { value: v, next: i + 1 };
    }
    if (t in ENGLISH_NUMBERS) {
      if (t === 'hundred' && i > 0) return null;
      if (t in TENS_EN && tokens[i + 1] in ENGLISH_NUMBERS && ENGLISH_NUMBERS[tokens[i + 1]] < 10) {
        return { value: TENS_EN[t] + ENGLISH_NUMBERS[tokens[i + 1]], next: i + 2 };
      }
      if (tokens[i + 1] === 'hundred' && ENGLISH_NUMBERS[t] < 10) {
        return { value: ENGLISH_NUMBERS[t] * 100, next: i + 2 };
      }
      return { value: ENGLISH_NUMBERS[t], next: i + 1 };
    }
    return null;
  }

  function isNumberToken(t) {
    return /^\d+(\.\d+)?$/.test(t) || (t in HINDI_NUMBERS) || (t in ENGLISH_NUMBERS);
  }

  // Extract a spoken rate (paise) from a segment, e.g. "rate 240", "20 rupees",
  // "price bees rupaye", "240 rupaye". Returns {ratePaise, restTokens} or null.
  function extractRate(tokens) {
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i] === 'rate' || tokens[i] === 'price' || tokens[i] === 'rs') {
        var n = parseNumberAt(tokens, i + 1);
        if (n) {
          var rest = tokens.slice(0, i).concat(tokens.slice(n.next));
          return { ratePaise: Math.round(n.value * 100), rest: rest };
        }
      }
      // "<number> rupaye|rupees|rupay" at any position (handles 1- or 2-token numbers)
      if ((tokens[i] === 'rupaye' || tokens[i] === 'rupees' || tokens[i] === 'rupay' || tokens[i] === 'rs') && i > 0) {
        var m2 = i >= 2 ? parseNumberAt(tokens, i - 2) : null;
        if (m2 && m2.next === i) {
          var rest2a = tokens.slice(0, i - 2).concat(tokens.slice(i + 1));
          return { ratePaise: Math.round(m2.value * 100), rest: rest2a };
        }
        var m = parseNumberAt(tokens, i - 1);
        if (m && m.next === i) {
          var rest2 = tokens.slice(0, i - 1).concat(tokens.slice(i + 1));
          return { ratePaise: Math.round(m.value * 100), rest: rest2 };
        }
      }
    }
    return null;
  }

  // Parse one segment like "Asian Paint ek dabba" or "twenty meter wire".
  function parseSegment(raw) {
    var text = cleanText(raw);
    var tokens = text.split(' ').filter(Boolean);
    var qty = 1, unit = null, ratePaise = null;
    var rate = extractRate(tokens);
    if (rate) { ratePaise = rate.ratePaise; tokens = rate.rest; }
    // Remove trailing filler verbs: "jod do", "add karo", "de do", "dijiye".
    while (tokens.length && (tokens[tokens.length - 1] === 'do' || tokens[tokens.length - 1] === 'karo' || tokens[tokens.length - 1] === 'kar' || tokens[tokens.length - 1] === 'jod' || tokens[tokens.length - 1] === 'add' || tokens[tokens.length - 1] === 'de' || tokens[tokens.length - 1] === 'dijiye' || tokens[tokens.length - 1] === 'chahiye' || tokens[tokens.length - 1] === 'laao')) tokens.pop();
    while (tokens.length && (tokens[0] === 'aur' || tokens[0] === 'and' || tokens[0] === 'bhaiya' || tokens[0] === 'bhaiyya')) tokens.shift();
    // Find unit token; qty is the number token adjacent to it (before or after).
    var unitIdx = -1;
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i] in UNITS) { unitIdx = i; unit = UNITS[tokens[i]]; break; }
    }
    var qtyIdx = -1;
    if (unitIdx >= 0) {
      if (unitIdx > 0 && isNumberToken(tokens[unitIdx - 1])) qtyIdx = unitIdx - 1;
      else if (unitIdx + 1 < tokens.length && isNumberToken(tokens[unitIdx + 1])) qtyIdx = unitIdx + 1;
    }
    // "do sau" (200): the qty token next to the unit is "sau", the multiplier
    // sits one token before it. Start parsing from the multiplier instead.
    if (qtyIdx > 0 && tokens[qtyIdx] === 'sau' && isNumberToken(tokens[qtyIdx - 1])) {
      qtyIdx = qtyIdx - 1;
    }
    // "twenty five" (25): the qty token next to the unit is the ones word,
    // the tens word sits one token before it.
    if (qtyIdx > 0 && tokens[qtyIdx - 1] in TENS_EN && tokens[qtyIdx] in ENGLISH_NUMBERS && ENGLISH_NUMBERS[tokens[qtyIdx]] < 10) {
      qtyIdx = qtyIdx - 1;
    }
    if (qtyIdx < 0) {
      for (var j = 0; j < tokens.length; j++) {
        if (isNumberToken(tokens[j])) { qtyIdx = j; break; }
      }
    }
    var productTokens = tokens.slice();
    if (qtyIdx >= 0) {
      var parsed = parseNumberAt(tokens, qtyIdx);
      if (parsed) qty = parsed.value;
      productTokens.splice(qtyIdx, 1);
      // If qty was "twenty five" (two tokens), remove the second token too.
      if (parsed && parsed.next - qtyIdx === 2 && productTokens.length) {
        // second number token was consumed; drop it if it is still adjacent
        var idx2 = qtyIdx; // after splice, next token sits at qtyIdx
        if (productTokens[idx2] && isNumberToken(productTokens[idx2])) productTokens.splice(idx2, 1);
      }
    }
    if (unitIdx >= 0) {
      var uPos = productTokens.indexOf(tokens[unitIdx]);
      if (uPos >= 0) productTokens.splice(uPos, 1);
    }
    // Drop leftover filler words from the product text.
    productTokens = productTokens.filter(function (t) {
      return t !== 'aur' && t !== 'and' && t !== 'jod' && t !== 'add' && t !== 'karo' && t !== 'kar' && t !== 'wala' && t !== 'wale' && t !== 'wali' && t !== 'de' && t !== 'dijiye' && t !== 'bhaiya' && t !== 'bhaiyya';
    });
    var productText = productTokens.join(' ').trim();
    return { raw: raw, productText: productText, qty: qty, unit: unit, ratePaise: ratePaise };
  }

  function splitSegments(text) {
    // Split BEFORE cleaning: cleanText strips commas, so split on the raw
    // (lowercased) text first, then merge orphan number/unit/connector chunks.
    var s = String(text || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    var raw = devaDigits(s);
    var parts = raw
      .split(/\s+aur\s+|\s+and\s+|\s+or\s+(?=\d|ek|do|du|teen|char|chaar|paanch|panch|chhe|saat|aath|nau|das|one|two|three|four|five|six|seven|eight|nine|ten)|,/)
      .map(function (p) { return p.trim(); })
      .filter(Boolean);
    var merged = [];
    for (var i = 0; i < parts.length; i++) {
      var ct = cleanText(parts[i]);
      var toks = ct.split(' ').filter(Boolean);
      var onlyMeta = toks.length > 0 && toks.every(function (tk) {
        return isNumberToken(tk) || (tk in UNITS) || tk === 'ki' || tk === 'key' || tk === 'ka' || tk === 'ke' || tk === 'ko';
      });
      if (onlyMeta && i + 1 < parts.length) {
        parts[i + 1] = parts[i] + ' ' + parts[i + 1];
      } else if (merged.length > 0 && /^(ki|key|ka|ke|ko)\b/.test(ct)) {
        // Postposition chunks like "key dal" or "ka tel" belong to the preceding noun.
        merged[merged.length - 1] = merged[merged.length - 1] + ' ' + parts[i];
      } else {
        merged.push(parts[i]);
      }
    }
    return merged;
  }

  // Command detection. Returns an intent object; type 'add' is the default.
  function parseUtterance(text) {
    var t = cleanText(text);
    var tokens = t.split(' ').filter(Boolean);
    if (!t) return { type: 'empty', raw: text };

    // Settle / finalise
    if (/\b(bill bana do|bill banao|total karo|bill kar do|bill bana|total batao)\b/.test(t) || t === 'bill bana do' || t.indexOf('bill bana') === 0) {
      return { type: 'settle', raw: text };
    }
    // Payment confirmation
    if (/\b(cash mila|cash mil gaya|upi mila|upi mil gaya|payment mil gaya|paise mil gaye)\b/.test(t)) {
      return { type: 'payment', method: t.indexOf('upi') >= 0 ? 'upi' : 'cash', raw: text };
    }
    // Cancel all (needs confirmation)
    if (/\b(sab cancel|cancel sab|saaf kar do|clear kar do)\b/.test(t)) {
      return { type: 'cancel-all', raw: text };
    }
    // Confirmations (only when a pending question exists — app checks context)
    if (t === 'haan' || t === 'ha' || t === 'yes' || t === 'pakka' || t === 'bilkul' || t === 'haan pakka') {
      return { type: 'confirm-yes', raw: text };
    }
    if (t === 'nahi' || t === 'na' || t === 'no') {
      return { type: 'confirm-no', raw: text };
    }
    // "nahi, teen" — correction: last item qty = 3
    var mNahi = t.match(/^nahi[\s,]+(.+)$/);
    if (mNahi) {
      var n = parseNumberAt(mNahi[1].split(' ').filter(Boolean), 0);
      if (n) return { type: 'set-last-qty', qty: n.value, raw: text };
    }
    // "last wala hatao" / "aakhri hatao" — remove last line
    if (/\b(last wala|aakhri|last|pehla)\b/.test(t) && /\b(hatao|hata do|nikal do|remove)\b/.test(t)) {
      return { type: 'remove-last', raw: text };
    }
    // Sheet & format commands (Excel grid / Google Sheet)
    if (/\b(format|formatting)\b/.test(t) && /\b(hatao|hata do|remove|reset|saaf|clear)\b/.test(t)) {
      return { type: 'sheet-format', op: 'reset-format', raw: text };
    }
    var mColAdd = t.match(/^(?:add|jod do|daal do|banao)\s+(.+?)\s+column$/) ||
      t.match(/^(.+?)\s+column\s+(?:add|jod|jodo|jod do|daal|daalo|lagao|laga do|banao|build)(?:\s+karo|\s+kar do)?$/);
    if (mColAdd) {
      return { type: 'sheet-format', op: 'add-column', column: mColAdd[1].trim(), raw: text };
    }
    var mColRem = t.match(/^(?:remove|hide|hatao)\s+(.+?)\s+column$/) ||
      t.match(/^(.+?)\s+column\s+(?:hatao|hata do|remove|remove karo|nikal do|hide|chhupao)$/);
    if (mColRem) {
      return { type: 'sheet-format', op: 'remove-column', column: mColRem[1].trim(), raw: text };
    }
    if (/\bheader\b/.test(t)) {
      if (/\b(sky blue|blue|neela|nila)\b/.test(t)) return { type: 'sheet-format', op: 'header-color', color: '#0ea5e9', label: 'sky blue', raw: text };
      if (/\b(green|hara)\b/.test(t)) return { type: 'sheet-format', op: 'header-color', color: '#14532d', label: 'green', raw: text };
      if (/\b(yellow|peela|amber|orange)\b/.test(t)) return { type: 'sheet-format', op: 'header-color', color: '#f59e0b', label: 'amber', raw: text };
      if (/\b(dark|black|kaala|slate)\b/.test(t)) return { type: 'sheet-format', op: 'header-color', color: '#1e293b', label: 'dark', raw: text };
      if (/\b(white|safed|plain|clear|hatao)\b/.test(t)) return { type: 'sheet-format', op: 'header-color', color: '#f8fafc', label: 'plain', raw: text };
      if (/\bbold\b/.test(t)) return { type: 'sheet-format', op: 'header-bold', value: !/\b(hatao|off|no|remove)\b/.test(t), raw: text };
    }
    if (/\b(zebra|striped|stripes)\b/.test(t)) {
      return { type: 'sheet-format', op: 'striped', value: !/\b(off|band|hatao|remove)\b/.test(t), raw: text };
    }
    if (/\b(grid|gridline|gridlines|border|borders)\b/.test(t)) {
      return { type: 'sheet-format', op: 'grid', value: !/\b(off|band|hatao|remove)\b/.test(t), raw: text };
    }
    if (/\b(excel|xlsx)\b/.test(t) && /\b(download|export|nikalo|banao)\b/.test(t)) {
      return { type: 'sheet-format', op: 'export-xlsx', raw: text };
    }
    if (/\b(google sheet|sheet)\b/.test(t) && /\b(sync|save|bhejo|update|upload)\b/.test(t)) {
      return { type: 'sheet-format', op: 'sync-sheets', raw: text };
    }
    if (/\bslack\b/.test(t) && /\b(bhejo|send|post|share|sync|update)\b/.test(t)) {
      return { type: 'sheet-format', op: 'send-slack', raw: text };
    }

    // Price-only query: "<item> kitne ka?" / "<item> ka rate kya hai"
    if (/\b(kitne ka|kitne ki|kya rate|rate kya|price kya|ka bhav)\b/.test(t)) {
      var qText = t.replace(/\b(kitne ka|kitne ki|kya rate|rate kya|price kya|ka bhav)\b/g, '').replace(/[?]/g, '').trim();
      return { type: 'price-query', productText: qText, raw: text };
    }
    // Remove by name: "<item> hatao" / "<item> hata do"
    var mRem = t.match(/^(.+?)\s+(hatao|hata do|nikal do|remove karo)$/);
    if (mRem) return { type: 'remove-item', productText: mRem[1].trim(), raw: text };
    // Change rate: "rate 25 karo" / "<item> ka rate 25 karo".
    // Checked BEFORE the qty-change rule: "rate 25 karo" would otherwise
    // match "<product> <number> karo" with productText "rate".
    var mRate = t.match(/^(?:(.+?)\s+ka\s+)?rate\s+(\d+(?:\.\d+)?)\s*(?:karo|kar do)?$/);
    if (mRate) {
      return { type: 'set-rate', productText: (mRate[1] || '').trim(), ratePaise: Math.round(parseFloat(mRate[2]) * 100), raw: text };
    }
    // Change qty: "<item> teen kar do" / "tape teen kar do" / "<item> 5 kar do" / "<item> 1.5 kar do"
    var mQty = t.match(/^(.+?)\s+(\d+(?:\.\d+)?|[a-z]+)\s+(kar do|karo|kar dena)$/);
    if (mQty && isNumberToken(mQty[2])) {
      var qv = parseNumberAt([mQty[2]], 0);
      return { type: 'set-item-qty', productText: mQty[1].trim(), qty: qv.value, raw: text };
    }
    // Ambiguity choice: bare "ek" / "do" / "teen" / "1" / "2" / "3" (app only uses it when pending)
    if (tokens.length === 1 && isNumberToken(tokens[0])) {
      var cv = parseNumberAt(tokens, 0);
      if (cv && cv.value >= 1 && cv.value <= 3 && Number.isInteger(cv.value)) {
        return { type: 'choice', choice: cv.value, raw: text };
      }
    }
    // "... wala" choice, e.g. "tractor wala" / "apex wala"
    if (/wala$/.test(t) && tokens.length <= 3) {
      return { type: 'choice-word', productText: t.replace(/\s+wala$/, ''), raw: text };
    }
    // Default: add items (one or more segments)
    var segments = splitSegments(text).map(parseSegment).filter(function (s) { return s.productText; });
    if (!segments.length) return { type: 'unknown', raw: text };
    return { type: 'add', segments: segments, raw: text };
  }

  // Noise gate: true = drop this final result, add nothing.
  // Drops: confidence < 0.5 (when provided), < 2 words, or no catalogue
  // match / number / command word at all.
  function noiseGate(text, confidence, hasMatch) {
    var t = cleanText(text);
    var words = t.split(' ').filter(Boolean);
    if (typeof confidence === 'number' && confidence < 0.5) return { drop: true, reason: 'low-confidence' };
    if (words.length < 2) return { drop: true, reason: 'too-short' };
    if (!hasMatch) return { drop: true, reason: 'no-match' };
    return { drop: false, reason: '' };
  }

  // Does the text contain any number word/digit or command word? Used by the gate.
  function hasSignal(text) {
    var t = cleanText(text);
    var tokens = t.split(' ');
    for (var i = 0; i < tokens.length; i++) {
      if (isNumberToken(tokens[i])) return true;
    }
    return /\b(bill|total|cash|upi|hatao|hata|karo|rate|kitne|jod|add|cancel|haan|nahi|column|format|header|sheet|excel|zebra|grid|highlight|row|slack)\b/.test(t);
  }

  var api = {
    HINDI_NUMBERS: HINDI_NUMBERS, ENGLISH_NUMBERS: ENGLISH_NUMBERS, UNITS: UNITS,
    cleanText: cleanText, parseNumberAt: parseNumberAt, isNumberToken: isNumberToken,
    parseSegment: parseSegment, splitSegments: splitSegments, parseUtterance: parseUtterance,
    noiseGate: noiseGate, hasSignal: hasSignal, extractRate: extractRate, devaDigits: devaDigits
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
