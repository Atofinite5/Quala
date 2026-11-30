// tts.js — speak short Hinglish confirmations with speechSynthesis (hi-IN if present).
(function (root) {
  'use strict';
  var muted = false;
  function isSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }
  function setMuted(m) { muted = !!m; return muted; }
  function isMuted() { return muted; }
  function speak(text) {
    if (muted || !text) return false;
    if (!isSupported()) return false;
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'hi-IN';
      var voices = window.speechSynthesis.getVoices() || [];
      var hi = null;
      for (var i = 0; i < voices.length; i++) {
        if (voices[i].lang && voices[i].lang.toLowerCase().indexOf('hi') === 0) { hi = voices[i]; break; }
      }
      if (hi) u.voice = hi;
      u.rate = 1;
      window.speechSynthesis.speak(u);
      return true;
    } catch (e) { return false; }
  }
  var api = { isSupported: isSupported, setMuted: setMuted, isMuted: isMuted, speak: speak };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloTts = api;
})(typeof window !== 'undefined' ? window : globalThis);
