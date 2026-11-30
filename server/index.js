// server/index.js — Express server for Bolo Bill.
// Serves the static frontend + a small JSON API. Starts with NO .env and NO keys.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const XLSX = require('xlsx');
const store = require('./store');
const rohan = require('./rohan');
const sheets = require('./sheets');
const slack = require('./slack');

// Load .env locally if present (without overwriting existing env vars).
try {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) {
        process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
      }
    }
  }
} catch (e) { /* ignore .env read errors */ }

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const SHOP_NAME = process.env.SHOP_NAME || 'Bolo Bill Store';
const SHOP_UPI_ID = process.env.SHOP_UPI_ID || 'bolobill@upi';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_WHISPER_MODELS = ['whisper-large-v3-turbo', 'whisper-large-v3'];
const GROQ_WHISPER_MODEL = GROQ_WHISPER_MODELS.includes(process.env.GROQ_WHISPER_MODEL)
  ? process.env.GROQ_WHISPER_MODEL
  : GROQ_WHISPER_MODELS[0];
const GROQ_CHAT_MODEL = process.env.GROQ_CHAT_MODEL || 'qwen/qwen3.8-27b';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const SARVAM_API_KEY = process.env.SARVAM_API_KEY || '';
const WHISPER_MODEL = process.env.WHISPER_MODEL || 'whisper-1';
const sttProvider = GROQ_API_KEY ? 'groq-whisper' : (OPENAI_API_KEY ? 'whisper' : (SARVAM_API_KEY ? 'sarvam' : null));
const serverStt = Boolean(sttProvider);
const rohanEnabled = Boolean(GROQ_API_KEY);

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve the xlsx library locally (no CDN): /vendor/xlsx.full.min.js
app.use('/vendor', express.static(path.join(__dirname, '..', 'node_modules', 'xlsx', 'dist')));
app.use(express.static(path.join(__dirname, '..', 'public')));

let catalogue = store.loadCatalogue();

const IST_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

function todayStr(d) {
  return IST_FMT.format(d || new Date());
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    shopName: SHOP_NAME,
    upiId: SHOP_UPI_ID,
    agent: rohan.AGENT_NAME,
    rohanEnabled,
    stt: {
      browser: true,
      server: serverStt,
      provider: sttProvider,
      models: GROQ_API_KEY ? GROQ_WHISPER_MODELS : (OPENAI_API_KEY ? [WHISPER_MODEL] : []),
    },
    catalogueItems: catalogue.length,
    billsToday: store.loadBills().filter((b) => todayStr(new Date(b.createdAt)) === todayStr()).length,
  });
});

app.get('/api/config', (req, res) => {
  res.json({
    shopName: SHOP_NAME,
    upiId: SHOP_UPI_ID,
    agentName: rohan.AGENT_NAME,
    rohanEnabled,
    serverStt,
    sttProvider,
    sttModels: GROQ_API_KEY ? GROQ_WHISPER_MODELS : (OPENAI_API_KEY ? [WHISPER_MODEL] : []),
    defaultSttModel: GROQ_API_KEY ? GROQ_WHISPER_MODEL : WHISPER_MODEL,
  });
});

app.get('/api/catalogue', (req, res) => res.json(catalogue));

app.post('/api/catalogue', (req, res) => {
  const items = req.body && req.body.items;
  if (!Array.isArray(items) || !items.length) {
    return res.status(400).json({ error: 'items array required' });
  }
  for (const it of items) {
    if (!it.id || !it.name || typeof it.rate_paise !== 'number') {
      return res.status(400).json({ error: 'each item needs id, name, rate_paise (integer paise)' });
    }
    it.aliases = Array.isArray(it.aliases) ? it.aliases : [it.name];
    it.unit = it.unit || 'nag';
    it.gst_pct = typeof it.gst_pct === 'number' ? it.gst_pct : 0;
    it.stock = typeof it.stock === 'number' ? it.stock : 50;
  }
  catalogue = store.saveCatalogue(items);
  res.json({ ok: true, count: catalogue.length });
});

app.get('/api/bills', (req, res) => {
  const bills = store.loadBills();
  const date = req.query.date || todayStr();
  res.json(bills.filter((b) => todayStr(new Date(b.createdAt)) === date));
});

app.post('/api/bills', (req, res) => {
  const body = req.body || {};
  if (!Array.isArray(body.lines) || !body.lines.length) {
    return res.status(400).json({ error: 'lines array required' });
  }
  if (typeof body.totalPaise !== 'number' || !Number.isFinite(body.totalPaise) || body.totalPaise < 0) {
    return res.status(400).json({ error: 'totalPaise (integer paise) required' });
  }
  // Recompute the total server-side from lines so a bad client cannot lie.
  let subtotal = 0, gst = 0;
  for (const line of body.lines) {
    if (typeof line.qty !== 'number' || !Number.isFinite(line.qty) || line.qty <= 0 ||
        typeof line.ratePaise !== 'number' || !Number.isFinite(line.ratePaise) || line.ratePaise < 0) {
      return res.status(400).json({ error: 'each line needs positive qty and non-negative ratePaise' });
    }
    const amt = Math.round(line.qty * line.ratePaise);
    subtotal += amt;
    gst += Math.round(amt * (line.gstPct || 0) / 100);
  }
  const computed = subtotal + gst;
  if (Math.abs(computed - body.totalPaise) > 2) {
    return res.status(400).json({ error: 'totalPaise does not match lines (expected ' + computed + ')' });
  }
  const saved = store.recordBill({
    lines: body.lines,
    subtotalPaise: subtotal,
    gstPaise: gst,
    totalPaise: computed,
    method: body.method || 'cash',
    shopName: SHOP_NAME,
  }, catalogue);
  catalogue = store.loadCatalogue();
  res.status(201).json(saved);
});

app.get('/api/export', (req, res) => {
  const format = (req.query.format || 'csv').toLowerCase();
  const date = req.query.date || todayStr();
  const bills = store.loadBills().filter((b) => todayStr(new Date(b.createdAt)) === date);
  const rows = [];
  for (const b of bills) {
    for (const line of b.lines || []) {
      rows.push({
        Bill: b.id, Date: b.createdAt, Item: line.name, Qty: line.qty, Unit: line.unit,
        Rate_Rs: (line.ratePaise / 100).toFixed(2),
        Amount_Rs: (Math.round(line.qty * line.ratePaise) / 100).toFixed(2),
        GST_pct: line.gstPct || 0, Method: b.method || '',
      });
    }
  }
  if (format === 'xlsx') {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Bill: '', Date: '', Item: 'No sales yet', Qty: '', Unit: '', Rate_Rs: '', Amount_Rs: '', GST_pct: '', Method: '' }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sales ' + date);
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="bolo-bill-sales-' + date + '.xlsx"');
    return res.send(buf);
  }
  // CSV (default)
  const header = ['Bill', 'Date', 'Item', 'Qty', 'Unit', 'Rate_Rs', 'Amount_Rs', 'GST_pct', 'Method'];
  const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const csv = [header.join(',')].concat(rows.map((r) => header.map((h) => esc(r[h])).join(','))).join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="bolo-bill-sales-' + date + '.csv"');
  res.send(csv);
});

app.get('/api/qr', async (req, res) => {
  const text = req.query.text || '';
  if (!text.startsWith('upi://pay?')) {
    return res.status(400).json({ error: 'text must be a upi://pay? string' });
  }
  try {
    const dataUrl = await QRCode.toDataURL(text, { width: 280, margin: 1, errorCorrectionLevel: 'M' });
    res.json({ dataUrl });
  } catch (e) {
    res.status(500).json({ error: 'QR generation failed' });
  }
});

// Optional server STT proxy (Groq Whisper dual-model primary; OpenAI / Sarvam fallbacks).
const MAX_STT_BYTES = 10 * 1024 * 1024;
const WHISPER_PROMPT = 'Hinglish shop bill items: ek kilo tuvar ki dal, do kilo chawal, atta, cheeni, sarso ka tel, namak, chai patti, M-Seal, Fevikwik, Asian Paint Apex, Tractor Emulsion, wire, switch, brush, tape, dabba, packet, meter, nag, hatao, kar do, bill bana do.';
const STT_HALLUCINATIONS = /^(thank you( very much)?( for watching)?|thanks( for watching)?|subtitles? by .*|amara\.org|transcribed by .*|you|\.+|-+)$/i;

function cleanTranscript(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const stripped = s.replace(/[.!?,।]+$/g, '').trim();
  if (!stripped || STT_HALLUCINATIONS.test(stripped)) return '';
  return s;
}
function audioMeta(contentType) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ct === 'audio/wav' || ct === 'audio/wave' || ct === 'audio/x-wav') return { mime: 'audio/wav', filename: 'speech.wav' };
  if (ct === 'audio/mp4' || ct === 'audio/x-m4a') return { mime: ct, filename: 'speech.mp4' };
  if (ct === 'audio/ogg') return { mime: ct, filename: 'speech.ogg' };
  if (ct === 'audio/mpeg' || ct === 'audio/mp3') return { mime: ct, filename: 'speech.mp3' };
  return { mime: 'audio/webm', filename: 'speech.webm' };
}

async function transcribeWithGroq(audio, meta, lang, requestedModel) {
  const primary = GROQ_WHISPER_MODELS.includes(requestedModel) ? requestedModel : GROQ_WHISPER_MODEL;
  const fallback = GROQ_WHISPER_MODELS.find((m) => m !== primary);
  const modelsToTry = fallback ? [primary, fallback] : [primary];
  let lastStatus = 502;
  for (const model of modelsToTry) {
    const form = new FormData();
    form.append('file', new Blob([audio], { type: meta.mime }), meta.filename);
    form.append('model', model);
    // Let Whisper auto-detect Hinglish when hi-IN is selected; forcing language='hi'
    // with Latin-script prompts causes comma-fragmented phonetic guesses.
    if (lang === 'en') form.append('language', 'en');
    form.append('temperature', '0');
    form.append('prompt', WHISPER_PROMPT);
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + GROQ_API_KEY },
      body: form,
    });
    if (r.ok) {
      const j = await r.json();
      return { ok: true, text: cleanTranscript(j.text), model, provider: 'groq-whisper' };
    }
    lastStatus = r.status;
    if (r.status !== 429 && r.status < 500) break;
  }
  return { ok: false, status: lastStatus };
}

app.post('/api/stt', async (req, res) => {
  if (!serverStt) return res.status(501).json({ error: 'key not set' });
  // Accept a raw audio body (16kHz WAV or MediaRecorder blob) and forward it.
  const chunks = [];
  let totalBytes = 0;
  let aborted = false;
  req.on('data', (c) => {
    if (aborted) return;
    totalBytes += c.length;
    if (totalBytes > MAX_STT_BYTES) {
      aborted = true;
      res.status(413).json({ error: 'audio payload too large' });
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', async () => {
    if (aborted) return;
    try {
      const audio = Buffer.concat(chunks);
      if (!audio.length) return res.status(400).json({ error: 'no audio received' });
      const meta = audioMeta(req.headers['content-type']);
      const lang = String(req.query.lang || 'hi').toLowerCase().startsWith('en') ? 'en' : 'hi';
      if (GROQ_API_KEY) {
        const g = await transcribeWithGroq(audio, meta, lang, req.query.model);
        if (!g.ok) return res.status(502).json({ error: 'Groq Whisper error (' + g.status + ')' });
        return res.json({ text: g.text, provider: g.provider, model: g.model });
      }
      if (OPENAI_API_KEY) {
        const form = new FormData();
        form.append('file', new Blob([audio], { type: meta.mime }), meta.filename);
        form.append('model', WHISPER_MODEL);
        form.append('language', lang);
        form.append('prompt', WHISPER_PROMPT);
        const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST', headers: { Authorization: 'Bearer ' + OPENAI_API_KEY }, body: form,
        });
        if (!r.ok) return res.status(502).json({ error: 'Whisper API error (' + r.status + ')' });
        const j = await r.json();
        return res.json({ text: cleanTranscript(j.text), provider: 'whisper', model: WHISPER_MODEL });
      }
      const form = new FormData();
      form.append('file', new Blob([audio], { type: meta.mime }), meta.filename);
      form.append('model', 'saarika:v2.5');
      form.append('language_code', lang === 'en' ? 'en-IN' : 'hi-IN');
      const r = await fetch('https://api.sarvam.ai/speech-to-text', {
        method: 'POST', headers: { 'api-subscription-key': SARVAM_API_KEY }, body: form,
      });
      if (!r.ok) return res.status(502).json({ error: 'server STT upstream error (' + r.status + ')' });
      const j = await r.json();
      return res.json({ text: cleanTranscript(j.transcript || j.text), provider: 'sarvam' });
    } catch (e) {
      return res.status(502).json({ error: 'server STT failed' });
    }
  });
});

// Agent "Rohan": smart Hinglish fallback interpreter powered by Groq LLM.
app.post('/api/rohan', async (req, res) => {
  if (!rohanEnabled) return res.status(501).json({ error: 'GROQ_API_KEY not set' });
  const body = req.body || {};
  if (!body.text || !String(body.text).trim()) {
    return res.status(400).json({ error: 'text required' });
  }
  try {
    const out = await rohan.interpret({
      text: String(body.text).trim(),
      catalogue,
      lines: Array.isArray(body.lines) ? body.lines : [],
      sheetState: body.sheetState || null,
      apiKey: GROQ_API_KEY,
      model: GROQ_CHAT_MODEL,
    });
    if (!out.ok) return res.status(502).json(out);
    res.json(out);
  } catch (e) {
    res.status(502).json({ ok: false, agent: 'rohan', error: 'Rohan failed' });
  }
});

// ---------- Google Sheets OAuth 2.0 & Live Excel Grid Sync ----------
function oauthStateKey() {
  return process.env.OAUTH_STATE_SECRET || process.env.GOOGLE_CLIENT_SECRET || process.env.SLACK_CLIENT_SECRET || 'quala-dev-state';
}
function issueOAuthState() {
  const payload = Buffer.from(JSON.stringify({ n: crypto.randomBytes(8).toString('hex'), exp: Date.now() + 10 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', oauthStateKey()).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyOAuthState(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return false;
  const expected = crypto.createHmac('sha256', oauthStateKey()).update(parts[0]).digest('base64url');
  if (parts[1].length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected))) return false;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return parsed && typeof parsed.exp === 'number' && Date.now() <= parsed.exp;
  } catch (e) {
    return false;
  }
}
function saveEnvVar(key, val) {
  const envPath = path.join(__dirname, '..', '.env');
  let lines = [];
  if (fs.existsSync(envPath)) lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  let found = false;
  const next = lines.map((line) => {
    if (new RegExp('^\\s*' + key + '\\s*=').test(line)) {
      found = true;
      return key + '=' + val;
    }
    return line;
  });
  if (!found) next.push(key + '=' + val);
  fs.writeFileSync(envPath, next.filter((l, i, a) => !(i === a.length - 1 && l === '')).join('\n') + '\n');
  process.env[key] = val;
}

app.get('/api/sheets/status', (req, res) => {
  res.json(sheets.getStatus(req));
});

app.post('/api/auth/google/config', (req, res) => {
  const body = req.body || {};
  const clientId = String(body.clientId || '').trim();
  const clientSecret = String(body.clientSecret || '').trim();
  if (!clientId || !clientSecret) {
    return res.status(400).json({ error: 'clientId and clientSecret required' });
  }
  saveEnvVar('GOOGLE_CLIENT_ID', clientId);
  saveEnvVar('GOOGLE_CLIENT_SECRET', clientSecret);
  if (body.redirectUri) saveEnvVar('GOOGLE_REDIRECT_URI', String(body.redirectUri).trim());
  res.json({ ok: true, status: sheets.getStatus(req) });
});

app.get('/api/auth/google', (req, res) => {
  if (!sheets.isConfigured()) {
    return res.status(400).send('<h3>Google OAuth not configured</h3><p>Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Settings or .env.</p>');
  }
  res.redirect(sheets.createAuthUrl(issueOAuthState(), req));
});

app.get('/api/auth/google/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const stateToken = String(req.query.state || '');
  if (!code || !verifyOAuthState(stateToken)) {
    return res.status(400).send('<h3>Invalid or expired OAuth state</h3><script>setTimeout(()=>window.close(),1500)</script>');
  }
  try {
    const saved = await sheets.exchangeCode(code, req);
    res.send(`<!DOCTYPE html><html><body style="font-family:system-ui;padding:24px;text-align:center">
      <h2>✅ Google Sheets Connected</h2>
      <p>${saved.email ? saved.email : 'Authorized successfully'}</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({ type: 'quala-google-oauth-ok', email: ${JSON.stringify(saved.email || '')} }, '*');
          setTimeout(() => window.close(), 500);
        } else {
          window.location.href = '/';
        }
      </script>
    </body></html>`);
  } catch (e) {
    res.status(502).send('<h3>Google OAuth failed</h3><p>' + String(e.message || 'Error') + '</p>');
  }
});

app.post('/api/auth/google/disconnect', (req, res) => {
  sheets.clearTokens();
  res.json({ ok: true, status: sheets.getStatus() });
});

app.post('/api/sheets/link', (req, res) => {
  const id = sheets.parseSpreadsheetId(req.body && req.body.spreadsheet);
  if (!id) return res.status(400).json({ error: 'Valid Google Sheet URL or ID required' });
  const existing = sheets.readTokens() || {};
  sheets.writeTokens(Object.assign({}, existing, { spreadsheetId: id }));
  res.json({ ok: true, status: sheets.getStatus() });
});

app.post('/api/sheets/sync', async (req, res) => {
  const body = req.body || {};
  if (!Array.isArray(body.headers) || !Array.isArray(body.rows)) {
    return res.status(400).json({ error: 'headers and rows required' });
  }
  try {
    const result = await sheets.syncGrid({
      shopName: body.shopName || SHOP_NAME,
      sheetTitle: body.sheetTitle || 'Bill Sheet',
      headers: body.headers,
      rows: body.rows,
      headerBg: body.headerBg,
      headerBold: body.headerBold,
    });
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message || 'Google Sheets sync failed' });
  }
});

app.post('/api/export-grid', (req, res) => {
  const body = req.body || {};
  const headers = Array.isArray(body.headers) ? body.headers : [];
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const title = String(body.sheetTitle || 'Bill Sheet').slice(0, 31) || 'Bill Sheet';
  const aoa = headers.length ? [headers].concat(rows) : [['Empty Sheet']];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, title);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="quala-sheet-' + todayStr() + '.xlsx"');
  res.send(buf);
});

// ---------- Slack OAuth 2.0 / Webhook & Combined MCP Status ----------
app.get('/api/integrations/status', (req, res) => {
  res.json({
    googleSheets: sheets.getStatus(req),
    slack: slack.getStatus(req),
  });
});

app.post('/api/auth/slack/config', (req, res) => {
  const body = req.body || {};
  const clientId = String(body.clientId || '').trim();
  const clientSecret = String(body.clientSecret || '').trim();
  if (!clientId || !clientSecret) {
    return res.status(400).json({ error: 'clientId and clientSecret required' });
  }
  saveEnvVar('SLACK_CLIENT_ID', clientId);
  saveEnvVar('SLACK_CLIENT_SECRET', clientSecret);
  if (body.redirectUri) saveEnvVar('SLACK_REDIRECT_URI', String(body.redirectUri).trim());
  res.json({ ok: true, status: slack.getStatus(req) });
});

app.get('/api/auth/slack', (req, res) => {
  if (!slack.isConfigured()) {
    return res.status(400).send('<h3>Slack OAuth not configured</h3><p>Set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET in Slack Setup or .env.</p>');
  }
  res.redirect(slack.createAuthUrl(issueOAuthState(), req));
});

app.get('/api/auth/slack/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const stateToken = String(req.query.state || '');
  if (!code || !verifyOAuthState(stateToken)) {
    return res.status(400).send('<h3>Invalid or expired Slack OAuth state</h3><script>setTimeout(()=>window.close(),1500)</script>');
  }
  try {
    const saved = await slack.exchangeCode(code, req);
    res.send(`<!DOCTYPE html><html><body style="font-family:system-ui;padding:24px;text-align:center">
      <h2>Slack Connected</h2>
      <p>${saved.team_name || 'Authorized successfully'}</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({ type: 'quala-slack-oauth-ok', teamName: ${JSON.stringify(saved.team_name || '')} }, '*');
          setTimeout(() => window.close(), 500);
        } else {
          window.location.href = '/';
        }
      </script>
    </body></html>`);
  } catch (e) {
    res.status(502).send('<h3>Slack OAuth failed</h3><p>' + String(e.message || 'Error') + '</p>');
  }
});

app.post('/api/auth/slack/disconnect', (req, res) => {
  slack.clearTokens();
  res.json({ ok: true, status: slack.getStatus() });
});

app.post('/api/slack/webhook', (req, res) => {
  const url = String((req.body && req.body.webhookUrl) || '').trim();
  if (!url.startsWith('https://hooks.slack.com/')) {
    return res.status(400).json({ error: 'Valid https://hooks.slack.com/... webhook URL required' });
  }
  const existing = slack.readTokens() || {};
  slack.writeTokens(Object.assign({}, existing, { webhook_url: url, channel: 'Webhook' }));
  res.json({ ok: true, status: slack.getStatus() });
});

app.post('/api/slack/send', async (req, res) => {
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  try {
    const result = await slack.sendMessage({ text, channel: req.body && req.body.channel });
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message || 'Slack send failed' });
  }
});

app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'not found' });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log('Bolo Bill listening on http://localhost:' + PORT + ' (shop: ' + SHOP_NAME + ', voice API: ' + (sttProvider || 'browser only — key not set') + ')');
  });
}

module.exports = app;
