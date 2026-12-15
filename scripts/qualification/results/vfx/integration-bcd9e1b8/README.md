# Published-next VFX qualification

This directory records qualification of native VFX against published `next` at `bcd9e1b8a395a8dec6c26502048dbffbc8eb749b`, including the landed Reactive UI integration. The measured and CI-qualified public source candidate is `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63`, tree `7aa88337b7bc5028727fa0cba3d65885b27a51c8`. The implementation remains in [Draft PR #1276](https://github.com/Exoridus/ExoJS/pull/1276) for v0.22.

Later evidence-only descendants must pass their own required exact-head CI. This record does not move an earlier result to a later source revision. The [source recovery record](../SOURCE-PROVENANCE.md) explains the original local commit IDs and the tree-identical GitHub API snapshots. Every original source tree is reachable; the exact original commit objects can be recovered from their retained metadata.

## Complete CI on the source candidate

[CI run 47893292607](https://github.com/Exoridus/ExoJS/actions/runs/47893292607) completed successfully with its required `verdict`. The [machine-readable CI record](ci-source-candidate.json) contains all 22 job outcomes, direct job links and relevant unmodified log excerpts with terminal styling removed.

| Check                                                                  | Result                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Unit suite, mandatory Naga 26.0.0                                      | 23,168 passed, 15 skipped; 1,350 passed files and one skipped file |
| Validation supervisor regressions                                      | 62 passed, zero failed                                             |
| Allocation regressions                                                 | 18 passed                                                          |
| Physics performance regressions                                        | 2 passed                                                           |
| Chromium WebGL2 Core                                                   | 1,291 passed, 2 skipped; 147 files                                 |
| Firefox WebGL2 Core                                                    | 1,291 passed, 2 skipped; 147 files                                 |
| Chromium WebGPU Core                                                   | 1,212 passed; 150 files                                            |
| Chromium WebGPU Media                                                  | 16 passed; 2 files                                                 |
| Chromium built output / assets / Core surfaces                         | 4 / 74 / 31 passed                                                 |
| Build, lint, sync, typechecks, site, package/release/create-app checks | Passed                                                             |
| Example and Playground smoke, skip budget, required verdict            | Passed                                                             |

Both pinned native backend runs and Firefox WebGL2 executed the VFX field tests. Firefox WebGPU was `UNSUPPORTED HOST` because `navigator.gpu` was absent; its dependent media and isolated rows did not run. Their informational status does not qualify Firefox WebGPU support. Repository CI is not an RTX 5070 Ti performance certificate.

## Local numerical and native interaction checks

Fresh local qualification includes 82 VFX unit tests, 13 runner-policy tests, 256 WebGL2 field/production-shader checks and 119 WebGPU field/production-shader checks. The independent dense pressure oracle, manufactured pressure/transport cases, boundary cases, field lifecycle and refraction tests are committed with the implementation. Core, VFX, examples and script typechecks passed; the full test typecheck examined 1,607 source files with zero known errors. API synchronization covers 1,625 pages, including 31 VFX pages, and all 220 example sources generate deterministically.

[local-validation-logs.json](local-validation-logs.json) preserves the original UTF-8 log bytes inside reversible JSON strings, with original byte counts and SHA-256 digests. It retains failed launch attempts as well as the successful repetitions:

- During concurrent heavy jobs, the native test compiler ended without diagnostics and the WebGPU browser connection closed before assertions. Unchanged isolated retries passed. Their nearly simultaneous termination is consistent with shared resource pressure, but no OS out-of-memory diagnosis was available.
- The ordinary site `tsx` launcher could not bind its Unix-domain IPC socket on this host. The same script passed through `pnpm exec node --import tsx`; no security setting or gate was modified. Native, engine and package lint had already completed before that launcher failure.
- Local browser runs use explicit nonpinned Chromium 158 and SwiftShader. The missing pinned browser and local Naga executable were not silently treated as local passes; the source candidate's full required CI supplied those checks separately.

[native-controls-webgl2.json](native-controls-webgl2.json) and [native-controls-webgpu.json](native-controls-webgpu.json) retain 13 recorded stages each, including initial state and the exclusion assertion. Actual native clicks and keyboard input exercise quality, slider, diagnostic view, pause/resume, laboratory source/obstacle controls, reset and a world impulse. UI controls and open popups produce zero incidental impulses. Intentional world input followed by the native Step action changes sampled GPU density from zero to `1.0087890625` on both backends. These explicit diagnostic readbacks are separate from steady-state performance runs.

Those input records honestly name local `f3537b62` plus the sole 20-line helper change. Its recorded TypeScript and generated JavaScript hashes match committed `b80e127a` and public snapshot `5e6b6e69`; the records have not been relabeled as clean-head executions. WebGL retains two expected ReadPixels stall warnings from the diagnostic reads; both backends have no page or engine errors. The source guard also received independent review against the public input-coordinate and native popup contracts.

## Complete native scene measurements

[The performance report](performance/README.md) retains all 30 completed profiles: 12 Inferno/Living Fog quality/backend cells and 18 Shockwave quality/backend/source-count cells. Every cell contains 24 observed warmup frames, eight measured frames and one repeat. All four invocations completed without new failures or retries on the clean public source candidate. Raw frame observations, CSV, launch settings, active adapters, startup, scene/solver CPU work, asynchronous GPU timings, frame spacing, pass/draw counts and memory/transfer counters are retained with an integrity index. All 725 distinct served files matched their recorded bytes after timing.

The two High/WebGPU fluid cells used preselected 300-second deadlines; all other cells used 120 seconds. High/WebGPU's eight-frame windows advanced about 0.467 simulation seconds in 44.11 wall seconds for Inferno and 41.17 for Living Fog. These software windows do not establish real-time operation. GPU observations arrive asynchronously, can repeat, and have different backend coverage. Different substep mixes prohibit interpreting smaller CPU medians as resolution or backend speedups.

Shockwaves retain 35 draws and four WebGL2 or 16 WebGPU backend passes for 0, 8 and 32 active contributors. This verifies the shared composition submission inventory; it is not a matched speed comparison against separate background captures. Every completed profile recorded zero engine-counted scene/field downloads; small timer-query reads remain enabled. The solver owns 12 persistent render textures, with field/control storage of 446,976 / 1,064,448 / 2,732,544 bytes at Low / Balanced / High. Driver allocation counts and physical VRAM residency are not measured.

## Fresh matched bundle comparison

[bundles.json](bundles.json), [size-limit.json](size-limit.json) and [core-revision-comparison.json](core-revision-comparison.json) preserve the current-base build comparison. The build/source stamp is `a5fced6361964eb1477856b60cbf9b001f9a5df2`. The runtime was built at local `78c24ce5` (public snapshot `28aac07f`); later runtime-equivalent successors retain the original build provenance. The final input-helper change was generated and typechecked separately.

| Artifact                           | Gzip bytes | Qualification                                                  |
| ---------------------------------- | ---------: | -------------------------------------------------------------- |
| Full VFX, stock size wrapper       |     21,404 | Below the new 21,500-byte budget                               |
| Field-only stock wrapper           |      2,070 | Below the new 2,200-byte budget                                |
| Full VFX, custom incremental entry |     21,598 | Different entry wrapper, all optional implementation retained  |
| Ordinary Application import        |    424,055 | 1,583,338 raw bytes; baseline and candidate byte-identical     |
| Complete candidate Core            |    486,503 | Baseline is 486,506; only the embedded revision marker differs |

All nine size budgets passed, with no increase to pre-existing budgets. Replacing the unique Core build-info revision marker in memory makes the baseline and candidate files byte-identical; original file hashes remain in the reports. That metadata difference is not a rendering optimization. Core does not acquire an import of VFX.

## Hardware and visual review

Use the [maintained qualification guide](../../../../../packages/exojs-vfx/docs/qualification.md) to reproduce the native cases on the maintainer's RTX 5070 Ti. A hardware run must omit the software flags and verify the active backend with `--expect-adapter "RTX 5070 Ti"`; missing, masked, software, fallback or mismatched identities fail qualification. Longer matched repeats remain necessary for physical throughput conclusions.

Current native screenshots, fixed-step videos and their capture manifests belong to the Draft's visual review. Each capture must state its actual checked-out source and served hashes, simulation steps and playback rate. A fixed-step clip demonstrates evolving rendered states and interaction; its playback rate is not measured live performance. Human visual acceptance and physical GPU qualification remain open gates, and the PR remains Draft.
