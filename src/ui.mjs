// Tactile Proof — Tactile Print Studio UI controller (vanilla ES module, no framework, no backend).
// Every number, badge, and comparison card is derived from checkSvg() output on the real SVG.

import { checkSvg } from './checker.mjs';

const $ = (id) => document.getElementById(id);

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const CHECK_SVG = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.3 6.4 L4.9 9 L9.7 3.1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const SAMPLES = {
  A: { path: './samples/file-31.svg', fileName: 'tactile-proof_sample-A_violations.svg' },
  B: { path: './samples/file-32.svg', fileName: 'tactile-proof_sample-B_pass.svg' },
};

const SEV_LABEL = { fail: 'FAIL', warn: 'WARN', pass: 'PASS', not_checked: 'NOT CHECKED' };

// Honest 4-state verdict presentation (P0-2).
const STATUS_VIEW = {
  NEEDS_FIXES: { label: 'NEEDS FIXES', cls: 'status-badge--fail' },
  REVIEW_REQUIRED: { label: 'REVIEW REQUIRED', cls: 'status-badge--review' },
  PASS_WITH_WARNINGS: { label: 'PASS WITH WARNINGS', cls: 'status-badge--warnings' },
  PASS: { label: 'PASS', cls: 'status-badge--pass' },
};

const FILTERS = [
  ['all', 'All'],
  ['fail', 'Fail'],
  ['warn', 'Warn'],
  ['pass', 'Pass'],
  ['not_checked', 'Not Checked'],
];

// Drafting-board geometry: every unit here is a millimetre of the printed sheet.
// The sheet itself spans (0,0)–(W,H); badges live in the outer drafting margins.
const BOARD = { left: 24, right: 24, top: 20, bottom: 20 };
const BADGE_R = 4.0;
const BADGE_FONT = 3.7;
const BADGE_MIN_GAP = 11.0;   // badge diameter + breathing room
const BOX_PAD = 1.4;

// The four headline fixes compared in Compare mode (values come from the reports).
const DELTA_SPECS = [
  { ruleId: 'primary-line-min-length', name: 'Primary Line', note: 'Passed min threshold' },
  { ruleId: 'dashed-line-dash-length', name: 'Dash Length', note: 'Adjusted pattern' },
  { ruleId: 'point-symbol-diameter', name: 'Dot Diameter', note: 'Expanded relief' },
  { ruleId: 'label-object-spacing', name: 'Label Gap', note: 'Cleared text boundary' },
];

// Green tick markers shown on the AFTER sheet in Compare mode.
const AFTER_MARK_RULES = [
  'primary-line-min-length',
  'dashed-line-dash-length',
  'point-symbol-diameter',
  'label-object-spacing',
  'lead-line-length',
  'lead-line-label-gap',
  'grid-line-spacing',
];

const state = {
  ruleset: null,
  report: null,
  fileName: '',
  sampleKey: null,
  mode: 'violations',
  activeFindingId: null,
  filter: 'all',
  labels: new Map(),
  sampleText: {},
  sampleReports: {},
  sampleUrls: {},
  uploadUrl: null,
  showFail: true,
  showWarn: true,
  split: 50,
  exportBlocked: false,
};

let splitDrag = null;

function fmtMeta(value) {
  const r = Math.round(value * 100) / 100;
  return String(r);
}

function showError(message) {
  const box = $('errorBox');
  box.textContent = message;
  box.hidden = false;
  setExportBlocked(true);
}

function setExportBlocked(blocked) {
  state.exportBlocked = Boolean(blocked);
  const btn = $('btnExport');
  if (!btn) return;
  btn.disabled = Boolean(blocked);
  btn.setAttribute('aria-disabled', blocked ? 'true' : 'false');
  btn.title = blocked ? 'Export is disabled while a file error is showing' : 'Export JSON';
}

function clearError() {
  const box = $('errorBox');
  box.textContent = '';
  box.hidden = true;
  setExportBlocked(false);
}

// ---------------------------------------------------------------------------
// Data loading & checking
// ---------------------------------------------------------------------------

async function ensureSample(key) {
  if (state.sampleReports[key]) return state.sampleReports[key];
  const sample = SAMPLES[key];
  const res = await fetch(sample.path);
  if (!res.ok) throw new Error(`Could not load ${sample.path} (HTTP ${res.status})`);
  const text = await res.text();
  const report = checkSvg(text, state.ruleset, { fileName: sample.fileName });
  state.sampleText[key] = text;
  state.sampleReports[key] = report;
  state.sampleUrls[key] = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  return report;
}

function buildLabels(report) {
  const map = new Map();
  let f = 0;
  let w = 0;
  for (const finding of report.findings) {
    if (finding.severity === 'fail') map.set(finding.id, `F${++f}`);
    else if (finding.severity === 'warn') map.set(finding.id, `W${++w}`);
    else if (finding.severity === 'pass') map.set(finding.id, '✓');
    else map.set(finding.id, 'NC');
  }
  return map;
}

function showReport(report, meta) {
  state.report = report;
  state.fileName = meta.fileName || report.document.fileName || 'tactile-graphic.svg';
  state.sampleKey = meta.sampleKey ?? null;
  state.filter = 'all';
  state.labels = buildLabels(report);

  const firstIssue = report.findings.find((f) => f.severity === 'fail')
    || report.findings.find((f) => f.severity === 'warn')
    || report.findings[0];
  state.activeFindingId = firstIssue ? firstIssue.id : null;

  document.title = `Tactile Proof — ${state.fileName}`;
  renderWorkspace();
}

function currentImageUrl() {
  return state.sampleKey ? state.sampleUrls[state.sampleKey] : state.uploadUrl;
}

// v3 case 8 (defense in depth): confirm the browser itself can parse and decode an
// uploaded SVG exactly as it will be rendered, before replacing the previous report.
function browserRenderError(svgText) {
  try {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    if (!doc || !doc.documentElement) return 'The browser XML parser returned no document.';
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return 'The browser XML parser rejected this file (parsererror).';
    }
    const root = doc.documentElement;
    if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') {
      return 'The file is not a well-formed SVG document in the SVG namespace.';
    }
  } catch (err) {
    return `The browser could not parse this SVG (${err.message}).`;
  }
  return null;
}

function browserImageDecode(svgText) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    const img = new Image();
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(err);
    };
    const timer = setTimeout(() => finish(null), 5000);
    const done = (err) => { clearTimeout(timer); finish(err); };
    if (typeof img.decode === 'function') {
      img.src = url;
      img.decode()
        .then(() => done(null))
        .catch(() => done('The browser could not decode this SVG (Image.decode failed).'));
    } else {
      img.onload = () => done(null);
      img.onerror = () => done('The browser could not render this SVG (image load failed).');
      img.src = url;
    }
  });
}

async function runCheck(svgText, meta) {
  clearError();
  let report;
  try {
    report = checkSvg(svgText, state.ruleset, { fileName: meta.fileName });
  } catch (err) {
    showError(`Could not check ${meta.fileName || 'the file'}: ${err.message}`);
    return;
  }

  const parseErr = browserRenderError(svgText);
  if (parseErr) {
    showError(`Could not check ${meta.fileName || 'the file'}: ${parseErr}`);
    return;
  }
  const decodeErr = await browserImageDecode(svgText);
  if (decodeErr) {
    showError(`Could not check ${meta.fileName || 'the file'}: ${decodeErr}`);
    return;
  }

  if (state.uploadUrl) URL.revokeObjectURL(state.uploadUrl);
  state.uploadUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));

  state.mode = 'violations';
  showReport(report, { fileName: meta.fileName || 'tactile-graphic.svg', sampleKey: null });
  applyModeView();
}

function handleFile(file) {
  clearError();
  if (!(/\.svg$/i.test(file.name) || file.type === 'image/svg+xml')) {
    showError(`"${file.name}" is not an SVG file. Please choose a .svg file.`);
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showError(`"${file.name}" is larger than 5 MB. This browser-based checker accepts SVG files up to 5 MB.`);
    return;
  }
  file.text()
    .then((text) => runCheck(text, { fileName: file.name }))
    .catch((err) => showError(`Could not read ${file.name}: ${err.message}`));
}

// ---------------------------------------------------------------------------
// Mode switching
// ---------------------------------------------------------------------------

function applyModeView() {
  const compare = state.mode === 'compare';
  $('workspaceView').hidden = compare;
  $('compareView').hidden = !compare;
  $('summaryStrip').hidden = compare;
  $('app').classList.toggle('is-compare', compare);
  updateSeg();
}

function updateSeg() {
  document.querySelectorAll('.seg__btn').forEach((btn) => {
    const on = btn.dataset.mode === state.mode;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

async function showMode(mode) {
  clearError();
  if (mode === 'compare') {
    try {
      await ensureSample('A');
      await ensureSample('B');
      state.mode = 'compare';
      renderCompare();
      applyModeView();
    } catch (err) {
      showError(err.message);
    }
    return;
  }
  const key = mode === 'pass' ? 'B' : 'A';
  try {
    const report = await ensureSample(key);
    state.mode = mode;
    showReport(report, { sampleKey: key, fileName: SAMPLES[key].fileName });
    applyModeView();
  } catch (err) {
    showError(err.message);
  }
}

// ---------------------------------------------------------------------------
// Workspace rendering
// ---------------------------------------------------------------------------

function renderWorkspace() {
  const report = state.report;
  if (!report) return;
  renderSummary(report);
  renderDocMeta(report);
  renderNotes(report);
  renderBoard($('board'), report, currentImageUrl(), { variant: 'issues', labels: state.labels });
  applyOverlayToggles();
  renderFilters(report);
  renderFindings(report);
  syncBoardActive();
  $('findingsSub').textContent = `${report.summary.total} findings detected · ${state.sampleKey ? `Sample ${state.sampleKey}` : state.fileName}`;
}

function renderSummary(report) {
  const { summary, status } = report;
  const view = STATUS_VIEW[status] || STATUS_VIEW.NEEDS_FIXES;
  const badge = $('verdictBadge');
  badge.textContent = view.label;
  badge.className = `status-badge ${view.cls}`;
  badge.title = status === 'REVIEW_REQUIRED'
    ? (report.unsupportedFeaturesPresent
      ? 'Unsupported geometry or CSS (units, CSS transforms, stylesheet, or root style sizing) could not be verified deterministically — manual review required.'
      : report.summary.rulesEvaluated === 0
        ? 'No measurable rules were evaluated for this file — manual review required.'
        : 'The physical scale is unconfirmed (no physical width/height declared) — manual review required.')
    : status === 'PASS_WITH_WARNINGS'
      ? 'No failures, but warnings are present — review recommended.'
      : '';
  $('kpiFail').textContent = String(summary.fail);
  $('kpiWarn').textContent = String(summary.warn);
  $('kpiPass').textContent = String(summary.pass);
  $('kpiNC').textContent = String(summary.notChecked);
}

function renderDocMeta(report) {
  const d = report.document;
  const scaleText = d.scaleAssumed
    ? '1 unit = 1 mm (assumed — review required)'
    : !report.scaleConfirmed
      ? `1 unit = ${fmtMeta(d.mmPerUserUnit)} mm (unconfirmed — review required)`
      : `1 unit = ${fmtMeta(d.mmPerUserUnit)} mm`;
  $('docMeta').innerHTML = `<b>${fmtMeta(d.widthMm)} × ${fmtMeta(d.heightMm)} mm</b><span class="sep">·</span><span>${esc(scaleText)}</span>`;
}

function renderNotes(report) {
  $('notes').innerHTML = (report.notes || [])
    .map((n) => `<div class="note" role="note"><strong>${esc(n.title)}</strong>${esc(n.text)}</div>`)
    .join('');
}

function applyOverlayToggles() {
  const svg = $('board');
  svg.classList.toggle('hide-fail', !state.showFail);
  svg.classList.toggle('hide-warn', !state.showWarn);
}

// ---------------------------------------------------------------------------
// Drafting board: sheet, margin leader-line badges, collision avoidance
// ---------------------------------------------------------------------------

function computeDisplayBox(b, pad = BOX_PAD) {
  return { x: b.x - pad, y: b.y - pad, w: Math.max(0, b.width) + pad * 2, h: Math.max(0, b.height) + pad * 2 };
}

function closestPointOnRect(px, py, r) {
  return {
    x: Math.min(Math.max(px, r.x), r.x + r.w),
    y: Math.min(Math.max(py, r.y), r.y + r.h),
  };
}

// Assign each defect to a margin zone (nearest edge, with a crowding penalty so
// badges spread across margins), then push badges apart along the margin track.
// Deterministic: same findings always produce the same layout.
function layoutBadges(items, W, H) {
  const counts = { top: 0, right: 0, bottom: 0, left: 0 };
  const zones = ['top', 'right', 'bottom', 'left'];
  const ZONE_PENALTY = 9;

  for (const it of items) {
    const b = it.raw;
    const dist = {
      top: b.y,
      right: W - (b.x + b.width),
      bottom: H - (b.y + b.height),
      left: b.x,
    };
    let zone = zones[0];
    let best = Infinity;
    for (const z of zones) {
      const cost = Math.max(0, dist[z]) + counts[z] * ZONE_PENALTY;
      if (cost < best - 1e-9) { best = cost; zone = z; }
    }
    counts[zone] += 1;
    it.zone = zone;
    it.pref = (zone === 'left' || zone === 'right')
      ? b.y + b.height / 2
      : b.x + b.width / 2;
  }

  for (const z of zones) {
    const list = items.filter((i) => i.zone === z).sort((a, b) => (a.pref - b.pref) || (a.order - b.order));
    if (!list.length) continue;
    const limit = (z === 'top' || z === 'bottom') ? W : H;
    const lo = 5;
    const hi = limit - 5;
    const coords = list.map((i) => Math.min(hi, Math.max(lo, i.pref)));
    for (let i = 1; i < coords.length; i += 1) {
      if (coords[i] < coords[i - 1] + BADGE_MIN_GAP) coords[i] = coords[i - 1] + BADGE_MIN_GAP;
    }
    if (coords[coords.length - 1] > hi) {
      coords[coords.length - 1] = hi;
      for (let i = coords.length - 2; i >= 0; i -= 1) {
        if (coords[i] > coords[i + 1] - BADGE_MIN_GAP) coords[i] = coords[i + 1] - BADGE_MIN_GAP;
      }
      for (let i = 0; i < coords.length; i += 1) coords[i] = Math.max(lo, coords[i]);
      for (let i = 1; i < coords.length; i += 1) {
        if (coords[i] < coords[i - 1] + BADGE_MIN_GAP) coords[i] = coords[i - 1] + BADGE_MIN_GAP;
      }
    }
    list.forEach((it, i) => { it.coord = coords[i]; });
  }

  for (const it of items) {
    if (it.zone === 'left') it.bc = { x: -BOARD.left / 2, y: it.coord };
    else if (it.zone === 'right') it.bc = { x: W + BOARD.right / 2, y: it.coord };
    else if (it.zone === 'top') it.bc = { x: it.coord, y: -BOARD.top / 2 };
    else it.bc = { x: it.coord, y: H + BOARD.bottom / 2 };
  }
}

function issueSvg(it) {
  const f = it.f;
  const kind = f.severity === 'fail' ? 'fail' : 'warn';
  const b = it.box;
  const bc = it.bc;
  const anchor = closestPointOnRect(bc.x, bc.y, b);
  const vx = bc.x - anchor.x;
  const vy = bc.y - anchor.y;
  const L = Math.hypot(vx, vy);
  const rx = Math.min(0.9, b.w / 2, b.h / 2);

  let leader = '';
  if (L > BADGE_R + 0.8) {
    const stop = BADGE_R + 0.8;
    const ex = bc.x - (vx / L) * stop;
    const ey = bc.y - (vy / L) * stop;
    leader = `<line class="ov-leader" x1="${anchor.x.toFixed(2)}" y1="${anchor.y.toFixed(2)}" x2="${ex.toFixed(2)}" y2="${ey.toFixed(2)}"/>
      <circle class="ov-anchor" cx="${anchor.x.toFixed(2)}" cy="${anchor.y.toFixed(2)}" r="0.85"/>`;
  }

  return `<g class="ov-item ov-item--${kind}" data-finding-id="${esc(f.id)}" data-severity="${kind}" role="button" tabindex="0" aria-label="${esc(`${it.label}: ${f.title} — ${SEV_LABEL[f.severity]}, ${f.measured.text}. Select finding`)}" aria-pressed="false">
      <rect class="ov-halo" x="${b.x.toFixed(2)}" y="${b.y.toFixed(2)}" width="${b.w.toFixed(2)}" height="${b.h.toFixed(2)}" rx="${rx.toFixed(2)}"/>
      <rect class="ov-box" x="${b.x.toFixed(2)}" y="${b.y.toFixed(2)}" width="${b.w.toFixed(2)}" height="${b.h.toFixed(2)}" rx="${rx.toFixed(2)}"/>
      ${leader}
      <g class="ov-badge" aria-hidden="true">
        <circle class="ov-badge__ring" cx="${bc.x.toFixed(2)}" cy="${bc.y.toFixed(2)}" r="${(BADGE_R + 1.5).toFixed(2)}"/>
        <circle class="ov-badge__disc" cx="${bc.x.toFixed(2)}" cy="${bc.y.toFixed(2)}" r="${BADGE_R}"/>
        <text class="ov-badge__text" x="${bc.x.toFixed(2)}" y="${(bc.y + BADGE_FONT * 0.36).toFixed(2)}" font-size="${BADGE_FONT}" text-anchor="middle">${esc(it.label)}</text>
      </g>
    </g>`;
}

function passMarksSvg(report, W, H) {
  const out = [];
  const placed = [];
  for (const ruleId of AFTER_MARK_RULES) {
    const f = report.findings.find((x) => x.ruleId === ruleId && x.severity === 'pass' && x.bboxMm);
    if (!f) continue;
    const b = f.bboxMm;
    const mx = Math.min(W - 5, Math.max(5, b.x + b.width + 3.4));
    const my = Math.min(H - 5, Math.max(5, b.y + b.height / 2));
    if (placed.some((p) => Math.hypot(p.x - mx, p.y - my) < 8)) continue;
    placed.push({ x: mx, y: my });
    out.push(`<g class="pass-mark" data-rule-id="${esc(ruleId)}">
        <circle cx="${mx.toFixed(2)}" cy="${my.toFixed(2)}" r="2.7"/>
        <path d="M${(mx - 1.2).toFixed(2)} ${(my + 0.05).toFixed(2)} L${(mx - 0.3).toFixed(2)} ${(my + 1.0).toFixed(2)} L${(mx + 1.3).toFixed(2)} ${(my - 0.95).toFixed(2)}"/>
      </g>`);
  }
  return out.join('');
}

function renderBoard(svg, report, href, opts = {}) {
  const variant = opts.variant || 'issues';
  const d = report.document;
  const W = d.widthMm;
  const H = d.heightMm;
  const vb = `${-BOARD.left} ${-BOARD.top} ${W + BOARD.left + BOARD.right} ${H + BOARD.top + BOARD.bottom}`;
  svg.setAttribute('viewBox', vb);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  const parts = [];
  parts.push(`<rect class="sheet" x="0" y="0" width="${W}" height="${H}"/>`);
  parts.push(`<rect class="sheet-guide" x="4.5" y="4.5" width="${Math.max(0, W - 9)}" height="${Math.max(0, H - 9)}"/>`);
  if (href) {
    parts.push(`<image class="sheet-art" href="${esc(href)}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none"/>`);
  }

  if (variant === 'pass') {
    parts.push(passMarksSvg(report, W, H));
  } else {
    const labels = opts.labels || buildLabels(report);
    const issues = report.findings
      .filter((f) => (f.severity === 'fail' || f.severity === 'warn') && f.bboxMm)
      .map((f, idx) => ({
        f,
        label: labels.get(f.id) || '',
        raw: f.bboxMm,
        box: computeDisplayBox(f.bboxMm),
        order: idx,
      }));
    layoutBadges(issues, W, H);
    for (const it of issues) parts.push(issueSvg(it));
  }
  svg.innerHTML = parts.join('');
}

// ---------------------------------------------------------------------------
// Findings inspector
// ---------------------------------------------------------------------------

function renderFilters(report, focusKey = null) {
  const counts = {
    all: report.findings.length,
    fail: report.summary.fail,
    warn: report.summary.warn,
    pass: report.summary.pass,
    not_checked: report.summary.notChecked,
  };
  $('filters').innerHTML = FILTERS.map(([key, label]) => {
    const cls = key === 'all' ? 'filter' : `filter filter--${key === 'not_checked' ? 'nc' : key}`;
    const on = state.filter === key;
    return `<button type="button" class="${cls}${on ? ' is-active' : ''}" data-filter="${key}" aria-pressed="${on}">${esc(label)}<span class="filter__count">${counts[key]}</span></button>`;
  }).join('');
  if (focusKey) {
    const restored = $('filters').querySelector(`.filter[data-filter="${focusKey}"]`);
    if (restored) restored.focus({ preventScroll: true });
  }
}

function shortClausePrefix(f) {
  return f.clause && f.clause !== '—' ? `<span class="clause">§ ${esc(f.clause)}</span> · ` : '';
}

function detailHtml(f) {
  const sev = f.severity;
  if (sev === 'not_checked') {
    const hint = f.fixHint
      ? `<span class="finding__hint finding__hint--nc"><b>REVIEW</b><span>${esc(f.fixHint)}</span></span>`
      : '';
    return `<span class="finding__detail">
        <span class="finding__pills">
          <span class="pill pill--measured"><em>STATUS</em><b>Not checked — never counted as Pass</b></span>
        </span>
        <span class="finding__msg">${esc(f.message)}</span>
        ${hint}
        <span class="finding__elem mono">${esc(f.elementId)}</span>
      </span>`;
  }

  const bana = f.originalText
    ? `<span class="finding__bana"><b>BANA TEXT</b><span>“${esc(f.originalText)}”</span></span>`
    : '';
  const hint = f.fixHint && sev !== 'pass'
    ? `<span class="finding__hint"><b>FIX</b><span>${esc(f.fixHint)}</span></span>`
    : '';
  return `<span class="finding__detail">
      <span class="finding__pills">
        <span class="pill pill--measured"><em>MEASURED</em><b>${esc(f.measured.text)}</b></span>
        <span class="pill-arrow" aria-hidden="true">→</span>
        <span class="pill pill--required"><em>REQUIRED</em><b>${esc(f.expected.text)}</b></span>
      </span>
      <span class="finding__msg">${esc(f.message)}</span>
      ${bana}
      ${hint}
      <span class="finding__elem mono">element: ${esc(f.elementId)}</span>
    </span>`;
}

function findingRowHtml(f) {
  const sev = f.severity;
  const active = f.id === state.activeFindingId;
  const label = state.labels.get(f.id) || '';
  const badgeInner = sev === 'pass' ? CHECK_SVG : esc(label);
  const val = !active && (sev === 'pass' || sev === 'not_checked')
    ? `<span class="finding__val">${sev === 'pass' ? esc(f.measured.text) : '—'}</span>`
    : '';
  return `<button type="button" class="finding finding--${sev}${active ? ' is-active' : ''}" data-finding-id="${esc(f.id)}" aria-pressed="${active}">
      <span class="finding__num" aria-hidden="true">${badgeInner}</span>
      <span class="finding__main">
        <span class="finding__line">
          <span class="finding__title">${shortClausePrefix(f)}${esc(f.title)}</span>
          ${val}
        </span>
        ${active ? detailHtml(f) : ''}
      </span>
    </button>`;
}

function renderFindings(report, focusId = null) {
  const list = $('findingsList');
  const prevScroll = list.scrollTop;
  const items = report.findings.filter((f) => state.filter === 'all' || f.severity === state.filter);
  if (!items.length) {
    const what = state.filter === 'not_checked' ? 'not-checked' : state.filter;
    list.innerHTML = `<div class="findings-empty">No ${esc(what)} findings for this file.</div>`;
    if (focusId) {
      const fbtn = [...$('filters').querySelectorAll('.filter')].find((b) => b.dataset.filter === state.filter);
      if (fbtn) fbtn.focus({ preventScroll: true });
    }
    return;
  }
  list.innerHTML = items.map((f) => findingRowHtml(f)).join('');
  list.scrollTop = prevScroll;
  if (focusId) {
    const row = [...list.querySelectorAll('.finding')].find((el) => el.dataset.findingId === focusId);
    if (row) row.focus({ preventScroll: true });
  }
}

function focusFindingRow(id) {
  const row = [...$('findingsList').querySelectorAll('.finding')].find((el) => el.dataset.findingId === id);
  if (row) row.focus({ preventScroll: true });
  return row || null;
}

function syncBoardActive() {
  const activeId = state.activeFindingId;
  document.querySelectorAll('#board .ov-item').forEach((g) => {
    const on = g.dataset.findingId === activeId;
    g.classList.toggle('is-active', on);
    g.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function scrollRowIntoView(id) {
  const list = $('findingsList');
  const row = [...list.querySelectorAll('.finding')].find((el) => el.dataset.findingId === id);
  if (!row) return;
  const top = row.offsetTop;
  const bottom = top + row.offsetHeight;
  if (top < list.scrollTop + 4) {
    list.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
  } else if (bottom > list.scrollTop + list.clientHeight - 4) {
    list.scrollTo({ top: bottom - list.clientHeight + 12, behavior: 'smooth' });
  }
}

function selectFinding(id, opts = {}) {
  const f = state.report && state.report.findings.find((x) => x.id === id);
  if (!f) return;
  const active = document.activeElement;
  const focusWasInList = Boolean(active && active.closest && active.closest('#findingsList'));
  state.activeFindingId = id;
  if (state.filter !== 'all' && state.filter !== f.severity) {
    state.filter = 'all';
    renderFilters(state.report);
  }
  syncBoardActive();
  const shouldFocusRow = opts.focusRow || focusWasInList;
  renderFindings(state.report, shouldFocusRow ? id : null);
  if (shouldFocusRow) focusFindingRow(id);
  if (opts.scrollRow) scrollRowIntoView(id);
}

// ---------------------------------------------------------------------------
// Compare mode: Before (Sample A) → After (Sample B)
// ---------------------------------------------------------------------------

function renderCompare() {
  const a = state.sampleReports.A;
  const b = state.sampleReports.B;
  $('compareBeforeHead').textContent = `BEFORE · SAMPLE A — ${a.summary.fail} FAIL · ${a.summary.warn} WARN · ${a.summary.notChecked} UNCHECKED`;
  const statusView = STATUS_VIEW[b.status] || STATUS_VIEW.NEEDS_FIXES;
  $('compareAfterHead').textContent = `AFTER · SAMPLE B — ${statusView.label} · ${b.summary.fail} FAIL · ${b.summary.notChecked} UNCHECKED`;

  renderBoard($('boardBefore'), a, state.sampleUrls.A, { variant: 'issues', labels: buildLabels(a) });
  renderBoard($('boardAfter'), b, state.sampleUrls.B, { variant: 'pass' });
  renderDeltas(a, b);
  applySplit(state.split);
}

// Deterministic deltas shared by the Compare cards and the Compare export bundle.
function computeDeltas(a, b) {
  const out = [];
  for (const spec of DELTA_SPECS) {
    const from = a.findings.find((f) => f.ruleId === spec.ruleId
      && (f.severity === 'fail' || f.severity === 'warn')
      && f.measured && f.measured.value != null);
    const to = b.findings.find((f) => f.ruleId === spec.ruleId
      && f.severity === 'pass'
      && f.measured && f.measured.value != null);
    if (!from || !to) continue;
    out.push({
      ruleId: spec.ruleId,
      name: spec.name,
      clause: to.clause,
      elementId: to.elementId,
      from: { value: from.measured.value, unit: from.measured.unit, text: from.measured.text },
      to: { value: to.measured.value, unit: to.measured.unit, text: to.measured.text },
      note: spec.note,
    });
  }
  return out;
}

function renderDeltas(a, b) {
  const cards = computeDeltas(a, b).map((d) => {
    const fromVal = d.from.text.replace(/\s*mm\s*$/i, '');
    return `<article class="delta-card" data-rule-id="${esc(d.ruleId)}">
        <div class="delta-card__head">
          <span class="delta-card__name">${esc(d.name)}</span>
          <span class="delta-card__clause mono">§ ${esc(d.clause)}</span>
        </div>
        <div class="delta-card__value mono">${esc(fromVal)} <span class="delta-card__arrow" aria-hidden="true">→</span> ${esc(d.to.text)} ${CHECK_SVG}</div>
        <div class="delta-card__note">${esc(d.note)}</div>
      </article>`;
  });
  $('compareDeltas').innerHTML = cards.join('');
}

function applySplit(pct) {
  const clamped = Math.min(82, Math.max(18, pct));
  state.split = clamped;
  $('paneBefore').style.width = `${clamped}%`;
  $('paneAfter').style.width = `${100 - clamped}%`;
  $('compareDivider').style.left = `${clamped}%`;
  $('compareHandle').setAttribute('aria-valuenow', String(Math.round(clamped)));
}

// ---------------------------------------------------------------------------
// Rules drawer
// ---------------------------------------------------------------------------

function ruleCardHtml(rule) {
  const cls = rule.severity;
  const status = rule.statusMessage
    ? `<div class="rule__op"><b>Status:</b> ${esc(rule.statusMessage)}</div>`
    : '';
  const op = rule.operationalization
    ? `<div class="rule__op"><b>How it is measured:</b> ${esc(rule.operationalization)}</div>`
    : '';
  const notScored = rule.notScoredAspects
    ? `<div class="rule__op"><b>Not scored in v1:</b> ${esc(rule.notScoredAspects)}</div>`
    : '';
  const fix = rule.fixHint
    ? `<div class="rule__op"><b>${cls === 'not_checked' ? 'Guidance' : 'Fix hint'}:</b> ${esc(rule.fixHint)}</div>`
    : '';
  const src = rule.source
    ? `<div class="rule__meta">
        <span><b>Source:</b> ${esc(rule.source.document)}${rule.source.section ? `, §${esc(rule.source.section)}` : ''}</span>
        <span>${esc(rule.source.verified || '')}</span>
      </div>`
    : '';
  return `
    <article class="rule rule--${cls}">
      <div class="rule__top">
        <span class="chip">§ ${esc(rule.clause)}</span>
        <span class="chip chip--sev sev--${cls}">${SEV_LABEL[cls]}</span>
      </div>
      <div class="rule__title">${esc(rule.title)}</div>
      <p class="rule__quote">${esc(rule.originalText)}</p>
      <div class="rule__meta"><span><b>Threshold:</b> ${esc(rule.expectedText || '—')}</span></div>
      ${status}${op}${notScored}${fix}${src}
    </article>`;
}

function renderRulesDrawer() {
  const ruleset = state.ruleset;
  if (!ruleset) return;
  const groups = [
    { key: 'fail', title: 'FAIL rules — must fix', desc: 'Hard measurements from BANA 2022 §3.4.3. A failing finding turns the overall result into NEEDS FIXES.' },
    { key: 'warn', title: 'WARN rules — review recommended', desc: 'Preferred ranges, recommendations, and the deliberately conservative §3.4.3.1 area check. Warnings never fail a graphic on their own.' },
    { key: 'not_checked', title: 'NOT CHECKED — explicit scope limits', desc: 'Items BANA 2022 does not quantify, or that v1 cannot measure. They are always listed and are never reported as Pass.' },
  ];
  const note = ruleset.areaAmbiguityNote;
  const noteHtml = note
    ? `<div class="note" role="note"><strong>${esc(note.title)}</strong>${esc(note.text)}</div>`
    : '';
  const intro = `<p class="rules-group__desc">${esc(ruleset.description || '')}</p>`;
  const body = groups.map((g) => {
    const rules = ruleset.rules.filter((r) => r.severity === g.key);
    return `<section class="rules-group">
      <h3>${esc(g.title)}</h3>
      <p class="rules-group__desc">${esc(g.desc)}</p>
      ${rules.map(ruleCardHtml).join('')}
    </section>`;
  }).join('');
  const foot = `<p class="drawer__foot"><b>Pre-flight check only.</b> Tactile Proof is a deterministic geometry checker for BANA 2022 component measurements. It is not a BANA compliance certification and does not replace a human tactile review. Not affiliated with or endorsed by BANA. No AI/LLM is used in the pass / fail decision path. Everything runs locally in your browser.</p>`;
  $('drawerBody').innerHTML = `${noteHtml}${intro}${body}${foot}`;
}

function drawerFocusables() {
  const drawer = $('rulesDrawer');
  return [...drawer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.getAttribute('aria-hidden') !== 'true' && el.getClientRects().length > 0);
}

function openDrawer() {
  $('drawerBackdrop').hidden = false;
  $('rulesDrawer').hidden = false;
  // Background workspace becomes inert while the modal drawer is open.
  $('app').setAttribute('inert', '');
  $('app').setAttribute('aria-hidden', 'true');
  $('btnCloseDrawer').focus();
}

function closeDrawer() {
  $('drawerBackdrop').hidden = true;
  $('rulesDrawer').hidden = true;
  $('app').removeAttribute('inert');
  $('app').removeAttribute('aria-hidden');
  $('btnRules').focus();
}

function trapDrawerFocus(e) {
  const drawer = $('rulesDrawer');
  if (drawer.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeDrawer();
    return;
  }
  if (e.key !== 'Tab') return;
  const focusables = drawerFocusables();
  if (!focusables.length) {
    e.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!drawer.contains(active)) {
    e.preventDefault();
    first.focus();
    return;
  }
  if (e.shiftKey) {
    if (active === first || active === drawer) {
      e.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    e.preventDefault();
    first.focus();
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function exportReport() {
  if (state.exportBlocked) return;
  let payload;
  let downloadName;
  if (state.mode === 'compare') {
    // P1-6: Compare always exports the SAME deterministic bundle JSON, no matter
    // whether Compare was entered from Violations or from Pass.
    const a = state.sampleReports.A;
    const b = state.sampleReports.B;
    if (!a || !b) return;
    payload = {
      mode: 'compare',
      sampleA: a,
      sampleB: b,
      deltas: computeDeltas(a, b),
    };
    downloadName = 'tactile-proof-compare-report.json';
  } else {
    if (!state.report) return;
    payload = {
      ...state.report,
      exportedAt: new Date().toISOString(),
      rulesetSource: state.ruleset ? {
        id: state.ruleset.id,
        version: state.ruleset.version,
        url: state.ruleset.source && state.ruleset.source.url,
        areaAmbiguityNote: state.ruleset.areaAmbiguityNote || null,
      } : null,
    };
    const base = (state.fileName || 'tactile-graphic').replace(/\.svg$/i, '');
    downloadName = `tactile-proof-report-${base}.json`;
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = downloadName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function wireCompareDrag() {
  const body = $('compareBody');

  const pctFromEvent = (e) => {
    const r = body.getBoundingClientRect();
    if (!r.width) return state.split;
    return Math.min(82, Math.max(18, ((e.clientX - r.left) / r.width) * 100));
  };

  body.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#compareHandle') && !e.target.closest('#compareDivider')) return;
    splitDrag = e.pointerId;
    body.classList.add('is-dragging');
    try { body.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    applySplit(pctFromEvent(e));
    e.preventDefault();
  });

  body.addEventListener('pointermove', (e) => {
    if (splitDrag === null || e.pointerId !== splitDrag) return;
    applySplit(pctFromEvent(e));
  });

  const endDrag = (e) => {
    if (splitDrag === null || (e && e.pointerId !== undefined && e.pointerId !== splitDrag)) return;
    splitDrag = null;
    body.classList.remove('is-dragging');
  };
  body.addEventListener('pointerup', endDrag);
  body.addEventListener('pointercancel', endDrag);

  $('compareHandle').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { applySplit(state.split - 2); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { applySplit(state.split + 2); e.preventDefault(); }
    else if (e.key === 'Home') { applySplit(18); e.preventDefault(); }
    else if (e.key === 'End') { applySplit(82); e.preventDefault(); }
  });
}

function wireEvents() {
  $('modeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg__btn');
    if (!btn) return;
    showMode(btn.dataset.mode);
  });

  $('dropzonePill').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleFile(file);
    e.target.value = '';
  });

  $('btnExport').addEventListener('click', exportReport);
  $('btnRules').addEventListener('click', openDrawer);
  $('btnCloseDrawer').addEventListener('click', closeDrawer);
  $('drawerBackdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', trapDrawerFocus);

  $('findingsList').addEventListener('click', (e) => {
    const row = e.target.closest('.finding');
    if (!row) return;
    selectFinding(row.dataset.findingId, { scrollRow: false });
  });

  $('findingsList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.finding');
    if (!row) return;
    e.preventDefault();
    selectFinding(row.dataset.findingId, { scrollRow: false, focusRow: true });
  });

  $('board').addEventListener('click', (e) => {
    const item = e.target.closest('.ov-item');
    if (!item) return;
    selectFinding(item.dataset.findingId, { scrollRow: true, focusRow: true });
  });

  // Keyboard activation for the SVG margin badges (Enter / Space).
  $('board').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    const item = e.target.closest('.ov-item');
    if (!item) return;
    e.preventDefault();
    selectFinding(item.dataset.findingId, { scrollRow: true, focusRow: true });
  });

  $('filters').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter');
    if (!btn || !state.report) return;
    const active = document.activeElement;
    const hadFocus = Boolean(active && active.closest && active.closest('#filters'));
    state.filter = btn.dataset.filter;
    renderFilters(state.report, hadFocus ? state.filter : null);
    renderFindings(state.report);
  });

  $('toggleFail').addEventListener('change', (e) => {
    state.showFail = e.target.checked;
    applyOverlayToggles();
  });
  $('toggleWarn').addEventListener('change', (e) => {
    state.showWarn = e.target.checked;
    applyOverlayToggles();
  });

  // Drag & drop anywhere over the window (pill + canvas both accept the file)
  const pill = $('dropzonePill');
  const panel = $('canvasPanel');
  let dragDepth = 0;
  const clearDrag = () => {
    dragDepth = 0;
    pill.classList.remove('is-dragover');
    panel.classList.remove('is-dragover');
  };
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    pill.classList.add('is-dragover');
    if (state.mode !== 'compare') panel.classList.add('is-dragover');
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth -= 1;
    if (dragDepth <= 0 || !e.relatedTarget) clearDrag();
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    clearDrag();
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFile(file);
  });

  wireCompareDrag();
}

async function init() {
  wireEvents();
  try {
    const res = await fetch('./rules/bana2022.json');
    if (!res.ok) throw new Error(`Failed to load ruleset (HTTP ${res.status})`);
    state.ruleset = await res.json();
    renderRulesDrawer();
    await showMode('violations');
  } catch (err) {
    showError(`Could not start Tactile Proof: ${err.message}. Serve this folder over HTTP (for example: python3 -m http.server 4173) so the ruleset and sample SVGs can load.`);
    $('verdictBadge').textContent = 'ERROR';
  }
}

init();
