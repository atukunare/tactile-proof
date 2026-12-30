// Dependency-free XML parser (the strict subset needed to read SVG documents).
// Works identically in Node and in browsers — no DOMParser, no DOM, no backend.
// Produces a plain object tree:
//   element: { type: 'element', name, localName, prefix, attrs, children, parent, nsMap }
//   text:    { type: 'text', value, parent }
//
// Strictness (P1-4) matches browser DOMParser('image/svg+xml') on the constructs
// that matter for a trustworthy check:
//   - attribute values MUST be quoted ("..." or '...'); unquoted values fail
//   - duplicate attributes on the same element fail
//   - attributes without a value fail
//   - bare "&" or unknown entity references fail (only the five XML entities and
//     numeric character references are allowed outside CDATA)
//   - malformed names / unbound namespace prefixes fail
//   - only one root element is allowed; non-whitespace text outside it fails

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const BASE_NS = { xml: XML_NS, xmlns: XMLNS_NS };

export const SVG_NS = 'http://www.w3.org/2000/svg';

// XML 1.0 (5th ed.) Char production:
//   #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
function isXmlChar(cp) {
  return cp === 0x9 || cp === 0xA || cp === 0xD
    || (cp >= 0x20 && cp <= 0xD7FF)
    || (cp >= 0xE000 && cp <= 0xFFFD)
    || (cp >= 0x10000 && cp <= 0x10FFFF);
}

// XML qualified name: one optional single colon separating prefix and local part.
const NCNAME = '[A-Za-z_\\u00C0-\\uFFFF][A-Za-z0-9_.\\-\\u00B7\\u00C0-\\uFFFF]*';
const QNAME_RE = new RegExp(`^${NCNAME}(?::${NCNAME})?$`);
const NCNAME_RE = new RegExp(`^${NCNAME}$`);

/** Lenient entity decoder kept for compatibility with callers/tests. */
export function decodeEntities(input) {
  return String(input).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code)) return match;
      try { return String.fromCodePoint(code); } catch { return match; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : match;
  });
}

function decodeStrict(raw, fail) {
  const s = String(raw);
  let out = '';
  let idx = 0;
  while (idx < s.length) {
    const amp = s.indexOf('&', idx);
    if (amp === -1) {
      out += s.slice(idx);
      break;
    }
    out += s.slice(idx, amp);
    const semi = s.indexOf(';', amp + 1);
    if (semi === -1) fail('bare "&" (escape it as &amp;)');
    const body = s.slice(amp + 1, semi);
    if (!body) fail('empty entity reference "&;"');
    let decoded = null;
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const okRef = hex ? /^#[xX][0-9a-fA-F]+$/.test(body) : /^#[0-9]+$/.test(body);
      if (!okRef) fail(`invalid character reference "&${body};"`);
      const code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code)) fail(`invalid character reference "&${body};"`);
      if (!isXmlChar(code)) fail(`character reference "&${body};" (U+${code.toString(16).toUpperCase()}) is not allowed in XML 1.0`);
      try { decoded = String.fromCodePoint(code); } catch { fail(`invalid character reference "&${body};"`); }
    } else if (/^[A-Za-z_][A-Za-z0-9_.\-]*$/.test(body) && Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body)) {
      decoded = NAMED_ENTITIES[body];
    } else {
      fail(`unknown entity "&${body};" (only XML's five predefined entities are allowed)`);
    }
    out += decoded;
    idx = semi + 1;
  }
  return out;
}

function splitQName(name) {
  const i = name.indexOf(':');
  if (i === -1) return { prefix: null, local: name };
  return { prefix: name.slice(0, i), local: name.slice(i + 1) };
}

/**
 * Parse an XML/SVG string into an element tree and return the root element.
 * Throws an Error with a readable message (and offset) on malformed input.
 */
export function parseXml(source) {
  if (typeof source !== 'string') throw new TypeError('parseXml expects a string');
  const n = source.length;
  // Reject raw characters outside the XML 1.0 Char production (e.g. NUL, \x01–\x08,
  // \x0B, \x0C, \x0E–\x1F, lone surrogates, U+FFFE/U+FFFF). DOMParser rejects these
  // and Image.decode() fails in browsers, so accept nothing the browser cannot parse.
  for (let k = 0; k < n;) {
    const cp = source.codePointAt(k);
    if (!isXmlChar(cp)) {
      throw new Error(`SVG XML parse error at offset ${k}: character U+${cp.toString(16).toUpperCase().padStart(4, '0')} is not allowed in XML 1.0`);
    }
    k += cp > 0xFFFF ? 2 : 1;
  }
  let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;

  const document = { type: 'document', children: [], parent: null, nsMap: { ...BASE_NS } };
  const stack = [document];

  const fail = (message) => {
    throw new Error(`SVG XML parse error at offset ${i}: ${message}`);
  };

  const addText = (raw, isCdata = false) => {
    const value = isCdata ? raw : decodeStrict(raw, fail);
    if (!value.trim()) return;
    const parent = stack[stack.length - 1];
    if (parent.type === 'document') fail('text is not allowed outside the root element');
    parent.children.push({ type: 'text', value, parent });
  };

  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      addText(source.slice(i));
      i = n;
      break;
    }
    if (lt > i) addText(source.slice(i, lt));
    i = lt;

    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      if (end === -1) fail('unterminated comment');
      i = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', i)) {
      const end = source.indexOf(']]>', i + 9);
      if (end === -1) fail('unterminated CDATA section');
      addText(source.slice(i + 9, end), true);
      i = end + 3;
      continue;
    }
    if (source.startsWith('<?', i)) {
      const end = source.indexOf('?>', i + 2);
      if (end === -1) fail('unterminated processing instruction');
      i = end + 2;
      continue;
    }
    if (source.startsWith('<!DOCTYPE', i) || source.startsWith('<!doctype', i)) {
      let j = i + 9;
      let depth = 0;
      while (j < n) {
        const c = source[j];
        if (c === '[') depth += 1;
        else if (c === ']') depth = Math.max(0, depth - 1);
        else if (c === '>' && depth === 0) break;
        j += 1;
      }
      if (j >= n) fail('unterminated DOCTYPE declaration');
      i = j + 1;
      continue;
    }
    if (source[i + 1] === '/') {
      const end = source.indexOf('>', i + 2);
      if (end === -1) fail('unterminated closing tag');
      const name = source.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.type !== 'element') fail(`unexpected closing tag </${name}>`);
      if (top.name !== name) fail(`mismatched closing tag </${name}> (expected </${top.name}>)`);
      i = end + 1;
      continue;
    }

    // Opening tag
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(source[j])) j += 1;
    const name = source.slice(i + 1, j);
    if (!name) fail('missing tag name');
    if (!QNAME_RE.test(name)) fail(`invalid element name <${name}>`);

    const attrs = {};
    const attrOrder = [];
    let selfClosing = false;
    let closed = false;
    while (j < n) {
      while (j < n && /\s/.test(source[j])) j += 1;
      if (j >= n) break;
      if (source[j] === '>') { closed = true; j += 1; break; }
      if (source[j] === '/' && source[j + 1] === '>') { selfClosing = true; closed = true; j += 2; break; }

      let k = j;
      while (k < n && !/[\s=/>]/.test(source[k])) k += 1;
      if (k === j) fail('invalid attribute syntax');
      const attrName = source.slice(j, k);
      if (!QNAME_RE.test(attrName)) fail(`invalid attribute name "${attrName}" on <${name}>`);
      if (Object.prototype.hasOwnProperty.call(attrs, attrName)) {
        fail(`duplicate attribute "${attrName}" on <${name}>`);
      }
      // An attribute name may not be followed directly by another name or by '>'
      // without a value: XML requires name = "value".
      j = k;
      while (j < n && /\s/.test(source[j])) j += 1;
      if (source[j] !== '=') fail(`attribute "${attrName}" on <${name}> has no value (expected ${attrName}="...")`);
      j += 1;
      while (j < n && /\s/.test(source[j])) j += 1;
      const quote = source[j];
      if (quote !== '"' && quote !== "'") {
        fail(`unquoted attribute value for "${attrName}" on <${name}> (wrap the value in quotes)`);
      }
      const endQuote = source.indexOf(quote, j + 1);
      if (endQuote === -1) fail('unterminated attribute value');
      const rawValue = source.slice(j + 1, endQuote);
      if (rawValue.includes('<')) fail(`"<" is not allowed in the value of attribute "${attrName}" on <${name}>`);
      attrs[attrName] = decodeStrict(rawValue, fail);
      attrOrder.push(attrName);
      j = endQuote + 1;
    }
    if (!closed) fail(`unterminated tag <${name}>`);

    // ---- Namespace declarations and validation ----------------------------
    const parent = stack[stack.length - 1];
    const nsMap = { ...(parent.nsMap || BASE_NS) };
    for (const attrName of attrOrder) {
      if (attrName === 'xmlns') {
        nsMap[''] = attrs[attrName];
      } else if (attrName.startsWith('xmlns:')) {
        const prefix = attrName.slice(6);
        if (!NCNAME_RE.test(prefix)) fail(`invalid namespace prefix "xmlns:${prefix}"`);
        if (prefix === 'xmlns') fail('the prefix "xmlns" cannot be declared');
        if (prefix === 'xml' && attrs[attrName] !== XML_NS) fail('the prefix "xml" can only be bound to the XML namespace');
        if (prefix !== 'xml' && attrs[attrName] === XML_NS) fail(`the XML namespace cannot be bound to prefix "${prefix}"`);
        if (prefix !== 'xmlns' && attrs[attrName] === XMLNS_NS) fail(`the xmlns namespace cannot be bound to prefix "${prefix}"`);
        nsMap[prefix] = attrs[attrName];
      }
    }
    const elementQ = splitQName(name);
    if (elementQ.prefix && elementQ.prefix !== 'xml' && !Object.prototype.hasOwnProperty.call(nsMap, elementQ.prefix)) {
      fail(`unbound namespace prefix "${elementQ.prefix}" on <${name}>`);
    }
    const expandedSeen = new Set();
    for (const attrName of attrOrder) {
      if (attrName === 'xmlns' || attrName.startsWith('xmlns:')) continue;
      const q = splitQName(attrName);
      if (q.prefix && q.prefix !== 'xml' && !Object.prototype.hasOwnProperty.call(nsMap, q.prefix)) {
        fail(`unbound namespace prefix "${q.prefix}" on attribute "${attrName}" of <${name}>`);
      }
      const uri = q.prefix ? (nsMap[q.prefix] || '') : '';
      const expanded = `${uri}|${q.local}`;
      if (expandedSeen.has(expanded)) fail(`duplicate attribute "${attrName}" (same expanded name) on <${name}>`);
      expandedSeen.add(expanded);
    }

    const localName = elementQ.local;
    const node = { type: 'element', name, localName, prefix: elementQ.prefix, attrs, children: [], parent, nsMap };
    if (parent.type === 'document' && document.children.some((c) => c.type === 'element')) {
      fail('multiple root elements are not allowed');
    }
    parent.children.push(node);
    if (!selfClosing) stack.push(node);
    i = j;
  }

  if (stack.length > 1) {
    fail(`unclosed element <${stack[stack.length - 1].name}>`);
  }
  const roots = document.children.filter((c) => c.type === 'element');
  if (roots.length !== 1) throw new Error('SVG XML parse error: expected exactly one root element');
  return roots[0];
}

/**
 * Parse an SVG document: strict XML plus the SVG root requirements that browsers
 * enforce before an image can decode:
 *   - the root element must be <svg> (or a prefixed svg element),
 *   - the root element must resolve to the SVG namespace
 *     http://www.w3.org/2000/svg (a missing xmlns is rejected).
 */
export function parseSvgXml(source) {
  const root = parseXml(source);
  if (root.localName !== 'svg') {
    throw new Error(`The file is not an SVG document: root element is <${root.localName}>.`);
  }
  const ns = root.prefix ? (root.nsMap || {})[root.prefix] : (root.nsMap || {})[''];
  if (ns !== SVG_NS) {
    if (ns === undefined || ns === null || ns === '') {
      throw new Error(`The file is not an SVG document: root element <${root.name}> has no SVG namespace (add xmlns="${SVG_NS}").`);
    }
    throw new Error(`The file is not an SVG document: root element <${root.name}> is in namespace "${ns}".`);
  }
  return root;
}

/** Concatenated text content of a node (iterative, ignores comments). */
export function textContent(node) {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  let out = '';
  const walk = (n) => {
    for (const c of n.children || []) {
      if (c.type === 'text') out += c.value;
      else walk(c);
    }
  };
  walk(node);
  return out;
}

/** Find the first descendant with the given local name (depth-first). */
export function findFirst(node, localName) {
  for (const c of node.children || []) {
    if (c.type !== 'element') continue;
    if (c.localName === localName) return c;
    const found = findFirst(c, localName);
    if (found) return found;
  }
  return null;
}
