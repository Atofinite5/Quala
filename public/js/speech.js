// speech.js — browser Web Speech API wrapper: hi-IN / en-IN, interim results,
// continuous listening with auto-restart, noise gate on final results.
// No API key needed. Server STT (optional) is a separate toggle in app.js.
(function (root) {
  'use strict';

  function SpeechEngine(opts) {
    this.opts = opts || {};
    this.recognition = null;
    this.listening = false;
    this.wantListening = false;
    this._restartTimer = 0;
    this.lang = this.opts.lang || 'hi-IN';
    this.onInterim = this.opts.onInterim || function () {};
    this.onFinal = this.opts.onFinal || function () {};
    this.onError = this.opts.onError || function () {};
    this.onState = this.opts.onState || function () {};
  }

  SpeechEngine.isSupported = function () {
    return typeof window !== 'undefined' &&
      (typeof window.SpeechRecognition !== 'undefined' || typeof window.webkitSpeechRecognition !== 'undefined');
  };

  SpeechEngine.prototype._make = function () {
    var Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    var rec = new Ctor();
    rec.lang = this.lang;
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    var self = this;
    rec.onresult = function (ev) {
      if (!self.wantListening) return;
      var interim = '', finalText = '', confidence = null;
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        var res = ev.results[i];
        if (res.isFinal) {
          finalText += res[0].transcript;
          if (res[0].confidence != null) confidence = res[0].confidence;
        } else {
          interim += res[0].transcript;
        }
      }
      if (interim) self.onInterim(interim);
      if (finalText.trim()) self.onFinal(finalText.trim(), confidence);
    };
    rec.onerror = function (ev) {
      var err = (ev && ev.error) || 'unknown';
      if (!self.wantListening && err === 'aborted') {
        self.listening = false;
        self.onState(false);
        return;
      }
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        self.wantListening = false; self.listening = false;
        self.onError('mic-denied');
      } else if (err === 'no-speech' || err === 'aborted') {
        // harmless when intentional abort or silence
      } else if (err === 'audio-capture') {
        self.onError('no-mic');
      } else if (err === 'network') {
        self.onError('offline');
      } else {
        self.onError(err);
      }
      self.onState(self.listening);
    };
    rec.onend = function () {
      self.listening = false;
      self.onState(false);
      // Auto-restart only while the user still wants to listen.
      if (self.wantListening) {
        clearTimeout(self._restartTimer);
        self._restartTimer = setTimeout(function () {
          self._restartTimer = 0;
          if (!self.wantListening) return;
          try { self._startRaw(); } catch (e) { /* mic may be gone */ }
        }, 250);
      }
    };
    return rec;
  };

  SpeechEngine.prototype._startRaw = function () {
    if (!this.recognition) this.recognition = this._make();
    this.recognition.lang = this.lang;
    this.recognition.start();
    this.listening = true;
    this.onState(true);
  };

  SpeechEngine.prototype.start = function () {
    if (!SpeechEngine.isSupported()) { this.onError('unsupported'); return false; }
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = 0; }
    if (this.listening) return true;
    this.wantListening = true;
    try { this._startRaw(); return true; }
    catch (e) { this.wantListening = false; this.onError('start-failed'); return false; }
  };

  SpeechEngine.prototype.stop = function () {
    this.wantListening = false;
    this.listening = false;
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = 0; }
    if (this.recognition) {
      try {
        if (typeof this.recognition.abort === 'function') this.recognition.abort();
        else this.recognition.stop();
      } catch (e) {
        try { this.recognition.stop(); } catch (e2) {}
      }
    }
    this.onInterim('');
    this.onState(false);
  };

  SpeechEngine.prototype.setLang = function (lang) {
    this.lang = lang;
    if (this.listening) { this.stop(); this.start(); }
  };

  var TARGET_SAMPLE_RATE = 16000;

  function resamplePcm(input, fromRate, toRate) {
    if (!input || !input.length || fromRate === toRate) return input;
    var ratio = fromRate / toRate;
    var length = Math.max(1, Math.round(input.length / ratio));
    var output = new Float32Array(length);
    for (var i = 0; i < length; i++) {
      var srcIndex = i * ratio;
      var low = Math.floor(srcIndex);
      var high = Math.min(low + 1, input.length - 1);
      var frac = srcIndex - low;
      output[i] = input[low] * (1 - frac) + input[high] * frac;
    }
    return output;
  }

  function encodeWavBytes(samples, sampleRate) {
    var rate = sampleRate || TARGET_SAMPLE_RATE;
    var buffer = new ArrayBuffer(44 + samples.length * 2);
    var view = new DataView(buffer);
    function writeStr(offset, str) {
      for (var i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (var i = 0; i < samples.length; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buffer;
  }

  function ServerSpeechEngine(opts) {
    this.opts = opts || {};
    this.listening = false;
    this.starting = false;
    this._session = 0;
    this.lang = this.opts.lang || 'hi-IN';
    this.model = this.opts.model || 'whisper-large-v3-turbo';
    this.stream = null;
    this.audioCtx = null;
    this.source = null;
    this.processor = null;
    this.analyser = null;
    this.pcmChunks = [];
    this.recorder = null;
    this.chunks = [];
    this.onInterim = this.opts.onInterim || function () {};
    this.onFinal = this.opts.onFinal || function () {};
    this.onError = this.opts.onError || function () {};
    this.onState = this.opts.onState || function () {};
    this.onAnalyser = this.opts.onAnalyser || function () {};
  }

  ServerSpeechEngine.isSupported = function () {
    return typeof window !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      (typeof window.AudioContext !== 'undefined' || typeof window.webkitAudioContext !== 'undefined' || typeof MediaRecorder !== 'undefined');
  };

  ServerSpeechEngine.prototype._uploadBlob = function (blob) {
    if (!blob || !blob.size) return;
    var self = this;
    self.onInterim('Rohan sun raha hai (Whisper)…');
    var url = '/api/stt?lang=' + encodeURIComponent(self.lang) + '&model=' + encodeURIComponent(self.model || '');
    fetch(url, { method: 'POST', headers: { 'Content-Type': blob.type || 'audio/wav' }, body: blob })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
      .then(function (res) {
        self.onInterim('');
        if (!res.ok || res.data.error) { self.onError((res.data && res.data.error) || 'stt-failed'); return; }
        if (res.data.text && res.data.text.trim()) self.onFinal(res.data.text.trim(), 1);
      })
      .catch(function () { self.onInterim(''); self.onError('stt-failed'); });
  };

  ServerSpeechEngine.prototype.start = function () {
    if (!ServerSpeechEngine.isSupported()) { this.onError('unsupported'); return false; }
    if (this.listening || this.starting) return true;
    this.starting = true;
    var sess = ++this._session;
    var self = this;
    self.onInterim('Mic chalu ho raha hai…');
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function (stream) {
      self.starting = false;
      if (sess !== self._session) {
        stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
        self.onInterim('');
        self.onState(false);
        return;
      }
      self.stream = stream;
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        var ctx = new AudioCtx();
        if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(function () {});
        var source = ctx.createMediaStreamSource(stream);
        var analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8;
        var processor = ctx.createScriptProcessor(4096, 1, 1);
        var nativeRate = ctx.sampleRate;
        self.audioCtx = ctx;
        self.source = source;
        self.nativeRate = nativeRate;
        self.analyser = analyser;
        self.processor = processor;
        self.pcmChunks = [];
        processor.onaudioprocess = function (ev) {
          if (!self.listening || sess !== self._session) return;
          var input = ev.inputBuffer.getChannelData(0);
          self.pcmChunks.push(new Float32Array(input));
        };
        source.connect(analyser);
        analyser.connect(processor);
        processor.connect(ctx.destination);
        self.listening = true;
        self.onAnalyser(analyser);
        self.onInterim('16kHz WAV record ho raha hai…');
        self.onState(true);
        return;
      }
      // Fallback: MediaRecorder
      self.chunks = [];
      var rec = new MediaRecorder(stream);
      self.recorder = rec;
      rec.ondataavailable = function (ev) { if (ev.data && ev.data.size > 0) self.chunks.push(ev.data); };
      rec.onstop = function () {
        var blob = new Blob(self.chunks, { type: rec.mimeType || 'audio/webm' });
        self._cleanupStream();
        self._uploadBlob(blob);
      };
      rec.start();
      self.listening = true;
      self.onInterim('Record ho raha hai… stop karne ke liye dubara dabaiye');
      self.onState(true);
    }).catch(function (err) {
      self.starting = false;
      if (sess !== self._session) return;
      self.onInterim('');
      var name = err && err.name;
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') self.onError('mic-denied');
      else if (name === 'NotFoundError') self.onError('no-mic');
      else self.onError('start-failed');
      self.listening = false;
      self.onState(false);
    });
    return true;
  };

  ServerSpeechEngine.prototype.stop = function () {
    var wasListening = this.listening;
    var wasStarting = this.starting;
    ++this._session;
    this.starting = false;
    this.listening = false;
    this.onAnalyser(null);
    this.onInterim('');
    if (this.audioCtx) {
      var chunks = this.pcmChunks.slice();
      this.pcmChunks = [];
      this._cleanupStream();
      this.onState(false);
      if (wasListening && chunks.length) {
        var total = chunks.reduce(function (n, b) { return n + b.length; }, 0);
        var merged = new Float32Array(total);
        var off = 0;
        for (var i = 0; i < chunks.length; i++) { merged.set(chunks[i], off); off += chunks[i].length; }
        var resampled = resamplePcm(merged, this.nativeRate || TARGET_SAMPLE_RATE, TARGET_SAMPLE_RATE);
        var sumSq = 0;
        for (var j = 0; j < resampled.length; j++) sumSq += resampled[j] * resampled[j];
        var rms = resampled.length ? Math.sqrt(sumSq / resampled.length) : 0;
        if (resampled.length < 4000 || rms < 0.004) {
          if (typeof this.onError === 'function') this.onError('no-speech');
          return;
        }
        var wavBlob = new Blob([encodeWavBytes(resampled, TARGET_SAMPLE_RATE)], { type: 'audio/wav' });
        this._uploadBlob(wavBlob);
      }
      return;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      if (!wasListening) {
        try { this.recorder.onstop = null; this.recorder.stop(); } catch (e) {}
        this._cleanupStream();
      } else {
        try { this.recorder.stop(); } catch (e) { this._cleanupStream(); }
      }
    } else if (wasStarting || this.stream) {
      this._cleanupStream();
    }
    this.onState(false);
  };

  ServerSpeechEngine.prototype._cleanupStream = function () {
    if (this.processor) this.processor.onaudioprocess = null;
    try { if (this.source) this.source.disconnect(); } catch (e) {}
    try { if (this.processor) this.processor.disconnect(); } catch (e) {}
    try { if (this.analyser) this.analyser.disconnect(); } catch (e) {}
    try { if (this.audioCtx && this.audioCtx.state !== 'closed') this.audioCtx.close(); } catch (e) {}
    this.source = null;
    this.processor = null;
    this.analyser = null;
    this.audioCtx = null;
    this.recorder = null;
    if (this.stream) {
      this.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      this.stream = null;
    }
  };

  ServerSpeechEngine.prototype.setLang = function (lang) { this.lang = lang || 'hi-IN'; };
  ServerSpeechEngine.prototype.setModel = function (model) { this.model = model || 'whisper-large-v3-turbo'; };

  var api = {
    SpeechEngine: SpeechEngine,
    ServerSpeechEngine: ServerSpeechEngine,
    resamplePcm: resamplePcm,
    encodeWavBytes: encodeWavBytes,
    TARGET_SAMPLE_RATE: TARGET_SAMPLE_RATE,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BoloSpeech = api;
})(typeof window !== 'undefined' ? window : globalThis);
