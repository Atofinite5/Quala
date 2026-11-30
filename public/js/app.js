// app.js — Bolo Bill UI state, rendering and the voice-command dispatcher.
// All voice paths (mic + demo phrases + typed text) go through handleUtterance().
(function () {
  'use strict';

  var P = window.BoloParser, M = window.BoloMatcher, B = window.BoloBilling;
  var TTS = window.BoloTts, UPI = window.BoloUpi;

  function defaultSheetFormat() {
    return {
      sheetTitle: 'Bill Sheet',
      headerBg: '#09090b',
      headerBold: true,
      striped: true,
      gridLines: true,
      rowStyles: {},
      columns: [
        { key: 'name', label: 'Item', visible: true, type: 'text' },
        { key: 'qty', label: 'Qty', visible: true, type: 'num' },
        { key: 'unit', label: 'Unit', visible: true, type: 'text' },
        { key: 'rate', label: 'Rate (₹)', visible: true, type: 'num' },
        { key: 'gstPct', label: 'GST %', visible: true, type: 'num' },
        { key: 'amount', label: 'Amount (₹)', visible: true, type: 'num' },
      ],
    };
  }

  var state = {
    catalogue: [],
    lines: [],
    pendingAmbiguity: null,   // { segment, candidates }
    pendingConfirm: null,     // { kind:'add'|'cancel-all', line }
    pendingSegments: [],      // remaining segments queued after ambiguity/confirm
    failCount: 0,
    settled: null,            // { totalPaise, upiString, method }
    shopName: 'Bolo Bill Store',
    upiId: 'bolobill@upi',
    serverStt: false,
    sttProvider: null,
    sttModels: [],
    sttModel: 'whisper-large-v3-turbo',
    rohanEnabled: false,
    useServerStt: false,
    lang: 'hi-IN',
    listening: false,
    bills: [],
    sheetFormat: defaultSheetFormat(),
    selectedCell: null,
    googleSheets: { configured: false, connected: false, email: null, spreadsheetId: null, spreadsheetUrl: null },
    slack: { configured: false, connected: false, teamName: null, channel: null },
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem('bolobill-settings') || '{}');
      if (s.shopName) state.shopName = s.shopName;
      if (s.upiId) state.upiId = s.upiId;
      if (s.muted != null) TTS.setMuted(!!s.muted);
    } catch (e) {}
    try {
      var sf = JSON.parse(localStorage.getItem('bolobill-sheet-format') || 'null');
      if (sf && Array.isArray(sf.columns) && sf.columns.length) {
        state.sheetFormat = Object.assign(defaultSheetFormat(), sf);
      }
    } catch (e) {}
  }
  function saveSettings() {
    try { localStorage.setItem('bolobill-settings', JSON.stringify({ shopName: state.shopName, upiId: state.upiId, muted: TTS.isMuted() })); } catch (e) {}
  }
  function saveSheetFormat() {
    try { localStorage.setItem('bolobill-sheet-format', JSON.stringify(state.sheetFormat)); } catch (e) {}
  }

  var voiceHistory = [];
  function recordHistory(heard, replyText) {
    if (!heard && !replyText) return;
    voiceHistory.unshift({ heard: heard || '', reply: replyText || '' });
    if (voiceHistory.length > 5) voiceHistory.length = 5;
    var wrap = $('voice-history-wrap');
    var list = $('voice-history');
    if (!wrap || !list) return;
    list.innerHTML = '';
    voiceHistory.forEach(function (entry) {
      var li = el('li', '', (entry.heard ? '“' + entry.heard + '” → ' : '') + entry.reply);
      list.appendChild(li);
    });
    wrap.classList.toggle('hidden', voiceHistory.length < 2);
  }

  function say(text) {
    $('reply').textContent = text;
    var lastHeardEl = $('last-heard');
    var heard = lastHeardEl ? lastHeardEl.textContent.replace(/^Last heard:\s*/, '') : '';
    if (heard && heard !== '—') recordHistory(heard, text);
    TTS.speak(text);
  }

  function flashNotice(text, faint) {
    var n = $('notice');
    n.textContent = text;
    n.className = faint ? 'notice faint' : 'notice';
    if (!faint) setTimeout(function () { if (n.textContent === text) n.textContent = ''; }, 3600);
  }

  // ---------- Excel Grid & Sheet Formatting ----------
  function totals() { return B.totals(state.lines); }
  function visibleCols() {
    return (state.sheetFormat.columns || []).filter(function (c) { return c.visible !== false; });
  }
  function colLetter(i) {
    var s = '', n = i;
    while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
    return s;
  }
  function isDarkHex(hex) {
    var h = String(hex || '').replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return false;
    var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 145;
  }
  function selectCell(ref, formulaText, td) {
    state.selectedCell = ref;
    if ($('cell-ref')) $('cell-ref').textContent = ref;
    if ($('formula-input')) $('formula-input').value = formulaText || '';
    var prev = document.querySelector('#bill-grid td.cell-selected');
    if (prev) prev.classList.remove('cell-selected');
    if (td) td.classList.add('cell-selected');
  }

  function renderBill() {
    var fmt = state.sheetFormat;
    var cols = visibleCols();
    var grid = $('bill-grid');
    if (grid) {
      grid.classList.toggle('striped', !!fmt.striped);
      grid.classList.toggle('no-grid', fmt.gridLines === false);
    }
    if ($('sheet-title')) $('sheet-title').textContent = fmt.sheetTitle || 'Bill Sheet';

    var hasContent = state.lines.length > 0 || !!state.pendingAmbiguity;
    if (grid) grid.classList.toggle('hidden', !hasContent);
    var colHead = $('grid-col-head');
    if (colHead) {
      colHead.innerHTML = '';
      var htr = el('tr');
      htr.appendChild(el('th', 'row-num-col', ''));
      cols.forEach(function (c, i) { htr.appendChild(el('th', c.type === 'num' ? 'num' : '', colLetter(i))); });
      htr.appendChild(el('th', 'row-act-col', ''));
      colHead.appendChild(htr);
    }

    var tbody = $('bill-body');
    tbody.innerHTML = '';

    // Row 1: Editable/Styled Excel Header Row
    var r1 = el('tr', 'excel-header-row');
    r1.appendChild(el('td', 'row-num-cell', '1'));
    var bg = fmt.headerBg || '#0ea5e9';
    var fg = isDarkHex(bg) ? '#ffffff' : '#0f172a';
    cols.forEach(function (c, ci) {
      var th = el('td', c.type === 'num' ? 'num' : '', c.label);
      th.style.backgroundColor = bg;
      th.style.color = fg;
      th.style.fontWeight = fmt.headerBold !== false ? '800' : '500';
      var ref = colLetter(ci) + '1';
      if (state.selectedCell === ref) th.classList.add('cell-selected');
      th.addEventListener('click', function () { selectCell(ref, c.label, th); });
      r1.appendChild(th);
    });
    var r1Act = el('td', '');
    r1Act.style.backgroundColor = bg;
    r1.appendChild(r1Act);
    tbody.appendChild(r1);

    // Rows 2..N+1: Live Bill Item Rows
    state.lines.forEach(function (line, idx) {
      var rowNum = idx + 2;
      var tr = el('tr', line._flash ? 'data-row flash' : 'data-row');
      var rStyle = (fmt.rowStyles && fmt.rowStyles[idx + 1]) || null;
      tr.appendChild(el('td', 'row-num-cell', String(rowNum)));

      cols.forEach(function (c, ci) {
        var ref = colLetter(ci) + rowNum;
        var td = el('td', c.type === 'num' ? 'num' : '');
        if (rStyle && rStyle.bg) td.style.backgroundColor = rStyle.bg;
        if (rStyle && rStyle.bold) td.style.fontWeight = '800';
        if (state.selectedCell === ref) td.classList.add('cell-selected');

        if (c.key === 'name') {
          td.classList.add('item-name-cell');
          td.textContent = line.name;
          td.addEventListener('click', function () { selectCell(ref, line.name, td); });
        } else if (c.key === 'qty') {
          var stepper = el('div', 'qty-stepper');
          var minus = el('button', 'step-btn', '−');
          minus.type = 'button';
          minus.setAttribute('aria-label', 'Decrease quantity for ' + line.name);
          minus.addEventListener('click', function () {
            var next = Math.round((line.qty - (line.qty <= 1 ? 0.5 : 1)) * 100) / 100;
            if (next >= 0.25) { line.qty = next; } else { state.lines.splice(idx, 1); }
            renderBill();
          });
          var qin = document.createElement('input');
          qin.type = 'number'; qin.min = '0.25'; qin.step = '0.25'; qin.value = line.qty;
          qin.setAttribute('aria-label', 'Quantity for ' + line.name);
          qin.addEventListener('change', function () {
            var v = parseFloat(qin.value);
            if (v > 0) { line.qty = v; renderBill(); } else { state.lines.splice(idx, 1); renderBill(); }
          });
          var plus = el('button', 'step-btn', '+');
          plus.type = 'button';
          plus.setAttribute('aria-label', 'Increase quantity for ' + line.name);
          plus.addEventListener('click', function () {
            line.qty = Math.round((line.qty + 1) * 100) / 100;
            renderBill();
          });
          stepper.appendChild(minus); stepper.appendChild(qin); stepper.appendChild(plus);
          td.appendChild(stepper);
          td.addEventListener('click', function () { selectCell(ref, String(line.qty), td); });
        } else if (c.key === 'unit') {
          td.appendChild(el('span', 'unit-pill', line.unit));
          td.addEventListener('click', function () { selectCell(ref, line.unit, td); });
        } else if (c.key === 'rate') {
          var rin = document.createElement('input');
          rin.type = 'number'; rin.min = '0'; rin.step = '1'; rin.className = 'rate-input';
          rin.value = Math.round(line.ratePaise / 100);
          rin.setAttribute('aria-label', 'Rate for ' + line.name);
          rin.addEventListener('change', function () {
            var v = parseFloat(rin.value);
            if (v >= 0) { line.ratePaise = Math.round(v * 100); renderBill(); }
          });
          td.appendChild(rin);
          td.addEventListener('click', function () { selectCell(ref, (line.ratePaise / 100).toFixed(2), td); });
        } else if (c.key === 'gstPct') {
          var gin = document.createElement('input');
          gin.type = 'number'; gin.min = '0'; gin.max = '28'; gin.step = '1'; gin.className = 'rate-input';
          gin.style.width = '58px';
          gin.value = line.gstPct || 0;
          gin.setAttribute('aria-label', 'GST percent for ' + line.name);
          gin.addEventListener('change', function () {
            var v = parseFloat(gin.value);
            if (v >= 0) { line.gstPct = v; renderBill(); }
          });
          td.appendChild(gin);
          td.addEventListener('click', function () { selectCell(ref, String(line.gstPct || 0) + '%', td); });
        } else if (c.key === 'amount') {
          td.classList.add('line-amt');
          td.textContent = B.formatPaise(B.lineAmount(line));
          td.addEventListener('click', function () {
            var qIdx = cols.findIndex(function (x) { return x.key === 'qty'; });
            var rIdx = cols.findIndex(function (x) { return x.key === 'rate'; });
            var fx = (qIdx >= 0 && rIdx >= 0)
              ? ('=' + colLetter(qIdx) + rowNum + '*' + colLetter(rIdx) + rowNum)
              : (B.lineAmount(line) / 100).toFixed(2);
            selectCell(ref, fx, td);
          });
        } else {
          if (!line.extra) line.extra = {};
          var cin = document.createElement('input');
          cin.type = 'text';
          cin.className = 'custom-cell-input';
          cin.placeholder = '—';
          cin.value = line.extra[c.key] != null ? line.extra[c.key] : '';
          cin.addEventListener('change', function () { line.extra[c.key] = cin.value; });
          cin.addEventListener('focus', function () { selectCell(ref, cin.value, td); });
          td.appendChild(cin);
        }
        tr.appendChild(td);
      });

      var del = el('td');
      var btn = el('button', 'mini-btn', '✕');
      btn.setAttribute('aria-label', 'Remove ' + line.name);
      btn.addEventListener('click', function () { state.lines.splice(idx, 1); renderBill(); });
      del.appendChild(btn); tr.appendChild(del);
      tbody.appendChild(tr);
      if (line._flash) { delete line._flash; }
    });

    // Ambiguous pending row (amber) with numbered suggestion cards.
    if (state.pendingAmbiguity) {
      var pa = state.pendingAmbiguity;
      var tr2 = el('tr', 'amber');
      tr2.appendChild(el('td', 'row-num-cell', '?'));
      var td = document.createElement('td');
      td.colSpan = cols.length + 1;
      td.appendChild(el('div', 'ambig-title', 'Kaunsa wala? — ' + pa.segment.productText + ' (1, 2 ya naam boliye)'));
      pa.candidates.slice(0, 3).forEach(function (c, i) {
        var card = el('button', 'suggest-card');
        card.appendChild(el('span', '', '[' + (i + 1) + '] ' + c.item.name + ' (' + c.item.unit + ')'));
        card.appendChild(el('span', 'mono-num', B.formatPaise(c.item.rate_paise)));
        card.addEventListener('click', function () { resolveAmbiguity(i); });
        td.appendChild(card);
      });
      var cancelBtn = el('button', 'suggest-card', 'Cancel (chhodo)');
      cancelBtn.addEventListener('click', function () {
        state.pendingAmbiguity = null;
        state.pendingSegments = [];
        say('Theek hai, chhod diya.');
        renderBill();
      });
      td.appendChild(cancelBtn);
      tr2.appendChild(td);
      tbody.appendChild(tr2);
    }

    var t = totals();
    // Excel Summary & Formula Rows when items exist
    if (state.lines.length > 0 && cols.length >= 2) {
      var amtColIdx = cols.findIndex(function (x) { return x.key === 'amount'; });
      if (amtColIdx < 0) amtColIdx = cols.length - 1;
      var amtColL = colLetter(amtColIdx);
      var lastDataRow = state.lines.length + 1;
      var summaryRows = [
        { label: 'Subtotal', val: B.formatPaise(t.subtotalPaise), fx: '=SUM(' + amtColL + '2:' + amtColL + lastDataRow + ')', cls: 'excel-summary-row' },
        { label: 'GST', val: B.formatPaise(t.gstPaise), fx: 'Tax computed per row', cls: 'excel-summary-row' },
        { label: 'KUL TOTAL', val: B.formatPaise(t.totalPaise), fx: '=' + amtColL + (lastDataRow + 1) + '+' + amtColL + (lastDataRow + 2), cls: 'excel-summary-row grand' },
      ];
      summaryRows.forEach(function (sr, si) {
        var rNum = lastDataRow + 1 + si;
        var str = el('tr', sr.cls);
        str.appendChild(el('td', 'row-num-cell', String(rNum)));
        for (var ci = 0; ci < cols.length; ci++) {
          var std = el('td', ci === amtColIdx ? 'num mono-num' : '');
          if (ci === 0) std.textContent = sr.label;
          else if (ci === amtColIdx) {
            std.textContent = sr.val;
            (function (ref, fx, cell) {
              cell.addEventListener('click', function () { selectCell(ref, fx, cell); });
            })(amtColL + rNum, sr.fx, std);
          }
          str.appendChild(std);
        }
        str.appendChild(el('td', '', ''));
        tbody.appendChild(str);
      });
    }

    var emptyEl = $('empty-bill');
    if (emptyEl) emptyEl.classList.toggle('hidden', state.lines.length > 0 || !!state.pendingAmbiguity);
    var clearBtn = $('clear-bill-btn');
    if (clearBtn) clearBtn.classList.toggle('hidden', state.lines.length === 0);

    $('subtotal').textContent = B.formatPaise(t.subtotalPaise);
    $('gst').textContent = B.formatPaise(t.gstPaise);
    $('grand-total').textContent = B.formatPaise(t.totalPaise);
    $('line-count').textContent = state.lines.length + (state.lines.length === 1 ? ' row' : ' rows');
    // Low-stock compact button.
    var low = state.catalogue.filter(function (c) { return typeof c.stock === 'number' && c.stock <= 5; });
    var lowEl = $('low-stock');
    if (lowEl) {
      lowEl.classList.toggle('hidden', low.length === 0);
      lowEl.textContent = low.length ? (low.length + (low.length === 1 ? ' item' : ' items') + ' low stock — view') : '';
    }
    $('settle-btn').disabled = !state.lines.length;
  }

  function buildSheetPayload() {
    var fmt = state.sheetFormat;
    var cols = visibleCols();
    var headers = cols.map(function (c) { return c.label; });
    var qIdx = cols.findIndex(function (x) { return x.key === 'qty'; });
    var rIdx = cols.findIndex(function (x) { return x.key === 'rate'; });
    var aIdx = cols.findIndex(function (x) { return x.key === 'amount'; });
    var t = totals();
    var rows = state.lines.map(function (line, i) {
      var rowNum = i + 2;
      return cols.map(function (c) {
        if (c.key === 'name') return line.name;
        if (c.key === 'qty') return line.qty;
        if (c.key === 'unit') return line.unit;
        if (c.key === 'rate') return Number((line.ratePaise / 100).toFixed(2));
        if (c.key === 'gstPct') return line.gstPct || 0;
        if (c.key === 'amount') {
          return (qIdx >= 0 && rIdx >= 0)
            ? ('=' + colLetter(qIdx) + rowNum + '*' + colLetter(rIdx) + rowNum)
            : Number((B.lineAmount(line) / 100).toFixed(2));
        }
        return (line.extra && line.extra[c.key] != null) ? line.extra[c.key] : '';
      });
    });
    if (state.lines.length > 0) {
      var amtColIdx = aIdx >= 0 ? aIdx : cols.length - 1;
      var amtColL = colLetter(amtColIdx);
      var lastRow = state.lines.length + 1;
      var subRow = new Array(cols.length).fill('');
      subRow[0] = 'Subtotal';
      subRow[amtColIdx] = aIdx >= 0 ? ('=SUM(' + amtColL + '2:' + amtColL + lastRow + ')') : Number((t.subtotalPaise / 100).toFixed(2));
      var gstRow = new Array(cols.length).fill('');
      gstRow[0] = 'GST';
      gstRow[amtColIdx] = Number((t.gstPaise / 100).toFixed(2));
      var totRow = new Array(cols.length).fill('');
      totRow[0] = 'KUL TOTAL';
      totRow[amtColIdx] = '=' + amtColL + (lastRow + 1) + '+' + amtColL + (lastRow + 2);
      rows.push(subRow, gstRow, totRow);
    }
    return {
      shopName: state.shopName,
      sheetTitle: fmt.sheetTitle || 'Bill Sheet',
      headers: headers,
      rows: rows,
      headerBg: fmt.headerBg,
      headerBold: fmt.headerBold,
    };
  }

  function downloadSheetXlsx() {
    var payload = buildSheetPayload();
    fetch('/api/export-grid', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) { if (!r.ok) throw new Error('export failed'); return r.blob(); })
      .then(function (blob) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'quala-bill-sheet.xlsx';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
        flashNotice('Excel (.xlsx) download ho gaya.');
      })
      .catch(function () { flashNotice('Excel export fail ho gaya.'); });
  }

  function syncGoogleSheets() {
    if (!state.googleSheets.connected) {
      say('Pehle Google Sheet OAuth connect kijiye.');
      if ($('gsheet-modal')) $('gsheet-modal').classList.remove('hidden');
      return;
    }
    var payload = buildSheetPayload();
    flashNotice('Google Sheet sync ho rahi hai…');
    fetch('/api/sheets/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
      .then(function (res) {
        if (!res.ok || res.data.error) {
          say((res.data && res.data.error) || 'Google Sheet sync fail ho gaya.');
          return;
        }
        state.googleSheets.spreadsheetId = res.data.spreadsheetId;
        state.googleSheets.spreadsheetUrl = res.data.spreadsheetUrl;
        updateGoogleSheetUi();
        say('Google Sheet sync ho gayi.');
        flashNotice('Google Sheet updated!');
      })
      .catch(function () { say('Google Sheet sync fail ho gaya.'); });
  }

  function findColumn(name) {
    var q = M.normalizeText(name || '');
    if (!q) return null;
    var cols = state.sheetFormat.columns || [];
    for (var i = 0; i < cols.length; i++) {
      if (M.normalizeText(cols[i].key) === q || M.normalizeText(cols[i].label) === q) return cols[i];
    }
    for (var j = 0; j < cols.length; j++) {
      if (M.normalizeText(cols[j].label).indexOf(q) !== -1 || q.indexOf(M.normalizeText(cols[j].key)) !== -1) return cols[j];
    }
    return null;
  }

  function applySheetOps(ops) {
    var list = Array.isArray(ops) ? ops : [ops];
    var msgs = [];
    list.forEach(function (op) {
      if (!op || !op.op) return;
      switch (op.op) {
        case 'reset-format':
          state.sheetFormat = defaultSheetFormat();
          msgs.push('Sheet format reset ho gaya');
          break;
        case 'add-column': {
          var colName = String(op.column || op.label || 'Note').trim();
          var existing = findColumn(colName);
          if (existing) {
            existing.visible = true;
            msgs.push(existing.label + ' column add ho gaya');
          } else {
            var key = colName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
            var pretty = colName.replace(/\b\w/g, function (ch) { return ch.toUpperCase(); });
            state.sheetFormat.columns.push({ key: key, label: pretty, visible: true, type: 'text' });
            msgs.push(pretty + ' column add ho gaya');
          }
          break;
        }
        case 'remove-column': {
          var targetCol = findColumn(op.column || op.label);
          if (!targetCol || targetCol.key === 'name') {
            msgs.push('Item column nahi hata sakte');
          } else {
            targetCol.visible = false;
            msgs.push(targetCol.label + ' column hata diya');
          }
          break;
        }
        case 'rename-column': {
          var rc = findColumn(op.column);
          if (rc && op.label) { rc.label = op.label; msgs.push('Column naam ' + op.label + ' kar diya'); }
          break;
        }
        case 'header-color':
          state.sheetFormat.headerBg = op.color || '#0ea5e9';
          msgs.push('Header color ' + (op.label || op.color || 'update') + ' kar diya');
          break;
        case 'header-bold':
          state.sheetFormat.headerBold = op.value !== false;
          msgs.push(state.sheetFormat.headerBold ? 'Header bold kar diya' : 'Header bold hata diya');
          break;
        case 'row-style': {
          var rIdx = Math.max(1, parseInt(op.row, 10) || 1);
          state.sheetFormat.rowStyles[rIdx] = { bg: op.color || '#fef08a', bold: op.bold !== false };
          msgs.push('Row ' + rIdx + ' highlight kar di');
          break;
        }
        case 'row-clear': {
          var cIdx = Math.max(1, parseInt(op.row, 10) || 1);
          delete state.sheetFormat.rowStyles[cIdx];
          msgs.push('Row ' + cIdx + ' ka style hata diya');
          break;
        }
        case 'striped':
          state.sheetFormat.striped = op.value !== false;
          msgs.push(state.sheetFormat.striped ? 'Zebra rows on' : 'Zebra rows off');
          break;
        case 'grid':
          state.sheetFormat.gridLines = op.value !== false;
          msgs.push(state.sheetFormat.gridLines ? 'Grid lines on' : 'Grid lines hata di');
          break;
        case 'rename-sheet':
          if (op.label || op.text) {
            state.sheetFormat.sheetTitle = String(op.label || op.text).trim();
            msgs.push('Sheet naam ' + state.sheetFormat.sheetTitle + ' rakh diya');
          }
          break;
        case 'set-cell': {
          var rowI = (parseInt(op.row, 10) || 1) - 1;
          var line = state.lines[rowI];
          if (line && op.key) {
            var k = String(op.key);
            if (k === 'qty' && !isNaN(parseFloat(op.text))) line.qty = parseFloat(op.text);
            else if (k === 'rate' && !isNaN(parseFloat(op.text))) line.ratePaise = Math.round(parseFloat(op.text) * 100);
            else {
              if (!line.extra) line.extra = {};
              line.extra[k] = op.text != null ? String(op.text) : '';
            }
            msgs.push('Cell update ho gaya');
          }
          break;
        }
        case 'remove-row': {
          var rmI = (parseInt(op.row, 10) || 1) - 1;
          if (state.lines[rmI]) {
            var rm = state.lines.splice(rmI, 1)[0];
            msgs.push(rm.name + ' row hata di');
          }
          break;
        }
        case 'export-xlsx':
          downloadSheetXlsx();
          msgs.push('Excel download shuru kiya');
          break;
        case 'sync-sheets':
          syncGoogleSheets();
          return;
        case 'send-slack':
          sendSlackSummary();
          return;
      }
    });
    saveSheetFormat();
    renderBill();
    if (msgs.length) say(msgs.join('. ') + '.');
  }

  function addLine(item, qty, unit, ratePaise) {
    var existing = null;
    for (var i = 0; i < state.lines.length; i++) {
      if (state.lines[i].itemId === item.id && state.lines[i].ratePaise === ratePaise) { existing = state.lines[i]; break; }
    }
    if (existing) { existing.qty = Math.round((existing.qty + qty) * 100) / 100; existing._flash = true; return existing; }
    var line = { itemId: item.id, name: item.name, qty: qty, unit: unit || item.unit, ratePaise: ratePaise, gstPct: item.gst_pct || 0, _flash: true };
    state.lines.push(line);
    return line;
  }

  // ---------- Ambiguity ----------
  function plausibleAmbiguous(candidates) {
    if (!candidates || candidates.length < 2) return [];
    var topScore = candidates[0].score;
    return candidates.filter(function (c) {
      return c.score >= 0.55 && (topScore - c.score) <= 0.15;
    }).slice(0, 3);
  }

  function startAmbiguity(segment, candidates) {
    var plausible = plausibleAmbiguous(candidates);
    var shown = plausible.length >= 2 ? plausible : candidates.slice(0, 2);
    state.pendingAmbiguity = { segment: segment, candidates: shown };
    var names = shown.slice(0, 2).map(function (c) { return c.item.name; }).join(' ya ');
    say(names + '? Ek ya do boliye.');
    renderBill();
  }
  function resolveAmbiguity(idx) {
    var pa = state.pendingAmbiguity;
    if (!pa) return;
    var chosen = pa.candidates[idx];
    state.pendingAmbiguity = null;
    if (!chosen) { state.pendingSegments = []; say('Samajh nahi aaya.'); renderBill(); return; }
    finishAdd(pa.segment, chosen.item);
    if (!state.pendingConfirm && state.pendingSegments.length) {
      processPendingSegments();
    }
  }
  function resolveAmbiguityByWord(word) {
    var pa = state.pendingAmbiguity;
    if (!pa) return false;
    var q = M.normalizeText(word);
    for (var i = 0; i < pa.candidates.length; i++) {
      if (M.normalizeText(pa.candidates[i].item.name).indexOf(q) !== -1 ||
          (pa.candidates[i].item.aliases || []).some(function (a) { return M.normalizeText(a).indexOf(q) !== -1; })) {
        resolveAmbiguity(i);
        return true;
      }
    }
    return false;
  }

  // ---------- Safety-guarded add ----------
  function finishAdd(segment, item) {
    var rate = segment.ratePaise != null ? segment.ratePaise : item.rate_paise;
    // Safety guard: qty > 100 or spoken rate < 50% of default needs "haan".
    if (segment.qty > 100 || (segment.ratePaise != null && segment.ratePaise < item.rate_paise / 2)) {
      var what = segment.qty > 100 ? segment.qty + ' ' + (segment.unit || item.unit) + '?' : 'Rate ' + B.formatPaise(rate) + '?';
      state.pendingConfirm = { kind: 'add', line: { item: item, qty: segment.qty, unit: segment.unit, ratePaise: rate }, segment: segment };
      say(what + ' Pakka? Haan boliye.');
      renderBill();
      return;
    }
    var line = addLine(item, segment.qty, segment.unit, rate);
    state.failCount = 0;
    var t = totals();
    say(item.name + ', ' + segment.qty + ' ' + line.unit + ', ' + B.formatPaise(B.lineAmount(line)) + '. Total ' + B.formatPaise(t.totalPaise) + '.');
    renderBill();
  }

  function tryAddSegment(segment, quietOnMiss) {
    var candidates = M.matchProduct(segment.productText, state.catalogue);
    var plausible = plausibleAmbiguous(candidates);
    if (M.isAmbiguous(candidates) && plausible.length >= 2) {
      startAmbiguity(segment, plausible);
      return true;
    }
    if (!candidates.length || candidates[0].score < 0.65) {
      if (!quietOnMiss) {
        say(segment.productText + ' nahi mila. Type kar dijiye.');
        state.failCount++;
      }
      return false;
    }
    finishAdd(segment, candidates[0].item);
    return true;
  }

  function findItemById(id) {
    for (var i = 0; i < state.catalogue.length; i++) {
      if (state.catalogue[i].id === id) return state.catalogue[i];
    }
    return null;
  }

  function applyRohanAction(res) {
    if (!res || !res.action) return false;
    switch (res.action) {
      case 'add': {
        var added = 0;
        (res.items || []).forEach(function (it) {
          var item = findItemById(it.itemId);
          if (!item) return;
          finishAdd({ qty: it.qty || 1, unit: it.unit || item.unit, ratePaise: it.ratePaise }, item);
          added++;
        });
        return added > 0;
      }
      case 'remove-last':
        if (!state.lines.length) { say('Bill khaali hai.'); return true; }
        say(state.lines.pop().name + ' hata diya.');
        renderBill(); return true;
      case 'remove-item': {
        for (var i = state.lines.length - 1; i >= 0; i--) {
          if (state.lines[i].itemId === res.itemId) {
            say(state.lines.splice(i, 1)[0].name + ' hata diya.');
            renderBill(); return true;
          }
        }
        say('Woh item bill mein nahi hai.');
        return true;
      }
      case 'set-item-qty': {
        for (var j = 0; j < state.lines.length; j++) {
          if (state.lines[j].itemId === res.itemId) {
            state.lines[j].qty = res.qty;
            say(state.lines[j].name + ' ' + res.qty + ' kar diya.');
            renderBill(); return true;
          }
        }
        say('Woh item bill mein nahi hai.');
        return true;
      }
      case 'set-rate': {
        for (var k = 0; k < state.lines.length; k++) {
          if (state.lines[k].itemId === res.itemId) {
            state.lines[k].ratePaise = res.ratePaise;
            say(state.lines[k].name + ' ka rate ' + B.formatPaise(res.ratePaise) + ' kar diya.');
            renderBill(); return true;
          }
        }
        say('Woh item bill mein nahi hai.');
        return true;
      }
      case 'price-query': {
        var item = findItemById(res.itemId);
        if (!item) return false;
        say(item.name + ' ' + B.formatPaise(item.rate_paise) + ' ka hai.');
        return true;
      }
      case 'settle': settleBill(); return true;
      case 'payment': payBill(res.method); return true;
      case 'cancel-all':
        if (!state.lines.length) { say('Bill pehle se khaali hai.'); return true; }
        state.pendingConfirm = { kind: 'cancel-all' };
        say('Sab cancel kar doon? Pakka? Haan boliye.');
        return true;
      case 'sheet-format':
        applySheetOps(res.ops);
        return true;
      case 'reply':
        if (res.message) { say(res.message); return true; }
        return false;
      default:
        return false;
    }
  }

  function askRohan(text, onMiss) {
    if (!state.rohanEnabled) { if (onMiss) onMiss(); return; }
    $('reply').textContent = 'Rohan soch raha hai…';
    fetch('/api/rohan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, lines: state.lines, sheetState: state.sheetFormat }),
    })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
      .then(function (res) {
        if (res.ok && res.data && res.data.ok && applyRohanAction(res.data.result)) {
          state.failCount = 0;
          return;
        }
        if (onMiss) onMiss();
      })
      .catch(function () { if (onMiss) onMiss(); });
  }

  function processPendingSegments(rawText, confidence, quietOnMiss) {
    var ok = false;
    while (state.pendingSegments.length) {
      var seg = state.pendingSegments.shift();
      if (rawText != null) {
        var cand = M.matchProduct(seg.productText, state.catalogue);
        var hasMatch = cand.length && cand[0].score >= 0.65;
        var gate = P.noiseGate(rawText, confidence, hasMatch || P.hasSignal(rawText));
        if (gate.drop) {
          if (!quietOnMiss) {
            state.failCount++;
            flashNotice('Shor tha, ignore kiya', true);
          }
          continue;
        }
      }
      if (tryAddSegment(seg, quietOnMiss)) ok = true;
      if (state.pendingAmbiguity || state.pendingConfirm) return ok;
    }
    return ok;
  }

  function setInterim(t) {
    var val = String(t || '').trim();
    if ($('interim')) $('interim').textContent = val;
    if ($('interim-wrap')) $('interim-wrap').classList.toggle('hidden', !val);
  }

  // ---------- Main dispatcher: every voice/text input lands here ----------
  function handleUtterance(text, confidence) {
    if (!text || !String(text).trim()) return;
    text = String(text).trim();
    $('last-heard').textContent = text;
    setInterim('');

    var intent = P.parseUtterance(text);

    // Pending ambiguity: choices, cancel words, or cancel-all are accepted here.
    if (state.pendingAmbiguity) {
      if (intent.type === 'choice') { resolveAmbiguity(intent.choice - 1); return; }
      if (intent.type === 'choice-word') {
        if (resolveAmbiguityByWord(intent.productText)) return;
        say('Woh option nahi hai. Ek, do ya teen boliye.');
        return;
      }
      if (intent.type === 'confirm-no' || /\b(cancel|chhodo|chhod do|rehne do|hato|mat jodo)\b/i.test(text)) {
        state.pendingAmbiguity = null;
        state.pendingSegments = [];
        say('Theek hai, chhod diya.');
        renderBill();
        return;
      }
      if (intent.type === 'cancel-all') { state.pendingAmbiguity = null; state.pendingSegments = []; state.pendingConfirm = { kind: 'cancel-all' }; say('Sab cancel kar doon? Pakka? Haan boliye.'); renderBill(); return; }
      say('Pehle ek, do ya teen boliye — ya cancel boliye.');
      return;
    }

    // Pending confirmation (safety guard / cancel-all).
    if (state.pendingConfirm) {
      if (intent.type === 'confirm-yes') {
        var pc = state.pendingConfirm;
        state.pendingConfirm = null;
        if (pc.kind === 'cancel-all') { state.lines = []; state.pendingSegments = []; say('Bill saaf kar diya.'); renderBill(); return; }
        if (pc.kind === 'add') {
          var line = addLine(pc.line.item, pc.line.qty, pc.line.unit, pc.line.ratePaise);
          say(pc.line.item.name + ' jod diya. Total ' + B.formatPaise(totals().totalPaise) + '.');
          renderBill();
          if (state.pendingSegments.length) processPendingSegments();
          return;
        }
      }
      if (intent.type === 'confirm-no') {
        var wasAdd = state.pendingConfirm.kind === 'add';
        state.pendingConfirm = null;
        say('Theek hai, nahi joda.');
        renderBill();
        if (wasAdd && state.pendingSegments.length) processPendingSegments();
        return;
      }
      say('Haan ya nahi boliye.');
      return;
    }

    switch (intent.type) {
      case 'empty': return;
      case 'settle': settleBill(); return;
      case 'payment': payBill(intent.method); return;
      case 'cancel-all':
        if (!state.lines.length) { say('Bill pehle se khaali hai.'); return; }
        state.pendingSegments = [];
        state.pendingConfirm = { kind: 'cancel-all' };
        say('Sab cancel kar doon? Pakka? Haan boliye.');
        return;
      case 'confirm-yes': say('Kis cheez ke liye haan?'); return;
      case 'confirm-no': say('Theek hai.'); return;
      case 'remove-last':
        if (!state.lines.length) { say('Bill khaali hai, kuch hataane ko nahi.'); return; }
        var removed = state.lines.pop();
        say(removed.name + ' hata diya.');
        renderBill(); return;
      case 'remove-item': {
        var cands = M.matchProduct(intent.productText, state.catalogue);
        var idx = -1;
        for (var i = state.lines.length - 1; i >= 0; i--) {
          if (cands.length && state.lines[i].itemId === cands[0].item.id) { idx = i; break; }
          if (M.normalizeText(state.lines[i].name).indexOf(M.normalizeText(intent.productText)) !== -1) { idx = i; break; }
        }
        if (idx < 0) { say(intent.productText + ' bill mein nahi hai.'); return; }
        var r = state.lines.splice(idx, 1)[0];
        say(r.name + ' hata diya.');
        renderBill(); return;
      }
      case 'set-last-qty':
        if (!state.lines.length) { say('Bill khaali hai.'); return; }
        state.lines[state.lines.length - 1].qty = intent.qty;
        say('Quantity ' + intent.qty + ' kar di. Total ' + B.formatPaise(totals().totalPaise) + '.');
        renderBill(); return;
      case 'set-item-qty': {
        var c2 = M.matchProduct(intent.productText, state.catalogue);
        var found = null;
        for (var j = 0; j < state.lines.length; j++) {
          if (c2.length && state.lines[j].itemId === c2[0].item.id) { found = state.lines[j]; break; }
        }
        if (!found) { say(intent.productText + ' bill mein nahi hai.'); return; }
        found.qty = intent.qty;
        say(found.name + ' ' + intent.qty + ' kar diya.');
        renderBill(); return;
      }
      case 'set-rate': {
        if (!state.lines.length) { say('Bill khaali hai.'); return; }
        var target = null;
        if (intent.productText) {
          var c3 = M.matchProduct(intent.productText, state.catalogue);
          for (var k = 0; k < state.lines.length; k++) {
            if (c3.length && state.lines[k].itemId === c3[0].item.id) { target = state.lines[k]; break; }
            if (M.normalizeText(state.lines[k].name).indexOf(M.normalizeText(intent.productText)) !== -1) { target = state.lines[k]; break; }
          }
          if (!target) { say(intent.productText + ' bill mein nahi hai.'); return; }
        } else {
          target = state.lines[state.lines.length - 1];
        }
        target.ratePaise = intent.ratePaise;
        say(target.name + ' ka rate ' + B.formatPaise(intent.ratePaise) + ' kar diya.');
        renderBill(); return;
      }
      case 'price-query': {
        var c4 = M.matchProduct(intent.productText, state.catalogue);
        if (!c4.length || c4[0].score < 0.65) { say(intent.productText + ' nahi mila.'); return; }
        var it = c4[0].item;
        say(it.name + ' ' + B.formatPaise(it.rate_paise) + ' ka hai.');
        return;
      }
      case 'sheet-format':
        applySheetOps(intent);
        return;
      case 'choice':
      case 'choice-word':
        say('Abhi koi sawaal nahi hai.');
        return;
      case 'unknown': {
        if (state.rohanEnabled && text.split(/\s+/).length >= 2) {
          askRohan(text, function () { say('Samajh nahi aaya. Dobara boliye.'); });
          return;
        }
        // Noise gate: drop junk, count failures.
        var gate = P.noiseGate(text, confidence, P.hasSignal(text));
        if (gate.drop) {
          state.failCount++;
          flashNotice('Shor tha, ignore kiya', true);
          if (state.failCount >= 2) {
            say('Samajh nahi aaya, type kar dijiye.');
            var sb = $('search');
            if (sb) sb.focus();
            state.failCount = 0;
          }
          return;
        }
        say('Samajh nahi aaya. Dobara boliye.');
        return;
      }
      case 'add': {
        state.pendingSegments = intent.segments.slice();
        var ok = processPendingSegments(text, confidence, state.rohanEnabled);
        if (!ok && !state.pendingAmbiguity && !state.pendingConfirm) {
          if (state.rohanEnabled) {
            askRohan(text, function () {
              say('Nahi mila. Type kar dijiye.');
            });
            return;
          }
          if (state.failCount >= 2) {
            say('Samajh nahi aaya, type kar dijiye.');
            var sb2 = $('search');
            if (sb2) sb2.focus();
            state.failCount = 0;
          }
        }
        return;
      }
      default:
        say('Samajh nahi aaya. Dobara boliye.');
    }
  }

  // ---------- Settle / pay / receipt ----------
  function settleBill() {
    if (!state.lines.length) { say('Bill khaali hai. Pehle item boliye.'); return; }
    var t = totals();
    var upiString = UPI.buildUpiString({ vpa: state.upiId, shopName: state.shopName, amountPaise: t.totalPaise, note: 'Bolo Bill' });
    state.settled = { totalPaise: t.totalPaise, upiString: upiString, lines: state.lines.slice() };
    $('settle-total').textContent = B.formatPaise(t.totalPaise);
    $('settle-upi').textContent = upiString;
    $('qr-img').src = '';
    $('qr-img').alt = 'UPI QR code loading…';
    fetch('/api/qr?text=' + encodeURIComponent(upiString))
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.dataUrl) { $('qr-img').src = j.dataUrl; $('qr-img').alt = 'UPI QR code for ' + B.formatPaise(t.totalPaise); } })
      .catch(function () { $('qr-img').alt = 'QR nahi bana. UPI string upar hai.'; });
    $('settle-modal').classList.remove('hidden');
    say(B.speakTotal(t.totalPaise) + ' QR dikha raha hoon.');
  }

  function payBill(method) {
    if (!state.lines.length && !state.settled) { say('Bill khaali hai.'); return; }
    if (!state.settled) settleBill();
    var lines = state.lines.map(function (l) {
      return { itemId: l.itemId, name: l.name, qty: l.qty, unit: l.unit, ratePaise: l.ratePaise, gstPct: l.gstPct };
    });
    var t = totals();
    fetch('/api/bills', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: lines, totalPaise: t.totalPaise, method: method || 'cash' }),
    })
      .then(function (r) { if (!r.ok) throw new Error('save failed'); return r.json(); })
      .then(function (bill) {
        $('settle-modal').classList.add('hidden');
        showReceipt(bill, method || 'cash');
        state.lines = [];
        state.settled = null;
        renderBill();
        loadCatalogue();
        loadSales();
        say('Bill ho gaya. Agla customer.');
      })
      .catch(function () {
        // Still show the receipt even if the save failed (offline-safe demo).
        flashNotice('Bill save nahi hua — receipt dikha raha hoon.');
        var bill = { id: 'LOCAL', createdAt: new Date().toISOString(), lines: lines, subtotalPaise: t.subtotalPaise, gstPaise: t.gstPaise, totalPaise: t.totalPaise, method: method || 'cash' };
        $('settle-modal').classList.add('hidden');
        showReceipt(bill, method || 'cash');
        state.lines = [];
        state.settled = null;
        renderBill();
      });
  }

  function showReceipt(bill, method) {
    $('rcpt-shop').textContent = state.shopName;
    $('rcpt-id').textContent = 'Bill: ' + bill.id;
    $('rcpt-date').textContent = new Date(bill.createdAt).toLocaleString('en-IN');
    $('rcpt-method').textContent = 'Payment: ' + (method || bill.method || 'cash').toUpperCase();
    var body = $('rcpt-body');
    body.innerHTML = '';
    (bill.lines || []).forEach(function (l) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', '', l.name + ' x ' + l.qty + ' ' + l.unit));
      tr.appendChild(el('td', 'num', B.formatPaise(B.lineAmount(l))));
      body.appendChild(tr);
    });
    var t = B.totals(bill.lines || []);
    if ($('rcpt-subtotal')) $('rcpt-subtotal').textContent = B.formatPaise(bill.subtotalPaise != null ? bill.subtotalPaise : t.subtotalPaise);
    if ($('rcpt-gst')) $('rcpt-gst').textContent = B.formatPaise(bill.gstPaise != null ? bill.gstPaise : t.gstPaise);
    $('rcpt-total').textContent = B.formatPaise(bill.totalPaise);
    $('receipt-modal').classList.remove('hidden');
  }

  // ---------- Sales log ----------
  function loadSales() {
    fetch('/api/bills').then(function (r) { return r.json(); }).then(function (bills) {
      state.bills = bills;
      var total = 0, counts = {};
      bills.forEach(function (b) {
        total += b.totalPaise;
        (b.lines || []).forEach(function (l) { counts[l.name] = (counts[l.name] || 0) + l.qty; });
      });
      $('sales-count').textContent = bills.length + (bills.length === 1 ? ' bill' : ' bills');
      $('sales-total').textContent = B.formatPaise(total);
      if ($('dash-today-sales')) {
        $('dash-today-sales').textContent = bills.length + (bills.length === 1 ? ' bill • ' : ' bills • ') + B.formatPaise(total);
      }
      var top = Object.keys(counts).sort(function (a, b2) { return counts[b2] - counts[a]; }).slice(0, 3);
      $('sales-top').textContent = top.length ? top.map(function (n) { return n + ' (' + counts[n] + ')'; }).join(', ') : '—';
      var list = $('sales-list');
      list.innerHTML = '';
      if (!bills.length) list.appendChild(el('li', '', 'Aaj abhi tak koi bill nahi.'));
      bills.slice().reverse().forEach(function (b) {
        var li = el('li');
        li.appendChild(el('span', '', new Date(b.createdAt).toLocaleTimeString('en-IN') + ' • ' + b.id + ' (' + (b.method || '').toUpperCase() + ')'));
        li.appendChild(el('strong', 'mono-num', B.formatPaise(b.totalPaise)));
        list.appendChild(li);
      });
    }).catch(function () { /* sales log is best-effort */ });
  }

  // ---------- Catalogue / quick items / import ----------
  function renderQuickItems() {
    var box = $('quick-items');
    if (!box) return;
    box.innerHTML = '';
    var preferredIds = ['MSEAL', 'FEVIKWIK', 'TAPE', 'CHAWAL', 'WIRE', 'SWITCH'];
    var picked = [];
    preferredIds.forEach(function (id) {
      var found = findItemById(id);
      if (found) picked.push(found);
    });
    if (picked.length < 6) {
      state.catalogue.forEach(function (it) {
        if (picked.length < 6 && picked.indexOf(it) === -1) picked.push(it);
      });
    }
    picked.forEach(function (item) {
      var shortName = item.name.split('(')[0].trim();
      var chip = el('button', 'quick-chip', '+ ' + shortName + ' (' + B.formatPaise(item.rate_paise) + ')');
      chip.type = 'button';
      chip.addEventListener('click', function () {
        addLine(item, 1, null, item.rate_paise);
        renderBill();
        say(item.name + ' jod diya. Total ' + B.formatPaise(totals().totalPaise) + '.');
      });
      box.appendChild(chip);
    });
  }

  function renderCatalogueModal(query) {
    var tbody = $('cat-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    var q = M.normalizeText(query || '');
    var items = state.catalogue.filter(function (it) {
      if (!q) return true;
      if (M.normalizeText(it.name).indexOf(q) !== -1) return true;
      return (it.aliases || []).some(function (a) { return M.normalizeText(a).indexOf(q) !== -1; });
    });
    if ($('cat-count')) $('cat-count').textContent = state.catalogue.length;
    items.forEach(function (it) {
      var tr = el('tr');
      tr.appendChild(el('td', '', it.name));
      tr.appendChild(el('td', '', it.unit));
      tr.appendChild(el('td', 'num', B.formatPaise(it.rate_paise)));
      tr.appendChild(el('td', 'num', (it.gst_pct || 0) + '%'));
      var stTd = el('td', typeof it.stock === 'number' && it.stock <= 5 ? 'num stock-low' : 'num', String(it.stock != null ? it.stock : '—'));
      tr.appendChild(stTd);
      var actTd = el('td', 'num');
      var addBtn = el('button', 'btn small', '+ Add');
      addBtn.addEventListener('click', function () {
        addLine(it, 1, null, it.rate_paise);
        renderBill();
        flashNotice(it.name + ' bill mein joda.');
      });
      actTd.appendChild(addBtn); tr.appendChild(actTd);
      tbody.appendChild(tr);
    });
  }

  function loadCatalogue() {
    return fetch('/api/catalogue').then(function (r) { return r.json(); }).then(function (items) {
      state.catalogue = items;
      renderQuickItems();
      renderBill();
    });
  }

  function importFile(file) {
    if (!file) return;
    var name = file.name.toLowerCase();
    if (name.endsWith('.csv')) {
      var reader = new FileReader();
      reader.onload = function () { uploadItems(parseCsv(String(reader.result))); };
      reader.readAsText(file);
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      var r2 = new FileReader();
      r2.onload = function () {
        try {
          var wb = XLSX.read(r2.result, { type: 'array' });
          var rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
          uploadItems(rows.map(rowToItem).filter(Boolean));
        } catch (e) { flashNotice('Excel file padh nahi paya.'); }
      };
      r2.readAsArrayBuffer(file);
    } else {
      flashNotice('Sirf .csv ya .xlsx file chahiye.');
    }
  }

  function rowToItem(row) {
    var get = function () {
      for (var i = 0; i < arguments.length; i++) {
        var k = arguments[i];
        if (row[k] != null && row[k] !== '') return row[k];
      }
      return null;
    };
    var name = get('Name', 'Item', 'name', 'item');
    var rate = parseFloat(get('Rate', 'Rate_Rs', 'rate', 'Price', 'price'));
    if (!name || isNaN(rate)) return null;
    var rawGst = get('GST', 'GST_pct', 'gst');
    var parsedGst = rawGst != null ? parseFloat(rawGst) : 0;
    var rawStock = get('Stock', 'stock');
    var parsedStock = rawStock != null ? parseInt(rawStock, 10) : 50;
    return {
      id: String(get('ID', 'id') || ('IMP' + Math.random().toString(36).slice(2, 7).toUpperCase())),
      name: String(name),
      aliases: String(get('Aliases', 'aliases') || name).split(/[;|]/).map(function (s) { return s.trim(); }).filter(Boolean),
      unit: String(get('Unit', 'unit') || 'nag'),
      rate_paise: Math.round(rate * 100),
      gst_pct: !isNaN(parsedGst) ? parsedGst : 0,
      stock: !isNaN(parsedStock) ? parsedStock : 50,
    };
  }

  function parseCsvLine(line) {
    var vals = [], cur = '', inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; }
          else inQuotes = false;
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { vals.push(cur.trim()); cur = ''; }
        else cur += ch;
      }
    }
    vals.push(cur.trim());
    return vals;
  }

  function parseCsv(text) {
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (lines.length < 2) return [];
    var headers = parseCsvLine(lines[0]);
    return lines.slice(1).map(function (line) {
      var vals = parseCsvLine(line);
      var row = {};
      headers.forEach(function (h, i) { row[h] = vals[i]; });
      return rowToItem(row);
    }).filter(Boolean);
  }

  function uploadItems(items) {
    if (!items.length) { flashNotice('File mein koi valid item nahi mila.'); return; }
    fetch('/api/catalogue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: items }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.error) { flashNotice(j.error); return; }
        state.catalogue = items;
        renderQuickItems();
        renderCatalogueModal($('cat-filter') ? $('cat-filter').value : '');
        renderBill();
        flashNotice(items.length + ' items import ho gaye.');
        say(items.length + ' items import ho gaye.');
      })
      .catch(function () { flashNotice('Import save nahi hua.'); });
  }

  // ---------- Mic ----------
  var engine = null;
  var serverEngine = null;
  function activeEngine() {
    return (state.useServerStt && serverEngine) ? serverEngine : engine;
  }
  function anyModalOpen() {
    return !($('settle-modal').classList.contains('hidden') &&
      $('receipt-modal').classList.contains('hidden') &&
      $('sales-view').classList.contains('hidden') &&
      $('catalogue-modal').classList.contains('hidden') &&
      $('gsheet-modal').classList.contains('hidden') &&
      $('slack-modal').classList.contains('hidden') &&
      $('settings-modal').classList.contains('hidden'));
  }
  function closeAllModals() {
    ['settle-modal', 'receipt-modal', 'sales-view', 'catalogue-modal', 'gsheet-modal', 'slack-modal', 'settings-modal'].forEach(function (id) {
      if ($(id)) $(id).classList.add('hidden');
    });
  }
  function updateGoogleSheetUi() {
    var gs = state.googleSheets || {};
    var dot = $('gsheet-dot');
    var txt = $('gsheet-status-text');
    var authBtn = $('gsheet-auth-btn');
    var syncBtn = $('gsheet-sync-btn');
    var setupBtn = $('gsheet-setup-btn');
    var openLink = $('gsheet-open-link');
    var modalStatus = $('gsheet-modal-status');
    var discBtn = $('gsheet-disconnect-btn');
    var redir = $('gsheet-redirect-uri');
    if (redir && gs.redirectUri) redir.textContent = gs.redirectUri;
    if (dot) dot.classList.toggle('connected', !!gs.connected);
    if (gs.connected) {
      if (txt) txt.textContent = 'Connected' + (gs.email ? ' (' + gs.email + ')' : '');
      if (authBtn) authBtn.classList.add('hidden');
      if (syncBtn) syncBtn.classList.remove('hidden');
      if (setupBtn) setupBtn.classList.remove('hidden');
      if (openLink) {
        if (gs.spreadsheetUrl) { openLink.href = gs.spreadsheetUrl; openLink.classList.remove('hidden'); }
        else openLink.classList.add('hidden');
      }
      if (modalStatus) modalStatus.textContent = 'Connected' + (gs.email ? ' as ' + gs.email : '') + (gs.spreadsheetId ? ' • Linked Sheet ready' : ' • New sheet will be created on first sync');
      if (discBtn) discBtn.classList.remove('hidden');
    } else {
      if (txt) txt.textContent = gs.configured ? 'Ready to connect' : 'Not connected';
      if (authBtn) {
        authBtn.classList.remove('hidden');
        authBtn.textContent = 'Connect';
      }
      if (setupBtn) setupBtn.classList.toggle('hidden', !gs.configured);
      if (syncBtn) syncBtn.classList.add('hidden');
      if (openLink) openLink.classList.add('hidden');
      if (modalStatus) modalStatus.textContent = gs.configured
        ? 'OAuth credentials saved — click Authorize to sign in.'
        : 'Enter Google Cloud OAuth Client ID & Secret below.';
      if (discBtn) discBtn.classList.add('hidden');
    }
  }
  function updateSlackUi() {
    var sl = state.slack || {};
    var dot = $('slack-dot');
    var txt = $('slack-status-text');
    var authBtn = $('slack-auth-btn');
    var sendBtn = $('slack-send-btn');
    var setupBtn = $('slack-setup-btn');
    var modalStatus = $('slack-modal-status');
    var discBtn = $('slack-disconnect-btn');
    var redir = $('slack-redirect-uri');
    if (redir && sl.redirectUri) redir.textContent = sl.redirectUri;
    if (dot) dot.classList.toggle('connected', !!sl.connected);
    if (sl.connected) {
      if (txt) txt.textContent = 'Connected' + (sl.teamName ? ' (' + sl.teamName + ')' : '') + (sl.channel ? ' • ' + sl.channel : '');
      if (authBtn) authBtn.classList.add('hidden');
      if (sendBtn) sendBtn.classList.remove('hidden');
      if (setupBtn) setupBtn.classList.remove('hidden');
      if (modalStatus) modalStatus.textContent = 'Connected' + (sl.teamName ? ' to ' + sl.teamName : '') + (sl.channel ? ' (' + sl.channel + ')' : '');
      if (discBtn) discBtn.classList.remove('hidden');
    } else {
      if (txt) txt.textContent = sl.configured ? 'Ready to connect' : 'Not connected';
      if (authBtn) {
        authBtn.classList.remove('hidden');
        authBtn.textContent = 'Connect';
      }
      if (setupBtn) setupBtn.classList.toggle('hidden', !sl.configured);
      if (sendBtn) sendBtn.classList.add('hidden');
      if (modalStatus) modalStatus.textContent = sl.configured
        ? 'Slack OAuth saved — click Authorize or add a Webhook URL.'
        : 'Enter Slack Client ID & Secret or paste an Incoming Webhook URL.';
      if (discBtn) discBtn.classList.add('hidden');
    }
  }
  function loadIntegrationsStatus() {
    fetch('/api/integrations/status').then(function (r) { return r.json(); }).then(function (st) {
      if (st.googleSheets) state.googleSheets = st.googleSheets;
      if (st.slack) state.slack = st.slack;
      updateGoogleSheetUi();
      updateSlackUi();
    }).catch(function () {});
  }
  function loadSheetStatus() { loadIntegrationsStatus(); }
  function startGoogleOAuthPopup() {
    window.open('/api/auth/google', 'quala-google-oauth', 'width=520,height=640');
  }
  function startSlackOAuthPopup() {
    window.open('/api/auth/slack', 'quala-slack-oauth', 'width=520,height=640');
  }
  function sendSlackSummary() {
    if (!state.slack || !state.slack.connected) {
      say('Pehle Slack OAuth ya Webhook connect kijiye.');
      if ($('slack-modal')) $('slack-modal').classList.remove('hidden');
      return;
    }
    var t = totals();
    var linesText = state.lines.length
      ? state.lines.map(function (l, i) { return (i + 1) + '. ' + l.name + ' x ' + l.qty + ' ' + l.unit + ' = ' + B.formatPaise(B.lineAmount(l)); }).join('\n')
      : 'No active bill rows.';
    var msg = '*' + state.shopName + ' — ' + (state.sheetFormat.sheetTitle || 'Bill Sheet') + '*\n' +
      linesText + '\n*Subtotal:* ' + B.formatPaise(t.subtotalPaise) + ' | *GST:* ' + B.formatPaise(t.gstPaise) + ' | *Total:* ' + B.formatPaise(t.totalPaise);
    fetch('/api/slack/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: msg }),
    })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, data: j }; }); })
      .then(function (res) {
        if (!res.ok || res.data.error) { say((res.data && res.data.error) || 'Slack send fail ho gaya.'); return; }
        flashNotice('Slack par summary bhej di.');
        say('Slack par bhej diya.');
      })
      .catch(function () { say('Slack send fail ho gaya.'); });
  }
  function micError(code) {
    if (code === 'no-speech') {
      flashNotice('Awaaz nahi aayi — phir se boliye.', true);
      state.listening = false;
      updateMicBtn();
      return;
    }
    var msg = {
      'unsupported': 'Is browser mein voice nahi chalti. Chrome use kijiye.',
      'mic-denied': 'Mic ki permission nahi mili. Browser ke address bar se mic allow kijiye.',
      'no-mic': 'Mic nahi mila. Mic jodkar dobara try kijiye.',
      'offline': 'Internet nahi hai — browser voice ke liye internet chahiye. Demo phrases kaam karenge.',
      'start-failed': 'Mic start nahi hua. Dobara try kijiye.',
      'stt-failed': 'Server STT fail ho gaya — browser voice ya demo phrases try kijiye.',
    }[code] || ('Voice error: ' + code);
    $('banner').textContent = msg;
    $('banner').classList.remove('hidden');
    state.listening = false;
    updateMicBtn();
  }

  var recTimerId = 0;
  var recStartedAt = 0;
  function updateMicBtn() {
    var btn = $('mic-btn');
    var labelEl = btn.querySelector('.mic-label');
    var iconEl = btn.querySelector('.mic-icon');
    btn.classList.toggle('listening', state.listening);
    if (labelEl) labelEl.textContent = state.listening ? 'Stop' : 'Record';
    else btn.textContent = state.listening ? 'Stop' : 'Record';
    if (iconEl) {
      iconEl.innerHTML = state.listening
        ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="4" y="4" width="16" height="16"/></svg>'
        : '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
    }
    $('mic-state').textContent = state.listening ? 'Recording… tap Stop when done' : 'Ready — tap Record or hold Space';
    var timerEl = $('rec-timer');
    if (state.listening) {
      if (!recTimerId) {
        recStartedAt = Date.now();
        if (timerEl) { timerEl.textContent = '00:00.0'; timerEl.classList.add('active'); }
        recTimerId = setInterval(function () {
          if (!timerEl) return;
          var sec = (Date.now() - recStartedAt) / 1000;
          var m = Math.floor(sec / 60), s = Math.floor(sec % 60), d = Math.floor((sec % 1) * 10);
          timerEl.textContent = (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s + '.' + d;
        }, 100);
      }
    } else {
      if (recTimerId) { clearInterval(recTimerId); recTimerId = 0; }
      if (timerEl) { timerEl.textContent = '00:00.0'; timerEl.classList.remove('active'); }
    }
  }

  var waveRaf = 0;
  function drawIdleWaveform() {
    var canvas = $('waveform');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#d4d4d8';
    var mid = canvas.height / 2;
    for (var x = 8; x < canvas.width - 8; x += 6) {
      ctx.fillRect(x, mid - 2, 3, 4);
    }
  }
  function setWaveformAnalyser(analyser) {
    if (waveRaf) { cancelAnimationFrame(waveRaf); waveRaf = 0; }
    if (!analyser) { drawIdleWaveform(); return; }
    var canvas = $('waveform');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var data = new Uint8Array(analyser.frequencyBinCount);
    function render() {
      analyser.getByteFrequencyData(data);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      var barW = 3, gap = 2;
      var count = Math.floor((canvas.width - 16) / (barW + gap));
      var step = Math.max(1, Math.floor(data.length / count));
      var mid = canvas.height / 2;
      ctx.fillStyle = '#09090b';
      for (var i = 0; i < count; i++) {
        var v = data[i * step] / 255;
        var h = Math.max(4, v * (canvas.height - 12));
        ctx.fillRect(8 + i * (barW + gap), mid - h / 2, barW, h);
      }
      waveRaf = requestAnimationFrame(render);
    }
    render();
  }

  function updateSttControls() {
    var tog = $('stt-toggle');
    var sel = $('stt-model');
    var label = state.sttProvider === 'groq-whisper'
      ? 'Groq Whisper'
      : (state.sttProvider === 'whisper' ? 'Whisper STT' : 'Server STT');
    if (state.serverStt && serverEngine) {
      tog.classList.remove('hidden');
      tog.textContent = state.useServerStt ? (label + ': On') : (label + ': Off');
      if (state.sttModels.length > 1) {
        sel.classList.remove('hidden');
        if (!sel.options.length) {
          state.sttModels.forEach(function (m) {
            var opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m === 'whisper-large-v3-turbo' ? 'Whisper Turbo' : (m === 'whisper-large-v3' ? 'Whisper v3' : m);
            sel.appendChild(opt);
          });
        }
        sel.value = state.sttModel;
        sel.disabled = !state.useServerStt;
      } else {
        sel.classList.add('hidden');
      }
      $('mic-btn').disabled = false;
      $('stt-mode').textContent = state.useServerStt
        ? (state.sttModel === 'whisper-large-v3-turbo' ? 'Whisper Turbo' : 'Whisper v3')
        : 'Browser STT';
    } else {
      tog.classList.add('hidden');
      sel.classList.add('hidden');
    }
  }

  function stopAllEngines() {
    if (engine) engine.stop();
    if (serverEngine) serverEngine.stop();
    state.listening = false;
    updateMicBtn();
  }

  function initSpeech() {
    drawIdleWaveform();
    if (window.BoloSpeech && window.BoloSpeech.ServerSpeechEngine && window.BoloSpeech.ServerSpeechEngine.isSupported()) {
      serverEngine = new window.BoloSpeech.ServerSpeechEngine({
        lang: state.lang,
        model: state.sttModel,
        onInterim: function (t) { if (state.useServerStt) setInterim(t); },
        onFinal: function (t, conf) { if (state.useServerStt) handleUtterance(t, conf); },
        onError: function (code) { if (state.useServerStt) micError(code); },
        onState: function (listening) { if (state.useServerStt) { state.listening = listening; updateMicBtn(); } },
        onAnalyser: function (a) { setWaveformAnalyser(state.useServerStt ? a : null); },
      });
    }
    if (!window.BoloSpeech || !window.BoloSpeech.SpeechEngine.isSupported()) {
      $('banner').textContent = 'Is browser mein voice nahi chalti. Chrome use kijiye.';
      $('banner').classList.remove('hidden');
      if (!state.serverStt || !serverEngine) $('mic-btn').disabled = true;
      return;
    }
    engine = new window.BoloSpeech.SpeechEngine({
      lang: state.lang,
      onInterim: function (t) { if (!state.useServerStt) setInterim(t); },
      onFinal: function (t, conf) { if (!state.useServerStt) handleUtterance(t, conf); },
      onError: function (code) { if (!state.useServerStt) micError(code); },
      onState: function (listening) { if (!state.useServerStt) { state.listening = listening; updateMicBtn(); } },
    });
    if (!window.navigator.onLine) {
      $('banner').textContent = 'Offline lag rahe hain — browser voice ko internet chahiye. Demo phrases kaam karenge.';
      $('banner').classList.remove('hidden');
    }
  }

  // ---------- Wire up ----------
  function init() {
    loadSettings();
    $('shop-name').textContent = state.shopName;
    $('shop-name-input').value = state.shopName;
    $('upi-input').value = state.upiId;
    $('mute-btn').textContent = TTS.isMuted() ? 'Muted' : 'Awaaz On';
    $('lang-toggle').textContent = state.lang;

    fetch('/api/config').then(function (r) { return r.json(); }).then(function (cfg) {
      state.serverStt = !!cfg.serverStt;
      state.sttProvider = cfg.sttProvider || null;
      state.sttModels = Array.isArray(cfg.sttModels) ? cfg.sttModels : [];
      if (cfg.defaultSttModel) state.sttModel = cfg.defaultSttModel;
      state.rohanEnabled = !!cfg.rohanEnabled;
      if (serverEngine) serverEngine.setModel(state.sttModel);
      if (!cfg.serverStt) {
        $('stt-badge').textContent = 'Offline';
        $('stt-mode').textContent = 'Browser STT';
      } else {
        if (engine) engine.stop();
        state.useServerStt = !!serverEngine;
        $('stt-badge').textContent = state.sttProvider === 'groq-whisper'
          ? 'Groq Whisper + AI'
          : (state.sttProvider === 'whisper' ? 'OpenAI Whisper' : 'Server STT');
        updateSttControls();
      }
      if (!state.shopName || state.shopName === 'Bolo Bill Store') state.shopName = cfg.shopName || state.shopName;
      if (!state.upiId || state.upiId === 'bolobill@upi') state.upiId = cfg.upiId || state.upiId;
      $('shop-name').textContent = state.shopName;
    }).catch(function () {
      $('stt-badge').textContent = 'AI key not set — using offline parser';
    });

    loadCatalogue();
    loadSales();
    initSpeech();

    $('stt-toggle').addEventListener('click', function () {
      if (!state.serverStt || !serverEngine) return;
      stopAllEngines();
      state.useServerStt = !state.useServerStt;
      updateSttControls();
    });
    $('stt-model').addEventListener('change', function () {
      state.sttModel = $('stt-model').value || 'whisper-large-v3-turbo';
      if (serverEngine) serverEngine.setModel(state.sttModel);
      updateSttControls();
    });

    // Mic button + Space push-to-talk.
    var spaceRecording = false;
    $('mic-btn').addEventListener('click', function () {
      var eng = activeEngine();
      if (!eng) return;
      spaceRecording = false;
      var isRec = state.listening || eng.listening || eng.starting || eng.wantListening;
      if (isRec) {
        stopAllEngines();
      } else {
        if (engine && eng !== engine) engine.stop();
        if (serverEngine && eng !== serverEngine) serverEngine.stop();
        $('banner').classList.add('hidden');
        eng.start();
      }
      $('mic-btn').blur();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && anyModalOpen()) { closeAllModals(); return; }
      if (anyModalOpen()) return;
      if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault();
        if (e.repeat) return;
        var eng = activeEngine();
        if (eng && !(state.listening || eng.listening || eng.starting || eng.wantListening)) {
          if (engine && eng !== engine) engine.stop();
          if (serverEngine && eng !== serverEngine) serverEngine.stop();
          spaceRecording = true;
          $('banner').classList.add('hidden');
          eng.start();
        }
      }
      if (state.pendingAmbiguity && ['1', '2', '3'].includes(e.key)) {
        resolveAmbiguity(parseInt(e.key, 10) - 1);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') settleBill();
    });
    document.addEventListener('keyup', function (e) {
      if (anyModalOpen()) return;
      if (e.code === 'Space' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault();
        if (spaceRecording) {
          spaceRecording = false;
          stopAllEngines();
        }
      }
    });
    window.addEventListener('blur', function () {
      if (spaceRecording) {
        spaceRecording = false;
        stopAllEngines();
      }
    });

    $('lang-toggle').addEventListener('click', function () {
      state.lang = state.lang === 'hi-IN' ? 'en-IN' : 'hi-IN';
      $('lang-toggle').textContent = state.lang;
      if (engine) engine.setLang(state.lang);
      if (serverEngine) serverEngine.setLang(state.lang);
    });
    $('mute-btn').addEventListener('click', function () {
      var m = TTS.setMuted(!TTS.isMuted());
      $('mute-btn').textContent = m ? 'Muted' : 'Awaaz On';
      saveSettings();
    });
    if ($('low-stock')) {
      $('low-stock').addEventListener('click', function () {
        renderCatalogueModal('');
        if ($('cat-filter')) $('cat-filter').value = '';
        $('catalogue-modal').classList.remove('hidden');
      });
    }

    // Manual entry + autocomplete.
    var search = $('search');
    search.addEventListener('input', function () {
      var q = search.value.trim();
      var box = $('suggest');
      box.innerHTML = '';
      if (q.length < 2) return;
      var cands = [];
      state.catalogue.forEach(function (item) {
        var s = M.scoreText(q, item.name);
        (item.aliases || []).forEach(function (a) { s = Math.max(s, M.scoreText(q, a)); });
        if (s >= 0.45) cands.push({ item: item, score: s });
      });
      cands.sort(function (a, b) { return b.score - a.score; }).slice(0, 6).forEach(function (c) {
        var b = el('button', 'suggest-item', c.item.name + ' — ' + B.formatPaise(c.item.rate_paise));
        b.addEventListener('click', function () {
          addLine(c.item, 1, null, c.item.rate_paise);
          renderBill();
          say(c.item.name + ' jod diya.');
          search.value = ''; box.innerHTML = '';
        });
        box.appendChild(b);
      });
    });
    $('add-manual-btn').addEventListener('click', function () {
      var q = search.value.trim();
      if (!q) return;
      handleUtterance(q, null);
      search.value = ''; $('suggest').innerHTML = '';
    });
    search.addEventListener('keydown', function (e) { if (e.key === 'Enter') $('add-manual-btn').click(); });

    // Optional demo phrases panel (removed in production UI).
    var panel = $('demo-panel');
    if (panel && window.BoloDemo) {
      window.BoloDemo.PHRASES.forEach(function (phrase) {
        var b = el('button', 'demo-btn', '“' + phrase + '”');
        b.addEventListener('click', function () { handleUtterance(phrase, null); });
        panel.appendChild(b);
      });
    }

    // Settle / pay / receipt / clear / copy UPI buttons.
    $('clear-bill-btn').addEventListener('click', function () {
      if (!state.lines.length) return;
      state.lines = [];
      state.pendingAmbiguity = null;
      state.pendingConfirm = null;
      state.pendingSegments = [];
      renderBill();
      say('Bill saaf kar diya.');
    });
    $('copy-upi-btn').addEventListener('click', function () {
      var txt = $('settle-upi').textContent;
      if (!txt || !navigator.clipboard) return;
      navigator.clipboard.writeText(txt).then(function () {
        flashNotice('UPI payment link copy ho gaya.');
      }).catch(function () {});
    });
    $('settle-btn').addEventListener('click', settleBill);
    $('pay-cash-btn').addEventListener('click', function () { payBill('cash'); });
    $('pay-upi-btn').addEventListener('click', function () { payBill('upi'); });
    $('close-settle-btn').addEventListener('click', function () { $('settle-modal').classList.add('hidden'); });
    $('print-btn').addEventListener('click', function () { window.print(); });
    $('close-receipt-btn').addEventListener('click', function () { $('receipt-modal').classList.add('hidden'); });
    $('new-bill-btn').addEventListener('click', function () { $('receipt-modal').classList.add('hidden'); });

    // Sales log view.
    $('sales-link').addEventListener('click', function (e) { e.preventDefault(); $('sales-view').classList.remove('hidden'); loadSales(); });
    $('close-sales-btn').addEventListener('click', function () { $('sales-view').classList.add('hidden'); });
    $('export-csv-btn').addEventListener('click', function () { window.location.href = '/api/export?format=csv'; });
    $('export-xlsx-btn').addEventListener('click', function () { window.location.href = '/api/export?format=xlsx'; });
    $('refresh-sales-btn').addEventListener('click', loadSales);

    // Catalogue / Stock modal.
    $('catalogue-btn').addEventListener('click', function () {
      renderCatalogueModal('');
      if ($('cat-filter')) $('cat-filter').value = '';
      $('catalogue-modal').classList.remove('hidden');
    });
    $('close-catalogue-btn').addEventListener('click', function () { $('catalogue-modal').classList.add('hidden'); });
    $('cat-filter').addEventListener('input', function () { renderCatalogueModal($('cat-filter').value); });
    $('import-btn-modal').addEventListener('click', function () { $('import-file').click(); });

    // Import.
    $('import-btn').addEventListener('click', function () { $('import-file').click(); });
    $('import-file').addEventListener('change', function (e) { importFile(e.target.files[0]); e.target.value = ''; });

    // Settings, Google Sheets OAuth, & Slack OAuth / Webhook.
    loadIntegrationsStatus();
    window.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'quala-google-oauth-ok') {
        loadIntegrationsStatus();
        flashNotice('Google Sheets OAuth connected!');
        say('Google Sheet connect ho gayi.');
      }
      if (ev.data && ev.data.type === 'quala-slack-oauth-ok') {
        loadIntegrationsStatus();
        flashNotice('Slack OAuth connected!');
        say('Slack connect ho gaya.');
      }
    });
    $('sheet-xlsx-btn').addEventListener('click', downloadSheetXlsx);
    $('sheet-reset-fmt-btn').addEventListener('click', function () { applySheetOps({ op: 'reset-format' }); });
    $('gsheet-auth-btn').addEventListener('click', function () {
      if (state.googleSheets && state.googleSheets.configured) startGoogleOAuthPopup();
      else $('gsheet-modal').classList.remove('hidden');
    });
    $('gsheet-setup-btn').addEventListener('click', function () {
      loadIntegrationsStatus();
      $('gsheet-modal').classList.remove('hidden');
    });
    $('close-gsheet-btn').addEventListener('click', function () { $('gsheet-modal').classList.add('hidden'); });
    $('gsheet-sync-btn').addEventListener('click', syncGoogleSheets);
    $('gsheet-save-auth-btn').addEventListener('click', function () {
      var cid = $('gsheet-client-id').value.trim();
      var sec = $('gsheet-client-secret').value.trim();
      if (!cid || !sec) {
        if (state.googleSheets && state.googleSheets.configured) { startGoogleOAuthPopup(); return; }
        flashNotice('Client ID aur Client Secret dono daaliye.');
        return;
      }
      fetch('/api/auth/google/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: cid, clientSecret: sec }),
      })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.error) { flashNotice(j.error); return; }
          state.googleSheets = j.status;
          updateGoogleSheetUi();
          startGoogleOAuthPopup();
        })
        .catch(function () { flashNotice('OAuth config save nahi hua.'); });
    });
    $('gsheet-link-btn').addEventListener('click', function () {
      var val = $('gsheet-url-input').value.trim();
      if (!val) return;
      fetch('/api/sheets/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spreadsheet: val }),
      })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.error) { flashNotice(j.error); return; }
          state.googleSheets = j.status;
          updateGoogleSheetUi();
          flashNotice('Google Sheet link ho gayi.');
        })
        .catch(function () { flashNotice('Link fail ho gaya.'); });
    });
    $('gsheet-disconnect-btn').addEventListener('click', function () {
      fetch('/api/auth/google/disconnect', { method: 'POST' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          state.googleSheets = j.status;
          updateGoogleSheetUi();
          flashNotice('Google Sheet disconnect ho gayi.');
        });
    });

    $('slack-auth-btn').addEventListener('click', function () {
      if (state.slack && state.slack.configured) startSlackOAuthPopup();
      else $('slack-modal').classList.remove('hidden');
    });
    $('slack-setup-btn').addEventListener('click', function () {
      loadIntegrationsStatus();
      $('slack-modal').classList.remove('hidden');
    });
    $('close-slack-btn').addEventListener('click', function () { $('slack-modal').classList.add('hidden'); });
    $('slack-send-btn').addEventListener('click', sendSlackSummary);
    $('slack-save-auth-btn').addEventListener('click', function () {
      var cid = $('slack-client-id').value.trim();
      var sec = $('slack-client-secret').value.trim();
      if (!cid || !sec) {
        if (state.slack && state.slack.configured) { startSlackOAuthPopup(); return; }
        flashNotice('Slack Client ID aur Secret daaliye.');
        return;
      }
      fetch('/api/auth/slack/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: cid, clientSecret: sec }),
      })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.error) { flashNotice(j.error); return; }
          state.slack = j.status;
          updateSlackUi();
          startSlackOAuthPopup();
        })
        .catch(function () { flashNotice('Slack OAuth save nahi hua.'); });
    });
    $('slack-save-webhook-btn').addEventListener('click', function () {
      var url = $('slack-webhook-input').value.trim();
      if (!url) return;
      fetch('/api/slack/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhookUrl: url }),
      })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.error) { flashNotice(j.error); return; }
          state.slack = j.status;
          updateSlackUi();
          $('slack-modal').classList.add('hidden');
          flashNotice('Slack webhook save ho gaya.');
        })
        .catch(function () { flashNotice('Webhook save nahi hua.'); });
    });
    $('slack-disconnect-btn').addEventListener('click', function () {
      fetch('/api/auth/slack/disconnect', { method: 'POST' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          state.slack = j.status;
          updateSlackUi();
          flashNotice('Slack disconnect ho gaya.');
        });
    });

    $('settings-btn').addEventListener('click', function () { $('settings-modal').classList.remove('hidden'); });
    $('save-settings-btn').addEventListener('click', function () {
      state.shopName = $('shop-name-input').value.trim() || 'Bolo Bill Store';
      state.upiId = $('upi-input').value.trim() || 'bolobill@upi';
      $('shop-name').textContent = state.shopName;
      saveSettings();
      $('settings-modal').classList.add('hidden');
      flashNotice('Settings save ho gayi.');
    });
    $('close-settings-btn').addEventListener('click', function () { $('settings-modal').classList.add('hidden'); });
    ['settle-modal', 'receipt-modal', 'sales-view', 'catalogue-modal', 'gsheet-modal', 'slack-modal', 'settings-modal'].forEach(function (id) {
      if ($(id)) $(id).addEventListener('click', function (ev) { if (ev.target === $(id)) $(id).classList.add('hidden'); });
    });

    renderBill();
    updateMicBtn();
  }

  // Expose for demo/testing hooks.
  window.BoloApp = { handleUtterance: handleUtterance, state: state, renderBill: renderBill, init: init };
  document.addEventListener('DOMContentLoaded', init);
})();
