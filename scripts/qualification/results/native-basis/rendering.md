# Native rendering qualification - 6 December 2026

This document preserves execution checkpoints, including failed checks. The Draft PR records the current head's verdict; later fixes are not retroactively applied to older evidence.

## Expanded 325d7fb checkpoint and retained findings

The [expanded capture run](https://github.com/Exoridus/ExoJS/actions/runs/47610847641) on clean `325d7fb9a97b6b49dfa5bf7fd4e84a57a66c2232` completed all **1,386 numerical case records**, representing **1,362 distinct selections**, and produced **116 actual PNGs**. All target, dimension, authored-mip, block, ordinary-loader and GPU-readback checks passed. The authentic six-input 1024-square manifest matched the independently measured corpus exactly. The separate Chromium WebGL2/WebGPU and Firefox WebGL2 suites again passed all **267 native cases**, with no native skips.

| Profile            | Records | Distinct selections | PNGs |
| ------------------ | ------: | ------------------: | ---: |
| WebGL2 standard    |     621 |                 621 |   41 |
| WebGPU standard    |     621 |                 621 |   41 |
| WebGL2 1024-square |      72 |                  60 |   17 |
| WebGPU 1024-square |      72 |                  60 |   17 |

The large phase deliberately repeats its automatic base and fractional selections for screenshots. Its actual 1024-square uploads and full-resolution offscreen comparisons precede the smaller visible previews. Both backends identify SwiftShader; these results do not qualify physical hardware.

The [artifact](https://github.com/Exoridus/ExoJS/actions/runs/47610847641/artifacts/15971692297) is 33,794,747 bytes, SHA-256 `763cd432ee40f2fda74d54eeb133c5349c5ba3e3955b254713b0aedb7038049b`, with retention expiring 20 December 2026. Independent validation decoded and checked all 133 archive members and all 116 PNGs, comprising 203,245,674 decoded pixels. The [unchanged validation result](rendering-325d7fb-2026-12-06.validation.raw.json) retains all checks and **remains failed for eight narrow left/right geometry pairs**. No failed check was converted to a pass.

Every narrow left PNG excluded 15 pixels while its right counterpart spanned the requested width. For example, standard mobile images were 375 x 1892 versus 390 x 1765; tablet images were 753 x 1516 versus 768 x 1501. The files are present and distinct, and individual native panels remain readable, but the pair-height equality requirement is unmet. The saved checkpoint lacks per-shot geometry needed to establish the exact cause. Inspection of installed Playwright 1.63.0 confirms that its full-page Chromium path samples document dimensions and captures beyond the viewport, then restores screenshot styles without waiting for rendering frames; it does not explicitly reset the Chromium viewport in that path. Transient capture/scrollbar reflow is a plausible explanation, not a proven event trace.

The subsequent correction reserves a stable scrollbar gutter, waits two animation frames before and after each responsive screenshot, and retains viewport, document, panel and canvas dimensions before and after each shot. It requires stable per-shot and left/right geometry, including the expected scroll changes. The workflow also retains the actual engine bundle and both native-worker copies for direct hash verification; the 325d7fb archive contained only their metadata. Those corrected observations require a new capture run.

The [main CI run](https://github.com/Exoridus/ExoJS/actions/runs/47610847613) at this checkpoint **failed** one real-worker security test: its ready-only synchronization incorrectly required active-cancellation acknowledgement even when a worker had already completed. All other executed qualification jobs passed; the dependent skip-budget job was skipped and the final verdict failed. The [CI summary](ci-325d7fb-2026-12-06.summary.json) preserves that verdict; the independently reviewed test correction and its controlled scheduling traces are documented in [the source-review report](review.md#subsequent-ci-and-capture-corrections). The successful rendering workflow does not replace the failed overall verdict.

## Earlier b657717 checkpoint

Clean commit `b657717addb8a55836e97b03bd4927e72506cda8` passed the native Texture Transcoding Lab on Chromium WebGL2 and WebGPU: **621 cases per backend, 1,242 total**, with exact target blocks, ordinary-loader results and matched GPU readbacks. Separate browser conformance suites passed all **89 native cases in each of Chromium WebGL2, Chromium WebGPU and Firefox WebGL2**, with no native cases skipped. These are actual software-renderer observations; they do not qualify physical RTX 5070 Ti or lower-end hardware.

This document records that execution checkpoint. Inspection of the resulting narrow-width screenshot found a canvas aspect conflict; the subsequent lab correction gives CSS sole ownership of display sizing and keeps readable comparison columns horizontally scrollable. Fresh captures of that correction and the final exact-head verdict must be checked in the Draft PR before acceptance.

## Native lab evidence

The [capture workflow](https://github.com/Exoridus/ExoJS/actions/runs/47605904792) built the exact clean commit and audited the private candidate before launching either backend. The [downloadable artifact](https://github.com/Exoridus/ExoJS/actions/runs/47605904792/artifacts/15969313028) contains 78 PNGs, both complete case reports, logs and candidate provenance. Its SHA-256 is `7716db2de3c9b54ff0fdae2682af7aa10e7f820978b9d17ea2fae1b99955c18e`, its size is 18,135,924 bytes, and GitHub's recorded retention expires on 20 December 2026. The archive was downloaded, checksum-verified and inspected; archive members were checked before extraction. Screenshots remain outside source control.

The [derived rendering summary](rendering-2026-12-06.summary.json) preserves the archive and per-image hashes, report hashes, exact commit, browser/adapter identities, selections and all three browser-suite summaries. Every one of the 1,242 retained case records was checked for successful block equality, loader equality, readback equality, visible output, matching backend, an audited native artifact and absence of rendering errors. The full reports remain in the artifact; this summary does not invent additional executions.

| Backend | Browser                | Actual adapter                                    |  Lab cases | PNGs |
| ------- | ---------------------- | ------------------------------------------------- | ---------: | ---: |
| WebGL2  | Chromium 153.0.8010.12 | ANGLE, Vulkan 1.3.0, SwiftShader Device (Subzero) | 621 passed |   39 |
| WebGPU  | Chromium 153.0.8010.12 | Google SwiftShader, fallback adapter              | 621 passed |   39 |

Each backend exercised all six authored patterns, all three source encodings, every compatible available target, nearest/linear/trilinear sampling, selected authored mips and fractional LOD. The union includes all 14 existing compressed engine-format variants plus RGBA8. Each case checks every authored mip's target bytes even when displaying one selected mip. Explicit mip rendering covers levels 0, 1, 2, 4 and 6; the separate browser suite exercises each authored level against independently uploaded reference levels.

The 39 images per backend comprise 18 base-level comparisons, 18 fractional-minification comparisons and three viewport-width captures. Desktop atlas and gradient images were inspected directly: their WASM/native columns agree, alpha edges and checkerboards remain visible, and the original/reference difference is shown separately from target equality. The 390-pixel capture exposed the display-sizing issue described above; numerical target correctness did not conceal that visual finding.

All captured native workers have SHA-256 `eb45cdae202a322740aaff7e6b0f388a0f85ad590dfd1f0cd718cd6f875e54bf`, identical to the measured native worker. The private package keeps its original `artifact-audited; rendering qualification pending` marker: a package build cannot certify its future browser execution. The separate case reports establish this completed rendering observation.

## Browser conformance and cancellation

The [main CI run](https://github.com/Exoridus/ExoJS/actions/runs/47605904721) records the following native suite results. JUnit artifacts were downloaded and checksum-verified; the summary retains their artifact IDs and hashes.

| Browser profile               | Native cases | Native skips | Instrumented single-mip blocks completed before cancellation | Abort to cleanup acknowledgement |
| ----------------------------- | -----------: | -----------: | -----------------------------------------------------------: | -------------------------------: |
| Chromium WebGL2 / SwiftShader |    89 passed |            0 |                                           4,096 of 1,048,576 |                        4.2000 ms |
| Chromium WebGPU / SwiftShader |    89 passed |            0 |                                           6,144 of 1,048,576 |                        0.3000 ms |
| Firefox WebGL2 / llvmpipe     |    89 passed |            0 |                                           9,984 of 1,048,576 |                             1 ms |

The cancellation test waits until an actual UASTC block has decoded, aborts during one 4096-square mip, checks partial progress and verifies exact recovery in the same worker. These are single instrumented observations, not a latency distribution or an acceptance threshold. Firefox's coarse clock explains the integer-millisecond observations. The repeated-block source is deliberately controlled and is not one of the authentic large performance images.

The two skipped WebGL color-capability tests were outside the native suite. Firefox WebGPU was unavailable (`navigator.gpu` was undefined), so that profile is unqualified. Chromium WebGPU's complete core suite passed 1,172 tests with zero skips. Physical GPU behavior, device memory pressure and sustained application frame pacing remain separate requirements.

## Reproduce and review

Use the [qualification commands](../../NATIVE_BASIS.md) to start the same native lab and capture both renderers. The native worker uses its own restrictive CSP without WebAssembly evaluation; the development reference worker has a separate policy. No runtime CDN is needed. The capture records requested selections, actual GPU identity, candidate hashes and failures, so a supported-software result cannot silently become a hardware claim.

The corrected narrow-width capture additionally verifies the canvas aspect ratio, absence of whole-page horizontal overflow and access to the native target by scrolling the comparison region. Left and right comparison views are captured separately on narrow screens. Human visual acceptance remains pending; automated pixel equality and source review do not supply that acceptance.
