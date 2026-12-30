# Tactile Proof

**Free, deterministic pre-flight checker for tactile graphics SVGs against the BANA 2022 guidelines.**

**Live App:** <https://main.dmqfpasi9w3sy.amplifyapp.com/> — hosted on AWS Amplify Hosting (static site, no build step).

Tactile Proof measures a tactile-graphics SVG against the component-measurement rules of the *BANA Guidelines and Standards for Tactile Graphics, 2022*, then shows every violation on top of the drawing with the measured value, the required range, the cited clause, and a plain-language fix. Every check is measured math from a frozen ruleset — no AI/LLM is in the decision path. It runs entirely in the browser: no account, no install, no server, no uploads.

> **Not affiliated with or endorsed by BANA.** Tactile Proof is an independent pre-flight checker; BANA clause text is quoted in short excerpts for rule traceability only.

![Violations workspace — Sample A with 6 FAIL and 2 WARN markers](docs/screenshots/violations.png)

*Violations workspace (Sample A: 6 FAIL · 2 WARN · 3 UNCHECKED → `NEEDS FIXES`), Before → After Compare slider (`docs/screenshots/compare.png`), and the `REVIEW REQUIRED` verdict for a unitless SVG (`docs/screenshots/review-required.png`).*

| Compare (Sample A → Sample B) | REVIEW REQUIRED (unitless SVG) |
|---|---|
| ![Compare slider](docs/screenshots/compare.png) | ![Review required](docs/screenshots/review-required.png) |

---

## Features

- **Pick or upload an SVG.** Use the built-in Sample A (violations) and Sample B (pass) or drop your own file (Upload SVG is Beta — files with unsupported constructs report *Not Checked* instead of being guessed). Malformed XML is rejected with a clear error banner; the previous valid report is kept.
- **Measured math, not heuristics.** Coordinates are converted to millimetres from `width`/`height`/`viewBox` using the real SVG `preserveAspectRatio` transform, and every rule compares measured geometry with a threshold stored in [`rules/bana2022.json`](rules/bana2022.json).
- **Honest 4-state verdict.** `NEEDS_FIXES` · `REVIEW_REQUIRED` · `PASS_WITH_WARNINGS` · `PASS` (see [Verdicts](#verdicts)).
- **See it on the drawing.** Fail boxes (red) and warn boxes (amber) are labelled `F1…` / `W1…` with leader lines to non-overlapping badges. Click a badge or a row to cross-highlight; badges are keyboard-reachable (`Enter`/`Space`).
- **Compare before → after.** A draggable split slider (mouse, touch, or arrow keys) compares Sample A against Sample B with a 4-card metric delta row (Primary Line, Dash Length, Dot Diameter, Label Gap).
- **Read measured vs required.** Each finding shows the BANA clause, original rule text, measured value (mm), required range (mm), element id, and a fix hint. Filter pills: All / Fail / Warn / Pass / Not Checked.
- **Export JSON.** Downloads the full structured report (status, `scaleConfirmed`, summary with `rulesEvaluated`, notes, findings with `bboxMm`, ruleset id/version).
- **Accessible.** Native dialog rules drawer (`aria-modal`, focus trap, `Escape` returns focus), high-contrast `:focus-visible` rings, responsive layout down to 320 px.
- **Zero dependencies, zero backend.** Plain HTML/CSS/ES modules. The same pure ES module (`src/checker.mjs`) runs in the browser and under `node --test`.

The UI is in English.

---

## Ruleset — `bana2022` v1 (frozen)

All thresholds live in [`rules/bana2022.json`](rules/bana2022.json). Each rule stores `id`, `clause`, `severity`, `title`, `originalText` (published wording), `thresholdMm`, `expectedText`, `appliesTo`, `operationalization`, `fixHint`, and `source`.

### Fail rules (must fix)

| Rule id | Clause | Threshold (mm) | Measured quantity | Source text (abridged) |
|---|---|---|---|---|
| `primary-line-min-length` | 3.4.3.2 | ≥ 12.5 | Primary line length | “Primary lines must be minimum 1/2 inch (1.25 centimeters) in length.” |
| `dashed-line-dash-length` | 3.4.3.3 | 6.0–10.0 per dash | Each dash segment in a dashed-line group / `stroke-dasharray` | “The length of each dash should be 1/4 to 3/8 inch (6 millimeters to 1 centimeter)…” |
| `lead-line-label-gap` | 3.4.3.6 | ≥ 3.0 | Min distance from a lead-line endpoint to its braille-label box | “…the other end should be at least 1/8 inch (3 millimeters) from the beginning or end of the braille label.” |
| `label-object-spacing` | 3.4.3.12 / 5.10.5 | 3.0–6.0 | Min distance from label box to its target component (lead-line-attached labels exempt) | “Labels should be placed a minimum of 1/8 inch (3 millimeters) to a maximum 1/4 inch (6 millimeters) from any other component.” |
| `point-symbol-diameter` | 3.4.3.11 | ≥ 6.0 | 2 × min radius of a circle/ellipse point symbol | “…the minimum diameter must be at least 1/4 inch (6 millimeters).” |
| `point-symbol-spacing` | 3.4.3.11 | ≥ 3.0 | Min bounding-box distance from the point to any other component (labels/leads excluded) | “The space between a point symbol and any other component must be a minimum of 1/8 inch (3 millimeters).” |
| `label-clearance-in-texture` | 3.4.3.13 | ≥ 3.0 on all sides | Min distance from label box to the edges of a textured area it sits inside | “A minimum of 1/8 inch (3 millimeters) ‘blank space’ should be allowed on all sides of the label when embedded in an area texture.” |

### Warn rules (review recommended — never fail on their own)

| Rule id | Clause | Threshold (mm) | Notes |
|---|---|---|---|
| `area-min-size` | 3.4.3.1 | shorter bbox side ≥ 6.0 | **Warn only, never Fail** — see [§3.4.3.1 unit mismatch](#3431--unit-mismatch-area-rule-is-warn-only). |
| `lead-line-length` | 3.4.3.5 | preferred 20.0–37.5 | Outside the preferred range. |
| `grid-line-spacing` | 3.4.3.9 | recommended ≥ 10.0 | Closest pair of parallel, overlapping grid lines in a grid group. |
| `locational-line-length` | 3.4.3.4 | 6.0 or 12.5 exact; clock ticks 4.5–6.0 | Ticks / auxiliary lines. |

### Not checked (always listed explicitly, never counted as Pass)

| Rule id | Clause | Why |
|---|---|---|
| `not-checked-line-weight` | — | BANA 2022 gives no numeric minimum for line weight — only relative emphasis. |
| `not-checked-line-break` | 2.11 | Recommends a break where lines cross / textures meet, but gives no numeric gap width. |
| `not-checked-braille-cell-dimensions` | 3.4.1 | Label boxes (`class="lbl"`) are trusted as approximate label areas; the separate BANA size-and-spacing document is not in ruleset v1. |
| `not-checked-unsupported-element` | — | Any `<image>`, `<text>`, `<filter>`, `<use>`, `<pattern>`, nested `<svg>`, curved `<path>`, `transform`, effect attributes, unparseable shape, etc. One entry per occurrence. |

---

## Ambiguities in the published BANA 2022 text

### §3.4.3.1 — unit mismatch (area rule is WARN only)

The published BANA 2022 text for §3.4.3.1 reads:

> “Areas. Minimum size 1/4 square inch (6 square millimeters).”

Those two values conflict: `1/4 in² ≈ 161 mm²`, whereas `6 mm² ≈ 2.4 mm × 2.4 mm`. Because the clause cannot be applied as written, **Tactile Proof never marks an area as FAIL on §3.4.3.1**:

- an area whose shorter bounding-box side is `< 6.0 mm` gets a **WARN** (conservative reading of the “6 mm” figure), with the ambiguity explained in the finding;
- the report carries an `AREA_UNIT_MISMATCH` note (`BANA 2022 §3.4.3.1 Unit Ambiguity Note`), shown as a callout in the UI when any area element is present;
- the note is always available in the **Rules & sources** drawer.

### §5.10.5 — edition discrepancy (PDF vs. web manual)

The two published editions of BANA 2022 disagree on the label-placement maximum in §5.10.5:

- **BANA 2022 PDF** (p. 5-8): “Label placement needs to be at least 1/8 inch (3 millimeters) and no more than 1/4 inch (**6 millimeters**) from the component to which it belongs.” — consistent with §3.4.3.12.
- **brailleauthority.org web manual**: prints “…no more than 1/4 inch (**1.25 centimeters**)…” — 1/4 in = 6.35 mm, not 1.25 cm.

Ruleset v1 keeps **3.0–6.0 mm** for `label-object-spacing` (the “1/4 inch” wording agrees with the PDF's 6 millimeters, and §3.4.3.12 states the same range). Both wordings are recorded in `rules/bana2022.json` (`label-object-spacing.originalText` and `thresholdMm.note`), and findings cite `3.4.3.12 / 5.10.5`.

---

## Verdicts

| Status | Meaning |
|---|---|
| `NEEDS_FIXES` | At least one FAIL finding. |
| `REVIEW_REQUIRED` | No FAIL, but `rulesEvaluated === 0` (empty, curve-only, or text-only SVG), the physical scale is unconfirmed (unitless SVG), or an unsupported construct was found (see [General-SVG guards](#general-svg-guards)). Never a false PASS. |
| `PASS_WITH_WARNINGS` | No FAIL, warnings present, rules evaluated, scale confirmed. |
| `PASS` | No FAIL, no WARN, rules evaluated, scale confirmed. |

JSON reports carry `status`, `scaleConfirmed`, `summary.rulesEvaluated`, `notes`, and `findings[]` (each with `bboxMm` and `source`).

---

## Supported scope & what is not checked

- **SVG only.** PDF input is out of scope for v1 (PDF text is often converted to outlines, making braille labels and lines indistinguishable and scale recovery unreliable).
- **Client-side only.** No accounts, no storage, no server; nothing is uploaded anywhere. Uploaded SVGs are previewed through an `<img>` blob URL, so embedded scripts never execute in the page. Upload cap: 5 MB.
- **Label boxes are approximations.** `class="lbl"` rectangles represent braille-label areas; exact braille cell dimensions (BANA *Size and Spacing of Braille Characters*) are not verified in v1 and are listed as `not_checked`.
- **Bounding-box geometry.** Distances use axis-aligned bounding boxes (conservative for non-rectangular shapes). Non-rectangular textured areas use their bounding box as the clearance boundary.
- **Transforms, curves, effects, and CSS are not guessed.** Elements with `transform`, `filter`/`mask`/`clip-path`, `<path>` curve commands, unit-suffixed geometry, CSS transforms, or `<style>` rules that affect geometry are reported as `not_checked` and downgrade the verdict to `REVIEW_REQUIRED` instead of being silently passed or failed.
- **Qualitative clauses are not scored.** e.g. §3.4.3.3 inter-dash spacing (“approximately half the dash length”), §3.4.3.4 “shown as less significant”, §3.4.3.5 “no arrowhead, straight”, §3.4.3.8–3.4.3.10 grid/axis emphasis, and §2.11 break gaps. Some are called out in `notScoredAspects` / `not_checked` entries.
- **Not a certification.** Tactile Proof is a pre-flight check. It is not BANA compliance certification and does not replace a human tactile review.
- **Scale must be declared.** If the SVG has no physical `width`/`height` unit, 1 user unit = 1 mm is assumed, flagged in the report (`SCALE_ASSUMED`, `scaleConfirmed: false`), and the overall result is `REVIEW_REQUIRED` (never `PASS`).
- **Hidden-element detection covers attributes and inline styles.** `display:none`, `visibility:hidden` (overridable by a descendant with `visibility="visible"`), or `opacity:0` as attributes or inline `style="…"`, including descendants of hidden groups, are excluded from measurement and recorded as one transparent `hidden-elements` Not Checked item. CSS rules declared in `<style>` blocks are not cascade-evaluated — such files are flagged `UNSUPPORTED_STYLESHEET` and `REVIEW_REQUIRED`.

### How measurements are defined (conventions for uploads)

| Convention | Meaning |
|---|---|
| `class="line"` on `<line>` / `<polyline>` / open straight `<path>` | Primary line candidate |
| `class="line"` on `<rect>` / `<polygon>` / `<path>` | Component object (used as a label/lead target, **not** a primary line) |
| `class="lbl"` or `data-label-for="<id>"` | Braille-label bounding box; `data-label-for` names its target component |
| `class="lead"` or `data-rule` containing `3.4.3.5`/`3.4.3.6` | Lead line |
| `class="grid"` or `data-rule="3.4.3.9"` | Grid line (grouped by parent container) |
| `class="pt"` / `class="point"` or circle/ellipse with `data-rule="3.4.3.11"` | Point symbol |
| `class="tick"` / `aux` / `locational`, or `data-rule="3.4.3.4"` | Locational/secondary line. Add `clock` (class or `data-tick="clock"`) for the 4.5–6.0 mm clock-tick range |
| `<g data-rule="3.4.3.3">` or `class="dashes"` / `dash-group` / `dashed` | Dashed-line group — child lines are scored as dash segments (not primary lines) |
| `stroke-dasharray` on a primary `<line>` | Treated as a single-element dashed line; first value = dash length |
| `class="area"` / `texture` / `textured`, or `data-rule="3.4.3.1"` | Area element. Textured areas: class containing `textur`, `data-texture="true"`, or `data-rule="3.4.3.13"` |
| Unclassified closed shapes (`rect`, `polygon`, closed `path`, `ellipse`/`circle` without point class) | Default to area / point heuristics — documented in the rule's `appliesTo` |

**Physical scale & `preserveAspectRatio`.** Millimetres come from `width`/`height` with a physical unit (`mm`, `cm`, `in`, `pt`, `pc`, `px` at 96 dpi) together with `viewBox`, mapped through the same transform the browser uses:

| `preserveAspectRatio` | Scale used | Notes |
|---|---|---|
| absent / `xMidYMid meet` (default) | `min(wMm / vb.width, hMm / vb.height)` | uniform scale; content centered (alignment offsets included in every measured coordinate) |
| `x(Min\|Mid\|Max)Y(Min\|Mid\|Max) meet` | `min(sx, sy)` | alignment offset per axis (`Min` = 0, `Max` = viewport − content) |
| `… slice` | `max(sx, sy)` | overflow is clipped in print; adds a `VIEWBOX_SLICE` note |
| `none` | `sx = wMm / vb.width`, `sy = hMm / vb.height` | non-uniform; each line is measured along its true transformed vector (circle diameters use the smaller axis); adds a `NON_UNIFORM_SCALE` note |

Repro covered by tests: `width="140mm" height="60mm" viewBox="0 0 100 100"` with `<line x1="0" y1="20" x2="10" y2="20">` → default `xMidYMid meet` gives `0.6 mm/unit` → **6.0 mm → FAIL** (not 14.0 mm PASS).

If the physical `width`/`height` is missing or unitless, the checker assumes **1 user unit = 1 mm**, adds a `SCALE_ASSUMED` note, sets `scaleConfirmed: false`, and the overall verdict is **`REVIEW_REQUIRED`**. Without a `viewBox`, physical width/height imply 1 user unit = 1 CSS px (25.4/96 mm).

**Lead ↔ label association.** A lead attaches to a label when (a) one endpoint touches the label's `data-label-for` target within 1 mm, or (b) an endpoint is within 12 mm of the nearest unassigned label box. A label with an attached lead is exempt from 3.4.3.12; its gap is scored by 3.4.3.6 instead.

**Strict XML.** The parser rejects unquoted attributes, duplicate attributes, attributes without values, invalid names, unbound namespace prefixes, unknown/bare entity references, text outside the root, multiple roots, non-SVG roots or namespaces, a missing SVG namespace, and XML 1.0 illegal characters / character references (`&#0;`, `&#x0;`, controls) — matching `DOMParser('image/svg+xml')` strictness. On a parse error the UI shows an error banner, keeps the previous valid report, and disables `Export JSON` until a valid file is checked again.

### General-SVG guards

Beyond the simple-geometry subset, the engine refuses to guess and downgrades to `REVIEW_REQUIRED` (never false PASS / false FAIL) with an explicit Not Checked item and note:

- unit suffixes on child geometry attributes (`%`, `mm`, `cm`, `in`, `pt`, `pc`, `px`, `em`) → `UNSUPPORTED_GEOMETRY_UNIT`;
- CSS transforms in inline style or stylesheet (`transform`, `translate`, `scale`, `rotate`, `transform-origin`) → `UNSUPPORTED_CSS_TRANSFORM`;
- root `<svg>` inline style sizing (`width`/`height`/`min-`/`max-`) → `UNSUPPORTED_ROOT_STYLE_SIZE`, `scaleConfirmed: false`;
- `<style>` rules that affect visibility/geometry/transform/effects/dash pattern, or `<?xml-stylesheet?>` → `UNSUPPORTED_STYLESHEET` (paint-only rules such as `stroke`/`fill`/`stroke-width` stay benign).

On every upload the UI also confirms the browser's own `DOMParser` + `Image.decode()` succeed before replacing the previous report.

---

## Built-in samples — verified results

Two synthetic sample SVGs ship in [`samples/`](samples) (1 user unit = 1 mm, 140 × 100 mm). Both are covered by `node --test`:

| Sample | Expected | Result |
|---|---|---|
| **A** — `samples/file-31.svg` | 6 intended fails + grid/lead-length warns | **6 Fail, 2 Warn, 2 Pass, 3 Not Checked** — `NEEDS_FIXES` |
| **B** — `samples/file-32.svg` | 0 fails, 0 false positives | **0 Fail, 0 Warn, 10 Pass, 3 Not Checked** — `PASS` |

Sample A findings caught (exact measurements):

| # | Clause | Rule | Element | Measured | Required |
|---|---|---|---|---|---|
| F1 | 3.4.3.2 | Primary line length | `v1-short-primary-line` | 8.0 mm | ≥ 12.5 mm |
| F2 | 3.4.3.3 | Dash length | `v2-short-dashes` | 3.0 mm (4 of 4 dashes) | 6.0–10.0 mm |
| F3 | 3.4.3.6 | Lead-line end → label gap | `v5-lead` | 1.5 mm | ≥ 3.0 mm |
| F4 | 3.4.3.11 | Point symbol diameter | `v3-small-point` | 4.0 mm | ≥ 6.0 mm |
| F5 | 3.4.3.11 | Point symbol spacing | `v3-small-point` → `v3-neighbour-line` | 2.0 mm | ≥ 3.0 mm |
| F6 | 3.4.3.12 / 5.10.5 | Label → object gap | `v4-label` | 1.5 mm | 3.0–6.0 mm |

| # | Clause | Rule | Element | Measured | Requirement |
|---|---|---|---|---|---|
| W1 | 3.4.3.5 | Lead line length (preferred) | `v5-lead` | 10.0 mm | preferred 20.0–37.5 mm |
| W2 | 3.4.3.9 | Grid line spacing (recommended) | `grid` (x = 10, 16, 22) | 6.0 mm | recommended ≥ 10.0 mm |

The `v5-label` box is exempt from 3.4.3.12 because it is connected by a lead line; only 3.4.3.6 applies to it.

---

## Quick start

No build step, no dependencies, no backend. Any static file server works because the UI uses ES modules and `fetch()`.

```bash
# 1) Run the engine tests (Node.js ≥ 20, built-in test runner)
node --test
#    or: npm test

# 2) Serve the UI locally
python3 -m http.server 4173
#    or: npm run serve
#    → open http://localhost:4173/
```

> Node is only needed for the test suite. The UI itself is plain HTML/CSS/ES modules.

### Optional: end-to-end verification

Requires Python Playwright with Chromium (`pip install playwright && playwright install chromium`). Each script starts a throwaway loopback HTTP server on an ephemeral port, drives the page in headless Chromium, and shuts the server down before exiting.

```bash
python3 scripts/e2e_verify.py   # 169 assertions; exits 0 only when every check passes
# → refreshes docs/screenshots/violations.png, compare.png, mobile.png, review-required.png

python3 scripts/screenshot.py   # capture studio screenshots only
# → docs/screenshots/studio-violations.png, studio-pass.png, studio-compare.png
```

The E2E script covers: desktop 1440×900 Violations/Pass/Compare (no badge overlaps), 4-state verdicts, the `preserveAspectRatio` repro, strict-XML error handling, hidden elements, deterministic Compare export from both entry paths, keyboard focus / focus trap / badge activation, responsive 320/375/390/768, and 7 general-SVG exception uploads (unit-suffixed geometry, inline CSS transform, root style sizing, `<style>` display:none, `visibility` override, missing `xmlns`, illegal XML character references).

---

## Tests

`tests/checker.test.mjs` uses the Node built-in test runner — **26 tests**, all passing:

| # | Area |
|---|---|
| 1 | Ruleset integrity — required fields, frozen clause coverage, frozen thresholds, area severity `warn` |
| 2 | **Sample A** — exact 6 fails / 2 warns / 2 passes / 3 not-checked, `v5-label` lead exemption, `scaleConfirmed: true`, `NEEDS_FIXES` |
| 3 | **Sample B** — 0 fail, 0 warn, exact 10 passes, 3 explicit not-checked items, `PASS` |
| 4 | §3.4.3.1 area — tiny area → `warn` (never `fail`), `AREA_UNIT_MISMATCH` note; warn-only overall → `PASS_WITH_WARNINGS` |
| 5 | Unsupported elements — `<image>`, `<filter>`, `<text>`, curved `<path>` → `not_checked`, never counted as pass |
| 6 | Millimetre scaling from `width`/`height`/`viewBox` |
| 7 | 3.4.3.4 ticks — 6 mm pass, 10 mm warn, clock tick 5 mm pass / 8 mm warn |
| 8 | Single `<line stroke-dasharray="4 2">` → dash length warn/fail path |
| 9 | 3.4.3.13 label clearance in textured area |
| 10 | `transform` → `not_checked` (never guessed as pass) |
| 11 | Non-SVG / empty / malformed XML → readable errors |
| 12 | `preserveAspectRatio` default `xMidYMid meet` → 0.6 mm/unit, centered offset → 6.0 mm FAIL |
| 13 | `slice` and `none` — `max(sx, sy)`; non-uniform scale notes |
| 14 | `xMinYMin meet` — alignment offset 0 |
| 15 | Unitless SVG → `scaleConfirmed: false`, `SCALE_ASSUMED`, `REVIEW_REQUIRED` |
| 16 | Empty / curve-only / text-only SVGs → `rulesEvaluated: 0` → `REVIEW_REQUIRED` |
| 17 | Failure precedence & clean pass |
| 18 | Strict XML — unquoted/duplicate attributes, unbound prefixes, non-SVG root/namespace, unknown entity |
| 19 | Hidden elements — attributes and inline styles never produce FAIL; single `hidden-elements` note |
| 20 | v3 — unit suffixes on geometry attributes → `UNSUPPORTED_GEOMETRY_UNIT` → `REVIEW_REQUIRED` |
| 21 | v3 — inline CSS `transform` → `UNSUPPORTED_CSS_TRANSFORM` → `REVIEW_REQUIRED` |
| 22 | v3 — root `<svg>` inline style sizing → `scaleConfirmed: false`, `UNSUPPORTED_ROOT_STYLE_SIZE` |
| 23 | v3 — `<style>` display:none → no false FAIL, `UNSUPPORTED_STYLESHEET`; paint-only stylesheet benign |
| 24 | v3 — `visibility="visible"` child overrides hidden ancestor and is measured |
| 25 | v3 — `<svg>` without `xmlns` rejected; prefixed SVG root accepted |
| 26 | v3 — XML 1.0 illegal characters and character references rejected |

---

## Project layout

```
.
├── index.html                 # English UI shell
├── assets/styles.css          # Static high-contrast styling (no CDN)
├── rules/bana2022.json        # Declarative v1 ruleset + §3.4.3.1 / §5.10.5 notes
├── src/
│   ├── xml.mjs                # Dependency-free strict XML parser (Node + browser)
│   ├── geometry.mjs           # Pure geometry / units / simple-path parser
│   ├── checker.mjs            # Deterministic rule engine → checkSvg()
│   └── ui.mjs                 # Vanilla ES-module UI controller
├── samples/
│   ├── file-31.svg            # Sample A (violations)
│   └── file-32.svg            # Sample B (pass)
├── tests/checker.test.mjs     # node --test suite (26 tests)
├── scripts/
│   ├── e2e_verify.py          # Playwright end-to-end verification + screenshot capture
│   └── screenshot.py          # Playwright studio screenshot capture
├── docs/screenshots/          # README screenshots
├── amplify.yml                # AWS Amplify Hosting build settings (static site)
├── package.json               # npm test / npm run serve (no dependencies)
├── LICENSE                    # MIT
└── README.md
```

**Data flow**

```
SVG text ──► xml.mjs (parse) ──► geometry.mjs (scale → mm, bbox, lengths, distances)
                                       │
                    rules/bana2022.json ─┴─► checker.mjs (rule-by-rule evaluation)
                                                       │
                                                       ▼
                                            report { summary, notes, findings[] }
                                                       │
                       ┌───────────────────────────────┴──────────────────────────┐
                       ▼                                                          ▼
          ui.mjs: KPI bar, findings list, SVG overlay,          Export JSON Report (download)
          Rules & sources drawer, filters
```

`src/checker.mjs` is a pure ES module: it uses **no DOM, no Node APIs, no network**. The same module runs under `node --test` and in the browser — the engine tested in CI is the engine that powers the UI.

---

## Deploy to AWS Amplify Hosting

**Live deployment:** <https://main.dmqfpasi9w3sy.amplifyapp.com/> — connected to this repository's `main` branch; every push redeploys automatically.

`amplify.yml` at the repository root publishes the static app (`index.html`, `assets/`, `src/`, `rules/`, `samples/`) from the repository root — no build step, no environment variables, no backend. `tests/`, `scripts/`, `docs/`, and `node_modules/` are excluded from the artifact.

### Console (connect GitHub) — 4 steps

1. Sign in to the AWS console and open the **AWS Amplify** console (<https://console.aws.amazon.com/amplify/apps>) → choose **Create new app**. On the *Start building with Amplify* page, select **GitHub** and choose **Next**.
2. When prompted, authenticate with GitHub and authorize the **AWS Amplify** GitHub App for the `atukunare/tactile-proof` repository.
3. Back in Amplify, select the repository `atukunare/tactile-proof` and the branch `main`, then **Next**. Amplify reads `amplify.yml` from the repository root and shows the static-site build settings (app name, no framework, no build command) — keep them as-is and choose **Next**.
4. Review and choose **Save and deploy**. The deploy takes about 2–5 minutes; the app goes live at `https://main.<app-id>.amplifyapp.com` (this repository's live URL: <https://main.dmqfpasi9w3sy.amplifyapp.com/>). Every later push to `main` redeploys automatically.

*(No Git connection? Amplify also accepts a manual deployment without a Git provider, and `amplify.yml` is not needed for that route.)*

### Possible next step: server-side report storage

The static UI is self-contained. A later, optional extension is a single AWS Lambda function importing the same `checker.mjs` unchanged (`POST /checks { svgText, fileName } → report`) with S3 report storage — no rewrite, no LLM, milliseconds per check.

---

## License

[MIT](LICENSE) © LegitStudio (atukunare)

---

## Sources

- Braille Authority of North America. *Guidelines and Standards for Tactile Graphics, 2022* — §3.4.3 Component Measurements (pp. 3-7 – 3-9), §2.11, §5.10.5, §3.4.1.
  Web manual: <https://brailleauthority.org/tg/web-manual/tgmanual.html>
- Source text verified (2026-12-30) against the BANA 2022 accessible PDF (426 pp.) and the brailleauthority.org web manual; per-rule verification dates are stored in `rules/bana2022.json`.
- Sample SVGs in `samples/` are synthetic test samples (1 user unit = 1 mm, 140 × 100 mm).

*Tactile Proof is an independent pre-flight checker. Not affiliated with or endorsed by BANA.*
