// server/sheets.js — Google OAuth 2.0 + Google Sheets API v4 client (zero extra npm deps).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.VERCEL ? '/tmp/quala-data' : path.join(__dirname, '..', 'data');
const TOKEN_PATH = path.join(DATA_DIR, 'google-tokens.json');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const SHEETS_API_URL = 'https://sheets.googleapis.com/v4/spreadsheets';

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

function readTokens() {
  try {
    if (!fs.existsSync(TOKEN_PATH)) return null;
    return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeTokens(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = TOKEN_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, TOKEN_PATH);
  return data;
}

function clearTokens() {
  try {
    if (fs.existsSync(TOKEN_PATH)) fs.unlinkSync(TOKEN_PATH);
  } catch (e) { /* ignore */ }
}

function requestOrigin(req) {
  if (!req || !req.headers) return 'http://localhost:' + (process.env.PORT || '3000');
  const host = req.headers['x-forwarded-host'] || req.headers.host || ('localhost:' + (process.env.PORT || '3000'));
  const proto = req.headers['x-forwarded-proto'] || (String(host).startsWith('localhost') ? 'http' : 'https');
  return proto + '://' + host;
}

function getConfig(req) {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || (requestOrigin(req) + '/api/auth/google/callback'),
    defaultSpreadsheetId: process.env.GOOGLE_SPREADSHEET_ID || '',
  };
}

function isConfigured() {
  const cfg = getConfig();
  return Boolean(cfg.clientId && cfg.clientSecret);
}

function createAuthUrl(stateToken, req) {
  const cfg = getConfig(req);
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set');
  }
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state: stateToken || crypto.randomBytes(16).toString('hex'),
  });
  return GOOGLE_AUTH_URL + '?' + params.toString();
}

async function exchangeCode(code, req) {
  const cfg = getConfig(req);
  const body = new URLSearchParams({
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
    grant_type: 'authorization_code',
  });
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await resp.json();
  if (!resp.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || 'Token exchange failed');
  }
  let email = null;
  try {
    const ui = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: 'Bearer ' + json.access_token },
    });
    if (ui.ok) {
      const uj = await ui.json();
      email = uj.email || null;
    }
  } catch (e) { /* optional */ }

  const existing = readTokens() || {};
  return writeTokens({
    access_token: json.access_token,
    refresh_token: json.refresh_token || existing.refresh_token || null,
    expires_at: Date.now() + ((json.expires_in || 3600) * 1000) - 60000,
    email: email || existing.email || null,
    spreadsheetId: existing.spreadsheetId || cfg.defaultSpreadsheetId || null,
    sheetTitle: existing.sheetTitle || 'Bill Sheet',
  });
}

async function getValidAccessToken() {
  const tokens = readTokens();
  if (!tokens || (!tokens.access_token && !tokens.refresh_token)) {
    throw new Error('Google Sheets not connected');
  }
  if (tokens.access_token && tokens.expires_at && Date.now() < tokens.expires_at) {
    return { accessToken: tokens.access_token, tokens };
  }
  if (!tokens.refresh_token) {
    throw new Error('Google session expired — reconnect OAuth');
  }
  const cfg = getConfig();
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: tokens.refresh_token,
    grant_type: 'refresh_token',
  });
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await resp.json();
  if (!resp.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || 'Token refresh failed');
  }
  const updated = writeTokens(Object.assign({}, tokens, {
    access_token: json.access_token,
    expires_at: Date.now() + ((json.expires_in || 3600) * 1000) - 60000,
  }));
  return { accessToken: updated.access_token, tokens: updated };
}

function parseSpreadsheetId(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9-_]{15,}$/.test(s)) return s;
  return '';
}

function hexToRgbFraction(hex) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return { red: 0.05, green: 0.65, blue: 0.91 };
  return {
    red: parseInt(h.slice(0, 2), 16) / 255,
    green: parseInt(h.slice(2, 4), 16) / 255,
    blue: parseInt(h.slice(4, 6), 16) / 255,
  };
}

function isDarkColor(hex) {
  const rgb = hexToRgbFraction(hex);
  const lum = 0.299 * rgb.red + 0.587 * rgb.green + 0.114 * rgb.blue;
  return lum < 0.55;
}

async function createSpreadsheet(accessToken, title) {
  const resp = await fetch(SHEETS_API_URL, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title: title || 'Quala Bolo Bill Sheet' },
      sheets: [{ properties: { title: 'Bill Sheet', gridProperties: { frozenRowCount: 1 } } }],
    }),
  });
  const json = await resp.json();
  if (!resp.ok || !json.spreadsheetId) {
    throw new Error((json.error && json.error.message) || 'Failed to create Google Sheet');
  }
  return json;
}

async function syncGrid({ shopName, sheetTitle, headers, rows, headerBg, headerBold }) {
  const { accessToken, tokens } = await getValidAccessToken();
  let spreadsheetId = tokens.spreadsheetId || getConfig().defaultSpreadsheetId;
  let numericSheetId = 0;

  if (!spreadsheetId) {
    const created = await createSpreadsheet(accessToken, 'Quala — ' + (shopName || 'Bolo Bill'));
    spreadsheetId = created.spreadsheetId;
    numericSheetId = created.sheets && created.sheets[0] && created.sheets[0].properties ? created.sheets[0].properties.sheetId : 0;
    writeTokens(Object.assign({}, tokens, { spreadsheetId, sheetTitle: sheetTitle || 'Bill Sheet' }));
  } else {
    const metaResp = await fetch(SHEETS_API_URL + '/' + encodeURIComponent(spreadsheetId) + '?fields=sheets.properties', {
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (metaResp.ok) {
      const meta = await metaResp.json();
      if (meta.sheets && meta.sheets[0] && meta.sheets[0].properties) {
        numericSheetId = meta.sheets[0].properties.sheetId;
      }
    }
  }

  const values = [headers].concat(rows);
  const clearUrl = SHEETS_API_URL + '/' + encodeURIComponent(spreadsheetId) + '/values/A1:Z200:clear';
  await fetch(clearUrl, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: '{}',
  });

  const updateUrl = SHEETS_API_URL + '/' + encodeURIComponent(spreadsheetId) + '/values/A1?valueInputOption=USER_ENTERED';
  const updResp = await fetch(updateUrl, {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ range: 'A1', majorDimension: 'ROWS', values }),
  });
  if (!updResp.ok) {
    const err = await updResp.json().catch(() => ({}));
    throw new Error((err.error && err.error.message) || 'Failed to write Google Sheet values');
  }

  // Apply header formatting via batchUpdate
  const bg = headerBg || '#0ea5e9';
  const fg = isDarkColor(bg) ? { red: 1, green: 1, blue: 1 } : { red: 0.08, green: 0.12, blue: 0.1 };
  const requests = [
    {
      repeatCell: {
        range: { sheetId: numericSheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: Math.max(1, headers.length) },
        cell: {
          userEnteredFormat: {
            backgroundColor: hexToRgbFraction(bg),
            textFormat: { bold: headerBold !== false, foregroundColor: fg },
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)',
      },
    },
  ];
  await fetch(SHEETS_API_URL + '/' + encodeURIComponent(spreadsheetId) + ':batchUpdate', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests }),
  }).catch(() => {});

  const spreadsheetUrl = 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/edit';
  return { ok: true, spreadsheetId, spreadsheetUrl };
}

function getStatus(req) {
  const cfg = getConfig(req);
  const tokens = readTokens();
  const connected = Boolean(tokens && (tokens.refresh_token || tokens.access_token));
  const spreadsheetId = (tokens && tokens.spreadsheetId) || cfg.defaultSpreadsheetId || null;
  return {
    configured: isConfigured(),
    connected,
    email: (tokens && tokens.email) || null,
    spreadsheetId,
    spreadsheetUrl: spreadsheetId ? ('https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/edit') : null,
    redirectUri: cfg.redirectUri,
  };
}

module.exports = {
  getConfig,
  isConfigured,
  createAuthUrl,
  exchangeCode,
  readTokens,
  writeTokens,
  clearTokens,
  parseSpreadsheetId,
  syncGrid,
  getStatus,
};
