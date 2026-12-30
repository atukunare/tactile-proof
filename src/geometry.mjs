// Pure geometry helpers shared by the checker and its tests. All public
// measurements are in millimetres once coordinates have been scaled by the
// checker. No dependencies, no DOM, no Node APIs.

export const MM_PER_UNIT = {
  mm: 1,
  cm: 10,
  in: 25.4,
  pt: 25.4 / 72,
  pc: 25.4 / 6,
  px: 25.4 / 96,
};

/** Parse an SVG length such as "140mm", "5.5in", "120", "10px". */
export function parseLength(input) {
  if (input == null) return null;
  const match = String(input).trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z%]*)$/);
  if (!match) return null;
  const value = parseFloat(match[1]);
  const unitRaw = match[2].toLowerCase();
  if (unitRaw === '%') return { value, unit: '%', mm: null };
  if (unitRaw === '') return { value, unit: '', mm: null };
  const factor = MM_PER_UNIT[unitRaw];
  if (factor === undefined) return { value, unit: unitRaw, mm: null };
  return { value, unit: unitRaw, mm: value * factor };
}

/** Parse a number attribute; returns fallback when missing or NaN. */
export function parseNumber(input, fallback = 0) {
  if (input == null || input === '') return fallback;
  const v = parseFloat(String(input).trim());
  return Number.isFinite(v) ? v : fallback;
}

export function parseViewBox(input) {
  if (!input) return null;
  const nums = String(input).trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || nums.some((v) => !Number.isFinite(v))) return null;
  if (nums[2] <= 0 || nums[3] <= 0) return null;
  return { minX: nums[0], minY: nums[1], width: nums[2], height: nums[3] };
}

/**
 * Parse the SVG preserveAspectRatio attribute.
 * Grammar: `defer? (none | xMin|xMid|xMax YMin|YMid|YMax) (meet | slice)?`
 * Default when absent, empty, or invalid: `xMidYMid meet` (SVG 1.1 / SVG 2).
 *
 * Returns { raw, align, meetOrSlice, xAlign, yAlign }.
 */
export function parsePreserveAspectRatio(input) {
  const def = { raw: 'xMidYMid meet', align: 'xMidYMid', meetOrSlice: 'meet', xAlign: 'Mid', yAlign: 'Mid' };
  if (input == null || String(input).trim() === '') return def;
  const toks = String(input).trim().split(/[\s,]+/).filter(Boolean);
  let idx = 0;
  if (toks[idx] === 'defer') idx += 1; // only meaningful on <image>; ignored on <svg>
  const alignTok = toks[idx];
  idx += 1;
  let meetOrSlice = 'meet';
  const mosTok = toks[idx];
  if (mosTok === 'meet' || mosTok === 'slice') meetOrSlice = mosTok;
  if (alignTok === 'none') {
    return { raw: 'none', align: 'none', meetOrSlice, xAlign: 'none', yAlign: 'none' };
  }
  const m = /^x(Min|Mid|Max)Y(Min|Mid|Max)$/.exec(alignTok || '');
  if (!m) return def;
  const align = `x${m[1]}Y${m[2]}`;
  return { raw: `${align} ${meetOrSlice}`, align, meetOrSlice, xAlign: m[1], yAlign: m[2] };
}

/** Split an SVG points attribute into [{x, y}, ...]. */
export function parsePoints(input) {
  if (!input) return [];
  const nums = String(input).trim().split(/[\s,]+/).map(Number).filter((v) => Number.isFinite(v));
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  return pts;
}

export function bboxFromPoints(points) {
  if (!points || points.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function bboxFromRect(x, y, width, height) {
  const x0 = Math.min(x, x + width);
  const y0 = Math.min(y, y + height);
  return { x: x0, y: y0, width: Math.abs(width), height: Math.abs(height) };
}

export function unionBBox(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

export function unionAll(boxes) {
  let out = null;
  for (const b of boxes) if (b) out = out ? unionBBox(out, b) : { ...b };
  return out;
}

/** Minimum Euclidean distance between two axis-aligned boxes (0 if they touch or overlap). */
export function bboxDistance(a, b) {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

export function pointToBBoxDistance(p, box) {
  const dx = Math.max(0, box.x - p.x, p.x - (box.x + box.width));
  const dy = Math.max(0, box.y - p.y, p.y - (box.y + box.height));
  return Math.hypot(dx, dy);
}

export function bboxCenter(b) {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

export function pointInBBox(p, b) {
  return p.x >= b.x - 1e-9 && p.x <= b.x + b.width + 1e-9 && p.y >= b.y - 1e-9 && p.y <= b.y + b.height + 1e-9;
}

export function distance(p, q) {
  return Math.hypot(q.x - p.x, q.y - p.y);
}

export function polylineLength(points, closed = false) {
  if (!points || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += distance(points[i - 1], points[i]);
  if (closed) total += distance(points[points.length - 1], points[0]);
  return total;
}

export function round(value, digits = 3) {
  if (!Number.isFinite(value)) return value;
  const f = 10 ** digits;
  return Math.round((value + Number.EPSILON) * f) / f;
}

/**
 * Parse an SVG path "d" attribute limited to straight-line commands
 * (M m L l H h V v Z z). Curves / arcs (C S Q T A) are reported unsupported
 * so the caller can emit a not_checked entry instead of guessing geometry.
 *
 * Returns { supported: true, subpaths: [{ points: [{x,y}], closed }] }
 * or { supported: false, reason }.
 */
export function parseSimplePath(d) {
  if (!d || typeof d !== 'string') return { supported: false, reason: 'empty path' };
  const tokens = d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || [];
  let idx = 0;
  const peek = () => tokens[idx];
  const isCommand = (t) => typeof t === 'string' && /^[a-zA-Z]$/.test(t);
  const num = () => {
    const t = tokens[idx];
    if (t === undefined || isCommand(t)) return null;
    idx += 1;
    const v = Number(t);
    return Number.isFinite(v) ? v : null;
  };
  const subpaths = [];
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let active = null;
  let cmd = null;
  while (idx < tokens.length) {
    if (isCommand(peek())) {
      cmd = tokens[idx];
      idx += 1;
    } else if (cmd === null) {
      return { supported: false, reason: 'path data does not start with a command' };
    }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      if (active && active.points.length) active.closed = true;
      cur = { ...start };
      active = null;
      cmd = null;
      continue;
    }
    if (C === 'M') {
      const x = num(); const y = num();
      if (x === null || y === null) return { supported: false, reason: 'malformed M command' };
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      cur = p; start = p;
      active = { points: [p], closed: false };
      subpaths.push(active);
      // Subsequent coordinate pairs after M are implicit lineto.
      cmd = rel ? 'l' : 'L';
      continue;
    }
    if (C === 'L') {
      const x = num(); const y = num();
      if (x === null || y === null) return { supported: false, reason: 'malformed L command' };
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      if (!active) { active = { points: [cur], closed: false }; subpaths.push(active); }
      active.points.push(p); cur = p;
      continue;
    }
    if (C === 'H') {
      const x = num();
      if (x === null) return { supported: false, reason: 'malformed H command' };
      const p = { x: rel ? cur.x + x : x, y: cur.y };
      if (!active) { active = { points: [cur], closed: false }; subpaths.push(active); }
      active.points.push(p); cur = p;
      continue;
    }
    if (C === 'V') {
      const y = num();
      if (y === null) return { supported: false, reason: 'malformed V command' };
      const p = { x: cur.x, y: rel ? cur.y + y : y };
      if (!active) { active = { points: [cur], closed: false }; subpaths.push(active); }
      active.points.push(p); cur = p;
      continue;
    }
    return { supported: false, reason: `path command "${cmd}" (curves/arcs) is not decomposed in v1` };
  }
  return { supported: true, subpaths };
}
