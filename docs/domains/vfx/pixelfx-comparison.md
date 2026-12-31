# Native transitions compared with PixelFX

This note compares the native VFX scene transitions with the vendored PixelFX reference transitions (Burn Away, Pixel Dissolve, Star Iris). PixelFX is a reference under `tools/pixelfx-transitions` only; nothing in the runtime imports it.

## Method

Both sides run through the same `SceneDirector` and `app.frameTexture` readback in one harness ([native-harness.ts](../../../scripts/pixelfx-transitions/native-harness.ts), driven by [compare.ts](../../../scripts/pixelfx-transitions/compare.ts)):

- Canvas 320 x 180 at DPR 1, matching the atlas size. Frames are stepped manually with `app.update(timestamp)` at 30 fps, so no wall clock is involved. Each step reads the frame back.
- Scene A (warm palette) changes to scene B (cool palette) through the transition. PixelFX plays its baked atlas as an overlay through a `SceneTransition`, closing to the declared cover end, committing and opening, as the Playground example does.
- Total duration matches the PixelFX source duration: 3.0 s for Burn Away, 2.2 s for the others. Native `duration` is half of that per phase (the morph takes the full value).
- A neutral frame pass (identity color matrix) is attached so the frame is drawn into a readable texture. It adds the same cost to every row.
- "Altered coverage" is the fraction of pixels that differ by more than 8/255 from both scene A and scene B. It is the pixel analogue of PixelFX's non-transparent alpha count, and it is defined for both sides.
- Each case is run three times in fresh pages. The SHA-256 of every frame was identical across runs (`deterministic: true` in every row).
- Provenance: Chromium (channel `chromium`, headless) on an NVIDIA GeForce RTX 5070 Ti (WebGPU adapter report), plus the same machine's hardware WebGL2 context. Raw numbers, including the full coverage series, are in [native-comparison.json](../../../tools/pixelfx-transitions/native-comparison.json) and [native-comparison-webgl2.json](../../../tools/pixelfx-transitions/native-comparison-webgl2.json).

Reproduce (after `pnpm build`):

```sh
node scripts/pixelfx-transitions/compare.ts [--backend webgpu|webgl2] [--repeats 3]
```

Limits of the method: it is one machine and one synthetic scene pair; the PixelFX particle-style transitions beyond the three vendored ones are not available, so the native particle family has no PixelFX counterpart in these tables. CPU times are JavaScript time inside `app.update`; GPU times come from the backend frame timer, which is coarse at these sizes and is shown only for orientation.

## Visual quality and temporal continuity

| Effect (WebGPU)                        | Frames | Full-cover frames (altered coverage at least 99 %) | Largest coverage change per frame | Monotonic phases (1 is ideal) | Mean frame-to-frame RGB change |
| -------------------------------------- | -----: | -------------------------------------------------- | --------------------------------: | ----------------------------: | -----------------------------: |
| PixelFX Burn Away                      |     93 | 30 (frames 32..61)                                 |                            12.5 % |                         1.000 |                           6.08 |
| Native Burn Away                       |     91 | 25 (frames 33..57)                                 |                             6.5 % |                         1.000 |                           5.99 |
| PixelFX Pixel Dissolve                 |     69 | 17 (24..40)                                        |                             6.9 % |                         1.000 |                          10.06 |
| Native Pixel Dissolve                  |     67 | 4 (31..34)                                         |                             5.8 % |                         0.982 |                           3.29 |
| PixelFX Star Iris                      |     69 | 25 (22..46)                                        |                            26.2 % |                         1.000 |                           8.15 |
| Native Star Iris                       |     67 | 4 (31..34)                                         |                             8.6 % |                         1.000 |                           3.34 |
| Native Particle Dissolve + Reconstruct |     67 | 21 (22..42)                                        |                             8.6 % |                         0.957 |                          24.93 |
| Native Particle Morph                  |     67 | 8 (37..44)                                         |                            23.7 % |                         1.000 |                          48.72 |

Findings:

- Both sides rise to full cover and release again without reversals; the native coverage curves are smoother (the largest single-frame jump is half or less of PixelFX's for the three shared effects, and Star Iris has no frame where a quarter of the screen changes at once).
- PixelFX bakes a dwell: 17 to 30 frames (0.6 to 1.0 s) of designed cover time. The native procedural transitions end the exit phase fully covered and enter immediately once the Director has committed, so the cover lasts 4 frames here; a longer hold exists only while a slow load keeps the frame covered. This is a deliberate difference in the contract, not a defect.
- Appearance (from the contact sheets of the same runs): PixelFX Burn Away has an emissive rim, sparks, embers and smoke; native Burn Away has a noise-driven emissive boundary and black cover but no embers or smoke. PixelFX Star Iris has a crisp five-point star with a bright flare and sparkles at closing; the native iris is a five-lobed, rounded, antialiased shape with no flare. PixelFX art is authored for 320 x 180 and is scaled by the consumer, while the native shaders evaluate at the actual resolution. The stylistic gap (ember, flare and sparkle layers) is real and is not closed by this work; it would need new shader features rather than a small fix.
- Native Particle Dissolve at 320 x 180 with 32,768 cells uses cells of about 1.3 px, so the result reads as pixel noise rather than recognizable fragments. Choose `particleCount` relative to the viewport size.
- The first sampled frame is one 1/30 s step into the transition, so it is not identical to scene A: 0.0 mean absolute difference for Burn Away, Star Iris and Morph, 3.0 for Pixel Dissolve (3.7 % of pixels already changed) and 10.6 for Particle Dissolve (8.6 % altered, since dispersal starts at once).

## Scene capture correctness

| Check                                              | Result                                                                                                                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Last frame equals the incoming scene               | Mean absolute difference 0.000 for all native effects on both backends and for PixelFX                                                                                                                 |
| Outgoing scene is the snapshot, not the live frame | The first sampled frame of Burn Away, Star Iris and Morph matches scene A exactly (difference 0.000); the incoming scene never appears before commit (covered by the lifecycle tests)                  |
| Resolution                                         | Output follows the actual capture size; PixelFX is fixed at 320 x 180 and is scaled by the sprite                                                                                                      |
| HDR                                                | Native captures keep the working format (lifecycle tests); PixelFX overlays are straight-alpha 8-bit and bake light into alpha, which the vendored README documents as a limit over bright backgrounds |

## Particle correspondence

The native Morph pairs each outgoing cell with one incoming cell through a seeded permutation (a bijection, so every destination cell is filled exactly once) and blends color along the flight. The offline pairing study referenced in [native-transitions.md](native-transitions.md#two-capture-morph) found luminance-rank pairing improves color agreement by only 2 to 9 % and does not shorten travel, so the shuffle stays. Dissolve and Reconstruct do not pair scenes; they disperse and rebuild a single capture. PixelFX transitions are baked overlays with no per-pixel correspondence to either scene.

## Resource consumption

Baseline GPU memory with the harness but no transition is 694,424 bytes (WebGPU).

| Effect (WebGPU)                               | Peak GPU memory | Added over baseline | Texture upload during the run |
| --------------------------------------------- | --------------: | ------------------: | ----------------------------: |
| PixelFX Burn Away                             |      52,533,644 |             51.8 MB |            22,118,400 (atlas) |
| PixelFX Pixel Dissolve                        |      38,555,980 |             37.9 MB |            16,128,000 (atlas) |
| PixelFX Star Iris                             |      38,555,980 |             37.9 MB |            16,128,000 (atlas) |
| Native Burn Away / Pixel Dissolve / Star Iris |       1,848,728 |             1.15 MB |                             0 |
| Native Particle Dissolve + Reconstruct, Morph |       1,387,928 |             0.69 MB |                             0 |

The atlas figures match the README's accounting (decoded RGBA atlases). The native transitions need no asset download or upload: their cost is the presentation target plus the static particle mesh. On the WebGL2 backend the same runs peak at 2.29 MB (procedural), 8.65 MB (Dissolve + Reconstruct) and 5.24 MB (Morph) against 53.0 MB and 39.0 MB for the atlases; the WebGL2 upload counters include readback staging and are not comparable across rows.

## Rendering cost

Median over three runs of the mean per-frame time after the first three frames. Draw and pass counts include the harness' own frame pass.

| Effect                                 | CPU ms per frame, WebGPU (p95) | CPU ms per frame, WebGL2 (p95) | Draw calls | Render passes (WebGPU / WebGL2) |
| -------------------------------------- | -----------------------------: | -----------------------------: | ---------: | ------------------------------- |
| PixelFX Burn Away                      |                     0.98 (1.7) |                     0.55 (0.8) |          8 | 13 / 5                          |
| PixelFX Pixel Dissolve                 |                     0.96 (1.7) |                     0.58 (0.8) |          8 | 13 / 5                          |
| PixelFX Star Iris                      |                     0.96 (1.5) |                     0.62 (1.0) |          8 | 13 / 5                          |
| Native Burn Away                       |                     0.99 (1.6) |                     0.77 (1.0) |         10 | 16 / 6                          |
| Native Pixel Dissolve                  |                     1.02 (1.5) |                     0.72 (1.1) |         10 | 16 / 6                          |
| Native Star Iris                       |                     1.06 (1.9) |                     1.00 (1.6) |         10 | 16 / 6                          |
| Native Particle Dissolve + Reconstruct |                     1.31 (1.7) |                     1.43 (1.8) |          9 | 13 / 5                          |
| Native Particle Morph                  |                     0.87 (1.4) |                     0.82 (1.6) |          8 | 13 / 5                          |

All rows are around 1 ms of JavaScript time per frame; the differences between rows are within run-to-run variation except that WebGL2 procedural rows cost slightly more than the sprite-based PixelFX playback. The native procedural transitions add a fullscreen shader draw and one composite (two extra draws and three extra passes against a single sprite), which is the expected price of generating the image instead of sampling it. The backend GPU timer reports 0.04 to 0.05 ms for every WebGPU row at this size (0.04 to 0.26 ms on WebGL2); at 320 x 180 the GPU cost is below what that timer can separate, so no GPU ranking is claimed. These figures do not predict cost at full-screen resolution, where only the native shaders scale with pixel count.

## Composition and API usability

| Aspect                | PixelFX atlas                                                                                                        | Native                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Setup                 | Load a manifest and a decoded atlas, then write a `SceneTransition` that selects frames (see the Playground example) | `new BurnAwaySceneTransition({ duration, seed })` passed to `scenes.change`       |
| Phases                | Single baked timeline with fixed cover frames                                                                        | Independent exit and enter phases; mix any pair through `{ exit, enter }`         |
| Parameters            | None at runtime (palette, seed, duration are baked)                                                                  | Duration, seed, cell size, cover and edge colors, particle count, dispersion, arc |
| Loading hold          | Manual: the example holds on the cover frame until committed                                                         | Built in: the exit ends opaque and the enter waits for the Director's commit      |
| Resolution and aspect | Fixed 320 x 180 art, scaled                                                                                          | Evaluated at the capture size                                                     |
| Asset cost            | 5.6 MB of PNG, 51.9 MB decoded                                                                                       | None                                                                              |
| Scene correspondence  | None                                                                                                                 | Morph pairs two captures; Dissolve/Reconstruct rebuild one                        |
| Backend               | Plain sprites (any backend)                                                                                          | GLSL and WGSL, parity tested on both                                              |

## Demonstrated native deficiency and fix

The Morph measurement showed a visible discontinuity at completion: the sideways swing was `arc * sin(pi * t)`, whose slope is non-zero at `t = 1`, so with the default arc of 120 quads were still several pixels off their destination one 30 fps step before the Director removes the transition and shows the incoming scene. The swing is now `arc * sin(pi * t)^2`, which has zero slope at both ends, in the GLSL and WGSL shaders. The peak swing at `t = 0.5` is unchanged. Measured on the same harness, the altered coverage one step before completion fell from 43.8 % to 23.7 %. The remaining difference comes from the independent quads' sub-pixel gaps while their eased positions converge, which is inherent to the analytic per-cell motion at 1.3 px cells.

## Not addressed

- Ember, flare and sparkle layers of Burn Away and Star Iris, and a sharper star silhouette, would be new features rather than a small fix.
- PixelFX's remaining particle-style transitions are not vendored, so no like-for-like numbers exist for the native particle family beyond the table above.
- Full-resolution GPU cost was not measured.
