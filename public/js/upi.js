// upi.js — build a standard UPI payment string. No network, no floats.
(function (root) {
  'use strict';
  function buildUpiString(opts) {
    var pa = (opts && opts.vpa) || 'bolobill@upi';
    var pn = (opts && opts.shopName) || 'Bolo Bill';
    var am = (opts && opts.amountPaise != null) ? opts.amountPaise : 0;
    var B = root.BoloBilling || (typeof require !== 'undefined' ? require('./billing.js') : null);
    var amount = B ? B.upiAmount(am) : (Math.floor(am / 100) + '.' + String(am % 100).padStart(2, '0'));
    var params = 'pa=' + encodeURIComponent(pa) +
      '&pn=' + encodeURIComponent(pn) +
      '&am=' + encodeURIComponent(amount) +
      '&cu=INR';
    if (opts && opts.note) params += '&tn=' + encodeURIComponent(opts.note);
    return 'upi://pay?' + params;
  }
  var api = { buildUpiString: buildUpiString };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloUpi = api;
})(typeof window !== 'undefined' ? window : globalThis);
