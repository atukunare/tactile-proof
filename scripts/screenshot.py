#!/usr/bin/env python3
"""Start a throwaway local HTTP server, drive the Tactile Print Studio UI with
headless Chromium (Playwright for Python), run layout sanity checks, and capture
the three Studio verification screenshots. The server runs in-process and is
shut down before exit.

Usage:  python3 scripts/screenshot.py
Output: docs/screenshots/studio-violations.png
        docs/screenshots/studio-pass.png
        docs/screenshots/studio-compare.png
"""

import functools
import http.server
import json
import socketserver
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "docs" / "screenshots"

STATE_JS = """() => {
  const badgeRects = [...document.querySelectorAll('#board .ov-badge__disc')].map((el) => {
    const r = el.getBoundingClientRect();
    return { label: el.parentElement.querySelector('.ov-badge__text').textContent.trim(),
             x: r.x, y: r.y, w: r.width, h: r.height };
  });
  let overlaps = [];
  for (let i = 0; i < badgeRects.length; i += 1) {
    for (let j = i + 1; j < badgeRects.length; j += 1) {
      const a = badgeRects[i]; const b = badgeRects[j];
      const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      if (hit) overlaps.push(a.label + '/' + b.label);
    }
  }
  const boardRect = document.getElementById('board').getBoundingClientRect();
  const outside = badgeRects.filter((b) => b.x < boardRect.x - 1 || b.y < boardRect.y - 1
    || b.x + b.w > boardRect.right + 1 || b.y + b.h > boardRect.bottom + 1).map((b) => b.label);
  return {
    verdict: document.getElementById('verdictBadge').textContent.trim(),
    kpis: ['kpiFail','kpiWarn','kpiPass','kpiNC'].map((id) => document.getElementById(id).textContent.trim()),
    docmeta: document.getElementById('docMeta').innerText.replace(/\\n/g, ' | '),
    rows: document.querySelectorAll('.finding').length,
    activeRow: document.querySelector('.finding.is-active .finding__title') ? document.querySelector('.finding.is-active .finding__title').textContent.trim() : null,
    overlayItems: document.querySelectorAll('#board .ov-item').length,
    badges: badgeRects.map((b) => b.label),
    badgeOverlaps: overlaps,
    badgesOutsideBoard: outside,
    notes: document.querySelectorAll('#notes .note').length,
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
  };
}"""

COMPARE_JS = """() => {
  const deltas = [...document.querySelectorAll('.delta-card')].map((c) => ({
    name: c.querySelector('.delta-card__name').textContent.trim(),
    value: c.querySelector('.delta-card__value').textContent.replace(/\\s+/g, ' ').trim(),
    note: c.querySelector('.delta-card__note').textContent.trim(),
  }));
  return {
    before: document.getElementById('compareBeforeHead').textContent.trim(),
    after: document.getElementById('compareAfterHead').textContent.trim(),
    beforeMarks: document.querySelectorAll('#boardBefore .ov-item').length,
    afterMarks: document.querySelectorAll('#boardAfter .pass-mark').length,
    deltas,
    slider: document.getElementById('compareHandle').getAttribute('aria-valuenow'),
    beforeWidth: document.getElementById('paneBefore').getBoundingClientRect().width,
    afterWidth: document.getElementById('paneAfter').getBoundingClientRect().width,
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
  };
}"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # keep test output clean
        pass


def start_server(directory: Path):
    handler = functools.partial(QuietHandler, directory=str(directory))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, httpd.server_address[1]


def wait_verdict(page, verdict):
    page.wait_for_function(
        "(v) => document.getElementById('verdictBadge').textContent.trim() === v",
        arg=verdict,
        timeout=15000,
    )
    page.wait_for_function(
        "() => { const i = document.querySelector('#board image'); return i && i.href && i.href.baseVal; }",
        timeout=10000,
    )
    page.wait_for_timeout(450)


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    httpd, port = start_server(ROOT)
    url = f"http://127.0.0.1:{port}/"
    console = []
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
            page = context.new_page()
            page.on("console", lambda m: console.append(f"{m.type}: {m.text}"))
            page.on("pageerror", lambda e: errors.append(str(e)))

            page.goto(url, wait_until="networkidle")
            wait_verdict(page, "NEEDS FIXES")
            info_a = page.evaluate(STATE_JS)
            print("VIOLATIONS:", json.dumps(info_a, ensure_ascii=False))
            page.screenshot(path=str(SHOTS / "studio-violations.png"), full_page=False)

            # Click the F5 badge -> row F5 should become active and be scrolled into view
            f5 = page.locator("#board .ov-item .ov-badge__disc").nth(4)
            f5.click()
            page.wait_for_timeout(500)
            after_click = page.evaluate("""() => ({
                activeRow: document.querySelector('.finding.is-active .finding__title').textContent.trim(),
                activeOverlay: document.querySelectorAll('#board .ov-item.is-active').length,
            })""")
            print("AFTER BADGE CLICK (F5):", json.dumps(after_click, ensure_ascii=False))
            # restore F1 as active
            page.locator("#board .ov-item .ov-badge__disc").nth(0).click()
            page.wait_for_timeout(350)

            # Pass mode -> Sample B
            page.click('#modeSeg [data-mode="pass"]')
            wait_verdict(page, "PASS")
            info_b = page.evaluate(STATE_JS)
            print("PASS:", json.dumps(info_b, ensure_ascii=False))
            page.screenshot(path=str(SHOTS / "studio-pass.png"), full_page=False)

            # Compare mode
            page.click('#modeSeg [data-mode="compare"]')
            page.wait_for_function("() => !document.getElementById('compareView').hidden", timeout=10000)
            page.wait_for_selector("#boardAfter .pass-mark", timeout=10000)
            page.wait_for_timeout(450)
            info_c = page.evaluate(COMPARE_JS)
            print("COMPARE:", json.dumps(info_c, ensure_ascii=False))
            page.screenshot(path=str(SHOTS / "studio-compare.png"), full_page=False)

            # Drag the compare slider handle to 35% and verify the split moves
            box = page.locator("#compareBody").bounding_box()
            handle = page.locator("#compareHandle").bounding_box()
            page.mouse.move(handle["x"] + handle["width"] / 2, handle["y"] + handle["height"] / 2)
            page.mouse.down()
            page.mouse.move(box["x"] + box["width"] * 0.35, handle["y"] + handle["height"] / 2, steps=8)
            page.mouse.up()
            page.wait_for_timeout(250)
            slider_after = page.evaluate("() => document.getElementById('compareHandle').getAttribute('aria-valuenow')")
            print("SLIDER AFTER DRAG:", slider_after)
            # keyboard arrow test
            page.focus("#compareHandle")
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(150)
            print("SLIDER AFTER ARROW:", page.evaluate("() => document.getElementById('compareHandle').getAttribute('aria-valuenow')"))

            # Rules drawer opens and lists 15 rules
            page.click("#btnRules")
            page.wait_for_timeout(300)
            drawer = page.evaluate("""() => ({
                open: !document.getElementById('rulesDrawer').hidden,
                rules: document.querySelectorAll('#drawerBody .rule').length,
                note: document.querySelectorAll('#drawerBody .note').length,
                overflow: document.getElementById('rulesDrawer').getBoundingClientRect().width,
            })""")
            print("RULES DRAWER:", json.dumps(drawer, ensure_ascii=False))

            print("CONSOLE:", json.dumps(console[:20], ensure_ascii=False))
            print("PAGE ERRORS:", json.dumps(errors[:20], ensure_ascii=False))
            browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
