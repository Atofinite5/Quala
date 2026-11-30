// server/slack.js — Slack OAuth 2.0 + Incoming Webhook integration (zero extra deps).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.VERCEL ? '/tmp/quala-data' : path.join(__dirname, '..', 'data');
const TOKEN_PATH = path.join(DATA_DIR, 'slack-tokens.json');
const SLACK_AUTH_URL = 'https://slack.com/oauth/v2/authorize';
const SLACK_TOKEN_URL = 'https://slack.com/api/oauth.v2.access';
const SLACK_POST_URL = 'https://slack.com/api/chat.postMessage';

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
    clientId: process.env.SLACK_CLIENT_ID || '',
    clientSecret: process.env.SLACK_CLIENT_SECRET || '',
    redirectUri: process.env.SLACK_REDIRECT_URI || (requestOrigin(req) + '/api/auth/slack/callback'),
    defaultWebhook: process.env.SLACK_WEBHOOK_URL || '',
  };
}

function isConfigured() {
  const cfg = getConfig();
  return Boolean(cfg.clientId && cfg.clientSecret);
}

function createAuthUrl(stateToken, req) {
  const cfg = getConfig(req);
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('SLACK_CLIENT_ID / SLACK_CLIENT_SECRET not set');
  }
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    scope: 'chat:write,incoming-webhook',
    redirect_uri: cfg.redirectUri,
    state: stateToken || crypto.randomBytes(16).toString('hex'),
  });
  return SLACK_AUTH_URL + '?' + params.toString();
}

async function exchangeCode(code, req) {
  const cfg = getConfig(req);
  const body = new URLSearchParams({
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
  });
  const resp = await fetch(SLACK_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await resp.json();
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || 'Slack OAuth exchange failed');
  }
  const existing = readTokens() || {};
  return writeTokens({
    access_token: json.access_token || existing.access_token || null,
    team_name: (json.team && json.team.name) || existing.team_name || null,
    channel: (json.incoming_webhook && json.incoming_webhook.channel) || existing.channel || '#general',
    channel_id: (json.incoming_webhook && json.incoming_webhook.channel_id) || existing.channel_id || null,
    webhook_url: (json.incoming_webhook && json.incoming_webhook.url) || existing.webhook_url || cfg.defaultWebhook || null,
  });
}

async function sendMessage({ text, channel }) {
  const tokens = readTokens() || {};
  const cfg = getConfig();
  const webhookUrl = tokens.webhook_url || cfg.defaultWebhook;
  if (webhookUrl) {
    const r = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!r.ok) throw new Error('Slack webhook error (' + r.status + ')');
    return { ok: true, mode: 'webhook', channel: tokens.channel || 'webhook' };
  }
  if (tokens.access_token) {
    const ch = channel || tokens.channel_id || tokens.channel || '#general';
    const r = await fetch(SLACK_POST_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + tokens.access_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel: ch, text }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || 'Slack post failed');
    return { ok: true, mode: 'oauth', channel: ch };
  }
  throw new Error('Slack not connected');
}

function getStatus(req) {
  const cfg = getConfig(req);
  const tokens = readTokens() || {};
  const connected = Boolean(tokens.access_token || tokens.webhook_url || cfg.defaultWebhook);
  return {
    configured: isConfigured(),
    connected,
    teamName: tokens.team_name || null,
    channel: tokens.channel || (tokens.webhook_url || cfg.defaultWebhook ? 'Webhook' : null),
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
  sendMessage,
  getStatus,
};
