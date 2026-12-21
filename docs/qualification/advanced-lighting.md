# Advanced lighting qualification

## Qualification classes

The source baseline used to establish the work is qualified `next` commit `6db6dd3ad6f3ea59c5edcd585642ba5b7c51a173`, including native Spatial. The source-level transport diagnostic pins that identity explicitly. Later integration commits must retain their own source, tree, lock and build identities. The runner records all inputs and emitted browser-bundle hashes.

There are four different evidence classes:

1. Unit and numerical references establish the contracts they execute.
2. Software-adapter native tests establish shader/backend behavior on the observed adapter.
3. Native images and motion establish visible quality for the actual recorded scenarios.
4. Physical RTX 5070 Ti timestamps qualify hardware performance for the exact measured settings.

No class substitutes for a later one. In particular, the independent CPU model is not a GPU execution result, native shader compilation, visual acceptance or sub-2-ms measurement. The work remains outside the current release and the PR stays Draft until required native and visual gates pass.

## Reproduce independent references

```sh
node --import tsx scripts/qualification/lighting/reference-runner.ts \
  --width 192 --height 128 --samples 32768 \
  --output .workspace/lighting-reference/reference.json
```

The runner integrates explicit triangles independently, checks an analytical rectangle form factor, HDR constant radiance and a closed opaque blocker, then compares executable screen-space estimator models. It preserves geometry, source and capture hashes, convergence samples, absolute/relative errors, ray-query counts and scene limitations. The research document states the selection gates fixed before evaluating projected-line traversal. Native readback tests compare actual gather output separately.

For retained 2D transport use the dedicated runner and historical qualification document in [the independent 2D optimization PR](https://github.com/Exoridus/ExoJS/pull/1300). Its timings cover CPU table construction only. It reports exact table parity, p95 and worst samples as well as medians and marked dirty bytes. Dynamic CPU regressions are retained.

## Prepare the RTX 5070 Ti checkout

Use independent clean checkouts, their own dependencies and freshly built distributions. Keep both branches open for review. The browser runner rejects dirty or stale physical qualification inputs. It does not install a browser or infer its adapter from the machine name.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm size
pnpm exec playwright install chromium
```

Build the independent baseline checkout the same way. Use a pinned supported Chromium executable when the default Playwright browser is unavailable. The active ExoJS device must explicitly identify the requested RTX 5070 Ti; SwiftShader, llvmpipe, WARP and masked identities cannot qualify it. Actual backbuffer dimensions, viewport, DPR and internal lighting sizes are recorded separately.

## Native regression and first visual acquisition

```sh
pnpm exec vitest run --project=browser-webgl-chromium \
  packages/exojs-spatial/test/browser/webgl2-spatial-lighting.test.ts \
  test/rendering/browser/webgl2-transport-retention.test.ts
pnpm exec vitest run --project=browser-webgpu --no-file-parallelism \
  packages/exojs-spatial/test/browser/webgpu-spatial-lighting.test.ts \
  test/rendering/browser/webgpu-transport-retention.test.ts
```

The transport files belong to the independently reviewable 2D optimization branch. Run them in that checkout or an explicit integration checkout containing both PRs. Do not copy a passing verdict between different final trees.

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --scenarios interior-static,interior-camera,hd2d-camera,vfx-combined,multi-view \
  --backends webgl2,webgpu --resolutions 1920x1080 \
  --qualities high --scales 0.5 --repeats 1 --warmup 60 --frames 180 \
  --expect-adapter "RTX 5070 Ti" --record-motion \
  --output .workspace/visual-review/current/advanced-lighting
```

Video capture runs separately with timestamp instrumentation disabled. Videos use wall-clock capture with fixed scene simulation steps; video frames are not claimed to be deterministic exact simulation frames. Timing PNGs are read synchronously from the final native canvas after the last GPU timing endpoint and before scene teardown, outside the measured interval. Inspect the direct, ray-traversal and experimental bitmask arms and retain unfavorable output. Pixel-level native tests and offscreen/edge-on reference cases are not replaced by attractive showcase images.

## Full matched matrix

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --baseline /absolute/path/to/independent-baseline \
  --scenarios all --backends webgl2,webgpu \
  --resolutions 1280x720,1920x1080,2560x1440 \
  --qualities balanced,high --scales 0.5,1 \
  --lights 1,8,32 --occluders 24,144 --sprites 2000 \
  --repeats 3 --warmup 60 --frames 180 \
  --expect-adapter "RTX 5070 Ti" \
  --output .workspace/lighting-qualification/rtx5070ti
```

Use `--scenarios all` against an explicit integration checkout containing both the 2D and spatial lighting PRs. Before integration, run spatial scenario IDs against the spatial branch and Radiance scenario IDs with `--candidate /absolute/path/to/2d-optimization-checkout`; the qualification runner and shared fixtures remain from this branch. Otherwise the separate spatial PR intentionally still uses the baseline 2D transport implementation. Do not label that comparison an optimization result.

The full Cartesian matrix is intentionally substantial. Split it by scenario/backend/resolution into separate new directories when needed; do not lower resolution or remove bounce and then call it the same quality. Spatial arms are direct, projected hemisphere rays and experimental visibility bitmask. The same geometry, camera motion, direct lights and shadows are used for each. Radiance arms use the same fixture against separate built engine checkouts. Quality and scale arguments apply explicitly to both dimensions.

Spatial scenarios cover static interiors, independently changing lights, dynamic geometry, camera motion, an open outdoor clearing, HD-2D, combined VFX and multiple views. `outdoor-static` uses native terrain, vegetation, rocks, low terraces and three finite emissive patches; it is not the enclosed interior with a different name. The workload metadata records its minimum visual requirements and the same three direct lights across comparison arms.

Radiance scenarios distinguish vector, sparse/dense raster, mixed, normals, bounce, emission field, density medium, moving camera, moving geometry, moving lights and the recovered source-derived historical geometry. The surviving exact 24-box geometry and 2,000-sprite arrangement are reused, while the Radiance substitution and 144-box extension are labeled. This does not pretend to recover unavailable historical private recordings.

## Clustered point lights

The clustered point-light assignment is a renderer-internal prototype. The public `SpatialEnvironment` still admits eight point lights; `interior-many-lights` raises an internal admission limit to replace the interior's three lamps with `--lights` deterministic point lights (up to 4096) and orbits the camera, so the renderer rebuilds the assignment every frame. Screen-space GI is disabled in this scenario. The other spatial scenarios keep their three lamps.

The scenario compares two arms with identical geometry, camera motion, shadows and light lists:

- `fixed-list` is a benchmark-only reference: its CPU build packs only the parameter texels and light records, without binning, its upload covers only those texels, and every lit fragment evaluates every light record;
- `clustered` is the built-in path: its CPU build bins lights into view clusters and packs headers, records and index lists, its upload covers every used row, and each lit fragment evaluates only its cluster's lights.

Each sample records the arm's CPU build (`lightAssignment.cpuMs`) and upload (`lightAssignment.uploadedBytes`); the GPU shade difference appears in the direct opaque pass timings. Each cell's metadata states the work its arm performs. `--light-layout` selects one placement per run and is recorded in each cell's settings and in `report.json`:

- `uniform` (low overlap) spreads the lights on a grid over the floor, each radius reaching about two neighbours;
- `hotspot` packs every light into a 1.6 m cube near the room centre, filling a few clusters beyond their 256-light bound;
- `overlap` (high overlap) uses the uniform grid with radii covering the whole visible room, so every light reaches every cluster. This is the assignment worst case.

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --scenarios interior-many-lights --backends webgl2,webgpu \
  --resolutions 1920x1080 --lights 8,32,128,256 --light-layout uniform \
  --repeats 3 --warmup 60 --frames 180 \
  --expect-adapter "RTX 5070 Ti" \
  --output .workspace/lighting-qualification/rtx5070ti-lights-uniform
```

Repeat with `overlap` (and optionally `hotspot`) into new directories. Every sample also records point lights, assigned lights, stored cluster-light pairs, the fullest cluster, occupied clusters, and dropped pairs and clusters. Dropped pairs are expected in `hotspot` and `overlap` above 256 lights; each full cluster keeps its highest intensity * radius^2 lights deterministically, the drops are reported, never hidden, and the renderer warns when they start. The fixed-list arm never drops lights, so it is also the visual reference for overflow; it reports zero cluster pairs.

Mobile qualification of clustered point lights is pending. No mobile GPU, browser or power class has been measured, and desktop results do not qualify mobile performance or limits.

## Measurement boundaries

WebGPU reports a unique asynchronous timestamp sample for each measured frame. Its full GPU queue span is bracketed by empty compute timestamp sentinels. It includes queued uploads, all render/compute work and inter-submit gaps, so it is a conservative queue latency rather than exclusive shader execution. The sentinels perturb submission and their buffer storage is reported. Per-render-pass sums attribute direct opaque/fog, shadows, surface capture, gather/AO, GI composition and remaining application/VFX/composition work; those sums exclude uploads and independent compute work. WebGL2 reports a disjoint-checked full-frame elapsed query; per-stage GPU attribution is unavailable there. Any disjoint invalidates the run.

CPU preparation/submission, inclusive child-pass submission spans, RAF intervals, queue-drain wall time, logical texture storage, native storage and upload counts are separate observations. `sceneFramePreparationMs` covers deterministic scene mutation before `Scene.update`; `sceneUpdateMs` covers the latter callback only. Neither is silently excluded from the complete CPU frame. Queue completion is waited only after the measured frames. The final canvas readback has a separate wall-time observation; `queueDrainWallMs` is the residual wait after that synchronous capture, not total frame-completion latency. Presentation latency is not measured. Diagnostic query readbacks are explicit; ordinary scene readbacks are rejected.

The incremental spatial comparison uses paired deterministic frame identities from the GI and direct arms. It includes the capture pass, gather, ambient-occlusion work, reconstruction/composition and all extra resources in the full queue span. AO is fused into gathering and existing fog is part of native direct shading; the report does not invent independent timings for fused operations. Compare complete application frames too. Cold allocation and shader compilation occur during warmup; steady-state figures do not qualify resize spikes or first-frame latency.

Reports retain raw samples, medians, p95 and maxima. Negative differences are not clipped to zero. Missing/invalid timestamps cannot qualify a physical run. A statistically low incremental result does not automatically pass the visual acceptance gate. The 2 ms objective remains unqualified until an accepted production-quality scene, exact adapter, full measurement boundary and actual native images/motion are all available.

## Optionality and package cost

```sh
node --import tsx scripts/qualification/lighting/bundles.ts \
  --baseline /absolute/path/to/independent-built-baseline \
  --output .workspace/lighting-qualification/bundles
```

This compares identical built consumer programs and asserts that ordinary 2D and direct spatial consumers include no indirect-lighting modules. It preserves actual emitted bundles, module contributions, source stamps and SHA-256 identities. The separately selected `spatial/lighting` entry has its own 18 kB gzip ceiling, initially measured at 17,703 bytes with the native core and renderer SDK external. Existing size ceilings are unchanged. The full-consumer increment is measured separately because shared math and shader code can already be present in a spatial application.

## Software diagnostics and compiler-only checks

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --software --source --allow-dirty --compile-only \
  --scenarios interior-static,radiance-mixed \
  --output .workspace/lighting-qualification/source-compilation
```

Remove `--compile-only` and provide an installed supported Chromium executable for software-adapter native diagnostics. Use `--software-vulkan` only with the explicit software recipe where required. Compilation-only reports say `compiled-only`; they do not count as native passes. Source and dirty flags are rejected in physical mode. Keep every attempted output directory, including failures, for review.
