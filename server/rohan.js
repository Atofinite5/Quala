// server/rohan.js — "Rohan", Bolo Bill's Hinglish shopkeeper billing agent.
// Uses Groq's fast LLM when GROQ_API_KEY is set to interpret messy/natural
// Hinglish requests against the shop's live catalogue and current bill.
'use strict';

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

function buildSystemPrompt(catalogue, lines, sheetState) {
  const catSummary = (catalogue || []).slice(0, 80).map((it) => {
    const aliases = (it.aliases || []).slice(0, 3).join(', ');
    return `${it.id} | ${it.name} | ₹${(it.rate_paise / 100).toFixed(2)}/${it.unit}${aliases ? ' | ' + aliases : ''}`;
  }).join('\n');

  const billSummary = (lines || []).length
    ? lines.map((l, i) => `${i + 1}. ${l.itemId}: ${l.name} x ${l.qty} ${l.unit} @ ₹${(l.ratePaise / 100).toFixed(2)}`).join('\n')
    : '(empty)';

  const sheetSummary = sheetState && typeof sheetState === 'object'
    ? `Title: ${sheetState.sheetTitle || 'Bill Sheet'}, Columns: ${(sheetState.columns || []).filter((c) => c.visible !== false).map((c) => c.key + '(' + c.label + ')').join(', ')}, HeaderBg: ${sheetState.headerBg || '#0ea5e9'}, Striped: ${Boolean(sheetState.striped)}, Grid: ${sheetState.gridLines !== false}`
    : 'Default bill sheet (Item, Qty, Unit, Rate, GST %, Amount)';

  return [
    'You are Rohan, a fast, friendly Hinglish billing & Excel sheet assistant for an Indian shop.',
    'Convert the shopkeeper\'s spoken Hinglish/Hindi/English utterance into ONE JSON object.',
    'Catalogue (id | name | rate | aliases):',
    catSummary,
    'Current bill sheet rows (1-indexed item rows):',
    billSummary,
    'Current Excel sheet layout/format:',
    sheetSummary,
    'Return ONLY valid JSON matching one of these shapes:',
    '1) {"action":"add","items":[{"itemId":"ID","qty":1,"unit":"nag","ratePaise":null}]}',
    '2) {"action":"remove-item","itemId":"ID"} or {"action":"remove-last"}',
    '3) {"action":"set-item-qty","itemId":"ID","qty":2}',
    '4) {"action":"set-rate","itemId":"ID","ratePaise":2500}',
    '5) {"action":"price-query","itemId":"ID"}',
    '6) {"action":"settle"} or {"action":"payment","method":"cash"|"upi"} or {"action":"cancel-all"}',
    '7) {"action":"sheet-format","ops":[{"op":"add-column"|"remove-column"|"rename-column"|"header-color"|"header-bold"|"row-style"|"row-clear"|"striped"|"grid"|"reset-format"|"rename-sheet"|"set-cell"|"remove-row"|"export-xlsx"|"sync-sheets"|"send-slack","column":"...","label":"...","color":"#09090b","value":true,"row":1,"key":"note","text":"..."}]}',
    '8) {"action":"reply","message":"short Hinglish reply (max 15 words)"}',
    'Rules: match itemId ONLY from the Catalogue above. Use integer paise for ratePaise (Rs 25 = 2500). Use sheet-format when the user asks to edit, add, remove, color, highlight, bold, build, export, or reset columns/rows/formatting.',
  ].join('\n');
}

function normalizeSheetOp(opObj) {
  if (!opObj || typeof opObj !== 'object') return null;
  const op = String(opObj.op || '');
  const allowed = new Set([
    'add-column', 'remove-column', 'rename-column', 'header-color', 'header-bold',
    'row-style', 'row-clear', 'striped', 'grid', 'reset-format', 'rename-sheet',
    'set-cell', 'remove-row', 'export-xlsx', 'sync-sheets', 'send-slack',
  ]);
  if (!allowed.has(op)) return null;
  const out = { op };
  if (opObj.column != null) out.column = String(opObj.column);
  if (opObj.label != null) out.label = String(opObj.label);
  if (opObj.color != null) out.color = String(opObj.color);
  if (opObj.value != null) out.value = Boolean(opObj.value);
  if (opObj.row != null) out.row = Math.max(1, parseInt(opObj.row, 10) || 1);
  if (opObj.key != null) out.key = String(opObj.key);
  if (opObj.text != null) out.text = String(opObj.text);
  if (opObj.bold != null) out.bold = Boolean(opObj.bold);
  return out;
}

function normalizeRohanOutput(raw) {
  if (!raw || typeof raw !== 'object') return { action: 'reply', message: 'Samajh nahi aaya, dobara boliye.' };
  const action = String(raw.action || 'reply');
  if (action === 'add' && Array.isArray(raw.items)) {
    const items = raw.items
      .filter((it) => it && it.itemId)
      .map((it) => ({
        itemId: String(it.itemId),
        qty: typeof it.qty === 'number' && it.qty > 0 ? it.qty : 1,
        unit: it.unit ? String(it.unit) : null,
        ratePaise: typeof it.ratePaise === 'number' && it.ratePaise >= 0 ? Math.round(it.ratePaise) : null,
      }));
    if (items.length) return { action: 'add', items };
  }
  if (action === 'sheet-format') {
    const rawOps = Array.isArray(raw.ops) ? raw.ops : [raw];
    const ops = rawOps.map(normalizeSheetOp).filter(Boolean);
    if (ops.length) return { action: 'sheet-format', ops };
  }
  if (action === 'remove-item' && raw.itemId) return { action: 'remove-item', itemId: String(raw.itemId) };
  if (action === 'remove-last') return { action: 'remove-last' };
  if (action === 'set-item-qty' && raw.itemId && typeof raw.qty === 'number' && raw.qty > 0) {
    return { action: 'set-item-qty', itemId: String(raw.itemId), qty: raw.qty };
  }
  if (action === 'set-rate' && raw.itemId && typeof raw.ratePaise === 'number' && raw.ratePaise >= 0) {
    return { action: 'set-rate', itemId: String(raw.itemId), ratePaise: Math.round(raw.ratePaise) };
  }
  if (action === 'price-query' && raw.itemId) return { action: 'price-query', itemId: String(raw.itemId) };
  if (action === 'settle' || action === 'cancel-all') return { action };
  if (action === 'payment') return { action: 'payment', method: raw.method === 'upi' ? 'upi' : 'cash' };
  return { action: 'reply', message: String(raw.message || 'Samajh nahi aaya, dobara boliye.') };
}

function extractJsonObject(text) {
  const s = String(text || '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  try {
    return JSON.parse(candidate);
  } catch (e) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw e;
  }
}

async function interpret({ text, catalogue, lines, sheetState, apiKey, model }) {
  if (!apiKey) {
    return { ok: false, agent: 'rohan', error: 'GROQ_API_KEY not set' };
  }
  const primary = model || 'qwen/qwen3.8-27b';
  const models = primary === 'openai/gpt-oss-20b' ? [primary] : [primary, 'openai/gpt-oss-20b'];
  let lastErr = 'Rohan failed';
  for (const chatModel of models) {
    const resp = await fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: chatModel,
        temperature: 0,
        max_completion_tokens: 400,
        messages: [
          { role: 'system', content: buildSystemPrompt(catalogue, lines, sheetState) },
          { role: 'user', content: String(text || '') },
        ],
      }),
    });
    if (!resp.ok) {
      lastErr = 'Groq chat error (' + resp.status + ')';
      continue;
    }
    const data = await resp.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    try {
      const parsed = extractJsonObject(content || '{}');
      return { ok: true, agent: 'rohan', model: chatModel, result: normalizeRohanOutput(parsed) };
    } catch (e) {
      lastErr = 'Invalid JSON from Rohan';
    }
  }
  return { ok: false, agent: 'rohan', error: lastErr };
}

module.exports = {
  AGENT_NAME: 'Rohan',
  buildSystemPrompt,
  normalizeRohanOutput,
  interpret,
};
