// billing.js — pure paise maths. All money is integer paise, never floats.
// Works in browser + node:test.
(function (root) {
  'use strict';

  function roundPaise(n) { return Math.round(n); }

  // GST on one line: amount (paise, excl GST) * gst_pct / 100, rounded to paise.
  function lineGst(amountPaise, gstPct) {
    return roundPaise(amountPaise * (gstPct || 0) / 100);
  }

  function lineAmount(line) {
    // qty may be fractional (dedh = 1.5). qty stored as number; amount rounded once.
    return roundPaise(line.qty * line.ratePaise);
  }

  function totals(lines) {
    var subtotal = 0, gst = 0;
    for (var i = 0; i < lines.length; i++) {
      var amt = lineAmount(lines[i]);
      subtotal += amt;
      gst += lineGst(amt, lines[i].gstPct || 0);
    }
    return { subtotalPaise: subtotal, gstPaise: gst, totalPaise: subtotal + gst };
  }

  // "54000" paise -> "₹540.00". Always two decimals, comma-grouped rupees.
  function formatPaise(paise) {
    var negative = paise < 0;
    var abs = Math.abs(Math.round(paise));
    var rupees = Math.floor(abs / 100);
    var p = abs % 100;
    var rs = String(rupees).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (negative ? '-₹' : '₹') + rs + '.' + (p < 10 ? '0' + p : '' + p);
  }

  // UPI amount: rupees with exactly two decimals, no symbol/commas, e.g. "540.00".
  function upiAmount(paise) {
    var abs = Math.abs(Math.round(paise));
    return Math.floor(abs / 100) + '.' + (abs % 100 < 10 ? '0' + (abs % 100) : '' + (abs % 100));
  }

  // Short Hindi number words for speaking totals (0-999 + hundreds).
  var ONES = ['', 'ek', 'do', 'teen', 'chaar', 'paanch', 'chhe', 'saat', 'aath', 'nau', 'das',
    'gyaarah', 'baarah', 'terah', 'chaudah', 'pandrah', 'solah', 'satrah', 'athaarah', 'unnees', 'bees'];
  function rupeesInWords(n) {
    n = Math.floor(n);
    if (n === 0) return 'shunya';
    if (n < 21) return ONES[n];
    if (n < 100) {
      var tens = ['', '', 'bees', 'tees', 'chaalees', 'pachaas', 'saath', 'sattar', 'assi', 'nabbe'];
      var t = Math.floor(n / 10), u = n % 10;
      return u ? tens[t] + ' ' + ONES[u] : tens[t];
    }
    if (n < 1000) {
      var h = Math.floor(n / 100), rest = n % 100;
      return (h === 1 ? 'ek sau' : ONES[h] + ' sau') + (rest ? ' ' + rupeesInWords(rest) : '');
    }
    var th = Math.floor(n / 1000), r2 = n % 1000;
    return rupeesInWords(th) + ' hazaar' + (r2 ? ' ' + rupeesInWords(r2) : '');
  }

  function speakTotal(totalPaise) {
    var rupees = Math.floor(totalPaise / 100);
    return 'Kul ' + rupeesInWords(rupees) + ' rupaye hua.';
  }

  var api = { lineGst: lineGst, lineAmount: lineAmount, totals: totals, formatPaise: formatPaise, upiAmount: upiAmount, rupeesInWords: rupeesInWords, speakTotal: speakTotal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloBilling = api;
})(typeof window !== 'undefined' ? window : globalThis);
