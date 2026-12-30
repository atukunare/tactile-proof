// Run with: node --test
// Uses the Node built-in test runner (no dependencies).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { checkSvg, AREA_UNIT_MISMATCH_CODE } from '../src/checker.mjs';
import { parseSvgXml } from '../src/xml.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const ruleset = JSON.parse(readFileSync(join(ROOT, 'rules', 'bana2022.json'), 'utf8'));
const sampleA = readFileSync(join(ROOT, 'samples', 'file-31.svg'), 'utf8');
const sampleB = readFileSync(join(ROOT, 'samples', 'file-32.svg'), 'utf8');

const stripBBox = (f) => ({
  ruleId: f.ruleId,
  clause: f.clause,
  elementId: f.elementId,
  value: f.measured.value,
});

// ---------------------------------------------------------------------------
// 0. Ruleset integrity
// ---------------------------------------------------------------------------

test('ruleset v1 stores required fields for every rule and covers the frozen clause list', () => {
  const required = ['id', 'clause', 'severity', 'title', 'originalText', 'source'];
  for (const rule of ruleset.rules) {
    for (const key of required) {
      assert.ok(rule[key] !== undefined && rule[key] !== null && rule[key] !== '', `rule ${rule.id || '?'} missing ${key}`);
    }
    assert.ok(Object.prototype.hasOwnProperty.call(rule, 'thresholdMm'), `rule ${rule.id} missing thresholdMm key`);
    assert.ok(['fail', 'warn', 'not_checked'].includes(rule.severity), `rule ${rule.id} has invalid severity`);
    assert.ok(rule.source.document && rule.source.section, `rule ${rule.id} source incomplete`);
  }
  const ids = new Set(ruleset.rules.map((r) => r.id));
  for (const id of [
    'area-min-size',
    'primary-line-min-length',
    'dashed-line-dash-length',
    'locational-line-length',
    'lead-line-length',
    'lead-line-label-gap',
    'grid-line-spacing',
    'point-symbol-diameter',
    'point-symbol-spacing',
    'label-object-spacing',
    'label-clearance-in-texture',
    'not-checked-line-weight',
    'not-checked-line-break',
    'not-checked-braille-cell-dimensions',
    'not-checked-unsupported-element',
  ]) {
    assert.ok(ids.has(id), `ruleset missing frozen rule ${id}`);
  }
  // Area rule is warn-only by design (published unit ambiguity) — never fail.
  assert.equal(ruleset.rules.find((r) => r.id === 'area-min-size').severity, 'warn');
  assert.equal(ruleset.rules.find((r) => r.id === 'primary-line-min-length').thresholdMm.min, 12.5);
  assert.equal(ruleset.rules.find((r) => r.id === 'dashed-line-dash-length').thresholdMm.min, 6);
  assert.equal(ruleset.rules.find((r) => r.id === 'dashed-line-dash-length').thresholdMm.max, 10);
  assert.equal(ruleset.rules.find((r) => r.id === 'point-symbol-diameter').thresholdMm.min, 6);
  assert.equal(ruleset.rules.find((r) => r.id === 'point-symbol-spacing').thresholdMm.min, 3);
  assert.equal(ruleset.rules.find((r) => r.id === 'label-object-spacing').thresholdMm.min, 3);
  assert.equal(ruleset.rules.find((r) => r.id === 'label-object-spacing').thresholdMm.max, 6);
  assert.equal(ruleset.rules.find((r) => r.id === 'lead-line-label-gap').thresholdMm.min, 3);
  assert.equal(ruleset.rules.find((r) => r.id === 'lead-line-length').thresholdMm.min, 20);
  assert.equal(ruleset.rules.find((r) => r.id === 'lead-line-length').thresholdMm.max, 37.5);
  assert.equal(ruleset.rules.find((r) => r.id === 'grid-line-spacing').thresholdMm.min, 10);
  assert.equal(ruleset.rules.find((r) => r.id === 'label-clearance-in-texture').thresholdMm.min, 3);
});

// ---------------------------------------------------------------------------
// 1. Sample A — 6 intended fails + 2 warns (grid + lead-length), precision 100%
// ---------------------------------------------------------------------------

test('Sample A (file-31.svg, violations): catches every intended violation with exact measurements', () => {
  const report = checkSvg(sampleA, ruleset, { fileName: 'tactile-proof_sample-A_violations.svg' });

  assert.equal(report.status, 'NEEDS_FIXES');
  assert.equal(report.summary.fail, 6, 'exactly 6 intended FAILs');
  assert.equal(report.summary.warn, 2, 'grid warn + lead-length preferred-range warn');
  assert.equal(report.summary.notChecked, 3, 'three global not-checked items (no unsupported elements)');

  const fails = report.findings.filter((f) => f.severity === 'fail').map(stripBBox);
  assert.deepEqual(fails, [
    { ruleId: 'primary-line-min-length', clause: '3.4.3.2', elementId: 'v1-short-primary-line', value: 8 },
    { ruleId: 'dashed-line-dash-length', clause: '3.4.3.3', elementId: 'v2-short-dashes', value: 3 },
    { ruleId: 'lead-line-label-gap', clause: '3.4.3.6', elementId: 'v5-lead', value: 1.5 },
    { ruleId: 'point-symbol-diameter', clause: '3.4.3.11', elementId: 'v3-small-point', value: 4 },
    { ruleId: 'point-symbol-spacing', clause: '3.4.3.11', elementId: 'v3-small-point', value: 2 },
    { ruleId: 'label-object-spacing', clause: '3.4.3.12 / 5.10.5', elementId: 'v4-label', value: 1.5 },
  ]);

  const warns = report.findings.filter((f) => f.severity === 'warn').map(stripBBox);
  assert.deepEqual(warns, [
    { ruleId: 'lead-line-length', clause: '3.4.3.5', elementId: 'v5-lead', value: 10 },
    { ruleId: 'grid-line-spacing', clause: '3.4.3.9', elementId: 'grid', value: 6 },
  ]);

  // Passes that must NOT be flagged: 16 mm neighbour line and 20 mm v4 component.
  const passes = report.findings.filter((f) => f.severity === 'pass').map(stripBBox);
  assert.deepEqual(passes, [
    { ruleId: 'primary-line-min-length', clause: '3.4.3.2', elementId: 'v3-neighbour-line', value: 16 },
    { ruleId: 'primary-line-min-length', clause: '3.4.3.2', elementId: 'v4-component', value: 20 },
  ]);

  // v5 label is connected by a lead line → exempt from 3.4.3.12 (only 3.4.3.6 applies).
  assert.equal(report.findings.some((f) => f.ruleId === 'label-object-spacing' && f.elementId === 'v5-label'), false);

  // Every finding carries the structured fields required by the brief.
  for (const f of report.findings) {
    for (const key of ['id', 'elementId', 'clause', 'severity', 'measured', 'expected', 'message', 'bboxMm']) {
      assert.ok(Object.prototype.hasOwnProperty.call(f, key), `finding missing ${key}`);
    }
    assert.ok(f.measured && typeof f.measured.text === 'string');
    assert.ok(f.expected && typeof f.expected.text === 'string');
    if (f.severity !== 'not_checked') assert.ok(f.bboxMm && Number.isFinite(f.bboxMm.x), `bboxMm missing on ${f.id}`);
  }

  // Physical document facts
  assert.equal(report.document.widthMm, 140);
  assert.equal(report.document.heightMm, 100);
  assert.equal(report.document.mmPerUserUnit, 1);
  assert.equal(report.document.scaleAssumed, false);
  assert.equal(report.document.scaleConfirmed, true);
  assert.equal(report.scaleConfirmed, true);
  assert.equal(report.rulesEvaluated, report.summary.rulesEvaluated);
  assert.equal(report.summary.rulesEvaluated > 0, true);
});

// ---------------------------------------------------------------------------
// 2. Sample B — 0 Fail, 0 Warn, 0 false positives
// ---------------------------------------------------------------------------

test('Sample B (file-32.svg, pass): zero fails, zero warnings, zero false positives', () => {
  const report = checkSvg(sampleB, ruleset, { fileName: 'tactile-proof_sample-B_pass.svg' });

  assert.equal(report.status, 'PASS');
  assert.equal(report.document.scaleConfirmed, true);
  assert.equal(report.summary.fail, 0, 'no FAIL findings');
  assert.equal(report.summary.warn, 0, 'no WARN findings');
  assert.equal(report.findings.filter((f) => f.severity === 'fail' || f.severity === 'warn').length, 0);
  assert.equal(report.summary.notChecked, 3);

  const passes = report.findings.filter((f) => f.severity === 'pass').map(stripBBox);
  assert.deepEqual(passes, [
    { ruleId: 'primary-line-min-length', clause: '3.4.3.2', elementId: 'v1-primary-line', value: 15 },
    { ruleId: 'primary-line-min-length', clause: '3.4.3.2', elementId: 'v3-neighbour-line', value: 16 },
    { ruleId: 'primary-line-min-length', clause: '3.4.3.2', elementId: 'v4-component', value: 20 },
    { ruleId: 'dashed-line-dash-length', clause: '3.4.3.3', elementId: 'v2-dashes', value: 7 },
    { ruleId: 'lead-line-length', clause: '3.4.3.5', elementId: 'v5-lead', value: 22 },
    { ruleId: 'lead-line-label-gap', clause: '3.4.3.6', elementId: 'v5-lead', value: 3 },
    { ruleId: 'grid-line-spacing', clause: '3.4.3.9', elementId: 'grid', value: 10 },
    { ruleId: 'point-symbol-diameter', clause: '3.4.3.11', elementId: 'v3-point', value: 6 },
    { ruleId: 'point-symbol-spacing', clause: '3.4.3.11', elementId: 'v3-point', value: 3 },
    { ruleId: 'label-object-spacing', clause: '3.4.3.12 / 5.10.5', elementId: 'v4-label', value: 4 },
  ]);
  assert.equal(passes.length, 10);

  // All three not-checked items are explicit, never counted as Pass.
  const notChecked = report.findings.filter((f) => f.severity === 'not_checked');
  assert.deepEqual(
    notChecked.map((f) => f.ruleId),
    ['not-checked-line-break', 'not-checked-braille-cell-dimensions', 'not-checked-line-weight'],
  );
  for (const f of notChecked) assert.equal(f.severity, 'not_checked');
});

// ---------------------------------------------------------------------------
// 3. 3.4.3.1 Area rule → Warn only (published unit mismatch), never Fail
// ---------------------------------------------------------------------------

test('3.4.3.1 area mismatch produces Warn (never Fail) and attaches the ambiguity note', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <rect id="tiny-area" class="area" x="10" y="10" width="4" height="4"/>
    <rect id="big-area" class="area" x="30" y="10" width="12" height="12"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);

  assert.equal(report.status, 'PASS_WITH_WARNINGS', 'a warning never turns the overall result into NEEDS FIXES, but is not a clean PASS');
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.warn, 1);

  const tiny = report.findings.find((f) => f.ruleId === 'area-min-size' && f.elementId === 'tiny-area');
  assert.ok(tiny, 'tiny area finding exists');
  assert.equal(tiny.severity, 'warn', 'area must be WARN, never FAIL');
  assert.notEqual(tiny.severity, 'fail');
  assert.equal(tiny.clause, '3.4.3.1');
  assert.equal(tiny.measured.value, 4);
  assert.match(tiny.message, /1\/4 square inch/);
  assert.match(tiny.message, /6 square millimeters/);
  assert.match(tiny.message, /WARNING only, never FAIL/);
  assert.ok(tiny.note && /161 mm²/.test(tiny.note), 'finding carries the unit ambiguity note');

  const big = report.findings.find((f) => f.ruleId === 'area-min-size' && f.elementId === 'big-area');
  assert.equal(big.severity, 'pass');
  assert.equal(big.measured.value, 12);

  const note = report.notes.find((n) => n.code === AREA_UNIT_MISMATCH_CODE);
  assert.ok(note, 'report carries AREA_UNIT_MISMATCH note');
  assert.match(note.title, /3\.4\.3\.1/);
  assert.match(note.text, /1\/4 square inch/);
  assert.match(note.text, /6 square millimeters/);
  assert.match(note.text, /161 mm²/);
});

// ---------------------------------------------------------------------------
// 4. Unsupported elements → explicit not_checked entries, never silent Pass
// ---------------------------------------------------------------------------

test('unsupported elements (<image>, <filter>, <text>, curved <path>) produce not_checked entries', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="60mm" viewBox="0 0 80 60">
    <image id="photo" href="photo.png" x="5" y="5" width="20" height="20"/>
    <filter id="blur"><feGaussianBlur stdDeviation="2"/></filter>
    <text id="t1" x="10" y="50">Hello</text>
    <path id="curve" class="line" d="M 10 10 C 20 20 30 30 40 40"/>
    <line id="ok-line" class="line" x1="40" y1="10" x2="60" y2="10"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);

  assert.equal(report.summary.fail, 0);
  const notChecked = report.findings.filter((f) => f.severity === 'not_checked');
  const elementIds = notChecked.map((f) => f.elementId);
  for (const id of ['photo', 'blur', 't1', 'curve']) {
    assert.ok(elementIds.includes(id), `expected not_checked entry for ${id} (got ${elementIds.join(', ')})`);
  }
  // 3 global not-checked items + 4 unsupported elements
  assert.equal(report.summary.notChecked, 7);

  // Unsupported elements are never reported as pass.
  for (const id of ['photo', 'blur', 't1', 'curve']) {
    assert.equal(report.findings.some((f) => f.elementId === id && f.severity === 'pass'), false, `${id} must not be a pass`);
  }
  const curveFinding = report.findings.find((f) => f.elementId === 'curve');
  assert.equal(curveFinding.ruleId, 'not-checked-unsupported-element');
  assert.match(curveFinding.message, /curve/i);
  const imageFinding = report.findings.find((f) => f.elementId === 'photo');
  assert.match(imageFinding.message, /<image>/);

  // The measurable line is still checked and passes (20 mm ≥ 12.5 mm).
  const okLine = report.findings.find((f) => f.elementId === 'ok-line' && f.ruleId === 'primary-line-min-length');
  assert.equal(okLine.severity, 'pass');
  assert.equal(okLine.measured.value, 20);
});

// ---------------------------------------------------------------------------
// 5. Additional engine coverage (unit scaling, ticks, dasharray, texture, transform)
// ---------------------------------------------------------------------------

test('coordinates are converted to millimetres from width/height/viewBox', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="100mm" viewBox="0 0 280 200">
    <line id="borderline" class="line" x1="0" y1="10" x2="25" y2="10"/>
    <line id="too-short" class="line" x1="0" y1="30" x2="20" y2="30"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.document.mmPerUserUnit, 0.5);
  assert.equal(report.document.widthMm, 140);
  assert.equal(report.document.heightMm, 100);
  const pass = report.findings.find((f) => f.elementId === 'borderline' && f.ruleId === 'primary-line-min-length');
  assert.equal(pass.severity, 'pass');
  assert.equal(pass.measured.value, 12.5, '25 user units × 0.5 mm = 12.5 mm (boundary passes)');
  const fail = report.findings.find((f) => f.elementId === 'too-short' && f.ruleId === 'primary-line-min-length');
  assert.equal(fail.severity, 'fail');
  assert.equal(fail.measured.value, 10);
});

test('3.4.3.4 locational/clock tick lengths: warning outside standard', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line id="tick-ok" class="tick" x1="10" y1="10" x2="16" y2="10"/>
    <line id="tick-long" class="tick" x1="10" y1="20" x2="20" y2="20"/>
    <line id="clock-ok" class="tick clock" x1="10" y1="30" x2="15" y2="30"/>
    <line id="clock-bad" class="tick clock" x1="10" y1="40" x2="18" y2="40"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  const tickFindings = report.findings.filter((f) => f.ruleId === 'locational-line-length');
  const byId = Object.fromEntries(tickFindings.map((f) => [f.elementId, f]));
  assert.equal(report.summary.fail, 0, 'tick rule is warn-only');
  assert.equal(report.status, 'PASS_WITH_WARNINGS', 'warn-only file is PASS_WITH_WARNINGS, not PASS');
  assert.equal(byId['tick-ok'].severity, 'pass');
  assert.equal(byId['tick-long'].severity, 'warn');
  assert.equal(byId['tick-long'].measured.value, 10);
  assert.equal(byId['clock-ok'].severity, 'pass');
  assert.equal(byId['clock-bad'].severity, 'warn');
  assert.equal(byId['clock-bad'].measured.value, 8);
});

test('single <line stroke-dasharray> dash length is checked by 3.4.3.3', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line id="dashline" class="line" stroke-dasharray="4 2" x1="0" y1="20" x2="50" y2="20"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  const dash = report.findings.find((f) => f.ruleId === 'dashed-line-dash-length');
  assert.ok(dash);
  assert.equal(dash.severity, 'fail');
  assert.equal(dash.measured.value, 4);
  assert.equal(dash.elementId, 'dashline');
  // Overall primary-line length (50 mm) still passes.
  assert.equal(report.findings.find((f) => f.ruleId === 'primary-line-min-length').severity, 'pass');
});

test('3.4.3.13 label clearance inside a textured area', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <rect id="tex" class="area texture" x="10" y="10" width="40" height="30"/>
    <rect id="lbl-inside" class="lbl" data-label-for="tex" x="11" y="20" width="10" height="6"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  const clearance = report.findings.find((f) => f.ruleId === 'label-clearance-in-texture' && f.elementId === 'lbl-inside');
  assert.ok(clearance);
  assert.equal(clearance.severity, 'fail');
  assert.equal(clearance.measured.value, 1);
  assert.equal(clearance.clause, '3.4.3.13');
});

test('transform attributes are reported as not_checked instead of guessed', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <g transform="translate(10 10)"><line id="moved" class="line" x1="0" y1="0" x2="5" y2="0"/></g>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  const nc = report.findings.find((f) => f.elementId === 'moved' || f.ruleId === 'not-checked-unsupported-element' || /transform/.test(f.message));
  assert.ok(report.findings.some((f) => f.severity === 'not_checked' && /transform/.test(f.message)));
  assert.equal(report.findings.some((f) => f.elementId === 'moved' && f.severity === 'pass'), false);
  assert.ok(nc || report.summary.notChecked >= 4);
});

test('non-SVG input throws a readable error', () => {
  assert.throws(() => checkSvg('<html><body>not svg</body></html>', ruleset), /not an SVG/i);
  assert.throws(() => checkSvg('   ', ruleset), /empty/i);
  assert.throws(() => checkSvg('<svg><line></svg>', ruleset), /parse error/i);
});

// ---------------------------------------------------------------------------
// 6. P0-1 preserveAspectRatio — scale matches the real browser CTM
// ---------------------------------------------------------------------------

test('preserveAspectRatio default xMidYMid meet: 140mm×60mm viewBox 100×100, 10-unit line → 6.0 mm FAIL', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="60mm" viewBox="0 0 100 100">
    <line id="short" x1="0" y1="20" x2="10" y2="20" stroke="black"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);

  assert.equal(report.document.scaleConfirmed, true);
  assert.equal(report.document.meetOrSlice, 'meet');
  assert.equal(report.document.align, 'xMidYMid');
  assert.equal(report.document.scaleX, 0.6);
  assert.equal(report.document.scaleY, 0.6);
  // meet centers the 60×60 mm content within the 140×60 mm viewport.
  assert.equal(report.document.offsetXMm, 40);
  assert.equal(report.document.offsetYMm, 0);
  assert.equal(report.document.widthMm, 140);
  assert.equal(report.document.heightMm, 60);

  const f = report.findings.find((x) => x.ruleId === 'primary-line-min-length' && x.elementId === 'short');
  assert.ok(f);
  assert.equal(f.severity, 'fail', '6.0 mm is below the 12.5 mm minimum');
  assert.equal(f.measured.value, 6);
  assert.equal(f.bboxMm.x, 40, 'bbox lands at the centered x offset');
  assert.equal(report.status, 'NEEDS_FIXES');
});

test('preserveAspectRatio slice uses max scale; none uses non-uniform axis scales', () => {
  const sliceSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="60mm" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
    <line id="h" x1="0" y1="20" x2="10" y2="20" stroke="black"/>
  </svg>`;
  const slice = checkSvg(sliceSvg, ruleset);
  assert.equal(slice.document.scaleX, 1.4, 'slice → max(1.4, 0.6)');
  assert.equal(slice.document.scaleY, 1.4);
  assert.equal(slice.document.offsetXMm, 0);
  assert.equal(slice.document.offsetYMm, -40);
  const hSlice = slice.findings.find((x) => x.ruleId === 'primary-line-min-length' && x.elementId === 'h');
  assert.equal(hSlice.measured.value, 14);
  assert.equal(hSlice.severity, 'pass');
  assert.ok(slice.notes.some((nt) => nt.code === 'VIEWBOX_SLICE'));

  const noneSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="60mm" viewBox="0 0 100 100" preserveAspectRatio="none">
    <line id="h" x1="0" y1="20" x2="10" y2="20" stroke="black"/>
    <line id="v" x1="50" y1="0" x2="50" y2="10" stroke="black"/>
  </svg>`;
  const none = checkSvg(noneSvg, ruleset);
  assert.equal(none.document.scaleX, 1.4);
  assert.equal(none.document.scaleY, 0.6);
  const hNone = none.findings.find((x) => x.ruleId === 'primary-line-min-length' && x.elementId === 'h');
  const vNone = none.findings.find((x) => x.ruleId === 'primary-line-min-length' && x.elementId === 'v');
  assert.equal(hNone.measured.value, 14, 'horizontal 10 units × 1.4 = 14 mm');
  assert.equal(hNone.severity, 'pass');
  assert.equal(vNone.measured.value, 6, 'vertical 10 units × 0.6 = 6 mm (true transformed vector)');
  assert.equal(vNone.severity, 'fail');
  assert.ok(none.notes.some((nt) => nt.code === 'NON_UNIFORM_SCALE'));
});

test('preserveAspectRatio xMinYMin meet aligns at the origin (no offset)', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="60mm" viewBox="0 0 100 100" preserveAspectRatio="xMinYMin meet">
    <line id="h" x1="0" y1="20" x2="10" y2="20" stroke="black"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.document.offsetXMm, 0);
  assert.equal(report.document.offsetYMm, 0);
  const f = report.findings.find((x) => x.ruleId === 'primary-line-min-length' && x.elementId === 'h');
  assert.equal(f.measured.value, 6);
  assert.equal(f.bboxMm.x, 0);
});

// ---------------------------------------------------------------------------
// 7. P0-2 4-state status
// ---------------------------------------------------------------------------

test('unitless SVG (no physical size) → REVIEW_REQUIRED with scaleConfirmed false', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <line id="good" class="line" x1="0" y1="20" x2="40" y2="20"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.rulesEvaluated > 0, true);
  assert.equal(report.document.scaleConfirmed, false);
  assert.equal(report.scaleConfirmed, false);
  assert.equal(report.document.scaleAssumed, true);
  assert.ok(report.notes.some((n) => n.code === 'SCALE_ASSUMED'));
  assert.equal(report.status, 'REVIEW_REQUIRED', 'assumed scale can never produce an overall PASS');
});

test('empty, curve-only, and text-only SVGs → REVIEW_REQUIRED (rulesEvaluated 0)', () => {
  const empty = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60"></svg>`;
  const rEmpty = checkSvg(empty, ruleset);
  assert.equal(rEmpty.summary.rulesEvaluated, 0);
  assert.equal(rEmpty.summary.fail, 0);
  assert.equal(rEmpty.status, 'REVIEW_REQUIRED');

  const curve = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <path class="line" d="M 10 10 C 20 20 30 30 40 40"/>
  </svg>`;
  const rCurve = checkSvg(curve, ruleset);
  assert.equal(rCurve.summary.rulesEvaluated, 0);
  assert.equal(rCurve.summary.fail, 0);
  assert.equal(rCurve.status, 'REVIEW_REQUIRED');

  const textOnly = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <text x="10" y="30">Hello</text>
  </svg>`;
  const rText = checkSvg(textOnly, ruleset);
  assert.equal(rText.summary.rulesEvaluated, 0);
  assert.equal(rText.summary.fail, 0);
  assert.equal(rText.status, 'REVIEW_REQUIRED');
});

test('failures win even with unconfirmed scale; clean confirmed files are PASS', () => {
  const unitlessBad = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <line id="short" class="line" x1="0" y1="20" x2="10" y2="20"/>
  </svg>`;
  assert.equal(checkSvg(unitlessBad, ruleset).status, 'NEEDS_FIXES');

  const clean = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line id="ok" class="line" x1="10" y1="20" x2="40" y2="20"/>
  </svg>`;
  const rClean = checkSvg(clean, ruleset);
  assert.equal(rClean.status, 'PASS');
  assert.equal(rClean.summary.rulesEvaluated > 0, true);
});

// ---------------------------------------------------------------------------
// 8. P1-4 strict XML parsing
// ---------------------------------------------------------------------------

test('strict XML rejects unquoted attributes, duplicate attributes, bad namespaces, and invalid roots', () => {
  const unquoted = `<svg xmlns="http://www.w3.org/2000/svg" width=100mm height="60mm" viewBox="0 0 100 60">
    <line class="line" x1="0" y1="20" x2="30" y2="20"/>
  </svg>`;
  assert.throws(() => checkSvg(unquoted, ruleset), /parse error/i);
  assert.throws(() => checkSvg(unquoted, ruleset), /unquoted attribute/i);

  const duplicate = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line class="line" x1="0" y1="20" x2="30" y2="20"/>
  </svg>`;
  assert.throws(() => checkSvg(duplicate, ruleset), /duplicate attribute/i);

  const dupOnShape = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line class="line" x1="0" x1="5" y1="20" x2="30" y2="20"/>
  </svg>`;
  assert.throws(() => checkSvg(dupOnShape, ruleset), /duplicate attribute/i);

  const noValue = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line class="line" x1="0" y1="20" x2="30" y2="20" stroke-linecap/>
  </svg>`;
  assert.throws(() => checkSvg(noValue, ruleset), /has no value/i);

  const unbound = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <foo:line x1="0" y1="20" x2="30" y2="20"/>
  </svg>`;
  assert.throws(() => checkSvg(unbound, ruleset), /unbound namespace prefix/i);

  const badAttrPrefix = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line class="line" x1="0" y1="20" x2="30" y2="20" foo:bar="1"/>
  </svg>`;
  assert.throws(() => checkSvg(badAttrPrefix, ruleset), /unbound namespace prefix/i);

  const badRoot = `<html xmlns="http://www.w3.org/1999/xhtml"><body>no</body></html>`;
  assert.throws(() => checkSvg(badRoot, ruleset), /not an SVG/i);

  const wrongNs = `<svg xmlns="http://example.com/not-svg" width="100mm" height="60mm" viewBox="0 0 100 60"></svg>`;
  assert.throws(() => checkSvg(wrongNs, ruleset), /not an SVG/i);

  const unknownEntity = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <title>a&nbsp;b</title>
    <line class="line" x1="0" y1="20" x2="30" y2="20"/>
  </svg>`;
  assert.throws(() => checkSvg(unknownEntity, ruleset), /unknown entity/i);

  // Well-formed declarations stay valid.
  const namespaced = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100mm" height="60mm" viewBox="0 0 100 60">
    <title>T &amp; U</title>
    <line class="line" x1="0" y1="20" x2="30" y2="20"/>
  </svg>`;
  const ok = checkSvg(namespaced, ruleset);
  assert.equal(ok.status, 'PASS');
});

// ---------------------------------------------------------------------------
// 9. P1-5 hidden elements are excluded, never false FAIL
// ---------------------------------------------------------------------------

test('hidden elements (display:none, visibility:hidden, opacity:0, hidden parent <g>) never fail', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line id="hidden-style" class="line" x1="0" y1="10" x2="3" y2="10" style="display:none"/>
    <line id="hidden-attr" class="line" x1="0" y1="20" x2="3" y2="20" display="none"/>
    <line id="hidden-vis" class="line" x1="0" y1="30" x2="3" y2="30" visibility="hidden"/>
    <line id="hidden-op" class="line" x1="0" y1="40" x2="3" y2="40" opacity="0"/>
    <line id="hidden-op-style" class="line" x1="0" y1="45" x2="3" y2="45" style="stroke:#000; opacity: 0"/>
    <g id="hidden-group" style="display:none">
      <line id="hidden-child" class="line" x1="0" y1="50" x2="3" y2="50"/>
      <circle id="hidden-dot" class="pt" cx="10" cy="50" r="1"/>
    </g>
    <g id="hidden-group-attr" visibility="hidden"><line id="hidden-child-2" class="line" x1="0" y1="55" x2="3" y2="55"/></g>
    <line id="visible-good" class="line" x1="10" y1="35" x2="40" y2="35"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);

  assert.equal(report.summary.fail, 0, 'hidden geometry must not produce FAIL findings');
  assert.equal(report.summary.warn, 0);
  const hiddenIds = ['hidden-style', 'hidden-attr', 'hidden-vis', 'hidden-op', 'hidden-op-style', 'hidden-child', 'hidden-dot', 'hidden-child-2'];
  for (const id of hiddenIds) {
    assert.equal(report.findings.some((f) => f.elementId === id), false, `${id} must not appear in findings`);
  }
  const good = report.findings.find((f) => f.ruleId === 'primary-line-min-length' && f.elementId === 'visible-good');
  assert.equal(good.severity, 'pass');
  assert.equal(good.measured.value, 30);

  const hiddenFinding = report.findings.find((f) => f.severity === 'not_checked' && f.elementId === 'hidden-elements');
  assert.ok(hiddenFinding, 'single transparent not-checked note recorded');
  assert.match(hiddenFinding.message, /Hidden elements excluded from measurement/);
  assert.equal(report.summary.notChecked, 4, '3 global + 1 hidden-elements note');
  assert.equal(report.status, 'PASS');
  assert.equal(report.document.hiddenElementCount, 7, '5 hidden shapes + 2 hidden <g> elements (their children are skipped with them)');
});

// ---------------------------------------------------------------------------
// 10. v3 — 7 general-SVG edge cases (units, CSS transform, root style size, stylesheet, visibility, namespace, illegal XML chars)
// ---------------------------------------------------------------------------

test('v3 case 1: unit-suffixed child geometry (% / mm) is not_checked → REVIEW_REQUIRED, never false PASS/FAIL', () => {
  // Repro: 10mm page, 20-unit viewBox, line with x2="100%" would look like 50 mm PASS if stripped.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 20 20">
    <line id="pct-line" x1="0" y1="10" x2="100%" y2="10" stroke="black"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.pass, 0);
  assert.equal(report.unsupportedFeaturesPresent, true);
  assert.ok(report.unsupportedFeatureCodes.includes('UNSUPPORTED_GEOMETRY_UNIT'));
  const nc = report.findings.find((f) => f.elementId === 'pct-line');
  assert.ok(nc, 'unit-suffixed line gets a not_checked entry');
  assert.equal(nc.severity, 'not_checked');
  assert.equal(nc.note, 'UNSUPPORTED_GEOMETRY_UNIT');
  assert.match(nc.message, /unit suffix/);
  assert.ok(report.notes.some((n) => n.code === 'UNSUPPORTED_GEOMETRY_UNIT'));
  assert.equal(report.findings.some((f) => f.elementId === 'pct-line' && f.severity === 'pass'), false);

  // mm / px / em on any shape attribute is guarded the same way.
  const mmSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">
    <line id="mm-line" x1="0" y1="5" x2="10mm" y2="5" stroke="black"/>
    <circle id="px-dot" class="pt" cx="5" cy="15" r="3px"/>
    <rect id="em-rect" class="area" x="1" y="1" width="2em" height="2em"/>
  </svg>`;
  const r2 = checkSvg(mmSvg, ruleset);
  assert.equal(r2.status, 'REVIEW_REQUIRED');
  assert.equal(r2.summary.pass, 0);
  for (const id of ['mm-line', 'px-dot', 'em-rect']) {
    const f = r2.findings.find((x) => x.elementId === id);
    assert.ok(f && f.severity === 'not_checked' && f.note === 'UNSUPPORTED_GEOMETRY_UNIT', `${id} not_checked`);
  }

  // points / path d / stroke-dasharray / stroke-width suffixes too.
  const miscSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <polyline id="pts" class="line" points="0,0 5mm,0"/>
    <path id="path-pct" class="line" d="M0 0 L50% 0"/>
    <line id="dash-mm" class="line" stroke-dasharray="6mm 3" x1="0" y1="30" x2="50" y2="30"/>
    <line id="sw-px" class="line" stroke-width="2px" x1="0" y1="40" x2="50" y2="40"/>
  </svg>`;
  const r3 = checkSvg(miscSvg, ruleset);
  assert.equal(r3.status, 'REVIEW_REQUIRED');
  assert.equal(r3.summary.fail, 0);
  for (const id of ['pts', 'path-pct', 'dash-mm', 'sw-px']) {
    const f = r3.findings.find((x) => x.elementId === id);
    assert.ok(f && f.severity === 'not_checked' && f.note === 'UNSUPPORTED_GEOMETRY_UNIT', `${id} not_checked`);
  }
});

test('v3 case 2: CSS transform in inline style is not_checked → REVIEW_REQUIRED, never false PASS', () => {
  // Repro: 20×20 mm viewBox 0 0 100 100, 100u line with style="transform:scale(.1)" → ~2 mm actual.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
    <line id="scaled" x1="0" y1="10" x2="100" y2="10" stroke="black" style="transform:scale(.1)"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.summary.pass, 0);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.unsupportedFeaturesPresent, true);
  const nc = report.findings.find((f) => f.elementId === 'scaled');
  assert.ok(nc);
  assert.equal(nc.severity, 'not_checked');
  assert.equal(nc.note, 'UNSUPPORTED_CSS_TRANSFORM');
  assert.match(nc.message, /CSS transform/i);
  assert.ok(report.notes.some((n) => n.code === 'UNSUPPORTED_CSS_TRANSFORM'));
  assert.equal(report.findings.some((f) => f.elementId === 'scaled' && f.severity === 'pass'), false);

  // translate/rotate/scale/transform-origin in inline style on a group + child also guarded.
  const groupSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
    <g id="moved" style="translate: 5px 5px"><line id="child" x1="0" y1="0" x2="100" y2="0" stroke="black"/></g>
    <line id="rot" x1="0" y1="50" x2="100" y2="50" stroke="black" style="transform-origin:center; rotate: 30deg"/>
  </svg>`;
  const r2 = checkSvg(groupSvg, ruleset);
  assert.equal(r2.status, 'REVIEW_REQUIRED');
  assert.equal(r2.summary.pass, 0);
  assert.equal(r2.findings.find((f) => f.elementId === 'moved').severity, 'not_checked');
  assert.equal(r2.findings.find((f) => f.elementId === 'rot').severity, 'not_checked');
});

test('v3 case 3: root <svg> inline style sizing → scaleConfirmed false + UNSUPPORTED_ROOT_STYLE_SIZE + REVIEW_REQUIRED', () => {
  // Repro: style width:5mm;height:5mm overrides width="20mm" height="20mm" (actual print 5 mm).
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="width:5mm;height:5mm" width="20mm" height="20mm" viewBox="0 0 100 100">
    <line id="ten-u" x1="0" y1="10" x2="10" y2="10" stroke="black"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.scaleConfirmed, false);
  assert.equal(report.document.scaleConfirmed, false);
  assert.equal(report.unsupportedFeaturesPresent, true);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.pass, 0, 'no false PASS measured from the overridden width/height attributes');
  assert.ok(report.notes.some((n) => n.code === 'UNSUPPORTED_ROOT_STYLE_SIZE'));
  const nc = report.findings.find((f) => f.note === 'UNSUPPORTED_ROOT_STYLE_SIZE');
  assert.ok(nc);
  assert.equal(nc.severity, 'not_checked');
  assert.match(nc.message, /inline style/);

  // min-width / max-height alone also triggers the guard.
  const minSvg = `<svg xmlns="http://www.w3.org/2000/svg" style="max-height:8mm" width="20mm" height="20mm" viewBox="0 0 100 100">
    <line id="l" x1="0" y1="10" x2="100" y2="10" stroke="black"/>
  </svg>`;
  const r2 = checkSvg(minSvg, ruleset);
  assert.equal(r2.status, 'REVIEW_REQUIRED');
  assert.equal(r2.scaleConfirmed, false);
  assert.ok(r2.notes.some((n) => n.code === 'UNSUPPORTED_ROOT_STYLE_SIZE'));
});

test('v3 case 4: <style> stylesheet with display:none → no false FAIL, REVIEW_REQUIRED + UNSUPPORTED_STYLESHEET', () => {
  // Repro: .hidden{display:none} hides a 1u line that would otherwise FAIL.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60">
    <style>.hidden{display:none}</style>
    <line id="hidden-by-css" class="hidden" x1="0" y1="10" x2="1" y2="10" stroke="black"/>
    <line id="valid-line" class="line" x1="10" y1="30" x2="40" y2="30" stroke="black"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.status, 'REVIEW_REQUIRED');
  assert.equal(report.summary.fail, 0, 'the stylesheet-hidden line must not produce a false FAIL');
  assert.equal(report.summary.pass, 0, 'elements styled by the unevaluated stylesheet are not passed');
  assert.equal(report.unsupportedFeaturesPresent, true);
  assert.ok(report.unsupportedFeatureCodes.includes('UNSUPPORTED_STYLESHEET'));
  assert.ok(report.notes.some((n) => n.code === 'UNSUPPORTED_STYLESHEET'));
  const nc = report.findings.find((f) => f.severity === 'not_checked' && f.note === 'UNSUPPORTED_STYLESHEET');
  assert.ok(nc, 'explicit stylesheet not_checked item');
  assert.match(nc.message, /stylesheet cascade is not evaluated/i);
  assert.equal(report.findings.some((f) => f.elementId === 'hidden-by-css'), false);

  // A stylesheet rule that only paints (stroke/fill) stays benign — Sample A/B rely on this.
  const paintOnly = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <style>.line{stroke:#000;stroke-width:1.2;fill:none}</style>
    <line id="ok" class="line" x1="10" y1="30" x2="40" y2="30"/>
  </svg>`;
  const rBenign = checkSvg(paintOnly, ruleset);
  assert.equal(rBenign.status, 'PASS');
  assert.equal(rBenign.summary.pass, 1);

  // <?xml-stylesheet?> is treated as an external, unevaluated stylesheet.
  const ext = `<?xml-stylesheet type="text/css" href="style.css"?>
  <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
    <line id="ok" class="line" x1="10" y1="30" x2="40" y2="30"/>
  </svg>`;
  const rExt = checkSvg(ext, ruleset);
  assert.equal(rExt.status, 'REVIEW_REQUIRED');
  assert.ok(rExt.notes.some((n) => n.code === 'UNSUPPORTED_STYLESHEET'));
});

test('v3 case 5: visibility="visible" child overrides hidden ancestor and IS measured (0.2 mm FAIL)', () => {
  // Repro: <g visibility="hidden"><line visibility="visible" x2="1"/></g> + valid 100u line.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
    <g visibility="hidden">
      <line id="revealed" visibility="visible" x1="0" y1="0" x2="1" y2="0" stroke="black"/>
    </g>
    <line id="valid-line" x1="0" y1="50" x2="100" y2="50" stroke="black"/>
  </svg>`;
  const report = checkSvg(svg, ruleset);
  assert.equal(report.status, 'NEEDS_FIXES');
  assert.equal(report.summary.fail, 1);
  const fail = report.findings.find((f) => f.ruleId === 'primary-line-min-length' && f.elementId === 'revealed');
  assert.ok(fail, 'the visibility-overridden child is measured');
  assert.equal(fail.severity, 'fail');
  assert.equal(fail.measured.value, 0.2);
  const ok = report.findings.find((f) => f.ruleId === 'primary-line-min-length' && f.elementId === 'valid-line');
  assert.equal(ok.severity, 'pass');
  assert.equal(ok.measured.value, 20);
  // A visibility:hidden element with NO visible override is still excluded.
  const plainHidden = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
    <g visibility="hidden"><line id="still-hidden" x1="0" y1="0" x2="1" y2="0" stroke="black"/></g>
    <line id="valid-line" x1="0" y1="50" x2="100" y2="50" stroke="black"/>
  </svg>`;
  const r2 = checkSvg(plainHidden, ruleset);
  assert.equal(r2.summary.fail, 0);
  assert.equal(r2.status, 'PASS');
  assert.equal(r2.findings.some((f) => f.elementId === 'still-hidden'), false);
  // display:none cannot be overridden by a visible child (subtree stays hidden).
  const displayNone = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
    <g style="display:none"><line id="nope" visibility="visible" x1="0" y1="0" x2="1" y2="0" stroke="black"/></g>
    <line id="valid-line" x1="0" y1="50" x2="100" y2="50" stroke="black"/>
  </svg>`;
  const r3 = checkSvg(displayNone, ruleset);
  assert.equal(r3.summary.fail, 0);
  assert.equal(r3.findings.some((f) => f.elementId === 'nope'), false);
});

test('v3 case 6: root <svg> without the SVG namespace is rejected by parseSvgXml', () => {
  const noXmlns = `<svg width="20mm" height="20mm" viewBox="0 0 20 20">
    <line x1="0" y1="10" x2="20" y2="10" stroke="black"/>
  </svg>`;
  assert.throws(() => parseSvgXml(noXmlns), /not an SVG/i);
  assert.throws(() => parseSvgXml(noXmlns), /namespace/i);
  assert.throws(() => checkSvg(noXmlns, ruleset), /not an SVG/i);
  const emptyXmlns = `<svg xmlns="" width="20mm" height="20mm" viewBox="0 0 20 20"><line x1="0" y1="0" x2="20" y2="0"/></svg>`;
  assert.throws(() => parseSvgXml(emptyXmlns), /not an SVG/i);
  const prefixed = `<s:svg xmlns:s="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">
    <s:line x1="0" y1="10" x2="20" y2="10" stroke="black"/>
  </s:svg>`;
  const root = parseSvgXml(prefixed);
  assert.equal(root.localName, 'svg');
  const report = checkSvg(prefixed, ruleset);
  assert.equal(report.status, 'PASS');
});

test('v3 case 7: XML 1.0 illegal characters and character references (&#0;, &#x0;, raw controls) are rejected', () => {
  const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">${body}<line x1="0" y1="10" x2="20" y2="10" stroke="black"/></svg>`;
  for (const ref of ['&#0;', '&#x0;', '&#1;', '&#xB;', '&#XC;', '&#x1F;', '&#xD800;', '&#xFFFE;', '&#x110000;']) {
    const svg = wrap(`<text>${ref}</text>`);
    assert.throws(() => parseSvgXml(svg), /not allowed in XML 1\.0/i, `${ref} must be rejected`);
    assert.throws(() => checkSvg(svg, ruleset), /parse error/i);
  }
  // Raw control characters in text / attributes are rejected too.
  for (const ch of ['\u0000', '\u0008', '\u000B', '\u000C', '\u000E', '\u001F']) {
    assert.throws(() => parseSvgXml(wrap(`<text>${ch}</text>`)), /not allowed in XML 1\.0/i);
  }
  assert.throws(() => parseSvgXml(`<svg xmlns="http://www.w3.org/2000/svg" id="a\u0001b"/>`), /not allowed in XML 1\.0/i);
  // Valid XML characters and references remain accepted.
  const valid = wrap('<text>&#9;&#xA;&#xD;&#x20;&#xD7FF;&#xE000;&#x10000;</text>');
  assert.equal(parseSvgXml(valid).localName, 'svg');
});

