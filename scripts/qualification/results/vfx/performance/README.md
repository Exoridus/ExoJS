# Native VFX software qualification evidence

**Historical campaign before published next integration.** These measurements retain their original source heads and failures. The [refreshed 30-cell campaign](../integration-bcd9e1b8/performance/README.md) qualifies the integrated candidate at `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63`; no old measurements have been relabeled as current-head evidence.

This directory retains **30 completed native scene profiles: 12 Inferno/Living Fog cells and 18 Shockwave source-count cells**, together with all original failures and diagnostic launch provenance. These are software-renderer observations, not physical GPU qualification or sustained performance estimates.

## Candidate and measurement scope

- Measured clean candidate: `93048e1d19c40de1fc084387984fa6af5da2e561`.
- Runtime source/build stamp: `5fa39cdd0064f384755bc50b958a5092f5168a1f`.
- Native example source/generated hash: `e6ec44f093c0650e4da1d119ceb83f511d23504f`.
- Browser: Chromium `158.0.8127.0`, Linux, headless, native 1200 x 720 canvas at DPR 1.
- Active devices: WebGL2 reports ANGLE/Vulkan SwiftShader; WebGPU reports vendor `google`, architecture `swiftshader`, fallback `true`. Neither qualifies an RTX 5070 Ti.
- Each completed profile has **24 observed warmup frames, eight measured frames and one repeat**, with unmodified requestAnimationFrame scheduling and native Playground controls. Simulation, scene rendering, field presentation, distortion, glow, foreground and native UI are included where the selected example uses them.
- WebGL2 uses the standard explicit software recipe. WebGPU uses the separately selected `--software --software-vulkan` recipe. The exact launcher arguments, adapter identity, source hashes and settings remain in every raw report.

`completed-cells.csv` contains the unrounded derived summary for all 30 completed cells, including startup observations, solver CPU submission, raw frame spacing, step/pass counts, owned field bytes, live engine-accounted bytes and transfer counters. The JSON files preserve every original frame observation. `evidence-index.json` maps retained files to their original artifacts, byte hashes and JSON semantic-equality checks. Final-candidate served runtime bytes were independently checked against all five final reports after timing ended.

## Two original deadline failures remain failures

| Original report                                      | Failed cell              | Deadline | Observed warmup frames | Measured frames | Separate completed run                                                 |
| ---------------------------------------------------- | ------------------------ | -------: | ---------------------: | --------------: | ---------------------------------------------------------------------- |
| [primary-120s.raw.json](primary-120s.raw.json)       | Inferno High / WebGPU    |    120 s |                19 / 24 |           0 / 8 | [inferno-high-webgpu-300s.raw.json](inferno-high-webgpu-300s.raw.json) |
| [fog-webgpu-120s.raw.json](fog-webgpu-120s.raw.json) | Living Fog High / WebGPU |    120 s |                22 / 24 |           0 / 8 | [fog-high-webgpu-300s.raw.json](fog-high-webgpu-300s.raw.json)         |

Both original invocations retain `status: failed`. Each High/WebGPU retry changed only the bounded deadline to 300 seconds, keeping the candidate, rendering, recipe, 24-frame warmup, eight-frame sample inventory and repeat count unchanged. Neither timeout reported device loss, engine errors, page errors or console errors. The progressing native frame inventory and resolved software GPU timing justified the larger budget. The completed High samples advanced approximately 0.467 simulation seconds while their observation windows took 45.65 and 58.32 wall seconds; they do not demonstrate real-time performance.

## Primary profiles

CPU is the engine's complete CPU-frame elapsed time, not GPU duration. GPU ranges are **latest asynchronously available timer observations**; values can repeat and can describe earlier frames. WebGL2 times its command stream including uploads; WebGPU sums render-pass intervals and excludes queue uploads. Their coverage differs. The short sample windows, different substep counts and visible queue backpressure prevent a reliable resolution speedup or backend ranking from these values.

| Backend | Native scene | Quality / simulation grid | CPU median ms | Latest GPU observation range ms | Mean fluid steps/frame | Median backend passes | Simulation / wall seconds |
| ------- | ------------ | ------------------------- | ------------: | ------------------------------: | ---------------------: | --------------------: | ------------------------: |
| webgl2  | Inferno      | Low (96 x 48)             |          6.80 |                  279.45-2962.12 |                   3.88 |                   180 |               0.45 / 5.55 |
| webgl2  | Inferno      | Balanced (160 x 69)       |          4.30 |                  587.41-3444.87 |                   2.50 |                    54 |               0.32 / 4.04 |
| webgl2  | Inferno      | High (256 x 111)          |          6.40 |                 1130.39-4946.93 |                   3.25 |                   180 |              0.42 / 15.14 |
| webgpu  | Inferno      | Low (96 x 48)             |         10.50 |                 1353.23-1532.75 |                   4.00 |                   370 |              0.47 / 10.13 |
| webgpu  | Inferno      | Balanced (160 x 69)       |         16.80 |                 2612.45-4484.41 |                   4.00 |                   370 |              0.47 / 23.66 |
| webgpu  | Inferno      | High [1] (256 x 111)      |         22.70 |                 5899.80-7724.09 |                   4.00 |                   370 |              0.47 / 45.65 |
| webgl2  | Living Fog   | Low (96 x 48)             |          6.40 |                  225.59-2450.43 |                   3.25 |                   173 |               0.42 / 5.08 |
| webgl2  | Living Fog   | Balanced (160 x 69)       |          8.30 |                  134.03-2692.10 |                   2.88 |                   173 |               0.37 / 3.37 |
| webgl2  | Living Fog   | High (256 x 111)          |          5.20 |                  850.74-4374.67 |                   2.50 |                    89 |               0.32 / 7.81 |
| webgpu  | Living Fog   | Low (96 x 48)             |         17.30 |                 1138.97-2272.65 |                   4.00 |                   353 |               0.47 / 9.74 |
| webgpu  | Living Fog   | Balanced (160 x 69)       |         23.00 |                 2511.41-3259.97 |                   4.00 |                   353 |              0.47 / 20.13 |
| webgpu  | Living Fog   | High [1] (256 x 111)      |         12.10 |                5725.85-10271.89 |                   4.00 |                   353 |              0.47 / 58.32 |

[1] Separate 300-second deadline run; the 120-second failure is retained above. All primary scenes use 32 pressure iterations. Field storage is 446,976 bytes at Low, 1,064,448 at Balanced and 2,732,544 at High, including the bounded control textures. Each simulation owns 12 persistent render-texture resources. Presentation/capture storage and backend live bytes are separately recorded in the JSON/CSV; engine-accounted bytes are not queried driver VRAM. Actual GPU allocation counts are unavailable, so these observations do not prove absence of same-size resource replacement.

Every completed profile reported zero **engine-counted scene/field readback bytes and calls**. GPU timers still retrieve their small query results asynchronously. The production simulation performs no CPU field readback.

## Shared Shockwave composition

[shockwaves-120s.raw.json](shockwaves-120s.raw.json) completed all 18 cells under the original 120-second deadline. The report verifies exactly 0, 8 or 32 active sources. Zero sources retain the native composition boundary and background capture. The listed grid is the distortion field, independent of the full scene target.

| Backend | Quality / distortion grid | Active sources | CPU median ms | Latest GPU observation range ms | Median backend passes | Median draw calls |
| ------- | ------------------------- | -------------: | ------------: | ------------------------------: | --------------------: | ----------------: |
| webgl2  | Low (192 x 96)            |              0 |          2.30 |                   157.91-668.32 |                     4 |                35 |
| webgl2  | Low (192 x 96)            |              8 |          1.80 |                   147.21-156.88 |                     4 |                35 |
| webgl2  | Low (192 x 96)            |             32 |          1.30 |                   136.82-161.35 |                     4 |                35 |
| webgl2  | Balanced (320 x 160)      |              0 |          2.20 |                   151.47-213.19 |                     4 |                35 |
| webgl2  | Balanced (320 x 160)      |              8 |          1.30 |                   158.67-186.49 |                     4 |                35 |
| webgl2  | Balanced (320 x 160)      |             32 |          2.90 |                   150.17-570.04 |                     4 |                35 |
| webgl2  | High (512 x 256)          |              0 |          1.90 |                   158.16-162.02 |                     4 |                35 |
| webgl2  | High (512 x 256)          |              8 |          1.90 |                   161.44-166.06 |                     4 |                35 |
| webgl2  | High (512 x 256)          |             32 |          1.60 |                   159.87-159.87 |                     4 |                35 |
| webgpu  | Low (192 x 96)            |              0 |          3.20 |                   185.70-375.50 |                    16 |                35 |
| webgpu  | Low (192 x 96)            |              8 |          3.00 |                   188.50-209.69 |                    16 |                35 |
| webgpu  | Low (192 x 96)            |             32 |          4.40 |                   190.66-322.84 |                    16 |                35 |
| webgpu  | Balanced (320 x 160)      |              0 |          3.00 |                   196.24-232.92 |                    16 |                35 |
| webgpu  | Balanced (320 x 160)      |              8 |          4.60 |                   192.52-245.95 |                    16 |                35 |
| webgpu  | Balanced (320 x 160)      |             32 |          4.70 |                   189.34-230.32 |                    16 |                35 |
| webgpu  | High (512 x 256)          |              0 |          4.30 |                   193.51-320.71 |                    16 |                35 |
| webgpu  | High (512 x 256)          |              8 |          4.80 |                   190.52-207.71 |                    16 |                35 |
| webgpu  | High (512 x 256)          |             32 |          4.00 |                   188.36-287.89 |                    16 |                35 |

Across these samples, the complete scene kept 35 draw calls and four WebGL2 or 16 WebGPU backend passes at all three source counts. This measures the shared-composition implementation's submission inventory. It is not a measured comparison against per-source background copies and does not establish constant shader cost as source count increases. Some WebGL2 windows retain only one distinct latest GPU timing value; the CSV records the number of distinct observations. No automatic throughput improvement is claimed from these short runs.

## Preserved browser presentation diagnosis

`diagnostics/` retains the earlier 4/8 startup smoke and initial matrix at `098d51e...`, the clean `ed44a222...` WebGPU failures, Chromium stderr, exact augmented browser arguments, wrapper copies and their hashes. These are historical diagnostics with their original heads/settings, not substitutes for the final candidate campaign.

The standard software WebGPU recipe failed native canvas presentation: Chromium could not create a `WebgpuSwapChainTexture` shared-image backing and the device reported `A valid external Instance reference no longer exists.` Offscreen numerical tests passing did not establish that the full canvas path worked. Adding only `--use-angle=swiftshader` also failed. The separately labeled full Vulkan/SwiftShader probe completed the same native Inferno Low workload with timers enabled; one `ProduceSkia` message occurred during browser close after that completed profile and remains in its process log. [Chromium issue 575926500](https://issues.chromium.org/issues/575926500) documents a closely matching independent canvas/shared-image reproduction.

The successful explicit recipe adds `--use-angle=swiftshader`, `--enable-unsafe-swiftshader`, `--use-vulkan=swiftshader` and `--enable-features=Vulkan` to WebGPU launches. The maintained `--software-vulkan` option requires `--software`; it leaves default recipes, hardware launches, WebGL2 and shared CI profiles unchanged. The final profiles used the maintained option directly, without a wrapper. Standard-recipe failures remain failures.

## Reproduction

Use the [maintained qualification guide](../../../../../packages/exojs-vfx/docs/qualification.md) for clean builds, the exact primary/source-count CLI, device verification and RTX 5070 Ti hardware qualification. The final campaign used `/tmp/chromium` in this environment and the complete candidate SHA above. Run the primary and 18-source-count commands with `--software --software-vulkan --warmup-frames 24 --frames 8 --repeats 1 --timeout-ms 120000`. The two separately labeled High/WebGPU runs use their individual scenario, `--qualities high --backends webgpu` and `--timeout-ms 300000`; do not overwrite the original failed reports.

Keep captures and other CPU/GPU jobs separate from timings. These observations contain one repeat and eight post-warmup samples per cell. Longer matched repeats on a verified physical adapter remain required for production performance conclusions.
