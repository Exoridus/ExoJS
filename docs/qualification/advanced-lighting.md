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

## Adaptive spatial lighting

`SpatialEnvironment.lightingMode` defaults to `auto`. Each environment admits up to `maxPointLights` point and punctual lights together (8 to 4096, default 256). Admission includes VFX and stays independent of assignment. `interior-many-lights` replaces three interior lamps with deterministic point lights and orbits the camera. It disables screen-space GI and keeps geometry, shadows and light lists identical across four arms.

- `fixed-list` uses a benchmark-only shader compiled with just the full loop.
- `list-only` uses the public `fixed` mode and built-in shaders.
- `clustered` forces cluster lists and allows sharing.
- `auto` starts with a full list below 16 lights. A warm grid can stay active down to 12. For larger sets, the renderer counts candidate pairs from conservative projected screen and depth bounds. Moving views use a crossover of 12.5% of lights times cells. With sharing enabled and at least 128 lights, the crossover rises to 37.5% when whole-grid lights account for at least 95% of candidate pairs. An active grid keeps that threshold down to 112 lights and a 90% share. A full list can switch back to clusters after four consecutive unchanged inputs, using the static crossover of 0.75. An existing list needs coverage two percentage points below the crossover to enter clustering. A working grid tolerates two points above the moving crossover. If a cell would lose lights, auto returns immediately to the full list and waits for four clear assignments or a settled clear view before resuming clustering. `lightAssignment.listViews` counts full-list views.

Each sample records the arm's CPU build (`lightAssignment.cpuMs`) and upload (`lightAssignment.uploadedBytes`); the GPU shade difference appears in the direct opaque pass timings. Each cell's metadata states the work its arm performs. `--light-layout` selects one placement per run and is recorded in each cell's settings and in `report.json`:

- `uniform` (low overlap) spreads the lights on a grid over the floor, each radius reaching about two neighbours;
- `hotspot` packs every light into a 1.6 m cube near the room centre, filling a few clusters beyond their 256-light bound;
- `overlap` (high overlap) uses the uniform grid with radii covering the whole visible room, so every light reaches every cluster. This is the assignment worst case;
- `mixed-10`, `mixed-15`, `mixed-25`, `mixed-50` and `mixed-75` give that share of the uniform lights the covering radius, which sweeps the pair ratio between the two;
- `pulse` grows every radius from the uniform size to full coverage and back during the timed frames, so the selection crosses its threshold in both directions.

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --scenarios interior-many-lights --backends webgl2,webgpu \
  --resolutions 1920x1080 --lights 8,32,128,256 --light-layout uniform \
  --repeats 3 --warmup 60 --frames 180 \
  --expect-adapter "RTX 5070 Ti" \
  --output .workspace/lighting-qualification/rtx5070ti-lights-uniform
```

Repeat with `overlap` (and optionally `hotspot`) into new directories. Every sample also records point lights, assigned lights, stored cluster-light pairs, the fullest cluster, occupied clusters, and dropped pairs and clusters. Forced clusters can drop pairs in `hotspot` and `overlap` above 256 lights. Each full cluster keeps its highest intensity * radius^2 lights deterministically, the drops are reported, never hidden, and the renderer warns when they start. The fixed-list arm never drops lights, so it is also the visual reference for overflow; it reports zero cluster pairs.

### Shared point-light lists

`enableClusteredLights(environment, { maxPointLights: 256 })` allows sharing by default. Pass `shareLists: false` to retain independent cluster lists with the same automatic full-list fallback. Repeating the call updates both options, so pass the capacity again to keep a custom limit. See the Solstice example. D reveals counters and L toggles sharing.

The 16 x 9 x 24 grid and the shader layout are fixed. When at least four whole-grid boxes account for half or more of the candidate pairs, all cells untouched by local lights share one ordered list. Every other cell keeps its own list. This only uses bounds already needed for assignment. Logical pair, occupancy and overflow counters still count each cell separately. At most 256 lights survive per cluster. If any cell overflows, the same stable global priority order applies to every list. The full-list fallback still evaluates all lights.

Both backends skip unchanged versions, send live texels through the final partial row, and can send just the records for consecutive color or intensity edits without overflow. The reported byte count is the payload of texture writes. It excludes driver padding and allocation. GPU storage remains at its high-water mark until reset.

After `pnpm build`, run the Node comparison from the repository root with `TSX_TSCONFIG_PATH=packages/exojs-config/typescript/base.json node --conditions=@codexo/exojs-spatial-source --import tsx scripts/qualification/lighting/clusterAssignment.ts`. It alternates independent clusters, shared clusters, fixed lists and auto for 4 through 512 lights in uniform, mixed-10, mixed-15, hotspot and overlap layouts, with four warmup and eleven measured blocks. It reports assignment and orbit-plus-assignment CPU time, the worst block average, live and retained image sizes and post-warmup image replacements. The upload estimate covers live writes for the moving view. It issues no GPU calls.

On the RTX 5070 Ti at 1080p with 256 lights, sharing reduced the WebGPU pass sum at 25% whole-grid lights from 1.41 ms for the full list to 0.61 ms for clusters. At 50%, the WebGL2 median saving of 0.25 ms was smaller than the 0.40 ms increase in CPU time. The moving crossover for shared lists splits those two cases. At the default capacity of 256 even a single crowded cell can retain every admitted light. Larger explicit budgets can trigger a full-list fallback in auto.

The original count crossover combines the historical 1080p GPU comparisons below with the moving-camera Node workload. On an Apple M3 Max with Node 24.20.0, eight uniform lights took 0.24 microseconds per assignment in both fixed and auto, compared with 20.48 for forced clusters. At 16, auto took 21.02 microseconds and selected clusters. At 256 lights, auto selected clusters for uniform and mixed-10, and the full list for mixed-15 and overlap. All 45 auto cells kept one path throughout the orbit. These CPU costs exclude shading. These results predate the moving crossover for shared lists.

For a short RTX 5070 Ti check, run this from a clean built branch. Repeat with `uniform` and a fresh output directory. Compare matched screenshots (exact within a backend), CPU build, frame preparation and submission, upload bytes, WebGPU direct-pass timestamps and whole-queue spans. WebGL2 only has whole-frame GPU spans. Check the adapter and missing samples before interpreting timings. Use `pulse` for a transition check.

```sh
node --import tsx scripts/qualification/lighting/run.ts --compare-lists --scenarios interior-many-lights --backends webgl2,webgpu --resolutions 1920x1080 --lights 256 --light-layout mixed-10 --repeats 2 --warmup 30 --frames 90 --expect-adapter "RTX 5070 Ti" --output .workspace/lighting-qualification/shared-mixed
```

`--compare-lists` selects `linear` (independent clusters), `clustered` (adaptive sharing, forced clusters) and `auto` (production dispatch). Compare the first two for overflow parity. Automatic full-list shading can differ when a forced cluster drops lights.

### Historical shared-list desktop check

On an RTX 5070 Ti (621.47, Windows, headless Chromium 153.0.8010.12), the comparison above ran at 1920 x 1080 with 256 lights, 30 warmup and 90 measured frames per run, twice per layout and backend. Within each backend and repeat, all three arms matched workload and final screenshot hashes. All 3,240 measured frames had matching timestamps. The table shows median assignment upload bytes per frame on both backends and the range of the two WebGPU median render-pass sums in ms.

| Layout   | Independent bytes | Shared bytes | Auto bytes | Independent ms | Shared ms   | Auto ms |
| -------- | ----------------- | ------------ | ---------- | -------------- | ----------- | ------- |
| mixed-10 | 426,144           | 96,128       | 96,128     | 0.369          | 0.368-0.370 | 0.369   |
| uniform  | 81,808            | 81,808       | 81,808     | 0.227-0.233    | 0.228       | 0.229   |
| pulse    | 2,619,072         | 93,504       | 8,224      | 1.772-1.774    | 1.772-1.973 | 1.408   |

For mixed-10, median assignment CPU time fell from 0.8-1.0 to 0.1-0.2 ms across both APIs. The WebGPU direct pass stayed near 0.333 ms. WebGL2 whole-frame medians varied from 0.392 to 4.149 ms for the shared arm alone. Avoid inferring a shading speedup from upload bytes or queue spans. Auto used full lists on 65 of 90 pulse frames in each repeat. Final screenshots do not prove equality at every transition. This short desktop check does not change the dispatch thresholds or establish mobile performance.

### Desktop baseline and selection thresholds before sharing

RTX 5070 Ti, driver 621.47, headless Chromium, 1920x1080, moving camera, 3 repeats x 180 frames, WebGPU render-pass sums (median of repeat medians). WebGL2 reports only whole-frame spans, which jump between about 0.2 and 6 ms between cells; it was measured at the decision boundary only and agrees in direction.

| Layout, 256 lights | Pair ratio | Clusters GPU / CPU frame | List (built-in) GPU / CPU frame |
| ------------------ | ---------- | ------------------------ | ------------------------------- |
| uniform            | 0.002      | 0.23 / 0.6 ms            | 1.38 / 0.5 ms (fixed-list 1.13) |
| hotspot            | 0.014      | 1.08 / 0.7 ms            | 1.38 / 0.5 ms                   |
| mixed-10           | 0.10       | 0.37 / 1.2 ms            | 1.38 / 0.5 ms                   |
| mixed-15           | 0.15       | 0.45 / 1.5 ms            | 1.38 / 0.5 ms                   |
| mixed-25           | 0.25       | 0.61 / 2.2 ms            | 1.38 / 0.5 ms                   |
| mixed-75           | 0.75       | 1.39 / 5.3 ms            | 1.38 / 0.5 ms                   |
| overlap            | 1.0        | 1.78 / 6.8 ms            | 1.38 / 0.5 ms                   |

Rebinning costs about 7.5 ns of CPU per cluster-light pair per frame (binning, packing and upload calls), so a moving view breaks even between 0.10 and 0.15; a view whose assignment is reused pays only shading, which breaks even at 0.75. The `auto` arm matched the cheaper arm in every layout, and `pulse` switches modes without failed frames. Up to 16 uniform lights both paths cost the same GPU time (0.12 to 0.15 ms). Built-in shaders branch once per fragment between a loop over the light records (list mode) and a loop over the cluster's index list. At 256 lights this costs 1.32 ms against 1.13 ms for the `fixed-list` reference on WebGPU (the reference compiles without the cluster loop); on WebGL2 (ANGLE, D3D11) both cost 1.04 to 1.07 ms, so the remaining gap comes from WebGPU shader compilation, not from data layout or bindings. Hoisting the branch out of the per-light loop made list mode 4% and cluster lists 4 to 6% faster on WebGPU; the thresholds above were measured before that change and still hold within those margins.

### Historical opt-in baseline

Before automatic assignment became the default, importing `enableClusteredLights` added binning to a spatial application. Today the spatial renderer includes the selector and binning code. A standalone environment and ordinary 2D applications still exclude binning. The following desktop measurements predate shared lists. At the time, the subpath measured 3.04 kB gzip and enabling it added 1.95 kB gzip to a minimal application.

WebGPU, 1080p, uniform layout, moving camera: `list-only` 0.110 / 0.130 / 0.169 / 1.322 ms at 4 / 8 / 16 / 256 lights against `auto` 0.114 / 0.131 / 0.142 / 0.218 ms. Up to eight lights the default path is as fast as clusters; from about 16 lights clusters pay off.

Mobile qualification of clustered point lights is pending. No mobile GPU, browser or power class has been measured, and desktop results do not qualify mobile performance or limits.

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

This compares identical built consumer programs and asserts that ordinary 2D and direct spatial consumers include no indirect-lighting modules. It preserves actual emitted bundles, module contributions, source stamps and SHA-256 identities. The separately selected `spatial/lighting` entry has a 19.8 KB gzip ceiling on the integration baseline. Earlier builds measured 17,703 bytes initially and 18,695 bytes after the visibility-bitmask traversal correction, with the native core and renderer SDK external. The full-consumer increment is measured separately because shared math and shader code can already be present in a spatial application.

## Software diagnostics and compiler-only checks

```sh
node --import tsx scripts/qualification/lighting/run.ts \
  --software --source --allow-dirty --compile-only \
  --scenarios interior-static,radiance-mixed \
  --output .workspace/lighting-qualification/source-compilation
```

Remove `--compile-only` and provide an installed supported Chromium executable for software-adapter native diagnostics. Use `--software-vulkan` only with the explicit software recipe where required. Compilation-only reports say `compiled-only`; they do not count as native passes. Source and dirty flags are rejected in physical mode. Keep every attempted output directory, including failures, for review.
