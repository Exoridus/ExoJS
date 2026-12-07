# Matched Graphics pixel evidence

This fixture renders eight identical authored drawings through the native engine into an explicit `Rgba8Srgb` RenderTexture, reads the resolved pixels, and writes PNGs without resampling. It compares geometry and edge coverage. It does not qualify browser canvas presentation, application throughput, or physical GPU speed.

Run the same fixture against separate source checkouts:

```bash
node --import tsx test/perf/graphics-visual/capture.ts \
  --root /absolute/path/to/baseline \
  --backend webgl2 \
  --chromium /absolute/path/to/chromium \
  --out /absolute/path/to/baseline-evidence \
  --motion
```

Repeat with the candidate source root and a separate output directory. `--backend webgpu` selects WebGPU; without `--chromium`, Playwright uses its installed browser. The browser arguments come from the repository's existing backend profiles.

## Content and settings

The logical target is 768 × 432. The four stills combine target resolution multipliers 1 and 2 with requested sample counts 1 and 4. The multiplier changes only offscreen pixel dimensions; the browser display scale factor stays at 1. Each record includes the requested settings, the effective target sample count, and the backend's supported sample counts. A baseline that falls back to one sample must remain labeled as one effective sample.

The layout is four columns and two rows. No labels are drawn over the measured pixels; their descriptions are stored in `capture.json`.

| Position       | Authored shape                        | Native transform |
| -------------- | ------------------------------------- | ---------------- |
| Top, first     | Circle, radius 6                      | 8×               |
| Top, second    | Ellipse, radii 8 × 3.5                | 8×               |
| Top, third     | Rounded rectangle, 14 × 9, radius 1.2 | 8×               |
| Top, fourth    | Circle, radius 0.005                  | 10,000×          |
| Bottom, first  | Open arc, radius 6, line width 0.4    | 8×               |
| Bottom, second | Cubic curve, line width 0.25          | 10×              |
| Bottom, third  | Quadratic curve, line width 0.25      | 10×              |
| Bottom, fourth | Five straight lines, line width 1.25  | 1×               |

All stills use zoom 1 and the same subpixel translation. `--motion` additionally records 48 deterministic scale/translation steps at target multiplier 1 and one sample, then encodes them at 12 fps. The resulting four-second WebM illustrates changing geometry and subpixel coverage; its playback rate is authored and is not measured runtime frame pacing.

## Provenance and failures

`capture.json` records the source commit, source-tree digest, fixture digest, Chromium version and executable, launch arguments, target dimensions, sample counts, renderer description, native draw/upload counters, and any errors. WebGPU validation scopes and WebGL errors are checked after readback. Page failures, failed requests, HTTP errors, browser crashes, and console errors are reported in the command output and manifest. A failed run exits unsuccessfully.

For matched crops, extract the same 192 × 216 logical-pixel cell from each still, multiplied by its target resolution factor. Preserve those pixels without filtering or enlargement and retain the original PNG and manifest beside the crops. Compare identical settings and identical fixture digests.

## Independent coverage measurements

`measure.py` measures the four mathematical fills in the top row without changing their PNGs. It requires Python 3, NumPy, and Pillow. Pass any number of labeled capture directories from this exact fixture:

```bash
python test/perf/graphics-visual/measure.py \
  baseline=/absolute/path/to/baseline-evidence \
  native=/absolute/path/to/native-evidence \
  --out /absolute/path/to/coverage-results.json
```

The reference intersects each ideal circle, ellipse, or rounded rectangle with vertical pixel intervals and integrates along x using 256 midpoint samples per pixel. A second 128-sample integration reports observed convergence; the result also reports reference area error against the exact mathematical area. Coverage is recovered from the known foreground/background blend in linear sRGB, using all three color channels. Eight-bit color quantization remains part of the measured error.

Integrated absolute coverage error includes misplaced geometry and raster edge coverage. Relative error divides by ideal shape area. Logical area metrics divide device-pixel area by the square of the target resolution multiplier, so density comparisons retain the same units. The reported edge mean includes ideal partial pixels, measured partial pixels, and pixels with more than 0.01 coverage error. Every record retains its image, manifest, source, and fixture digests and its effective sample count.

These are measurements of these four fills, not universal quality guarantees or pass thresholds. They do not measure strokes, arbitrary affine transforms, display scaling, motion pacing, or human visual acceptance; the native unit and pixel suites cover those separate mathematical and rendering contracts where specified.
