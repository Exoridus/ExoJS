# Matched native stroke evidence

This fixture draws through native `Graphics`, resolves an `Rgba8Srgb` RenderTexture, and writes its exact pixels to PNG. The 2D canvas only transports the readback into the PNG encoder; it does not draw the strokes. The same fixture can import a separate baseline source checkout with `--root`.

```bash
node --import tsx test/perf/graphics-strokes/capture.ts \
  --root /absolute/path/to/source-checkout \
  --backend webgl2 \
  --chromium /absolute/path/to/chromium \
  --out /absolute/path/to/stroke-evidence \
  --motion
```

Repeat with `--backend webgpu` and a separate output directory. Without `--chromium`, Playwright selects its installed Chromium. Baseline and candidate runs must use the same fixture digest, browser, launch arguments and settings. The Vite cache belongs to the output directory so concurrent runs do not share writable caches.

## Scenarios

The target view is 768 x 432. The 36 stills cover each scenario at target density 1 and 2, each with requested sample counts 1 and 4. Contours are captured with local, screen and minimum width policies at zoom 0.75; width and grid stills additionally cover zoom 0.0001, 0.1, 10 and 10,000. Requested and effective sample counts are separate manifest fields.

| Scenario | Arrangement                                           | What to inspect                                                                                                                                                                                     |
| -------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Styles   | Three columns, three rows                             | Butt/round/square caps; miter/round/bevel joins; inside/center/outside closed-rectangle alignment. Dark dashed guides mark the authored rectangle.                                                  |
| Dashes   | Three columns, two rows                               | A joined open path, an odd dash array on a cubic curve, and a closed contour. Top row uses local width 8; bottom row uses local width 1 with a 3-texel minimum.                                     |
| Widths   | Three columns, three rows                             | Rows compare local, screen and minimum width. Columns compare uniform, nonuniform and reflected transforms. Each cell has its own clip; thick local strokes cannot obscure the other policies.      |
| Contours | Curved and concave outlines, plus a selection overlay | Gradient-painted circles, ellipses, rounded rectangles and a simple closed concave path use each width policy. Blue dashed selection bounds and square handles remain native screen-space geometry. |
| Grid     | One adaptive grid                                     | A bounded 1/2/5 world-spacing recipe with screen-width lines, five minor intervals and distinct world axes.                                                                                         |

Width examples alter authored endpoint distance inversely with zoom to keep the projected line length visible. The width still responds to the actual native transform. They do not prove large-world-coordinate precision or arbitrary path topology.

## Units and coverage

An explicit RenderTexture has no independent logical pixel-ratio metadata: one `screen` stroke unit is one target texel. Doubling the target dimensions while retaining the same view doubles the projected path length but leaves the screen stroke width constant in texels, so its displayed width halves at a fixed CSS preview size. This target-density experiment is distinct from root canvas DPR. The browser suite tests root DPR 1 and 2 separately, where six logical screen units occupy six or twelve device pixels.

Straight lines use analytic edge coverage. General joins, dashed paths and aligned closed outlines use native geometry and the effective native sample count. A one-sample capture intentionally exposes their unsmoothed triangle edges; this fixture does not describe every stroke as analytic. Noncenter alignment is demonstrated only on simple closed rectangles with noncolliding offsets.

## Deterministic motion

`--motion` writes one four-second WebM for each of the dash, width and grid scenarios. Each clip contains 48 independently rendered frames at 12 fps. Dash phase follows an authored frame index; width and grid zoom sweep logarithmically from 0.001 to 1,000. The manifest retains both the sequence index and authored frame. Playback timing is authored; the clips do not measure application frame pacing or GPU throughput.

## Provenance and failures

`capture.json` includes the source commit, source-tree digest, harness digest, browser version and executable, launch arguments, target size, native draw/upload counters, supported/effective sample counts and all capture settings. Each record says whether the source exposes `strokeOptions`; an older baseline can draw the same calls while ignoring the new options, and is labeled accordingly. WebGPU validation errors, WebGL errors, failed requests, browser crashes and console errors fail the capture command.

The independent browser tests use resolved alpha area and interior/exterior pixel probes to check widths, caps, corner regions, dash phase, alignment and style snapshots. Diagonal subpixel strokes are checked across quarter-pixel phases against exact length times width. Round endpoints, short capsules and coincident endpoints are compared with an independently integrated geometric reference and RGBA8 quantization bounds. Separate probes check authored gradient mapping and screen-width preservation through masks and cached captures, including restoration of explicit-target texel units afterward.

These images supplement those assertions; neither substitutes for native Playground interaction or human visual review. Device-loss skips are reported separately from passes. Keep output untracked under `.workspace/visual-review/current/`.
