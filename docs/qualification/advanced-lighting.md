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

Direct 2D scenarios run the same source-derived geometry under `LightmapLighting` (`direct-lightmap`, light quads with shadows) and `ForwardLighting` (`direct-forward`, one shared `LitMaterial`, no shadows) with up to 256 lights, and `direct-transmission` replaces every Lightmap occluder with a colored transmission sheet across its box diagonal. They are the light-count and sheet-count scaling evidence for deciding whether tiled or clustered light assignment is worth adding; Radiance cost is per probe and does not scale with light count the same way.

Radiance scenarios distinguish vector, sparse/dense raster, mixed, normals, bounce, emission field, density medium, moving camera, moving geometry, moving lights and the recovered source-derived historical geometry. The surviving exact 24-box geometry and 2,000-sprite arrangement are reused, while the Radiance substitution and 144-box extension are labeled. This does not pretend to recover unavailable historical private recordings.

## Measurement boundaries

WebGPU reports a unique asynchronous timestamp sample for each measured frame. Its full GPU queue span is bracketed by empty compute timestamp sentinels. It includes queued uploads, all render/compute work and inter-submit gaps, so it is a conservative queue latency rather than exclusive shader execution. The sentinels perturb submission and their buffer storage is reported. Per-render-pass sums attribute direct opaque/fog, shadows, surface capture, gather/AO, GI composition and remaining application/VFX/composition work; those sums exclude uploads and independent compute work. WebGL2 reports a disjoint-checked full-frame elapsed query; per-stage GPU attribution is unavailable there. Any disjoint invalidates the run.

CPU preparation/submission, inclusive child-pass submission spans, RAF intervals, queue-drain wall time, logical texture storage, native storage and upload counts are separate observations. `sceneFramePreparationMs` covers deterministic scene mutation before `Scene.update`; `sceneUpdateMs` covers the latter callback only. Neither is silently excluded from the complete CPU frame. Queue completion is waited only after the measured frames. The final canvas readback has a separate wall-time observation; `queueDrainWallMs` is the residual wait after that synchronous capture, not total frame-completion latency. Presentation latency is not measured. Diagnostic query readbacks are explicit; ordinary scene readbacks are rejected.

The incremental spatial comparison uses paired deterministic frame identities from the GI and direct arms. It includes the capture pass, gather, ambient-occlusion work, reconstruction/composition and all extra resources in the full queue span. AO is fused into gathering and existing fog is part of native direct shading; the report does not invent independent timings for fused operations. Compare complete application frames too. Cold allocation and shader compilation occur during warmup; steady-state figures do not qualify resize spikes or first-frame latency.

Reports retain raw samples, medians, p95 and maxima. Negative differences are not clipped to zero. Missing/invalid timestamps cannot qualify a physical run. A statistically low incremental result does not automatically pass the visual acceptance gate. The 2 ms objective remains unqualified until an accepted production-quality scene, exact adapter, full measurement boundary and actual native images/motion are all available.

## RTX 5070 Ti results

One physical run on an RTX 5070 Ti (driver 621.47), Ryzen 7 3700X, headless Chromium 153.0.8010.12, Windows 11, 1920 x 1080 output, 2D lighting at resolution scale 0.5 unless stated, three repeats of 180 measured frames after 60 warmup frames. GPU figures are medians of per-repeat medians: WebGPU per-render-pass sums, WebGL2 full-frame elapsed queries. They describe this desktop adapter only; mobile cost is not inferred from them.

- Direct light scaling (24 occluders, 2,000 sprites): Forward GPU time grows linearly with light count, about 3.7 µs per light on WebGPU and 4.6 µs on WebGL2 (0.94 and 1.18 ms at 256 lights). Lightmap stays below 0.61 ms GPU at 256 lights but becomes CPU bound: 6.0 ms CPU per frame on WebGPU and 3.7 ms on WebGL2 at 256 lights, against 1.5 and 1.1 ms with one light.
- Radiance (8 and 32 lights, 24 and 144 boxes): the candidate matches the baseline within run-to-run noise. Cascade transport and merge take 89-96% of the WebGPU pass time, from 0.3 ms (low) to 6.4 ms of a 6.6 ms pass (mixed, high, 32 lights, 24 boxes); light count barely changes it, occluder count does. High-quality mixed scenes take 6.2-9.7 ms on WebGPU and 7.0-9.1 ms on WebGL2.
- Spatial indirect lighting (1080p output): gather and ambient occlusion dominate every GI frame. WebGPU ray-march takes 5.0 ms (balanced) and 24-25 ms (high); the visibility bitmask takes 8.3-8.9 ms and 21-23 ms. Surface capture and composition stay near 0.1 ms each. The 2 ms objective is not met by either technique at these profiles.
- Transmission (32 lights, `--occluders 64`, so 64 sheets): sheets add 0.03 ms GPU over the same opaque occluders at scale 0.5 and 0.11-0.19 ms at scale 1.

## Optionality and package cost

```sh
node --import tsx scripts/qualification/lighting/bundles.ts \
  --baseline /absolute/path/to/independent-built-baseline \
  --output .workspace/lighting-qualification/bundles
```

This compares identical built consumer programs and asserts that ordinary 2D and direct spatial consumers include no indirect-lighting modules. It preserves actual emitted bundles, module contributions, source stamps and SHA-256 identities. The separately selected `spatial/lighting` entry has its own 19 kB gzip ceiling, initially measured at 17,703 bytes and at 18,695 bytes after the visibility-bitmask traversal correction, with the native core and renderer SDK external. The full-consumer increment is measured separately because shared math and shader code can already be present in a spatial application.

## Software diagnostics and compiler-only checks

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --software --source --allow-dirty --compile-only \
  --scenarios interior-static,radiance-mixed \
  --output .workspace/lighting-qualification/source-compilation
```

Remove `--compile-only` and provide an installed supported Chromium executable for software-adapter native diagnostics. Use `--software-vulkan` only with the explicit software recipe where required. Compilation-only reports say `compiled-only`; they do not count as native passes. Source and dirty flags are rejected in physical mode. Keep every attempted output directory, including failures, for review.
