// Tactile Proof — deterministic BANA 2022 pre-flight checker.
// Pure ES module: no DOM, no Node APIs, no network, no LLM. Runs identically
// under `node --test` and in the browser UI.

import { parseSvgXml, textContent, findFirst } from './xml.mjs';
import * as G from './geometry.mjs';

export const TOOL = { name: 'Tactile Proof', version: '0.1.0' };
export const AREA_UNIT_MISMATCH_CODE = 'AREA_UNIT_MISMATCH';

const EPS = 1e-6;

const SKIP_TAGS = new Set(['title', 'desc', 'metadata', 'style']);

const UNSUPPORTED_TAGS = {
  image: 'Raster <image> content has no measurable tactile geometry and is not analyzed in v1.',
  text: '<text> elements are screen text, not tactile components, and are not analyzed in v1.',
  tspan: '<tspan> text is not analyzed in v1.',
  textPath: '<textPath> text is not analyzed in v1.',
  use: '<use> references are not resolved in v1; the referenced geometry is not measured.',
  foreignObject: '<foreignObject> content is not SVG geometry and is not analyzed in v1.',
  filter: '<filter> effects are not analyzed in v1.',
  pattern: '<pattern> fills are not analyzed in v1.',
  mask: '<mask> effects are not analyzed in v1.',
  clipPath: '<clipPath> clipping is not analyzed in v1.',
  marker: '<marker> elements are not analyzed in v1.',
  symbol: '<symbol> definitions are not drawn geometry and are not analyzed in v1.',
  switch: '<switch> conditional content is not analyzed in v1.',
  svg: 'Nested <svg> viewports are not analyzed in v1.',
  script: '<script> is never executed by the report preview and carries no tactile geometry; it is ignored by the checker.',
  animate: 'Animation elements are not analyzed in v1.',
  set: 'Animation elements are not analyzed in v1.',
  animateTransform: 'Animation elements are not analyzed in v1.',
  animateMotion: 'Animation elements are not analyzed in v1.',
};

const GLOBAL_NOT_CHECKED_RULES = [
  'not-checked-line-weight',
  'not-checked-line-break',
  'not-checked-braille-cell-dimensions',
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function tokenList(value) {
  return String(value ?? '').split(/[\s,]+/).filter(Boolean);
}

function lowerTokens(value) {
  return tokenList(value).map((t) => t.toLowerCase());
}

function parseRuleTokens(attrs) {
  return tokenList(attrs['data-rule']);
}

// Exact clause match: "3.4.3.1" must not match "3.4.3.11" / "3.4.3.12" / "3.4.3.13".
// Tokens may combine clauses with a slash (e.g. "3.4.3.12/5.10.5").
function ruleHas(ruleToks, clause) {
  return ruleToks.some((t) => t.split('/').some((part) => part.trim() === clause));
}

function hasAnyClass(classes, wanted) {
  return wanted.some((w) => classes.includes(w));
}

// ---------------------------------------------------------------------------
// Hidden-element detection (P1-5)
// Elements hidden by display:none, visibility:hidden, or opacity:0 (attribute
// or inline style) are not rendered in the printed output, so they must never
// produce false FAIL findings. Descendants of a hidden group inherit the state.
// ---------------------------------------------------------------------------

function parseInlineStyle(style) {
  const out = {};
  if (!style) return out;
  for (const part of String(style).split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const value = part.slice(idx + 1).trim().toLowerCase();
    if (key) out[key] = value;
  }
  return out;
}

// display:none and opacity:0 cannot be undone by a descendant, so the whole
// subtree is invisible. visibility is different: it is inherited but a
// descendant can override it back to visibility="visible" — so hidden-visibility
// subtrees are still traversed to find overrides (v3 case 5).
function isNonOverridableHidden(node) {
  const attrs = (node && node.attrs) || {};
  const st = parseInlineStyle(attrs.style);
  const display = String(st.display ?? attrs.display ?? '').trim().toLowerCase();
  if (display === 'none') return true;
  const opacityRaw = st.opacity ?? attrs.opacity;
  if (opacityRaw !== undefined && String(opacityRaw).trim() !== '') {
    const op = parseFloat(opacityRaw);
    if (Number.isFinite(op) && op <= 0) return true;
  }
  return false;
}

// Returns the element's own visibility value, or null when it inherits.
function ownVisibility(node) {
  const attrs = (node && node.attrs) || {};
  const st = parseInlineStyle(attrs.style);
  const raw = st.visibility ?? attrs.visibility;
  if (raw === undefined || raw === null) return null;
  let v = String(raw).trim().toLowerCase();
  if (!v) return null;
  if (v === 'inherit' || v === 'unset' || v === 'revert') return null;
  if (v === 'initial') v = 'visible';
  return v;
}

function isVisibilityHidden(value) {
  return value === 'hidden' || value === 'collapse';
}

// ---------------------------------------------------------------------------
// v3 inline-style guards
// ---------------------------------------------------------------------------

const CSS_TRANSFORM_KEYS = new Set([
  'transform', 'transform-origin', 'translate', 'rotate', 'scale',
  '-webkit-transform', '-webkit-transform-origin', '-ms-transform',
]);

function inlineStyleTransformKey(style) {
  if (!style) return null;
  const st = parseInlineStyle(style);
  for (const key of Object.keys(st)) {
    if (CSS_TRANSFORM_KEYS.has(key)) return key;
  }
  return null;
}

const ROOT_STYLE_SIZE_KEYS = ['width', 'height', 'min-width', 'max-width', 'min-height', 'max-height'];

// ---------------------------------------------------------------------------
// v3 geometry-unit guard: child geometry attributes must be plain user-unit numbers.
// Any unit suffix (%, mm, cm, in, pt, pc, px, em, ex, ...) makes the measurement
// unreliable, so the element is reported Not Checked instead of stripping the suffix.
// ---------------------------------------------------------------------------

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const PATH_UNIT_RE = /(?:^|[^a-zA-Z])[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*(?:mm|cm|in|pt|pc|px|em|ex|ch|rem|vw|vh|vmin|vmax|q)(?![a-zA-Z0-9.+-])/i;

function attrHasUnit(raw) {
  const s = String(raw).trim();
  if (!s) return false;
  return !NUMBER_RE.test(s);
}

function geometryUnitIssue(tag, attrs) {
  const check = (names) => {
    for (const n of names) {
      if (attrs[n] !== undefined && attrHasUnit(attrs[n])) return `${n}="${attrs[n]}"`;
    }
    return null;
  };
  let issue = null;
  if (tag === 'line') issue = check(['x1', 'y1', 'x2', 'y2']);
  else if (tag === 'rect') issue = check(['x', 'y', 'width', 'height', 'rx', 'ry']);
  else if (tag === 'circle') issue = check(['cx', 'cy', 'r']);
  else if (tag === 'ellipse') issue = check(['cx', 'cy', 'rx', 'ry']);
  else if (tag === 'polygon' || tag === 'polyline') {
    const raw = attrs.points;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      const toks = String(raw).trim().split(/[\s,]+/).filter(Boolean);
      if (toks.some((t) => !NUMBER_RE.test(t))) issue = `points="${raw}"`;
    }
  } else if (tag === 'path') {
    const d = attrs.d;
    if (d && (String(d).includes('%') || PATH_UNIT_RE.test(String(d)))) issue = `d="${d}"`;
  }
  if (issue) return issue;
  const dash = attrs['stroke-dasharray'];
  if (dash !== undefined && String(dash).trim() !== '' && String(dash).trim().toLowerCase() !== 'none') {
    const toks = String(dash).trim().split(/[\s,]+/).filter(Boolean);
    if (toks.some((t) => !NUMBER_RE.test(t))) return `stroke-dasharray="${dash}"`;
  }
  if (attrs['stroke-width'] !== undefined && attrHasUnit(attrs['stroke-width'])) {
    return `stroke-width="${attrs['stroke-width']}"`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// v3 stylesheet guard: <style> blocks and <?xml-stylesheet?> are not cascade-evaluated.
// Rules that only paint (stroke, fill, stroke-width, ...) are harmless; rules that
// can change visibility, geometry, transforms, effects, or line dash patterns make
// the document's measurements untrustworthy → skip measurement + REVIEW_REQUIRED.
// ---------------------------------------------------------------------------

const STYLESHEET_CRITICAL_PROPS = new Set([
  'display', 'visibility', 'opacity',
  'transform', 'transform-origin', 'translate', 'rotate', 'scale',
  'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
  'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points',
  'filter', 'mask', 'clip-path', 'marker', 'marker-start', 'marker-mid', 'marker-end',
  'animation', 'animation-name', 'transition',
]);

function parseCssDecls(body) {
  const out = {};
  for (const part of String(body).split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim().toLowerCase().replace(/\s*!important\s*$/, '');
    if (prop) out[prop] = val;
  }
  return out;
}

function parseCssRules(cssText) {
  const result = { rules: [], import: false, keyframes: false };
  let text = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, ' ');
  text = text.replace(/@import\b[^;{}]*;?/gi, () => { result.import = true; return ' '; });
  text = text.replace(/@charset\b[^;{}]*;?/gi, ' ');
  text = text.replace(/@namespace\b[^;{}]*;?/gi, ' ');
  const scan = (chunk) => {
    let i = 0;
    while (i < chunk.length) {
      const open = chunk.indexOf('{', i);
      if (open === -1) break;
      const prelude = chunk.slice(i, open).trim();
      let depth = 0;
      let j = open;
      for (; j < chunk.length; j += 1) {
        if (chunk[j] === '{') depth += 1;
        else if (chunk[j] === '}') { depth -= 1; if (depth === 0) break; }
      }
      if (depth !== 0) break;
      const body = chunk.slice(open + 1, j);
      i = j + 1;
      if (/@keyframes\b/i.test(prelude)) { result.keyframes = true; continue; }
      if (/@(-webkit-)?(media|supports|document|layer|container)\b/i.test(prelude)) { scan(body); continue; }
      if (prelude.startsWith('@')) continue; // @font-face, @page, ...
      const decls = parseCssDecls(body);
      for (const sel of prelude.split(',').map((s) => s.trim()).filter(Boolean)) {
        result.rules.push({ selector: sel, decls });
      }
    }
  };
  scan(text);
  return result;
}

function compoundMatchesElement(compound, element) {
  const el = element || {};
  let c = compound.trim();
  if (!c) return null;
  if (c === '*') return true;
  if (/[:\[\(]/.test(c)) return null; // pseudo-classes / attribute selectors → unknown
  let tag = null;
  const tagM = /^([A-Za-z_][\w-]*|\*)/.exec(c);
  if (tagM) { tag = tagM[1]; c = c.slice(tagM[0].length); }
  const classes = [];
  const ids = [];
  while (c.length) {
    const m = /^([.#])([A-Za-z0-9_-]+)/.exec(c);
    if (!m) return null;
    if (m[1] === '.') classes.push(m[2].toLowerCase()); else ids.push(m[2]);
    c = c.slice(m[0].length);
  }
  if (tag && tag !== '*' && el.localName !== tag && el.name !== tag) return false;
  const elClasses = lowerTokens((el.attrs && el.attrs.class) || '');
  const elId = el.attrs && el.attrs.id;
  for (const cls of classes) if (!elClasses.includes(cls)) return false;
  for (const id of ids) if (elId !== id) return false;
  return true;
}

function selectorMayMatchTag(selector, root, wantedTags) {
  const parts = String(selector).trim().replace(/\s*>\s*/g, ' ').split(/\s+/).filter(Boolean);
  if (!parts.length) return true;
  const simple = parts[parts.length - 1];
  let tag = null;
  const m = /^([A-Za-z_][\w-]*)/.exec(simple);
  if (m) tag = m[1];
  if (tag && !wantedTags.includes(tag)) return false; // e.g. .lbl / rect.lbl cannot match a <line>
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    for (const child of node.children || []) {
      if (child.type !== 'element') continue;
      if (wantedTags.includes(child.localName)) {
        const res = compoundMatchesElement(simple, child);
        if (res === null) return true;
        if (res) return true;
      }
      stack.push(child);
    }
  }
  return false;
}

function analyzeStylesheet(cssText, root) {
  const parsed = parseCssRules(cssText);
  const reasons = [];
  if (parsed.import) reasons.push('@import');
  if (parsed.keyframes) reasons.push('@keyframes animation');
  for (const rule of parsed.rules) {
    for (const prop of Object.keys(rule.decls)) {
      if (STYLESHEET_CRITICAL_PROPS.has(prop)) {
        reasons.push(`${rule.selector} { ${prop} }`);
        break;
      }
      if (prop === 'stroke-dasharray' && selectorMayMatchTag(rule.selector, root, ['line', 'polyline'])) {
        reasons.push(`${rule.selector} { stroke-dasharray }`);
        break;
      }
    }
  }
  return { critical: reasons.length > 0, reasons: reasons.slice(0, 5) };
}

function collectStylesheetText(root) {
  let css = '';
  let found = false;
  const walk = (n) => {
    for (const c of n.children || []) {
      if (c.type !== 'element') continue;
      if (c.localName === 'style') {
        found = true;
        const t = textContent(c);
        if (t.trim()) css += `${t}\n`;
      } else if (c.localName !== 'defs') {
        walk(c);
      }
    }
  };
  walk(root);
  return { found, css };
}

const FEATURE_NOTES = {
  UNSUPPORTED_GEOMETRY_UNIT: {
    title: 'Geometry with unit suffixes not measured',
    text: 'A child geometry attribute uses a unit suffix (%, mm, cm, in, pt, pc, px, em…). Tactile Proof v1 measures plain user-unit coordinates only, so the affected element was reported Not Checked instead of being measured. Overall result is REVIEW REQUIRED (never PASS).',
  },
  UNSUPPORTED_CSS_TRANSFORM: {
    title: 'CSS transform not applied',
    text: 'An inline style contains a CSS transform property (transform, translate, scale, rotate, transform-origin). Tactile Proof v1 does not apply CSS transforms, so the affected element and its children were not measured. Overall result is REVIEW REQUIRED (never PASS).',
  },
  UNSUPPORTED_ROOT_STYLE_SIZE: {
    title: 'Root <svg> inline style sizing not evaluated',
    text: 'The root <svg> sets width/height (or min/max width/height) in its inline style attribute, which overrides the width/height attributes in browsers. Tactile Proof v1 does not resolve CSS sizing, so the physical scale is unconfirmed and geometry was not measured. Overall result is REVIEW REQUIRED (never PASS).',
  },
  UNSUPPORTED_STYLESHEET: {
    title: 'Embedded stylesheet not evaluated',
    text: 'The SVG contains a <style> rule (or <?xml-stylesheet?> / @import) that can change visibility, geometry, transforms, or dash patterns. Tactile Proof v1 does not evaluate the CSS cascade, so measurements were skipped. Overall result is REVIEW REQUIRED (never PASS).',
  },
  UNSUPPORTED_ELEMENTS: {
    title: 'Unsupported SVG constructs not measured',
    text: 'The file contains SVG constructs that Tactile Proof v1 does not measure (for example <image>, <text>, <filter>, transforms, effect attributes, or curved paths). They are listed as Not Checked, excluded from measurement, and the overall result is REVIEW REQUIRED (never PASS).',
  },
};

function fmtNum(value) {
  const r = Math.round(value * 100) / 100;
  return Math.abs(r * 10 - Math.round(r * 10)) < 1e-9 ? r.toFixed(1) : String(r);
}

function fmtMm(value) {
  return `${fmtNum(value)} mm`;
}

function mmMeasured(value, label) {
  const v = G.round(value, 3);
  return { value: v, unit: 'mm', label, text: `${fmtNum(v)} mm` };
}

function notMeasured(label = 'Not measured in v1') {
  return { value: null, unit: null, label, text: '—' };
}

function expectedOf(rule) {
  const t = rule.thresholdMm || {};
  const out = {
    min: t.min ?? null,
    max: t.max ?? null,
    unit: 'mm',
    text: rule.expectedText || '',
  };
  if (Array.isArray(t.values)) out.values = t.values.slice();
  if (Array.isArray(t.clockTickRange)) out.clockTickRange = t.clockTickRange.slice();
  if (t.minSide != null) out.min = t.minSide;
  return out;
}

function parseDashArray(raw, sx, sy) {
  if (!raw) return null;
  const parts = String(raw).split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return null;
  const first = parts[0];
  // A unit-suffixed value (e.g. "6mm") is converted directly; unitless numbers use the
  // average user-unit scale (dash length along the line is assumed uniform).
  const len = G.parseLength(first);
  if (len && len.mm != null) return len.mm;
  const num = parseFloat(first);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num * ((Math.abs(sx) + Math.abs(sy)) / 2);
}

// ---------------------------------------------------------------------------
// XML scanning
// ---------------------------------------------------------------------------

function scanUnsupported(root) {
  const out = [];
  let auto = 0;
  const scan = (node, visibility) => {
    for (const child of node.children || []) {
      if (child.type !== 'element') continue;
      if (isNonOverridableHidden(child)) continue; // display:none / opacity:0: whole subtree hidden
      const ownVis = ownVisibility(child);
      const effVis = ownVis ?? visibility;
      if (isVisibilityHidden(effVis)) {
        // Not rendered → not reported; still descend to find visibility="visible" overrides.
        scan(child, effVis);
        continue;
      }
      const tag = child.localName;
      if (UNSUPPORTED_TAGS[tag]) {
        out.push({
          tag,
          elementId: child.attrs.id || `${tag}#${++auto}`,
          message: UNSUPPORTED_TAGS[tag],
        });
        continue; // do not descend: one entry per unsupported element
      }
      if (SKIP_TAGS.has(tag)) continue;
      scan(child, effVis);
    }
  };
  scan(root, 'visible');
  return out;
}

function classifyRole(tag, attrs, ruleToks, classes) {
  const has = (c) => classes.includes(c);
  const hasRule = (f) => ruleHas(ruleToks, f);

  if (has('lbl') || has('label') || attrs['data-label-for'] !== undefined) return 'label';
  if (has('lead') || hasRule('3.4.3.5') || hasRule('3.4.3.6')) return 'lead';
  if (has('grid') || hasRule('3.4.3.9')) return 'grid';
  if (has('pt') || has('point') || ((tag === 'circle' || tag === 'ellipse') && hasRule('3.4.3.11'))) return 'point';
  if (has('tick') || has('aux') || has('locational') || hasRule('3.4.3.4')) return 'tick';
  if (has('area') || has('texture') || has('textured') || hasRule('3.4.3.1')) return 'area';

  if ((tag === 'rect' || tag === 'polygon' || tag === 'path' || tag === 'ellipse') && has('line')) return 'object';
  if (tag === 'line' || tag === 'polyline') return 'line';
  if (tag === 'circle' || tag === 'ellipse') return 'point';
  if (has('object')) return 'object';
  if (tag === 'rect' || tag === 'polygon' || tag === 'path') return 'area';
  return 'object';
}

// ---------------------------------------------------------------------------
// Geometry extraction
// ---------------------------------------------------------------------------

function collectGeometry(root, vb, sx, sy, ox = 0, oy = 0) {
  const state = { counter: 0, hiddenCount: 0 };
  const geo = { items: [], dashGroups: [], dynamicUnsupported: [], hiddenCount: 0, codes: new Set() };

  const nextId = (tag, attrs) => attrs.id || `${tag}#${++state.counter}`;

  // Viewport offset (ox, oy) is the preserveAspectRatio alignment offset in mm,
  // so geometry lands where the browser actually renders it on the page.
  const toMm = (x, y) => ({ x: ox + (x - vb.minX) * sx, y: oy + (y - vb.minY) * sy });

  const buildItem = (node, role, id, ctx) => {
    const attrs = node.attrs;
    const tag = node.localName;
    const item = {
      id,
      tag,
      role,
      node,
      attrs,
      classes: lowerTokens(attrs.class),
      ruleToks: parseRuleTokens(attrs),
      containerId: ctx.containerId,
      endpoints: null,
      points: null,
      bbox: null,
      lengthMm: null,
      diameterMm: null,
      closed: null,
      dashArrayDashMm: null,
    };

    if (tag === 'line') {
      const p1 = toMm(G.parseNumber(attrs.x1, 0), G.parseNumber(attrs.y1, 0));
      const p2 = toMm(G.parseNumber(attrs.x2, 0), G.parseNumber(attrs.y2, 0));
      item.endpoints = [p1, p2];
      item.points = [p1, p2];
      item.lengthMm = G.distance(p1, p2);
      item.bbox = G.bboxFromPoints([p1, p2]);
    } else if (tag === 'rect') {
      const x = G.parseNumber(attrs.x, 0);
      const y = G.parseNumber(attrs.y, 0);
      const w = G.parseNumber(attrs.width, 0);
      const h = G.parseNumber(attrs.height, 0);
      if (!(w > 0) || !(h > 0)) return { error: 'rect has zero or missing width/height' };
      const a = toMm(x, y);
      const b = toMm(x + w, y + h);
      item.bbox = G.bboxFromRect(a.x, a.y, b.x - a.x, b.y - a.y);
      item.points = [a, b];
    } else if (tag === 'circle') {
      const r = G.parseNumber(attrs.r, NaN);
      if (!(r >= 0)) return { error: 'circle has no valid r attribute' };
      const c = toMm(G.parseNumber(attrs.cx, 0), G.parseNumber(attrs.cy, 0));
      const rx = r * Math.abs(sx);
      const ry = r * Math.abs(sy);
      item.bbox = { x: c.x - rx, y: c.y - ry, width: rx * 2, height: ry * 2 };
      item.diameterMm = 2 * Math.min(rx, ry);
    } else if (tag === 'ellipse') {
      const rxU = G.parseNumber(attrs.rx, NaN);
      const ryU = G.parseNumber(attrs.ry, NaN);
      if (!(rxU >= 0) || !(ryU >= 0)) return { error: 'ellipse has no valid rx/ry attributes' };
      const c = toMm(G.parseNumber(attrs.cx, 0), G.parseNumber(attrs.cy, 0));
      const rx = rxU * Math.abs(sx);
      const ry = ryU * Math.abs(sy);
      item.bbox = { x: c.x - rx, y: c.y - ry, width: rx * 2, height: ry * 2 };
      item.diameterMm = 2 * Math.min(rx, ry);
    } else if (tag === 'polygon' || tag === 'polyline') {
      const pts = G.parsePoints(attrs.points).map((p) => toMm(p.x, p.y));
      if (!pts.length) return { error: `${tag} has no points` };
      item.points = pts;
      item.bbox = G.bboxFromPoints(pts);
      item.endpoints = [pts[0], pts[pts.length - 1]];
      item.closed = tag === 'polygon';
      item.lengthMm = G.polylineLength(pts, false);
    } else if (tag === 'path') {
      const parsed = G.parseSimplePath(attrs.d);
      if (!parsed.supported) return { error: `<path> not analyzed: ${parsed.reason}` };
      const subpaths = parsed.subpaths.map((sp) => ({
        points: sp.points.map((p) => toMm(p.x, p.y)),
        closed: sp.closed,
      }));
      const all = subpaths.flatMap((s) => s.points);
      if (!all.length) return { error: '<path> has no drawable points' };
      item.points = all;
      item.bbox = G.bboxFromPoints(all);
      item.closed = subpaths.length > 0 && subpaths.every((s) => s.closed);
      let len = 0;
      for (const sp of subpaths) len += G.polylineLength(sp.points, sp.closed);
      item.lengthMm = len;
      const first = subpaths[0];
      item.endpoints = [first.points[0], first.points[first.points.length - 1]];
    } else {
      return { error: `unsupported shape <${tag}>` };
    }

    // Single-element dashed primary line: stroke-dasharray on a <line>.
    if (item.role === 'line' && tag === 'line' && attrs['stroke-dasharray'] && attrs['stroke-dasharray'].trim() !== 'none') {
      const dash = parseDashArray(attrs['stroke-dasharray'], sx, sy);
      if (dash != null) item.dashArrayDashMm = dash;
    }
    return { item };
  };

  const walk = (node, ctx) => {
    for (const child of node.children || []) {
      if (child.type !== 'element') continue;
      const tag = child.localName;
      const attrs = child.attrs;
      if (SKIP_TAGS.has(tag) || tag === 'defs') continue;
      if (isNonOverridableHidden(child)) {
        state.hiddenCount += 1;
        continue; // display:none / opacity:0 subtree: not rendered, never measured
      }
      const ownVis = ownVisibility(child);
      const effVis = ownVis ?? ctx.visibility;
      const hiddenByVis = isVisibilityHidden(effVis);
      if (hiddenByVis && isVisibilityHidden(ownVis)) state.hiddenCount += 1;
      if (UNSUPPORTED_TAGS[tag]) continue; // captured by scanUnsupported

      // v3 case 2: CSS transform in inline style → same guard as transform attribute.
      const cssTransformKey = inlineStyleTransformKey(attrs.style);
      if (attrs.transform !== undefined || cssTransformKey) {
        const isCss = attrs.transform === undefined;
        geo.dynamicUnsupported.push({
          tag,
          elementId: nextId(tag, attrs),
          code: isCss ? 'UNSUPPORTED_CSS_TRANSFORM' : 'UNSUPPORTED_ELEMENTS',
          message: isCss
            ? `The CSS ${cssTransformKey} in the inline style of <${tag}> is not applied in Tactile Proof v1; this element and its children were not measured.`
            : `The transform attribute on <${tag}> is not applied in Tactile Proof v1; this element and its children were not measured.`,
        });
        if (isCss) geo.codes.add('UNSUPPORTED_CSS_TRANSFORM');
        continue;
      }
      const effectAttrs = ['filter', 'mask', 'clip-path'].filter((a) => attrs[a] !== undefined);
      if (effectAttrs.length) {
        geo.dynamicUnsupported.push({
          tag,
          elementId: nextId(tag, attrs),
          message: `Effect attribute (${effectAttrs.join(', ')}) on <${tag}> is not analyzed in v1; this element and its children were not measured.`,
        });
        continue;
      }

      if (tag === 'g' || tag === 'a') {
        // A hidden-visibility group can still contain a visibility="visible" override.
        const ruleToks = parseRuleTokens(attrs);
        const classes = lowerTokens(attrs.class);
        const startsDash = tag === 'g' && (ruleHas(ruleToks, '3.4.3.3') || hasAnyClass(classes, ['dashes', 'dash-group', 'dashed']));
        let dashGroup = ctx.dashGroup;
        if (startsDash && !dashGroup) {
          dashGroup = { id: attrs.id || `g#${++state.counter}`, bbox: null, lengths: [], items: [] };
          geo.dashGroups.push(dashGroup);
        }
        const containerId = attrs.id || (tag === 'g' ? `g#${++state.counter}` : ctx.containerId);
        if (!hiddenByVis) {
          const unitIssue = geometryUnitIssue(tag, attrs);
          if (unitIssue) {
            geo.codes.add('UNSUPPORTED_GEOMETRY_UNIT');
            geo.dynamicUnsupported.push({
              tag,
              elementId: nextId(tag, attrs),
              code: 'UNSUPPORTED_GEOMETRY_UNIT',
              message: `Attribute ${unitIssue} on <${tag}> uses a unit suffix; Tactile Proof v1 measures plain user-unit values only, so this element and its children were not measured.`,
            });
            continue;
          }
        }
        walk(child, { ...ctx, dashGroup, containerId, visibility: effVis });
        continue;
      }

      if (hiddenByVis) {
        // Hidden by visibility: skip measurement but keep looking for visible overrides below.
        if ((child.children || []).some((c) => c.type === 'element')) {
          walk(child, { ...ctx, visibility: effVis });
        }
        continue;
      }

      const isShape = ['line', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'path'].includes(tag);
      if (!isShape) {
        geo.dynamicUnsupported.push({
          tag,
          elementId: nextId(tag, attrs),
          message: `<${tag}> is not part of the Tactile Proof v1 geometry model and was not measured.`,
        });
        continue;
      }

      // v3 case 1: unit-suffixed child geometry is never stripped into a fake number.
      const unitIssue = geometryUnitIssue(tag, attrs);
      if (unitIssue) {
        geo.codes.add('UNSUPPORTED_GEOMETRY_UNIT');
        geo.dynamicUnsupported.push({
          tag,
          elementId: nextId(tag, attrs),
          code: 'UNSUPPORTED_GEOMETRY_UNIT',
          message: `Attribute ${unitIssue} on <${tag}> uses a unit suffix; Tactile Proof v1 measures plain user-unit coordinates only, so this element was not measured.`,
        });
        continue;
      }

      const id = nextId(tag, attrs);
      const classes = lowerTokens(attrs.class);
      const ruleToks = parseRuleTokens(attrs);
      let role = classifyRole(tag, attrs, ruleToks, classes);
      if (ctx.dashGroup && (tag === 'line' || tag === 'polyline')) role = 'dash-segment';

      const built = buildItem(child, role, id, ctx);
      if (built.error) {
        geo.dynamicUnsupported.push({
          tag,
          elementId: id,
          message: `<${tag}> could not be measured: ${built.error}.`,
        });
        continue;
      }
      const item = built.item;
      // An unclassified open path is a stroke, not an area.
      if (tag === 'path' && item.role === 'area' && item.closed === false) item.role = 'line';

      geo.items.push(item);
      if (ctx.dashGroup && item.role === 'dash-segment') {
        ctx.dashGroup.items.push(item);
        ctx.dashGroup.lengths.push({ itemId: item.id, lengthMm: item.lengthMm });
        ctx.dashGroup.bbox = G.unionBBox(ctx.dashGroup.bbox, item.bbox);
      }
    }
  };

  if (isNonOverridableHidden(root)) {
    state.hiddenCount += 1;
  } else {
    const rootEffVis = ownVisibility(root) ?? 'visible';
    if (isVisibilityHidden(rootEffVis)) state.hiddenCount += 1;
    walk(root, { containerId: 'root', dashGroup: null, visibility: rootEffVis });
  }
  geo.hiddenCount = state.hiddenCount;

  // Single-line stroke-dasharray dashes become synthetic single-element dash groups.
  for (const it of geo.items) {
    if (it.role === 'line' && it.dashArrayDashMm != null) {
      geo.dashGroups.push({
        id: it.id,
        bbox: it.bbox,
        lengths: [{ itemId: it.id, lengthMm: it.dashArrayDashMm }],
        items: [it],
        synthetic: true,
      });
    }
  }

  return geo;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Check an SVG document against a BANA 2022 ruleset.
 *
 * @param {string} svgText  Raw SVG XML text.
 * @param {object} ruleset  Parsed rules/bana2022.json.
 * @param {{fileName?: string}} [options]
 * @returns {object} Structured report (see README).
 */
export function checkSvg(svgText, ruleset, options = {}) {
  if (!ruleset || !Array.isArray(ruleset.rules)) {
    throw new Error('Invalid ruleset: expected an object with a "rules" array.');
  }
  if (typeof svgText !== 'string' || !svgText.trim()) {
    throw new Error('The SVG file is empty.');
  }

  const ruleById = new Map();
  for (const r of ruleset.rules) ruleById.set(r.id, r);
  const getRule = (id) => {
    const r = ruleById.get(id);
    if (!r) throw new Error(`Ruleset "${ruleset.id}" is missing rule "${id}".`);
    return r;
  };

  // v3 case 6: root must be <svg> in the SVG namespace (missing xmlns is rejected).
  const root = parseSvgXml(svgText);

  // ---- Scale / physical units -------------------------------------------------
  const notes = [];
  const vbAttr = G.parseViewBox(root.attrs.viewBox);
  const widthLen = G.parseLength(root.attrs.width);
  const heightLen = G.parseLength(root.attrs.height);
  const wPhys = widthLen && widthLen.mm != null && widthLen.mm > 0 ? widthLen.mm : null;
  const hPhys = heightLen && heightLen.mm != null && heightLen.mm > 0 ? heightLen.mm : null;
  const par = G.parsePreserveAspectRatio(root.attrs.preserveAspectRatio);

  let vb;
  let sx;
  let sy;
  let ox = 0;
  let oy = 0;
  let widthMm;
  let heightMm;
  let scaleConfirmed = false;
  let scaleAssumed = false;
  let overflowClip = false;

  if (vbAttr) {
    vb = vbAttr;
    if (wPhys != null && hPhys != null) {
      // Both the physical viewport size and the viewBox are declared, so the
      // browser's CTM is fully determined by preserveAspectRatio.
      scaleConfirmed = true;
      widthMm = wPhys;
      heightMm = hPhys;
      const rawSx = wPhys / vb.width;
      const rawSy = hPhys / vb.height;
      if (par.align === 'none') {
        // Non-uniform scaling: each axis keeps its own scale, no offset.
        sx = rawSx;
        sy = rawSy;
      } else {
        // meet → min, slice → max (uniform scale, matching the real browser CTM).
        const s = par.meetOrSlice === 'slice' ? Math.max(rawSx, rawSy) : Math.min(rawSx, rawSy);
        sx = s;
        sy = s;
        const contentW = vb.width * sx;
        const contentH = vb.height * sy;
        ox = par.xAlign === 'Min' ? 0 : par.xAlign === 'Max' ? widthMm - contentW : (widthMm - contentW) / 2;
        oy = par.yAlign === 'Min' ? 0 : par.yAlign === 'Max' ? heightMm - contentH : (heightMm - contentH) / 2;
        if (par.meetOrSlice === 'slice' && (contentW > widthMm + EPS || contentH > heightMm + EPS)) {
          overflowClip = true;
        }
      }
    } else {
      // No complete physical size: measurement can continue on an assumed scale,
      // but the scale is NOT confirmed and the overall result cannot be PASS.
      scaleAssumed = true;
      if (wPhys != null) {
        sx = wPhys / vb.width;
        sy = sx;
      } else if (hPhys != null) {
        sy = hPhys / vb.height;
        sx = sy;
      } else {
        sx = 1;
        sy = 1;
      }
      widthMm = vb.width * sx;
      heightMm = vb.height * sy;
    }
  } else if (wPhys != null && hPhys != null) {
    // No viewBox: user units are CSS px (1px = 1/96 in = 25.4/96 mm).
    scaleConfirmed = true;
    sx = G.MM_PER_UNIT.px;
    sy = G.MM_PER_UNIT.px;
    widthMm = wPhys;
    heightMm = hPhys;
    vb = { minX: 0, minY: 0, width: widthMm / sx, height: heightMm / sy };
  } else {
    // Unitless or missing width/height and no viewBox: assume 1 user unit = 1 mm.
    scaleAssumed = true;
    vb = {
      minX: 0,
      minY: 0,
      width: widthLen && widthLen.value > 0 ? widthLen.value : 100,
      height: heightLen && heightLen.value > 0 ? heightLen.value : 100,
    };
    sx = 1;
    sy = 1;
    widthMm = vb.width;
    heightMm = vb.height;
  }

  if (scaleAssumed) {
    notes.push({
      code: 'SCALE_ASSUMED',
      title: 'Scale assumed: 1 user unit = 1 mm',
      text: 'No complete physical width/height (mm, cm, in, pt…) was declared on <svg>, so Tactile Proof assumed 1 user unit = 1 mm. All millimetre measurements depend on that assumption; because the physical scale is unconfirmed the overall result is REVIEW REQUIRED (never PASS) until the file declares a physical size.',
    });
  }
  if (Math.abs(sx - sy) / Math.max(Math.abs(sx), Math.abs(sy), EPS) > 0.005) {
    notes.push({
      code: 'NON_UNIFORM_SCALE',
      title: 'Non-uniform scale',
      text: `preserveAspectRatio="${par.raw}" stretches the drawing non-uniformly: the horizontal scale (${G.round(sx, 4)} mm/unit) and vertical scale (${G.round(sy, 4)} mm/unit) differ. Each line is measured along its true transformed vector; circle diameters use the smaller axis.`,
    });
  }
  if (overflowClip) {
    notes.push({
      code: 'VIEWBOX_SLICE',
      title: 'Viewport clips the drawing (slice)',
      text: `preserveAspectRatio="${par.raw}" scales the viewBox up so it fills the page and the overflow is clipped in print. Measurements use the scaled coordinates; geometry outside the page is still reported.`,
    });
  }

  // ---- v3 feature guards: root style sizing, CSS transforms, stylesheets ---------
  const featureCodes = new Set();
  const featureNotChecked = [];
  let skipMeasurements = false;

  const rootStyle = parseInlineStyle(root.attrs.style);
  const rootStyleSizeProps = ROOT_STYLE_SIZE_KEYS.filter((k) => rootStyle[k] !== undefined && String(rootStyle[k]).trim() !== '');
  const rootStyleTransformKey = inlineStyleTransformKey(root.attrs.style);
  if (rootStyleSizeProps.length) {
    // v3 case 3: root inline style width/height overrides the width/height attributes.
    scaleConfirmed = false;
    featureCodes.add('UNSUPPORTED_ROOT_STYLE_SIZE');
    featureNotChecked.push({
      code: 'UNSUPPORTED_ROOT_STYLE_SIZE',
      elementId: root.attrs.id || 'svg-root',
      tag: 'svg',
      title: 'Not checked: root <svg> inline style sizing',
      message: `The root <svg> sets ${rootStyleSizeProps.join(', ')} in its inline style attribute, which overrides the width/height attributes in browsers. Tactile Proof v1 does not resolve CSS sizing, so geometry was not measured and the physical scale is unconfirmed.`,
    });
    skipMeasurements = true;
  }
  if (rootStyleTransformKey) {
    featureCodes.add('UNSUPPORTED_CSS_TRANSFORM');
    featureNotChecked.push({
      code: 'UNSUPPORTED_CSS_TRANSFORM',
      elementId: root.attrs.id || 'svg-root',
      tag: 'svg',
      title: 'Not checked: root <svg> CSS transform',
      message: `The root <svg> sets CSS ${rootStyleTransformKey} in its inline style attribute. Tactile Proof v1 does not apply CSS transforms, so geometry was not measured.`,
    });
    skipMeasurements = true;
  }

  // v3 case 4: <style> stylesheets and <?xml-stylesheet?> are not cascade-evaluated.
  const styleText = collectStylesheetText(root);
  const externalStylesheet = /<\?xml-stylesheet\b/i.test(svgText);
  let stylesheetCritical = false;
  let stylesheetReasons = [];
  if (styleText.found && styleText.css.trim()) {
    const styleCheck = analyzeStylesheet(styleText.css, root);
    stylesheetCritical = styleCheck.critical;
    stylesheetReasons = styleCheck.reasons;
  }
  if (externalStylesheet) {
    stylesheetCritical = true;
    stylesheetReasons.push('<?xml-stylesheet?>');
  }
  if (stylesheetCritical) {
    featureCodes.add('UNSUPPORTED_STYLESHEET');
    featureNotChecked.push({
      code: 'UNSUPPORTED_STYLESHEET',
      elementId: 'stylesheet',
      tag: 'style',
      title: 'Not checked: embedded <style> stylesheet',
      message: `Embedded <style> stylesheet cascade is not evaluated in v1; elements whose visibility, size, transform, or dash pattern may be controlled by the stylesheet were not measured (${stylesheetReasons.join('; ')}).`,
    });
    skipMeasurements = true;
  }

  const titleNode = findFirst(root, 'title');
  const descNode = findFirst(root, 'desc');
  const titleText = titleNode ? textContent(titleNode).replace(/\s+/g, ' ').trim() : null;
  const descText = descNode ? textContent(descNode).replace(/\s+/g, ' ').trim() : null;

  // ---- Collect elements ---------------------------------------------------------
  const unsupportedStatic = scanUnsupported(root);
  const geo = skipMeasurements
    ? { items: [], dashGroups: [], dynamicUnsupported: [], hiddenCount: 0, codes: new Set() }
    : collectGeometry(root, vb, sx, sy, ox, oy);
  const items = geo.items;

  // Track unsupported features so the overall result can never claim PASS.
  for (const u of [...unsupportedStatic, ...geo.dynamicUnsupported]) {
    if (u.code) featureCodes.add(u.code);
    else featureCodes.add('UNSUPPORTED_ELEMENTS');
  }
  for (const code of geo.codes || []) featureCodes.add(code);
  for (const code of featureCodes) {
    const def = FEATURE_NOTES[code];
    if (def) {
      const exists = notes.some((n) => n.code === code);
      if (!exists) notes.push({ code, title: def.title, text: def.text });
    }
  }
  const unsupportedFeaturesPresent = featureCodes.size > 0;

  // ---- Finding factory ----------------------------------------------------------
  const findings = [];
  let findingSeq = 0;

  const addFinding = (rule, fields) => {
    findingSeq += 1;
    const finding = {
      id: `${rule.id}--${fields.elementId}--${findingSeq}`,
      ruleId: rule.id,
      clause: rule.clause,
      severity: fields.severity,
      title: fields.title || rule.title,
      originalText: rule.originalText,
      elementId: fields.elementId,
      measured: fields.measured || notMeasured(),
      expected: fields.expected || expectedOf(rule),
      message: fields.message,
      fixHint: fields.fixHint ?? null,
      bboxMm: fields.bboxMm || null,
      source: rule.source || null,
      note: fields.note || null,
      _seq: findingSeq,
    };
    findings.push(finding);
    return finding;
  };

  // =============================================================================
  // FAIL RULES
  // =============================================================================

  // --- 3.4.3.2 Primary line length ------------------------------------------------
  {
    const rule = getRule('primary-line-min-length');
    const min = rule.thresholdMm.min;
    for (const it of items) {
      if (it.role !== 'line') continue;
      const len = it.lengthMm;
      const ok = len >= min - EPS;
      addFinding(rule, {
        severity: ok ? 'pass' : 'fail',
        elementId: it.id,
        measured: mmMeasured(len, 'Primary line length'),
        message: ok
          ? `Primary line is ${fmtMm(len)} long — meets the ${fmtNum(min)} mm minimum.`
          : `Primary line is ${fmtMm(len)} long — below the ${fmtNum(min)} mm (1/2 in) minimum.`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: it.bbox,
      });
    }
  }

  // --- 3.4.3.3 Dashed primary line — dash length --------------------------------
  {
    const rule = getRule('dashed-line-dash-length');
    const { min, max } = rule.thresholdMm;
    for (const group of geo.dashGroups) {
      if (!group.lengths.length) continue;
      const values = group.lengths.map((l) => l.lengthMm).filter((v) => Number.isFinite(v));
      if (!values.length) continue;
      const below = values.filter((v) => v < min - EPS);
      const above = values.filter((v) => v > max + EPS);
      const ok = below.length === 0 && above.length === 0;
      const lo = Math.min(...values);
      const hi = Math.max(...values);
      let worst;
      if (below.length) worst = Math.min(...below);
      else if (above.length) worst = Math.max(...above);
      else worst = values[0];
      const rangeText = Math.abs(hi - lo) < 1e-9 ? `${fmtMm(lo)}` : `${fmtMm(lo)}–${fmtMm(hi)}`;
      const count = values.length;
      const badCount = below.length + above.length;
      addFinding(rule, {
        severity: ok ? 'pass' : 'fail',
        elementId: group.id,
        measured: mmMeasured(worst, 'Dash length'),
        message: ok
          ? `${count} dash${count === 1 ? '' : 'es'} at ${rangeText} per dash — within the ${fmtNum(min)}–${fmtNum(max)} mm range.`
          : `Dash length ${fmtMm(worst)} is outside the ${fmtNum(min)}–${fmtNum(max)} mm range (${badCount} of ${count} dash${count === 1 ? '' : 'es'}; measured ${rangeText} per dash).`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: group.bbox,
      });
    }
  }

  // --- 3.4.3.11 Point symbol diameter -------------------------------------------
  {
    const rule = getRule('point-symbol-diameter');
    const min = rule.thresholdMm.min;
    for (const it of items) {
      if (it.role !== 'point') continue;
      const d = it.diameterMm;
      const ok = d >= min - EPS;
      addFinding(rule, {
        severity: ok ? 'pass' : 'fail',
        elementId: it.id,
        measured: mmMeasured(d, 'Point symbol diameter'),
        message: ok
          ? `Point symbol diameter is ${fmtMm(d)} — meets the ${fmtNum(min)} mm minimum.`
          : `Point symbol diameter is ${fmtMm(d)} — below the ${fmtNum(min)} mm (1/4 in) minimum.`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: it.bbox,
      });
    }
  }

  // --- 3.4.3.11 Point symbol spacing --------------------------------------------
  {
    const rule = getRule('point-symbol-spacing');
    const min = rule.thresholdMm.min;
    const points = items.filter((i) => i.role === 'point');
    const neighbourPool = items.filter((i) => i.role !== 'label' && i.role !== 'lead');
    for (const p of points) {
      let best = null;
      for (const o of neighbourPool) {
        if (o === p) continue;
        const d = G.bboxDistance(p.bbox, o.bbox);
        if (!best || d < best.d - EPS) best = { d, o };
      }
      if (!best) continue; // nothing else on the page to measure against
      const ok = best.d >= min - EPS;
      const neighbourId = best.o.id;
      addFinding(rule, {
        severity: ok ? 'pass' : 'fail',
        elementId: p.id,
        measured: mmMeasured(best.d, `Gap to nearest component (${neighbourId})`),
        message: ok
          ? `Point symbol is ${fmtMm(best.d)} from its nearest component (${neighbourId}) — meets the ${fmtNum(min)} mm minimum.`
          : `Point symbol is only ${fmtMm(best.d)} from its nearest component (${neighbourId}) — below the ${fmtNum(min)} mm (1/8 in) minimum.`,
        fixHint: ok ? null : `${rule.fixHint} Nearest component: ${neighbourId}.`,
        bboxMm: G.unionBBox(p.bbox, best.o.bbox),
      });
    }
  }

  // --- Lead line ↔ label association (used by 3.4.3.6 and the 3.4.3.12 exemption)
  const labels = items.filter((i) => i.role === 'label');
  const leads = items.filter((i) => i.role === 'lead');
  const leadForLabel = new Map();
  const labelForLead = new Map();

  const leadLabelDist = (lead, label) => {
    let min = Infinity;
    for (const ep of lead.endpoints || []) {
      const d = G.pointToBBoxDistance(ep, label.bbox);
      if (d < min) min = d;
    }
    return min;
  };

  for (const label of labels) {
    const targetId = label.attrs['data-label-for'];
    if (!targetId) continue;
    const target = items.find((i) => i.id === targetId && i.role !== 'label');
    if (!target) continue;
    const candidates = leads.filter((lead) =>
      !labelForLead.has(lead.id) &&
      (lead.endpoints || []).some((ep) => G.pointToBBoxDistance(ep, target.bbox) <= 1.0 + EPS));
    if (!candidates.length) continue;
    candidates.sort((a, b) => leadLabelDist(a, label) - leadLabelDist(b, label));
    const lead = candidates[0];
    leadForLabel.set(label.id, lead);
    labelForLead.set(lead.id, label);
  }
  for (const lead of leads) {
    if (labelForLead.has(lead.id)) continue;
    let best = null;
    for (const label of labels) {
      if (leadForLabel.has(label.id)) continue;
      const d = leadLabelDist(lead, label);
      if (!best || d < best.d) best = { d, label };
    }
    if (best && best.d <= 12.0 + EPS) {
      leadForLabel.set(best.label.id, lead);
      labelForLead.set(lead.id, best.label);
    }
  }

  // --- 3.4.3.12 / 5.10.5 Label-to-object spacing -------------------------------
  {
    const rule = getRule('label-object-spacing');
    const { min, max } = rule.thresholdMm;
    for (const label of labels) {
      if (leadForLabel.has(label.id)) continue; // connected by a lead line → exempt
      const targetId = label.attrs['data-label-for'];
      let target = targetId ? items.find((i) => i.id === targetId && i.role !== 'label') : null;
      if (!target) {
        const pool = items.filter((o) => o.id !== label.id && o.role !== 'label' && o.role !== 'lead');
        let best = null;
        for (const o of pool) {
          const d = G.bboxDistance(label.bbox, o.bbox);
          if (!best || d < best.d - EPS) best = { d, o };
        }
        target = best ? best.o : null;
      }
      if (!target) {
        addFinding(rule, {
          severity: 'not_checked',
          elementId: label.id,
          measured: notMeasured('No target component identified'),
          message: `Label ${label.id} has no identifiable target component (no data-label-for match and no other geometry on the page); its label-to-object gap was not measured.`,
          fixHint: 'Set data-label-for on the label box to the id of its component so the gap can be measured.',
          bboxMm: label.bbox,
          expected: { ...expectedOf(rule), text: 'Manual review required' },
        });
        continue;
      }
      const gap = G.bboxDistance(label.bbox, target.bbox);
      const ok = gap >= min - EPS && gap <= max + EPS;
      addFinding(rule, {
        severity: ok ? 'pass' : 'fail',
        elementId: label.id,
        measured: mmMeasured(gap, `Gap from label to ${target.id}`),
        message: ok
          ? `Label ${label.id} sits ${fmtMm(gap)} from ${target.id} — within the ${fmtNum(min)}–${fmtNum(max)} mm range.`
          : `Label ${label.id} sits ${fmtMm(gap)} from ${target.id} — outside the required ${fmtNum(min)}–${fmtNum(max)} mm range (1/8–1/4 in).`,
        fixHint: ok ? null : `Move the label so its nearest edge is ${fmtNum(min)}–${fmtNum(max)} mm from ${target.id}, or connect it with a 20.0–37.5 mm lead line that ends at least 3.0 mm from the label.`,
        bboxMm: G.unionBBox(label.bbox, target.bbox),
      });
    }
  }

  // --- 3.4.3.6 Lead line end-to-label gap ---------------------------------------
  {
    const rule = getRule('lead-line-label-gap');
    const min = rule.thresholdMm.min;
    for (const lead of leads) {
      const label = labelForLead.get(lead.id);
      if (!label) {
        addFinding(rule, {
          severity: 'not_checked',
          elementId: lead.id,
          measured: notMeasured('No label box identified'),
          message: `Lead line ${lead.id} has no identifiable braille-label box, so the end-to-label gap was not measured.`,
          fixHint: 'Add a label box (class "lbl") with data-label-for pointing at the component, or review manually.',
          bboxMm: lead.bbox,
          expected: { ...expectedOf(rule), text: 'Manual review required' },
        });
        continue;
      }
      const gap = leadLabelDist(lead, label);
      const ok = gap >= min - EPS;
      addFinding(rule, {
        severity: ok ? 'pass' : 'fail',
        elementId: lead.id,
        measured: mmMeasured(gap, `Gap from lead end to label ${label.id}`),
        message: ok
          ? `Lead line ${lead.id} ends ${fmtMm(gap)} from label ${label.id} — meets the ${fmtNum(min)} mm minimum.`
          : `Lead line ${lead.id} ends only ${fmtMm(gap)} from braille label ${label.id} — below the ${fmtNum(min)} mm (1/8 in) minimum.`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: G.unionBBox(lead.bbox, label.bbox),
      });
    }
  }

  // --- 3.4.3.13 Blank space around a label inside a textured area ---------------
  {
    const rule = getRule('label-clearance-in-texture');
    const min = rule.thresholdMm.min;
    const textureAreas = items.filter((i) =>
      i.role === 'area' &&
      (i.classes.some((c) => c.includes('textur')) || i.attrs['data-texture'] === 'true' || ruleHas(i.ruleToks, '3.4.3.13')));
    for (const area of textureAreas) {
      for (const label of labels) {
        const centre = G.bboxCenter(label.bbox);
        if (!G.pointInBBox(centre, area.bbox)) continue;
        const clearance = Math.min(
          label.bbox.x - area.bbox.x,
          (area.bbox.x + area.bbox.width) - (label.bbox.x + label.bbox.width),
          label.bbox.y - area.bbox.y,
          (area.bbox.y + area.bbox.height) - (label.bbox.y + label.bbox.height),
        );
        const ok = clearance >= min - EPS;
        addFinding(rule, {
          severity: ok ? 'pass' : 'fail',
          elementId: label.id,
          measured: mmMeasured(clearance, `Blank space to texture area ${area.id}`),
          message: ok
            ? `Label ${label.id} has ${fmtMm(clearance)} of blank space on its tightest side inside texture ${area.id} — meets the ${fmtNum(min)} mm minimum.`
            : clearance < 0
              ? `Label ${label.id} extends past the edge of textured area ${area.id} (clearance ${fmtMm(clearance)}) — at least ${fmtNum(min)} mm of blank space is required on all sides.`
              : `Label ${label.id} has only ${fmtMm(clearance)} of blank space to the edge of textured area ${area.id} — below the ${fmtNum(min)} mm (1/8 in) minimum on all sides.`,
          fixHint: ok ? null : rule.fixHint,
          bboxMm: label.bbox,
        });
      }
    }
  }

  // =============================================================================
  // WARN RULES
  // =============================================================================

  // --- 3.4.3.1 Area size (WARN only — published unit ambiguity) ----------------
  {
    const rule = getRule('area-min-size');
    const areas = items.filter((i) => i.role === 'area');
    const minSide = rule.thresholdMm.minSide;
    const ambiguity = ruleset.areaAmbiguityNote || null;
    for (const area of areas) {
      const side = Math.min(area.bbox.width, area.bbox.height);
      const ok = side >= minSide - EPS;
      const noteText = ambiguity ? ambiguity.text : null;
      addFinding(rule, {
        severity: ok ? 'pass' : 'warn', // NEVER fail — see note
        elementId: area.id,
        measured: mmMeasured(side, 'Shorter bounding-box side'),
        message: ok
          ? `Area ${area.id} has a shorter bounding-box side of ${fmtMm(side)} — meets the conservative ${fmtNum(minSide)} mm check (Warn-only rule; see the §3.4.3.1 unit ambiguity note).`
          : `Area ${area.id} has a shorter bounding-box side of ${fmtMm(side)} (< ${fmtNum(minSide)} mm). WARNING only, never FAIL: BANA 2022 §3.4.3.1 prints "1/4 square inch (6 square millimeters)", but 1/4 in² ≈ 161 mm² while 6 mm² is only ≈ 2.4 mm × 2.4 mm — the published values conflict.`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: area.bbox,
        note: !ok ? noteText : null,
      });
    }
    if (areas.length && ambiguity) {
      notes.push({ code: ambiguity.code || AREA_UNIT_MISMATCH_CODE, title: ambiguity.title, text: ambiguity.text });
    }
  }

  // --- 3.4.3.5 Lead line length (preferred range → warn) -----------------------
  {
    const rule = getRule('lead-line-length');
    const { min, max } = rule.thresholdMm;
    for (const lead of leads) {
      const len = lead.lengthMm;
      const ok = len >= min - EPS && len <= max + EPS;
      addFinding(rule, {
        severity: ok ? 'pass' : 'warn',
        elementId: lead.id,
        measured: mmMeasured(len, 'Lead line length'),
        message: ok
          ? `Lead line is ${fmtMm(len)} long — within the preferred ${fmtNum(min)}–${fmtNum(max)} mm range.`
          : `Lead line is ${fmtMm(len)} long — outside the preferred ${fmtNum(min)}–${fmtNum(max)} mm (3/4–1 1/2 in) range.`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: lead.bbox,
      });
    }
  }

  // --- 3.4.3.9 Grid line spacing (recommended → warn) --------------------------
  {
    const rule = getRule('grid-line-spacing');
    const min = rule.thresholdMm.min;
    const gridLines = items.filter((i) => i.role === 'grid' && i.endpoints && i.endpoints.length === 2);
    const clusters = new Map();
    for (const g of gridLines) {
      if (!clusters.has(g.containerId)) clusters.set(g.containerId, []);
      clusters.get(g.containerId).push(g);
    }
    for (const [, lines] of clusters) {
      if (lines.length < 2) continue;
      let best = null;
      for (let a = 0; a < lines.length; a += 1) {
        for (let b = a + 1; b < lines.length; b += 1) {
          const la = lines[a];
          const lb = lines[b];
          const p1 = la.endpoints[0];
          const p2 = la.endpoints[1];
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const lenA = Math.hypot(dx, dy);
          if (lenA <= EPS) continue;
          const ux = dx / lenA;
          const uy = dy / lenA;
          const q1 = lb.endpoints[0];
          const q2 = lb.endpoints[1];
          const dx2 = q2.x - q1.x;
          const dy2 = q2.y - q1.y;
          const lenB = Math.hypot(dx2, dy2);
          if (lenB <= EPS) continue;
          const vx = dx2 / lenB;
          const vy = dy2 / lenB;
          const parallel = Math.abs(ux * vy - uy * vx);
          if (parallel > 0.02) continue;
          // Must overlap along the direction of line A to be neighbouring grid lines.
          const tq1 = (q1.x - p1.x) * ux + (q1.y - p1.y) * uy;
          const tq2 = (q2.x - p1.x) * ux + (q2.y - p1.y) * uy;
          const tbMin = Math.min(tq1, tq2);
          const tbMax = Math.max(tq1, tq2);
          const overlap = Math.min(lenA, tbMax) - Math.max(0, tbMin);
          if (overlap <= EPS) continue;
          const d = Math.abs(ux * (q1.y - p1.y) - uy * (q1.x - p1.x));
          if (!best || d < best.d - EPS) best = { d, a: la, b: lb };
        }
      }
      if (!best) continue;
      const ok = best.d >= min - EPS;
      addFinding(rule, {
        severity: ok ? 'pass' : 'warn',
        elementId: lines[0].containerId,
        measured: mmMeasured(best.d, 'Closest parallel grid-line spacing'),
        message: ok
          ? `Closest parallel grid lines are ${fmtMm(best.d)} apart — meets the recommended ${fmtNum(min)} mm spacing.`
          : `Closest parallel grid lines (${best.a.id}, ${best.b.id}) are ${fmtMm(best.d)} apart — closer than the recommended ${fmtNum(min)} mm (3/8 in / 1 cm); the grid may read like an area texture.`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: G.unionBBox(best.a.bbox, best.b.bbox),
      });
    }
  }

  // --- 3.4.3.4 Locational / tick line length (warn) ----------------------------
  {
    const rule = getRule('locational-line-length');
    const { values, clockTickRange } = rule.thresholdMm;
    for (const it of items) {
      if (it.role !== 'tick') continue;
      const isClock = it.classes.includes('clock') || it.attrs['data-tick'] === 'clock';
      const len = it.lengthMm;
      let ok;
      if (isClock) ok = len >= clockTickRange[0] - EPS && len <= clockTickRange[1] + EPS;
      else ok = values.some((v) => Math.abs(len - v) <= EPS);
      addFinding(rule, {
        severity: ok ? 'pass' : 'warn',
        elementId: it.id,
        measured: mmMeasured(len, 'Locational line length'),
        expected: {
          ...expectedOf(rule),
          text: isClock ? 'Clock tick: 4.5–6.0 mm (3/16–1/4 in)' : rule.expectedText,
        },
        message: ok
          ? `Locational line is ${fmtMm(len)} long — matches the required standard.`
          : isClock
            ? `Clock tick is ${fmtMm(len)} long — outside the 4.5–6.0 mm (3/16–1/4 in) clock-tick range.`
            : `Locational line is ${fmtMm(len)} long — BANA 2022 §3.4.3.4 specifies 6.0 mm (1/4 in) or 12.5 mm (1/2 in).`,
        fixHint: ok ? null : rule.fixHint,
        bboxMm: it.bbox,
      });
    }
  }

  // =============================================================================
  // NOT CHECKED — always reported explicitly, never counted as Pass
  // =============================================================================
  for (const ruleId of GLOBAL_NOT_CHECKED_RULES) {
    const rule = getRule(ruleId);
    addFinding(rule, {
      severity: 'not_checked',
      elementId: 'document',
      title: rule.title,
      measured: notMeasured(),
      expected: { min: null, max: null, unit: null, text: rule.expectedText },
      message: rule.statusMessage || rule.expectedText,
      fixHint: rule.fixHint || null,
      bboxMm: null,
    });
  }

  const unsupportedRule = getRule('not-checked-unsupported-element');
  const dynamicUnsupported = [...unsupportedStatic, ...geo.dynamicUnsupported];
  dynamicUnsupported.forEach((u, idx) => {
    addFinding(unsupportedRule, {
      severity: 'not_checked',
      elementId: u.elementId,
      title: `Not checked: <${u.tag}>${u.elementId && !u.elementId.startsWith(`${u.tag}#`) ? ` #${u.elementId}` : ''}`,
      measured: notMeasured(),
      expected: { min: null, max: null, unit: null, text: 'Manual review required' },
      message: u.message,
      fixHint: unsupportedRule.fixHint,
      bboxMm: null,
      note: u.code || `unsupported-${idx + 1}`,
    });
  });

  // v3 explicit guards (CSS transform, geometry units, root style sizing, stylesheet).
  featureNotChecked.forEach((u) => {
    addFinding(unsupportedRule, {
      severity: 'not_checked',
      elementId: u.elementId,
      title: u.title,
      measured: notMeasured(),
      expected: { min: null, max: null, unit: null, text: 'Manual review required' },
      message: u.message,
      fixHint: unsupportedRule.fixHint,
      bboxMm: null,
      note: u.code,
    });
  });

  // Hidden elements (display:none / opacity:0 / visibility:hidden) are excluded
  // from measurement and recorded once as a transparent not-checked note.
  // visibility:hidden descendants that override back to visibility="visible" are
  // measured normally (v3 case 5).
  if (geo.hiddenCount > 0) {
    const n = geo.hiddenCount;
    addFinding(unsupportedRule, {
      severity: 'not_checked',
      elementId: 'hidden-elements',
      title: `Not checked: ${n} hidden element${n === 1 ? '' : 's'}`,
      measured: notMeasured('Excluded'),
      expected: { min: null, max: null, unit: null, text: 'Not rendered — excluded' },
      message: `Hidden elements excluded from measurement (${n} element${n === 1 ? '' : 's'} with display:none, opacity:0, or visibility:hidden with no visibility:visible override, including descendants of display:none subtrees). Hidden geometry is not rendered in the printed output, so it is not measured and never counted as a failure.`,
      fixHint: null,
      bboxMm: null,
      note: 'hidden-excluded',
    });
    notes.push({
      code: 'HIDDEN_ELEMENTS_EXCLUDED',
      title: 'Hidden elements excluded',
      text: `${n} element${n === 1 ? '' : 's'} hidden by display:none, opacity:0, or visibility:hidden (attribute or inline style) without a visibility:visible override were excluded from measurement because they are not rendered in the output.`,
    });
  }

  // ---- Sort & summarize ---------------------------------------------------------
  const severityRank = { fail: 0, warn: 1, pass: 2, not_checked: 3 };
  const clauseKey = (clause) => {
    const m = String(clause).match(/\d+(?:\.\d+)*/);
    if (!m) return [999];
    return m[0].split('.').map(Number);
  };
  const sorted = findings.slice().sort((a, b) => {
    const r = severityRank[a.severity] - severityRank[b.severity];
    if (r !== 0) return r;
    const ka = clauseKey(a.clause);
    const kb = clauseKey(b.clause);
    const len = Math.max(ka.length, kb.length);
    for (let i = 0; i < len; i += 1) {
      const va = ka[i] ?? 0;
      const vb = kb[i] ?? 0;
      if (va !== vb) return va - vb;
    }
    return a._seq - b._seq;
  });
  const cleanFindings = sorted.map((f) => {
    const { _seq, ...rest } = f;
    return rest;
  });

  const count = (sev) => cleanFindings.filter((f) => f.severity === sev).length;
  const summary = {
    fail: count('fail'),
    warn: count('warn'),
    pass: count('pass'),
    notChecked: count('not_checked'),
    total: cleanFindings.length,
    rulesEvaluated: new Set(cleanFindings.filter((f) => ['fail', 'warn', 'pass'].includes(f.severity)).map((f) => f.ruleId)).size,
  };

  // Honest 4-state verdict (P0-2). Failures always win; a clean file can only be
  // PASS when rules were actually evaluated, the physical scale is confirmed, and
  // no unsupported geometry/CSS construct (v3) leaves measurements unverified.
  let status;
  if (summary.fail > 0) status = 'NEEDS_FIXES';
  else if (summary.rulesEvaluated === 0 || !scaleConfirmed || unsupportedFeaturesPresent) status = 'REVIEW_REQUIRED';
  else if (summary.warn > 0) status = 'PASS_WITH_WARNINGS';
  else status = 'PASS';

  return {
    tool: TOOL,
    ruleset: {
      id: ruleset.id,
      version: ruleset.version,
      title: ruleset.title,
      ruleCount: ruleset.rules.length,
    },
    document: {
      fileName: options.fileName || null,
      title: titleText || null,
      description: descText || null,
      widthMm: G.round(widthMm, 2),
      heightMm: G.round(heightMm, 2),
      viewBox: { minX: vb.minX, minY: vb.minY, width: vb.width, height: vb.height },
      preserveAspectRatio: par.raw,
      align: par.align,
      meetOrSlice: par.meetOrSlice,
      offsetXMm: G.round(ox, 3),
      offsetYMm: G.round(oy, 3),
      scaleX: sx,
      scaleY: sy,
      mmPerUserUnit: sx,
      scaleAssumed,
      scaleConfirmed,
      elementCount: items.length,
      hiddenElementCount: geo.hiddenCount,
    },
    generatedAt: new Date().toISOString(),
    status,
    scaleConfirmed,
    unsupportedFeaturesPresent,
    unsupportedFeatureCodes: [...featureCodes],
    rulesEvaluated: summary.rulesEvaluated,
    summary,
    notes,
    findings: cleanFindings,
  };
}
