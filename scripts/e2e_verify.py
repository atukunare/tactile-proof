#!/usr/bin/env python3
"""Tactile Proof — end-to-end QA verification (verdicts + responsiveness + keyboard + edge cases).

Starts a throwaway loopback HTTP server serving the repository root, drives the
real UI in headless Chromium (Playwright for Python), asserts every check, and
captures the README screenshots:

  docs/screenshots/violations.png
  docs/screenshots/compare.png
  docs/screenshots/mobile.png
  docs/screenshots/review-required.png

Exit code 0 only when every assertion passes.  The server is shut down before exit.
"""

import functools
import http.server
import json
import socketserver
import sys
import threading
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "docs" / "screenshots"

# Fixtures uploaded through the real file input.
SVG_PAR_REPRO = """<svg xmlns="http://www.w3.org/2000/svg" width="140mm" height="60mm" viewBox="0 0 100 100">
  <line id="ten-units" x1="0" y1="20" x2="10" y2="20" stroke="black"/>
</svg>"""

SVG_UNITLESS = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <line id="unitless-line" class="line" x1="10" y1="20" x2="70" y2="20" stroke="#000" stroke-width="1.2"/>
</svg>"""

SVG_EMPTY = """<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60"></svg>"""

SVG_WARN_ONLY = """<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
  <line id="tick-long" class="tick" x1="10" y1="20" x2="20" y2="20"/>
</svg>"""

SVG_UNQUOTED = """<svg xmlns="http://www.w3.org/2000/svg" width=100mm height="60mm" viewBox="0 0 100 60">
  <line class="line" x1="0" y1="20" x2="30" y2="20"/>
</svg>"""

SVG_HIDDEN = """<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60">
  <line id="hidden-short" class="line" x1="0" y1="10" x2="3" y2="10" style="display:none"/>
  <g visibility="hidden"><line id="hidden-child" class="line" x1="0" y1="20" x2="3" y2="20"/></g>
  <line id="visible-good" class="line" x1="10" y1="35" x2="40" y2="35"/>
</svg>"""

# v3 general-SVG exception fixtures (7 cases).
SVG_UNIT_PERCENT = """<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 20 20">
  <line id="pct-line" x1="0" y1="10" x2="100%" y2="10" stroke="black"/>
</svg>"""

SVG_CSS_TRANSFORM = """<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
  <line id="scaled" x1="0" y1="10" x2="100" y2="10" stroke="black" style="transform:scale(.1)"/>
</svg>"""

SVG_ROOT_STYLE_SIZE = """<svg xmlns="http://www.w3.org/2000/svg" style="width:5mm;height:5mm" width="20mm" height="20mm" viewBox="0 0 100 100">
  <line id="ten-u" x1="0" y1="10" x2="10" y2="10" stroke="black"/>
</svg>"""

SVG_STYLESHEET_HIDDEN = """<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60">
  <style>.hidden{display:none}</style>
  <line id="hidden-by-css" class="hidden" x1="0" y1="10" x2="1" y2="10" stroke="black"/>
</svg>"""

SVG_VIS_OVERRIDE = """<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 100 100">
  <g visibility="hidden"><line id="revealed" visibility="visible" x1="0" y1="0" x2="1" y2="0" stroke="black"/></g>
  <line id="valid-line" x1="0" y1="50" x2="100" y2="50" stroke="black"/>
</svg>"""

SVG_NO_XMLNS = """<svg width="20mm" height="20mm" viewBox="0 0 20 20">
  <line id="nons" x1="0" y1="10" x2="20" y2="10" stroke="black"/>
</svg>"""

SVG_ILLEGAL_REF = """<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">
  <text>&#0;</text>
  <line id="ok" x1="0" y1="10" x2="20" y2="10" stroke="black"/>
</svg>"""

SVG_ILLEGAL_REF_HEX = """<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">
  <text>&#x0;</text>
  <line id="ok" x1="0" y1="10" x2="20" y2="10" stroke="black"/>
</svg>"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass


def start_server(directory: Path):
    handler = functools.partial(QuietHandler, directory=str(directory))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, httpd.server_address[1]


class Checks:
    def __init__(self):
        self.passed = 0
        self.failed = []
        self.notes = []

    def ok(self, cond, label, detail=None):
        if cond:
            self.passed += 1
            print(f"  PASS  {label}")
        else:
            msg = f"FAIL  {label}" + (f" — {detail}" if detail is not None else "")
            print(msg)
            self.failed.append(msg)

    def eq(self, actual, expected, label):
        self.ok(actual == expected, label, f"expected {expected!r}, got {actual!r}")

    def note(self, label, value):
        self.notes.append((label, value))
        print(f"  INFO  {label}: {json.dumps(value, ensure_ascii=False)}")


STATE_JS = """() => {
  const badgeRects = [...document.querySelectorAll('#board .ov-badge__disc')].map((el) => {
    const r = el.getBoundingClientRect();
    return { label: el.parentElement.querySelector('.ov-badge__text').textContent.trim(),
             x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const overlaps = [];
  for (let i = 0; i < badgeRects.length; i += 1) {
    for (let j = i + 1; j < badgeRects.length; j += 1) {
      const a = badgeRects[i]; const b = badgeRects[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps.push(a.label + '/' + b.label);
    }
  }
  const boardRect = document.getElementById('board').getBoundingClientRect();
  const outside = badgeRects.filter((b) => b.x < boardRect.x - 1 || b.y < boardRect.y - 1
    || b.x + b.w > boardRect.right + 1 || b.y + b.h > boardRect.bottom + 1).map((b) => b.label);
  return {
    verdict: document.getElementById('verdictBadge').textContent.trim(),
    verdictClass: document.getElementById('verdictBadge').className,
    kpis: ['kpiFail','kpiWarn','kpiPass','kpiNC'].map((id) => document.getElementById(id).textContent.trim()),
    docmeta: document.getElementById('docMeta').innerText.replace(/\\n/g, ' | '),
    rows: document.querySelectorAll('.finding').length,
    activeRowId: document.querySelector('.finding.is-active') ? document.querySelector('.finding.is-active').dataset.findingId : null,
    overlayItems: document.querySelectorAll('#board .ov-item').length,
    overlayKeyboard: [...document.querySelectorAll('#board .ov-item')].every((g) => g.getAttribute('role') === 'button' && g.getAttribute('tabindex') === '0' && g.getAttribute('aria-label')),
    badges: badgeRects.map((b) => b.label),
    badgeOverlaps: overlaps,
    badgesOutsideBoard: outside,
    notes: document.querySelectorAll('#notes .note').length,
    sub: document.getElementById('findingsSub').textContent.trim(),
    exportDisabled: document.getElementById('btnExport').disabled,
  };
}"""

COMPARE_JS = """() => {
  const deltas = [...document.querySelectorAll('.delta-card')].map((c) => ({
    name: c.querySelector('.delta-card__name').textContent.trim(),
    value: c.querySelector('.delta-card__value').textContent.replace(/\\s+/g, ' ').trim(),
  }));
  return {
    before: document.getElementById('compareBeforeHead').textContent.trim(),
    after: document.getElementById('compareAfterHead').textContent.trim(),
    note: document.querySelector('.compare__note') ? document.querySelector('.compare__note').textContent.trim() : null,
    beforeMarks: document.querySelectorAll('#boardBefore .ov-item').length,
    afterMarks: document.querySelectorAll('#boardAfter .pass-mark').length,
    deltas,
  };
}"""

RESPONSIVE_JS = """() => {
  const vw = window.innerWidth;
  const tb = document.querySelector('.topbar');
  const ss = document.getElementById('summaryStrip');
  const bad = [];
  for (const el of document.querySelectorAll('#app button, #app .status-badge, #app .kpi, #docMeta, #app h1, #app .seg__btn')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 1 || r.left < -1) bad.push((el.id || el.className || el.tagName) + ':' + Math.round(r.left) + '-' + Math.round(r.right));
  }
  const rects = [...document.querySelectorAll('#summaryStrip .status-badge, #summaryStrip .kpi, #docMeta')]
    .filter((el) => el.getClientRects().length)
    .map((el) => { const r = el.getBoundingClientRect(); return { n: el.id || el.className, l: r.left, t: r.top, r: r.right, b: r.bottom }; });
  const overlaps = [];
  for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
    const a = rects[i]; const c = rects[j];
    if (a.l < c.r - 0.5 && c.l < a.r - 0.5 && a.t < c.b - 0.5 && c.t < a.b - 0.5) overlaps.push(a.n + ' x ' + c.n);
  }
  return {
    vw,
    docSW: document.documentElement.scrollWidth,
    docCW: document.documentElement.clientWidth,
    topbarSW: tb.scrollWidth,
    topbarCW: tb.clientWidth,
    summarySW: ss ? ss.scrollWidth : 0,
    summaryCW: ss ? ss.clientWidth : 0,
    outOfViewport: bad,
    kpiOverlaps: overlaps,
    topbarHeight: Math.round(tb.getBoundingClientRect().height),
  };
}"""


def wait_verdict(page, verdict, timeout=15000):
    page.wait_for_function(
        "(v) => document.getElementById('verdictBadge').textContent.trim() === v",
        arg=verdict,
        timeout=timeout,
    )


def upload(page, name, text, wait_text=None):
    page.set_input_files("#fileInput", {"name": name, "mimeType": "image/svg+xml", "buffer": text.encode("utf-8")})
    page.wait_for_timeout(350)
    if wait_text:
        page.wait_for_function(
            "(v) => document.getElementById('verdictBadge').textContent.trim() === v",
            arg=wait_text,
            timeout=10000,
        )
        page.wait_for_timeout(250)


def download_json(page, out_dir: Path, tag: str):
    with page.expect_download() as dl_info:
        page.click("#btnExport")
    dl = dl_info.value
    path = out_dir / f"{tag}.json"
    dl.save_as(str(path))
    # filename may collide between runs; read from the downloaded file
    return dl.suggested_filename, json.loads(path.read_text(encoding="utf-8"))


def active_info(page):
    return page.evaluate("""() => {
      const a = document.activeElement;
      return {
        tag: a ? a.tagName : null,
        id: a ? a.id : null,
        cls: a ? String(a.className && a.className.baseVal !== undefined ? a.className.baseVal : a.className) : null,
        findingId: a && a.dataset ? a.dataset.findingId || null : null,
        filterKey: a && a.dataset ? a.dataset.filter || null : null,
        inDrawer: !!(a && document.getElementById('rulesDrawer').contains(a)),
      };
    }""")


def main():
    httpd, port = start_server(ROOT)
    url = f"http://127.0.0.1:{port}/"
    c = Checks()
    console_msgs = []
    page_errors = []
    tmp = ROOT / ".tmp_e2e"
    tmp.mkdir(exist_ok=True)
    SHOTS.mkdir(parents=True, exist_ok=True)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2, accept_downloads=True)
            page = context.new_page()
            page.on("console", lambda m: console_msgs.append(f"{m.type}: {m.text}"))
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            page.goto(url, wait_until="networkidle")
            wait_verdict(page, "NEEDS FIXES")
            page.wait_for_timeout(450)

            # ------------------------------------------------------------------
            # A. Desktop 1440×900 — Violations (Sample A benchmark)
            # ------------------------------------------------------------------
            print("\n[A] 1440×900 Violations")
            a = page.evaluate(STATE_JS)
            c.eq(a["verdict"], "NEEDS FIXES", "A verdict NEEDS FIXES")
            c.eq(a["kpis"], ["6", "2", "2", "3"], "A KPI counts 6/2/2/3")
            c.eq(a["badgeOverlaps"], [], "A badge overlaps none")
            c.eq(a["badgesOutsideBoard"], [], "A badges inside board")
            c.eq(a["overlayItems"], 8, "A overlay items = 8 (6 fail + 2 warn)")
            c.eq(a["overlayKeyboard"], True, "A SVG badges role=button tabindex=0 aria-label")
            c.eq(a["rows"], 13, "A findings rows = 13")
            page.screenshot(path=str(SHOTS / "violations.png"), full_page=False)
            c.ok((SHOTS / "violations.png").exists(), "docs/screenshots/violations.png saved")

            # Single-report Export JSON in Violations mode
            fname_a, js_a = download_json(page, tmp, "violations-export")
            c.ok(js_a.get("status") == "NEEDS_FIXES" and js_a.get("mode") != "compare", "Violations Export = single Sample A report JSON")
            c.ok("scaleConfirmed" in js_a and js_a["summary"].get("rulesEvaluated") == 8, "report JSON carries scaleConfirmed + rulesEvaluated")
            c.eq(js_a.get("scaleConfirmed"), True, "Sample A scaleConfirmed true")

            # ------------------------------------------------------------------
            # B. Compare from Violations → header + deterministic export
            # ------------------------------------------------------------------
            print("\n[B] Compare (entered from Violations)")
            page.click('#modeSeg [data-mode="compare"]')
            page.wait_for_function("() => !document.getElementById('compareView').hidden", timeout=10000)
            page.wait_for_selector("#boardAfter .pass-mark", timeout=10000)
            page.wait_for_timeout(500)
            cmp = page.evaluate(COMPARE_JS)
            c.eq(cmp["after"], "AFTER · SAMPLE B — PASS · 0 FAIL · 3 UNCHECKED", "Compare AFTER header includes 3 UNCHECKED")
            c.ok("3 UNCHECKED" in cmp["before"] or "SAMPLE A" in cmp["before"], "Compare BEFORE header names Sample A")
            c.eq(len(cmp["deltas"]), 4, "Compare shows 4 delta cards")
            c.ok(cmp["note"] and "built-in Sample A and Sample B" in cmp["note"], "Compare view notes built-in samples A & B")
            page.screenshot(path=str(SHOTS / "compare.png"), full_page=False)
            c.ok((SHOTS / "compare.png").exists(), "docs/screenshots/compare.png saved")

            fname_c1, js_c1 = download_json(page, tmp, "compare-from-violations")
            c.eq(sorted(js_c1.keys()), ["deltas", "mode", "sampleA", "sampleB"], "Compare export bundle keys = mode/sampleA/sampleB/deltas")
            c.eq(js_c1["mode"], "compare", "Compare export mode=compare")
            c.eq(len(js_c1["deltas"]), 4, "Compare export deltas = 4")
            c.ok(js_c1["sampleA"]["status"] == "NEEDS_FIXES" and js_c1["sampleB"]["status"] == "PASS", "Compare export carries Sample A + Sample B reports")

            # ------------------------------------------------------------------
            # C. Pass mode + Compare entered from Pass → identical export
            # ------------------------------------------------------------------
            print("\n[C] Pass + Compare (entered from Pass)")
            page.click('#modeSeg [data-mode="pass"]')
            wait_verdict(page, "PASS")
            page.wait_for_timeout(300)
            b = page.evaluate(STATE_JS)
            c.eq(b["verdict"], "PASS", "Pass verdict PASS")
            c.eq(b["kpis"], ["0", "0", "10", "3"], "Pass KPI counts 0/0/10/3")
            c.eq(b["badgeOverlaps"], [], "Pass badge overlaps none")
            c.ok("status-badge--pass" in b["verdictClass"], "Pass badge green class")

            page.click('#modeSeg [data-mode="compare"]')
            page.wait_for_function("() => !document.getElementById('compareView').hidden", timeout=10000)
            page.wait_for_timeout(500)
            fname_c2, js_c2 = download_json(page, tmp, "compare-from-pass")
            c.eq(js_c2, js_c1, "Compare export identical from Violations and Pass entry paths")
            c.eq(fname_c1, fname_c2, "Compare export filename identical from both entry paths")

            # ------------------------------------------------------------------
            # D. Keyboard accessibility (P1-7)
            # ------------------------------------------------------------------
            print("\n[D] Keyboard accessibility")
            page.click('#modeSeg [data-mode="violations"]')
            wait_verdict(page, "NEEDS FIXES")
            page.wait_for_timeout(400)

            # Filters: Space / Enter keeps focus after re-render
            page.focus('#filters .filter[data-filter="fail"]')
            page.keyboard.press("Space")
            page.wait_for_timeout(200)
            ai = active_info(page)
            c.eq(ai["filterKey"], "fail", "Filter Space keeps focus on Fail filter")
            c.eq(page.evaluate("() => document.querySelector('#filters .filter.is-active').dataset.filter"), "fail", "Filter Space activates Fail")
            c.eq(page.evaluate("() => document.querySelectorAll('.finding').length"), 6, "Fail filter shows 6 rows")
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            ai2 = active_info(page)
            c.eq(ai2["filterKey"], "fail", "Filter Enter keeps focus on Fail filter")
            page.focus('#filters .filter[data-filter="all"]')
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            c.eq((active_info(page))["filterKey"], "all", "Filter Enter returns to All with focus")
            c.eq(page.evaluate("() => document.querySelectorAll('.finding').length"), 13, "All filter shows 13 rows")

            # Finding row: Enter / Space keeps focus after re-render
            first_row = page.evaluate("() => document.querySelector('.finding').dataset.findingId")
            page.focus(".finding")
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            ai3 = active_info(page)
            c.eq(ai3["findingId"], first_row, "Finding row Enter keeps focus on the row")
            c.ok("finding" in (ai3["cls"] or ""), "Focused element is still the finding row, not BODY")
            second_id = page.evaluate("() => document.querySelectorAll('.finding')[1].dataset.findingId")
            page.evaluate("(id) => document.querySelector(`.finding[data-finding-id=\"${CSS.escape(id)}\"]`).focus()", second_id)
            page.keyboard.press("Space")
            page.wait_for_timeout(200)
            ai4 = active_info(page)
            c.eq(ai4["findingId"], second_id, "Finding row Space keeps focus on the row")
            c.eq(page.evaluate("() => document.querySelector('.finding.is-active').dataset.findingId"), second_id, "Finding row Space selects the row")

            # SVG badge Enter / Space selects the matching row
            badge_ids = page.evaluate("() => [...document.querySelectorAll('#board .ov-item')].map(g => g.dataset.findingId)")
            page.evaluate("(id) => document.querySelector(`#board .ov-item[data-finding-id=\"${CSS.escape(id)}\"]`).focus()", badge_ids[3])
            page.keyboard.press("Enter")
            page.wait_for_timeout(250)
            c.eq(page.evaluate("() => document.querySelector('.finding.is-active').dataset.findingId"), badge_ids[3], "SVG badge Enter selects matching row")
            c.eq((active_info(page))["findingId"], badge_ids[3], "SVG badge Enter moves focus to selected row")
            page.evaluate("(id) => document.querySelector(`#board .ov-item[data-finding-id=\"${CSS.escape(id)}\"]`).focus()", badge_ids[4])
            page.keyboard.press("Space")
            page.wait_for_timeout(250)
            c.eq(page.evaluate("() => document.querySelector('.finding.is-active').dataset.findingId"), badge_ids[4], "SVG badge Space selects matching row")
            c.eq(page.evaluate("() => document.querySelectorAll('#board .ov-item.is-active').length"), 1, "Exactly one SVG overlay active")

            # Rules drawer: focus trap + inert + Esc restores focus
            page.focus("#btnRules")
            page.keyboard.press("Enter")
            page.wait_for_timeout(300)
            c.eq(page.evaluate("() => document.getElementById('rulesDrawer').hidden"), False, "Rules drawer opens")
            c.eq(page.evaluate("() => document.getElementById('app').hasAttribute('inert')"), True, "Background #app is inert while drawer open")
            c.eq(page.evaluate("() => document.getElementById('rulesDrawer').getAttribute('aria-modal')"), "true", "Drawer aria-modal=true")
            c.eq((active_info(page))["id"], "btnCloseDrawer", "Initial drawer focus on close button")
            trap_ok = True
            seen = []
            for _ in range(8):
                page.keyboard.press("Tab")
                page.wait_for_timeout(60)
                info = active_info(page)
                seen.append(info["id"] or info["tag"])
                if not info["inDrawer"]:
                    trap_ok = False
            c.ok(trap_ok, "Tab x8 stays inside Rules drawer (focus trap)", seen)
            trap_back = True
            for _ in range(5):
                page.keyboard.press("Shift+Tab")
                page.wait_for_timeout(60)
                if not active_info(page)["inDrawer"]:
                    trap_back = False
            c.ok(trap_back, "Shift+Tab x5 stays inside Rules drawer")
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            c.eq(page.evaluate("() => document.getElementById('rulesDrawer').hidden"), True, "Escape closes Rules drawer")
            c.eq((active_info(page))["id"], "btnRules", "Focus returns to Rules trigger button")
            c.eq(page.evaluate("() => document.getElementById('app').hasAttribute('inert')"), False, "Background inert removed after close")
            c.ok(page.evaluate("() => document.querySelector('#drawerBody .drawer__foot').textContent.includes('Not affiliated with or endorsed by BANA')"), "Drawer footer has non-affiliation notice")
            c.ok(page.evaluate("() => document.querySelector('.app-footer').textContent.includes('Not affiliated with or endorsed by BANA')"), "Page footer has non-affiliation notice")

            # ------------------------------------------------------------------
            # E. Upload path — P0-1 repro, 4-state verdicts, P1-4 strict XML, P1-5 hidden
            # ------------------------------------------------------------------
            print("\n[E] Uploads: preserveAspectRatio / 4-state / strict XML / hidden")

            upload(page, "par-repro.svg", SVG_PAR_REPRO, "NEEDS FIXES")
            u = page.evaluate(STATE_JS)
            row_text = page.evaluate("() => document.querySelector('.finding.is-active .finding__title').textContent + ' | ' + document.querySelector('.finding.is-active').textContent.replace(/\\s+/g,' ')")
            c.eq(u["kpis"][0], "1", "P0-1 repro: exactly 1 FAIL (6.0 mm < 12.5 mm)")
            c.ok("6.0 mm" in row_text, "P0-1 repro measured value is 6.0 mm", row_text[:160])
            c.ok("6 × 6 mm" in u["docmeta"] or "140 × 60 mm" in u["docmeta"], "P0-1 repro doc meta 140 × 60 mm", u["docmeta"])

            upload(page, "unitless.svg", SVG_UNITLESS, "REVIEW REQUIRED")
            u2 = page.evaluate(STATE_JS)
            c.ok("REVIEW REQUIRED" in u2["verdict"], "Unitless SVG → REVIEW REQUIRED")
            c.ok("status-badge--review" in u2["verdictClass"], "REVIEW REQUIRED badge neutral class")
            c.ok("assumed" in u2["docmeta"] and "review required" in u2["docmeta"], "Doc meta flags assumed scale — review required", u2["docmeta"])
            c.eq(u2["kpis"][0], "0", "Unitless SVG has 0 FAIL")
            c.ok(page.evaluate("() => document.querySelectorAll('#notes .note').length") >= 1, "SCALE_ASSUMED note shown")
            page.evaluate("() => { if (document.activeElement) document.activeElement.blur(); }")
            page.wait_for_timeout(150)
            page.screenshot(path=str(SHOTS / "review-required.png"), full_page=False)
            c.ok((SHOTS / "review-required.png").exists(), "docs/screenshots/review-required.png saved")

            upload(page, "empty.svg", SVG_EMPTY, "REVIEW REQUIRED")
            u3 = page.evaluate(STATE_JS)
            c.eq(u3["verdict"], "REVIEW REQUIRED", "Empty SVG → REVIEW REQUIRED")
            c.eq(u3["kpis"], ["0", "0", "0", "3"], "Empty SVG KPI 0/0/0/3")

            upload(page, "warn-only.svg", SVG_WARN_ONLY, "PASS WITH WARNINGS")
            u4 = page.evaluate(STATE_JS)
            c.eq(u4["verdict"], "PASS WITH WARNINGS", "Warn-only SVG → PASS WITH WARNINGS")
            c.ok("status-badge--warnings" in u4["verdictClass"], "PASS WITH WARNINGS amber class")

            upload(page, "hidden.svg", SVG_HIDDEN, "PASS")
            u5 = page.evaluate(STATE_JS)
            c.eq(u5["kpis"], ["0", "0", "1", "4"], "Hidden elements: 0 fail, 1 pass, 3 global + 1 hidden not checked")
            c.eq(u5["verdict"], "PASS", "Hidden elements excluded → PASS")

            # Strict XML: unquoted attributes must error, keep the previous valid report,
            # and block Export JSON until a valid file is checked again.
            before = page.evaluate(STATE_JS)
            upload(page, "broken-unquoted.svg", SVG_UNQUOTED)
            page.wait_for_function("() => !document.getElementById('errorBox').hidden", timeout=5000)
            err_text = page.evaluate("() => document.getElementById('errorBox').textContent")
            after = page.evaluate(STATE_JS)
            c.ok("unquoted" in err_text.lower() or "parse error" in err_text.lower(), "Unquoted attrs show clear parse error banner", err_text[:140])
            c.eq(after["verdict"], before["verdict"], "Parse error does not overwrite the previous valid verdict")
            c.eq(after["kpis"], before["kpis"], "Parse error does not overwrite the previous valid report")
            c.eq(after["sub"], before["sub"], "Parse error keeps previous file name in inspector")
            c.eq(after["exportDisabled"], True, "Export JSON disabled while parse error is showing")
            c.ok("broken-unquoted.svg" in err_text, "Error banner names the rejected file", err_text[:140])

            # Valid file clears the error and re-enables export
            upload(page, "warn-only.svg", SVG_WARN_ONLY, "PASS WITH WARNINGS")
            c.eq(page.evaluate("() => document.getElementById('errorBox').hidden"), True, "Valid upload clears error banner")
            c.eq(page.evaluate("() => document.getElementById('btnExport').disabled"), False, "Export JSON re-enabled after valid check")

            # ------------------------------------------------------------------
            # E2. v3 general-SVG exceptions — 7 upload cases
            # ------------------------------------------------------------------
            print("\n[E2] v3 general-SVG exceptions (7 upload cases)")

            def notes_text():
                return page.evaluate("() => document.getElementById('notes').innerText")

            def click_row(match):
                clicked = page.evaluate("""(m) => {
                  const row = [...document.querySelectorAll('#findingsList .finding')].find((r) => r.textContent.includes(m));
                  if (!row) return false;
                  row.click();
                  return true;
                }""", match)
                page.wait_for_timeout(180)
                return clicked

            def active_row_text():
                return page.evaluate("() => { const r = document.querySelector('.finding.is-active'); return r ? r.innerText.replace(/\\s+/g, ' ') : ''; }")

            # Case 1: coordinate units on child geometry (x2="100%") → REVIEW REQUIRED, no false PASS/FAIL
            upload(page, "unit-percent.svg", SVG_UNIT_PERCENT, "REVIEW REQUIRED")
            v1 = page.evaluate(STATE_JS)
            c.eq(v1["verdict"], "REVIEW REQUIRED", "v3 case 1 (x2=100%): REVIEW REQUIRED (not PASS)")
            c.eq(v1["kpis"][0], "0", "v3 case 1: 0 FAIL")
            c.eq(v1["kpis"][2], "0", "v3 case 1: no PASS finding emitted")
            c.ok(int(v1["kpis"][3]) >= 4, "v3 case 1: explicit not_checked item added", v1["kpis"])
            c.ok("unit suffix" in notes_text(), "v3 case 1: note explains geometry unit suffix")
            c.ok(click_row("pct-line"), "v3 case 1: not_checked finding row exists for pct-line")
            row1 = active_row_text()
            c.ok("unit suffix" in row1 and 'x2="100%"' in row1, "v3 case 1: finding row names the unit-suffixed attribute", row1[:180])

            # Case 2: CSS transform in inline style → REVIEW REQUIRED, no false PASS
            upload(page, "css-transform.svg", SVG_CSS_TRANSFORM, "REVIEW REQUIRED")
            v2 = page.evaluate(STATE_JS)
            c.eq(v2["verdict"], "REVIEW REQUIRED", "v3 case 2 (style transform): REVIEW REQUIRED")
            c.eq(v2["kpis"][0], "0", "v3 case 2: 0 FAIL")
            c.eq(v2["kpis"][2], "0", "v3 case 2: no PASS finding")
            c.ok(int(v2["kpis"][3]) >= 4, "v3 case 2: explicit not_checked item", v2["kpis"])
            c.ok("CSS transform" in notes_text(), "v3 case 2: note explains CSS transform")
            c.ok(click_row("scaled"), "v3 case 2: not_checked finding row exists for scaled")
            row2 = active_row_text()
            c.ok("CSS transform" in row2, "v3 case 2: finding row explains CSS transform", row2[:180])

            # Case 3: root <svg> inline style sizing → scale unconfirmed, REVIEW REQUIRED
            upload(page, "root-style-size.svg", SVG_ROOT_STYLE_SIZE, "REVIEW REQUIRED")
            v3 = page.evaluate(STATE_JS)
            c.eq(v3["verdict"], "REVIEW REQUIRED", "v3 case 3 (root style width/height): REVIEW REQUIRED")
            c.eq(v3["kpis"][0], "0", "v3 case 3: 0 FAIL")
            c.eq(v3["kpis"][2], "0", "v3 case 3: no PASS finding measured from overridden attrs")
            c.ok(int(v3["kpis"][3]) >= 4, "v3 case 3: explicit not_checked item", v3["kpis"])
            c.ok("unconfirmed" in v3["docmeta"], "v3 case 3: doc meta marks scale unconfirmed", v3["docmeta"])
            c.ok("inline style sizing" in notes_text(), "v3 case 3: note explains root style sizing")

            # Case 4: <style>.hidden{display:none}</style> → NO false FAIL, REVIEW REQUIRED
            upload(page, "stylesheet-hidden.svg", SVG_STYLESHEET_HIDDEN, "REVIEW REQUIRED")
            v4 = page.evaluate(STATE_JS)
            c.eq(v4["verdict"], "REVIEW REQUIRED", "v3 case 4 (style display:none): REVIEW REQUIRED")
            c.eq(v4["kpis"][0], "0", "v3 case 4: hidden line does NOT produce a false FAIL")
            c.eq(v4["kpis"][2], "0", "v3 case 4: stylesheet-styled elements not passed")
            c.ok(int(v4["kpis"][3]) >= 4, "v3 case 4: explicit stylesheet not_checked item", v4["kpis"])
            c.ok("stylesheet" in notes_text().lower(), "v3 case 4: note explains stylesheet cascade")
            c.ok(click_row("stylesheet"), "v3 case 4: stylesheet not_checked finding row exists")
            row4 = active_row_text()
            c.ok("stylesheet cascade is not evaluated" in row4, "v3 case 4: finding row explicit about stylesheet", row4[:180])
            c.ok(page.evaluate("() => document.querySelectorAll('.finding--fail').length") == 0, "v3 case 4: zero FAIL rows rendered")

            # Case 5: visibility="visible" child overrides hidden ancestor → measured (0.2 mm FAIL)
            upload(page, "vis-override.svg", SVG_VIS_OVERRIDE, "NEEDS FIXES")
            v5 = page.evaluate(STATE_JS)
            c.eq(v5["verdict"], "NEEDS FIXES", "v3 case 5 (visibility override): NEEDS FIXES")
            c.eq(v5["kpis"], ["1", "0", "1", "4"], "v3 case 5: KPIs 1 FAIL / 0 WARN / 1 PASS / 4 NC")
            row5 = page.evaluate("() => document.querySelector('.finding.is-active').textContent.replace(/\\s+/g,' ')")
            c.ok("0.2 mm" in row5 and "revealed" in row5, "v3 case 5: overridden child measured at 0.2 mm FAIL", row5[:160])
            c.ok(page.evaluate("() => [...document.querySelectorAll('.finding')].some((r) => r.textContent.includes('hidden-elements') || r.textContent.includes('hidden element'))"), "v3 case 5: hidden ancestor still noted as excluded")

            # Case 6: missing SVG namespace → rejected, previous report preserved, Export disabled
            before6 = page.evaluate(STATE_JS)
            c.eq(before6["exportDisabled"], False, "v3 case 6: Export enabled before the rejected upload")
            upload(page, "no-xmlns.svg", SVG_NO_XMLNS)
            page.wait_for_function("() => !document.getElementById('errorBox').hidden", timeout=5000)
            err6 = page.evaluate("() => document.getElementById('errorBox').textContent")
            after6 = page.evaluate(STATE_JS)
            c.ok("no-xmlns.svg" in err6, "v3 case 6: error banner names the rejected file", err6[:160])
            c.ok("namespace" in err6.lower() or "not an svg" in err6.lower(), "v3 case 6: error banner explains missing SVG namespace", err6[:160])
            c.eq(after6["verdict"], before6["verdict"], "v3 case 6: previous verdict preserved")
            c.eq(after6["kpis"], before6["kpis"], "v3 case 6: previous report preserved")
            c.eq(after6["sub"], before6["sub"], "v3 case 6: previous file name preserved in inspector")
            c.eq(after6["exportDisabled"], True, "v3 case 6: Export JSON disabled while error showing")

            # Case 7: illegal character reference &#0; / &#x0; → rejected, previous report preserved, Export disabled
            upload(page, "illegal-ref-dec.svg", SVG_ILLEGAL_REF)
            page.wait_for_function("() => !document.getElementById('errorBox').hidden", timeout=5000)
            err7 = page.evaluate("() => document.getElementById('errorBox').textContent")
            after7 = page.evaluate(STATE_JS)
            c.ok("illegal-ref-dec.svg" in err7, "v3 case 7 (&#0;): error banner names the rejected file", err7[:160])
            c.ok("not allowed in XML 1.0" in err7 or "character reference" in err7, "v3 case 7 (&#0;): XML 1.0 character error message", err7[:160])
            c.eq(after7["verdict"], before6["verdict"], "v3 case 7 (&#0;): previous verdict preserved")
            c.eq(after7["kpis"], before6["kpis"], "v3 case 7 (&#0;): previous report preserved")
            c.eq(after7["exportDisabled"], True, "v3 case 7 (&#0;): Export JSON disabled")

            upload(page, "illegal-ref-hex.svg", SVG_ILLEGAL_REF_HEX)
            page.wait_for_function("() => document.getElementById('errorBox').textContent.includes('illegal-ref-hex.svg')", timeout=5000)
            err7b = page.evaluate("() => document.getElementById('errorBox').textContent")
            after7b = page.evaluate(STATE_JS)
            c.ok("illegal-ref-hex.svg" in err7b and ("not allowed in XML 1.0" in err7b or "character reference" in err7b), "v3 case 7 (&#x0;): rejected with XML 1.0 character error", err7b[:160])
            c.eq(after7b["verdict"], before6["verdict"], "v3 case 7 (&#x0;): previous verdict preserved")
            c.eq(after7b["kpis"], before6["kpis"], "v3 case 7 (&#x0;): previous report preserved")
            c.eq(after7b["exportDisabled"], True, "v3 case 7 (&#x0;): Export JSON disabled")

            # A valid upload recovers from the error state and re-enables export.
            upload(page, "unit-percent.svg", SVG_UNIT_PERCENT, "REVIEW REQUIRED")
            c.eq(page.evaluate("() => document.getElementById('errorBox').hidden"), True, "v3: valid upload clears the error banner")
            c.eq(page.evaluate("() => document.getElementById('btnExport').disabled"), False, "v3: Export JSON re-enabled after valid check")

            # ------------------------------------------------------------------
            # F. Responsive layout 320 / 375 / 390 / 768 (all modes)
            # ------------------------------------------------------------------
            print("\n[F] Responsive 320 / 375 / 390 / 768")
            page.goto(url, wait_until="networkidle")
            wait_verdict(page, "NEEDS FIXES")
            page.wait_for_timeout(300)
            for w, h in [(320, 640), (375, 812), (390, 844), (768, 1024)]:
                page.set_viewport_size({"width": w, "height": h})
                page.wait_for_timeout(300)
                page.click('#modeSeg [data-mode="violations"]')
                wait_verdict(page, "NEEDS FIXES")
                page.wait_for_timeout(300)
                r = page.evaluate(RESPONSIVE_JS)
                c.ok(r["topbarSW"] <= r["topbarCW"], f"{w}px violations: topbar no clipping ({r['topbarSW']} <= {r['topbarCW']})")
                c.ok(r["docSW"] <= r["docCW"], f"{w}px violations: document no horizontal overflow ({r['docSW']} <= {r['docCW']})")
                c.eq(r["outOfViewport"], [], f"{w}px violations: all controls inside viewport")
                c.eq(r["kpiOverlaps"], [], f"{w}px violations: zero KPI/badge/meta overlaps")
                if w == 375:
                    page.evaluate("() => { if (document.activeElement) document.activeElement.blur(); }")
                    page.wait_for_timeout(100)
                    page.screenshot(path=str(SHOTS / "mobile.png"), full_page=False)
                    c.ok((SHOTS / "mobile.png").exists(), "docs/screenshots/mobile.png saved")
                    # Drawer width + tap target at 375
                    page.click("#btnRules")
                    page.wait_for_timeout(250)
                    dw = page.evaluate("""() => { const d = document.getElementById('rulesDrawer').getBoundingClientRect();
                        const b = document.getElementById('btnCloseDrawer').getBoundingClientRect();
                        return {w: d.width, left: d.left, closeW: b.width, closeH: b.height}; }""")
                    c.ok(dw["w"] <= 375 and dw["left"] >= -1, "375px Rules drawer fits viewport", dw)
                    c.ok(dw["closeW"] >= 40 and dw["closeH"] >= 40, "375px drawer close button tap-friendly (>=40px)", dw)
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(200)

                # Compare at this viewport
                page.click('#modeSeg [data-mode="compare"]')
                page.wait_for_function("() => !document.getElementById('compareView').hidden", timeout=10000)
                page.wait_for_timeout(350)
                rc = page.evaluate(RESPONSIVE_JS)
                c.ok(rc["topbarSW"] <= rc["topbarCW"], f"{w}px compare: topbar no clipping ({rc['topbarSW']} <= {rc['topbarCW']})")
                c.ok(rc["docSW"] <= rc["docCW"], f"{w}px compare: document no horizontal overflow ({rc['docSW']} <= {rc['docCW']})")
                c.eq(rc["outOfViewport"], [], f"{w}px compare: controls inside viewport")

                # Pass at this viewport
                page.click('#modeSeg [data-mode="pass"]')
                wait_verdict(page, "PASS")
                page.wait_for_timeout(250)
                rp = page.evaluate(RESPONSIVE_JS)
                c.ok(rp["topbarSW"] <= rp["topbarCW"], f"{w}px pass: topbar no clipping")
                c.ok(rp["docSW"] <= rp["docCW"], f"{w}px pass: document no horizontal overflow")
                c.eq(rp["kpiOverlaps"], [], f"{w}px pass: zero KPI/badge/meta overlaps")

            c.eq(page_errors, [], "Zero JS page errors")
            c.eq([m for m in console_msgs if m.startswith("error")], [], "Zero console errors")
            browser.close()
    except Exception as exc:  # keep evidence even on failure
        c.failed.append(f"EXCEPTION: {exc}")
        traceback.print_exc()
    finally:
        httpd.shutdown()
        httpd.server_close()

    print("\n================ SUMMARY ================")
    print(f"passed: {c.passed}")
    print(f"failed: {len(c.failed)}")
    for f in c.failed:
        print("  -", f)
    print("console:", json.dumps(console_msgs[:10], ensure_ascii=False))
    print("page errors:", json.dumps(page_errors[:10], ensure_ascii=False))
    if c.failed:
        sys.exit(1)
    print("ALL E2E CHECKS PASSED")


if __name__ == "__main__":
    main()
