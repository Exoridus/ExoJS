# Native VFX qualification after published next integration

**All 30 native scene profiles completed successfully: 12 Inferno/Living Fog cells and 18 Shockwave source-count cells.** All four invocations report `diagnostic-passed`, with no new failures or retries. These are software-renderer observations, not physical GPU qualification or sustained performance estimates.

## Candidate and scope

- Measured clean candidate: `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63`.
- Measured Git tree: `7aa88337b7bc5028727fa0cba3d65885b27a51c8`.
- Published integration base: `bcd9e1b8a395a8dec6c26502048dbffbc8eb749b`.
- Runtime source/build stamp: `a5fced6361964eb1477856b60cbf9b001f9a5df2`.
- Native example source/generated hash: `b53a30c82e03bd5772b819265f00ebb926a32325`.
- Browser: Chromium `158.0.8127.0`, Linux, headless, native 1200 x 720 canvas at DPR 1.
- Active devices: WebGL2 reports ANGLE/Vulkan SwiftShader; WebGPU reports vendor `google`, architecture `swiftshader`, fallback `true`. Neither qualifies an RTX 5070 Ti.
- Every completed profile contains **24 observed warmup frames, eight measured frames and one repeat**, using native Playground controls and unmodified requestAnimationFrame scheduling.
- WebGL2 uses the standard explicit software recipe. WebGPU uses the separately selected Vulkan/SwiftShader recipe. Every raw report retains the actual launcher arguments, adapter identity and settings.

The native effect workload includes simulation, scene rendering, field presentation, distortion, glow, foreground and native UI where the selected example uses them. All four invocations verified a clean checkout and unchanged final candidate HEAD. Every recorded browser-served file was also independently checked against the working files after timing ended. The campaign ran from 2026-12-07 18:40:40 UTC through 18:58:22 UTC, with no overlapping captures, builds or test jobs.

`completed-cells.csv` contains the unrounded derived summary for all 30 cells, including startup observations, solver CPU submission, raw frame spacing, steps/passes, logical field storage, engine-accounted bytes and transfer counters. The JSON files preserve every original frame observation. `evidence-index.json` records original and retained hashes, byte counts and JSON semantic-equality checks. CSV line endings are LF.

The [earlier campaign](../../performance/README.md) remains historical evidence from its original source heads, including its two 120-second deadline failures and the failed standard WebGPU canvas recipe. This refreshed campaign has a different integrated Core tree and native UI input handling. The reports are not a controlled before/after performance experiment, and no integration speedup is inferred.

## Complete campaign inventory

| Raw report                                                                             |                                            Profiles | Deadline | Result            |
| -------------------------------------------------------------------------------------- | --------------------------------------------------: | -------: | ----------------- |
| [primary-webgl2-120s.raw.json](primary-webgl2-120s.raw.json)                           |             Inferno/Living Fog x three qualities: 6 |    120 s | diagnostic-passed |
| [primary-webgpu-low-balanced-120s.raw.json](primary-webgpu-low-balanced-120s.raw.json) |                Inferno/Living Fog x Low/Balanced: 4 |    120 s | diagnostic-passed |
| [primary-webgpu-high-300s.raw.json](primary-webgpu-high-300s.raw.json)                 |                        Inferno/Living Fog x High: 2 |    300 s | diagnostic-passed |
| [shockwaves-120s.raw.json](shockwaves-120s.raw.json)                                   | Two backends x three qualities x 0/8/32 sources: 18 |    120 s | diagnostic-passed |

The two High/WebGPU fluid cells used the larger deadline from the outset because the earlier campaign had demonstrated progressing software workloads that exceeded 120 seconds. Their warmup, sample count, repeat count, rendering and simulation settings were unchanged. There were no deadline extensions or retries during this refreshed campaign. All 30 cells reported no engine, page, console or server errors.

## Primary profiles

CPU is the engine's complete CPU-frame elapsed time, not GPU duration. GPU ranges are **latest asynchronously available timer observations**; values can repeat and describe earlier frames. WebGL2 times its command stream including uploads; WebGPU sums render-pass intervals and excludes queue uploads. Their coverage differs. Short windows, different substep counts and visible queue backpressure prevent a reliable resolution speedup or backend ranking from these values.

| Backend | Native scene | Quality / simulation grid | CPU median ms | Latest GPU observation range ms | Mean fluid steps/frame | Median backend passes | Simulation / wall seconds |
| ------- | ------------ | ------------------------- | ------------: | ------------------------------: | ---------------------: | --------------------: | ------------------------: |
| webgl2  | Inferno      | Low (96 x 48)             |          3.80 |                  422.75-2577.95 |                   2.50 |                    96 |               0.32 / 2.35 |
| webgl2  | Inferno      | Balanced (160 x 69)       |          5.30 |                  293.50-2715.86 |                   3.12 |                   180 |               0.40 / 6.45 |
| webgl2  | Inferno      | High (256 x 111)          |          1.90 |                  318.49-3138.10 |                   1.38 |                    54 |               0.17 / 3.12 |
| webgpu  | Inferno      | Low (96 x 48)             |         21.00 |                 1385.79-3291.26 |                   4.00 |                   370 |              0.47 / 13.42 |
| webgpu  | Inferno      | Balanced (160 x 69)       |         16.20 |                 2594.15-2884.63 |                   4.00 |                   370 |              0.47 / 19.17 |
| webgpu  | Inferno      | High [1] (256 x 111)      |         11.20 |                 5847.64-7168.51 |                   4.00 |                   370 |              0.47 / 44.11 |
| webgl2  | Living Fog   | Low (96 x 48)             |          7.00 |                  119.05-2169.31 |                   3.00 |                   173 |               0.38 / 2.36 |
| webgl2  | Living Fog   | Balanced (160 x 69)       |          4.10 |                   95.87-2721.11 |                   2.88 |                   173 |               0.35 / 5.27 |
| webgl2  | Living Fog   | High (256 x 111)          |          3.60 |                  268.50-6131.91 |                   2.50 |                    47 |              0.32 / 14.61 |
| webgpu  | Living Fog   | Low (96 x 48)             |         20.00 |                 1224.51-3033.06 |                   4.00 |                   353 |              0.47 / 12.12 |
| webgpu  | Living Fog   | Balanced (160 x 69)       |         21.50 |                 2353.89-3809.78 |                   4.00 |                   353 |              0.47 / 20.91 |
| webgpu  | Living Fog   | High [1] (256 x 111)      |         10.30 |                 5552.06-5984.74 |                   4.00 |                   353 |              0.47 / 41.17 |

[1] Preselected 300-second deadline. Every primary simulation uses 32 pressure iterations. Logical field storage is 446,976 bytes at Low, 1,064,448 at Balanced and 2,732,544 at High, including the bounded control textures. Each simulation owns 12 persistent render-texture resources. Presentation/capture storage and backend live bytes are separately recorded in the JSON/CSV; engine-accounted bytes are not queried driver VRAM. Actual GPU allocation counts are unavailable, so these observations do not prove absence of same-size resource replacement.

Across all 30 cells matched to the historical campaign, logical owned-resource metrics and fluid settings are identical. Solver, backend-pass and draw inventories are also identical for fluid-step counts observed in both campaigns; complete-frame medians can differ when the step mix changes. Engine-accounted live byte extrema differ only in two WebGL2 cells: Inferno High has 136 fewer bytes at both extrema, and Living Fog High has 136 more bytes at the minimum with an unchanged maximum. These small counter/window differences do not identify driver allocations or establish a performance improvement.

The two High/WebGPU sample windows advanced about 0.467 simulation seconds while taking 44.11 and 41.17 wall seconds. Smaller or zero solver-reported dropped time does not establish real-time simulation: the native scene also clamps incoming elapsed time before the solver sees it. WebGL2 profiles scheduled differing numbers of solver substeps; a lower CPU median at a larger grid does not establish a resolution benefit.

Every completed profile reported zero **engine-counted scene/field readback bytes and calls**. GPU timers still retrieve their small query results asynchronously. The production simulation performs no CPU field readback.

## Shared Shockwave composition

All 18 source-count cells completed under the original 120-second deadline. The report verifies exactly 0, 8 or 32 active sources. Zero sources retain the native composition boundary and background capture. The listed grid is the distortion field, independent of the full scene target.

| Backend | Quality / distortion grid | Active sources | CPU median ms | Latest GPU observation range ms | Median backend passes | Median draw calls |
| ------- | ------------------------- | -------------: | ------------: | ------------------------------: | --------------------: | ----------------: |
| webgl2  | Low (192 x 96)            |              0 |          1.20 |                   151.03-158.24 |                     4 |                35 |
| webgl2  | Low (192 x 96)            |              8 |          1.80 |                   145.43-166.75 |                     4 |                35 |
| webgl2  | Low (192 x 96)            |             32 |          1.30 |                   157.48-158.76 |                     4 |                35 |
| webgl2  | Balanced (320 x 160)      |              0 |          1.60 |                   148.68-187.66 |                     4 |                35 |
| webgl2  | Balanced (320 x 160)      |              8 |          1.60 |                   168.20-168.20 |                     4 |                35 |
| webgl2  | Balanced (320 x 160)      |             32 |          1.40 |                   157.17-164.92 |                     4 |                35 |
| webgl2  | High (512 x 256)          |              0 |          1.40 |                   168.59-168.59 |                     4 |                35 |
| webgl2  | High (512 x 256)          |              8 |          1.80 |                   157.34-162.27 |                     4 |                35 |
| webgl2  | High (512 x 256)          |             32 |          1.60 |                   141.23-177.54 |                     4 |                35 |
| webgpu  | Low (192 x 96)            |              0 |          5.20 |                   186.34-238.72 |                    16 |                35 |
| webgpu  | Low (192 x 96)            |              8 |          3.20 |                   180.20-196.39 |                    16 |                35 |
| webgpu  | Low (192 x 96)            |             32 |          3.10 |                   189.03-219.71 |                    16 |                35 |
| webgpu  | Balanced (320 x 160)      |              0 |          2.60 |                   182.37-233.56 |                    16 |                35 |
| webgpu  | Balanced (320 x 160)      |              8 |          3.40 |                   187.79-275.24 |                    16 |                35 |
| webgpu  | Balanced (320 x 160)      |             32 |          8.00 |                   207.18-838.28 |                    16 |                35 |
| webgpu  | High (512 x 256)          |              0 |          2.40 |                   185.74-203.26 |                    16 |                35 |
| webgpu  | High (512 x 256)          |              8 |          2.90 |                   187.13-254.31 |                    16 |                35 |
| webgpu  | High (512 x 256)          |             32 |          4.40 |                   180.80-215.55 |                    16 |                35 |

Across these samples, the complete scene kept 35 draw calls and four WebGL2 or 16 WebGPU backend passes at all source counts. This measures the shared-composition implementation's submission inventory. It is not a measured comparison against per-source background copies and does not establish constant shader cost as source count increases. Two WebGL2 windows contain only one distinct latest GPU timing value; the CSV records the number of distinct observations. No automatic throughput improvement is claimed from these short runs.

## Reproduction

Use the [maintained qualification guide](../../../../../../packages/exojs-vfx/docs/qualification.md) for clean builds and device verification. The measured candidate and four exact invocations are shown below. This environment used `/tmp/chromium`; another installation must record its own executable, version and actual device identity. Run no competing CPU/GPU workload or captures during timing.

```bash
vfx_qualification_args=(
  --sha 5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63
  --software --software-vulkan
  --executable-path /tmp/chromium
  --warmup-frames 24 --frames 8 --repeats 1
)

node --import tsx scripts/qualification/vfx-performance.ts \
  "${vfx_qualification_args[@]}" \
  --backends webgl2 --scenarios inferno,living-fog \
  --qualities low,balanced,high --timeout-ms 120000 \
  --output .workspace/vfx-qualification/integration-bcd9e1b8/primary-webgl2

node --import tsx scripts/qualification/vfx-performance.ts \
  "${vfx_qualification_args[@]}" \
  --backends webgpu --scenarios inferno,living-fog \
  --qualities low,balanced --timeout-ms 120000 \
  --output .workspace/vfx-qualification/integration-bcd9e1b8/primary-webgpu-low-balanced

node --import tsx scripts/qualification/vfx-performance.ts \
  "${vfx_qualification_args[@]}" \
  --backends webgpu --scenarios inferno,living-fog \
  --qualities high --timeout-ms 300000 \
  --output .workspace/vfx-qualification/integration-bcd9e1b8/primary-webgpu-high

node --import tsx scripts/qualification/vfx-performance.ts \
  "${vfx_qualification_args[@]}" \
  --backends webgl2,webgpu --scenarios shockwave-impact-lab \
  --qualities low,balanced,high --source-counts 0,8,32 \
  --timeout-ms 120000 \
  --output .workspace/vfx-qualification/integration-bcd9e1b8/shockwaves
```

Each output directory must be new. The source/report settings and successful status should be verified before continuing to the next invocation; preserve any failure instead of silently adjusting its budget. The explicit `--software-vulkan` option requires `--software` and changes only the WebGPU launch recipe. Default recipes, hardware launches and shared CI browser profiles remain unchanged.

A physical GPU campaign must omit both software flags and require `--expect-adapter "RTX 5070 Ti"` as described in the guide. Missing, masked, mismatched and fallback adapter identities fail hardware qualification. Longer matched repeats on a verified physical adapter remain necessary for production throughput conclusions.
