# Spatial research reconciliation and production handoff

This document supersedes the architectural and qualification claims of the initial research report. The initial text and numerical tables are preserved verbatim in [the archived report](archive/REPORT-2026-12-10.md) and [the archived overview](archive/README-2026-12-10.md). Those archives describe the original experimental acquisition, including claims later found to be unsupported. They are historical evidence, not the current engineering verdict.

## Provenance and qualification boundary

The inspected production baseline is `e96da18a200a8b32fca191f794d6266eddf714ae`. The original research commit is `e7908aae870bf73365e26d411381f85ba723b8b8`. No production source, package exports, dependency declarations, release versions or CI requirements are changed by this correction.

The original report attributes observations to an RTX 5070 Ti. Its numeric tables do not include a complete per-run manifest of executed source, browser inputs, raw samples and artifact checksums in this branch. Those physical measurements have not been independently reacquired here. They cannot qualify a subsequent production implementation. The corrected runner records its actual adapter, browser, Node version, Git revision, tracked modifications and a SHA-256 manifest of the source inputs. Run outputs must be retained together with that manifest; the manifest is of Vite source inputs, not an installed-package or production-build identity.

The current execution environment offers software-adapter validation only. A software run is explicitly requested with `--software`; the hardware profile rejects a recognizable software renderer. No physical GPU throughput, hardware memory figure or cross-backend speed ranking is claimed by this correction.

## Review corrections

| Finding                                                                   | Correction                                                                                                                                                                                         | Qualification consequence                                                                                                                                 |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transparent Three.js quads had unit scale while ExoJS used 0.45           | Three.js meshes now use scale 0.45 on every axis. The ordinary double-sided default and a `forceSinglePass` plane reference are reported separately.                                               | The old comparison had about 4.94 times greater quad area in Three.js. Its speed ratios are withdrawn.                                                    |
| WebGL2 without independent MRT blending silently lost WBOIT geometry      | A portable two-draw accumulation/revealage fallback routes one MRT output at a time with the required blend factors. A forced two-pass diagnostic exercises the fallback even on capable adapters. | Indexed blending uses one geometry draw per layer; the fallback uses two. Both still require the float render-target capabilities used by the experiment. |
| Small and non-aligned repack capacities submitted undersized texture rows | Persistent and repack CPU stores are padded to complete 64-instance rows; the logical capacity and instance identities stay unchanged. GL accounting records the actual padded upload byte count.  | Added numerical and real-browser checks cover empty, small, aligned and non-aligned stores, including clear/reuse.                                        |
| Correctness failure was only printed                                      | Both backend reports are checked, malformed or missing reports fail, and the runner sets a nonzero process status after writing diagnostics. Runtime exceptions also preserve the report.          | Automation can no longer treat a failed qualification as success.                                                                                         |
| A known depth-clear defect was labeled a passing diagnostic               | The diagnostic now records its actual result and contributes to the overall verdict.                                                                                                               | The original production baseline is expected to fail this test until its depth-clear defect is corrected independently.                                   |

## What the evidence does and does not establish

Weighted blended OIT is an approximation to transparency. It produces order-independent weighted color accumulation and multiplicative revealage; it does not reproduce exact general alpha composition through intersecting surfaces. The browser test checks visible color mixing and opaque-depth rejection, plus agreement of the indexed-blend and two-pass implementations. It does not prove exact transparency or arbitrary scene parity.

The historical `11/11` result excluded the known clear-only-depth diagnostic. The original source did not compare every GL and GPU pixel buffer against each other; it applied individual thresholds and a within-backend culling equality check. The original statements claiming bit-for-bit parity across all features were therefore stronger than the test evidence. Current reports list every actual check and retain failures.

Correcting Three.js scale does not make the entire comparison matched. The reference still uses different textures and alpha distribution, different lighting/fog/tint, aggregate instancing culling and direct presentation, while ExoJS renders to an offscreen texture and composites it. ExoJS's shader and geometry workloads also differ from the Lambert and basic-material references. Every Three.js result now labels these differences as `unmatched-reference`. The historical 340x/1,020x claims are withdrawn; new ratios must wait for a production harness with common generated inputs, equivalent output and matching measurement boundaries. The production comparison must include an optimized sorted instancing/texture-array reference in addition to ordinary object usage.

The pure-2D control compared the same Core with and without retained experimental imports. Equal counters in that fixture establish no observed extra draws, tracked uploads or tracked allocations for an uninstantiated prototype. They do not prove zero timing regression, exact memory equivalence in every workload, or unchanged production Core after future SDK changes. The 19,544-byte historical gzip delta came from a Vite experiment retaining class references; it is not the final installed `/spatial` package budget.

## Production architecture handoff

Use a strictly optional `/spatial` entry with dedicated spatial transforms, nodes and cameras. Keep existing 2D transform storage, painter order and public names intact. Native indexed/instanced geometry must use the existing ExoJS device, pass ownership, textures and output pipeline. The selected product scope is a bounded native 3D foundation serving HD-2D and hybrid applications; full PBR, glTF ecosystems, skeletal animation, volumetric fluids and 3D physics remain separate work.

Reuse the experimentally exercised mechanisms, after independent production tests:

- Camera-independent instance records and stable slots, with a separate compact visibility/order stream. The experiment uses 96-byte records and 64-instance dirty blocks; production layout and batching decisions need their own measurements.
- Backend-specific execution: WebGL2 instance textures and integer instanced order attributes; WebGPU storage buffers and indexed instanced draws.
- Backend-correct projection/clip conventions and explicit spatial camera/view separation.
- Native sampleable depth for directional shadow maps and filtered shadow sampling; opaque, cutout and sorted passes; optional approximate WBOIT with an explicit capability contract.
- Shared native Texture/RenderTexture resources, planar Physics/FluidField mapping and native UI composition.

Do not promote the prototype classes wholesale. Source inspection identified these additional production hazards:

- `Transform3D.getLocalMatrix()` consumes a dirty flag that later world synchronization also needs; `syncWorld(parent)` treats the parent as a root. Production local/world revisions must be independent and arbitrary hierarchy depth must be tested.
- Prototype `Node3D` lacks cycle checks, dimension guards, lifecycle/component ownership and production destruction semantics.
- Geometry caches assume immutable input and have no revision/disposal contract.
- Shadow caster selection uses main-camera visibility, which can discard offscreen objects that cast visible shadows.
- Sorted transparency is ordered within each layer, not globally across interleaved layers/materials.
- Per-view arrays/maps and per-draw bind groups allocate during steady-state execution. Multi-view preparation and resource lifetime require a retained production design.
- The WebGPU control-uniform ring wraps modulo 64 without an explicit pending-command ownership contract. Production execution must never overwrite uniforms referenced by an unsubmitted pass.
- Resources do not recover from context/device loss, and texture-array capabilities/updates/lifetimes remain private prototype behavior.

## Core prerequisites, kept separate

Production work must independently fix clear-only WebGPU depth clearing, WebGL sampled-depth feedback release, no-depth attachment state and upload/memory accounting discrepancies. Provide narrow supported contracts for pending work, pass/depth ownership and GPU accounting. Test sampled/non-sampled depth and multisampling separately. The concurrent Core Hardening branch is independently owned and must not be modified by this research correction.

## Reproduction and remaining measurements

### Corrected execution on 13 December 2026

[The preserved software execution evidence](../evidence/software-reconcile-2026-12-13/README.md) contains the actual JSON reports, console logs, commands, observed process exit statuses, source manifests, source patches and external Three.js checksums. The runs used Chromium 158.0.8127.0, Node v24.24.0 and actual ANGLE/WebGPU SwiftShader adapters. `isFallbackAdapter` alone was false on this software WebGPU adapter; its reported architecture was `swiftshader`, so the adapter is still classified as software.

The correctness command exited **1**. WebGL2 passed **21/21** checks; WebGPU passed **19/20**. The only failure is the existing Core clear-only depth bug. It remains a failure on this deliberately preserved research baseline. The forced WebGL2 two-pass WBOIT fallback matched the indexed-blend diagnostic output with maximum byte difference zero; it used two transparent draws plus one composite. Capacities 0, 1, 16, 32, 63, 64, 65 and 129 passed on both backends, with transfer bytes matching their respective backend storage layouts.

The affected benchmark rerun completed nine workloads per backend: the three 8,192-object transparency paths and matched repack/persistent storage pairs at capacities 1, 65 and 129. The two corrected-scale Three.js references also completed. All results, including unfavorable and missing timer results, are tabulated in the evidence report. Both timing processes ran on a shared host alongside development validation and overlapped; these are diagnostic observations, not controlled performance qualification. No ratio is derived from them. The original harness records aggregated timings rather than raw per-frame samples, and its asynchronous GPU samples do not establish frame latency. The production harness must retain its own frame-level measurements and matching-output evidence.

The small-store counters demonstrate the correction without a timing claim: at capacity 65, WebGL2 repack transfers 12,288 bytes while persistent dirty storage transfers one 6,144-byte row; WebGPU transfers 6,240 and 96 bytes respectively. At capacity 129, those values are 18,432/6,144 and 12,384/96. This remaining row amplification belongs to the research implementation, not a required production strategy. The production renderer should independently test narrow sub-row texture writes and fine buffer ranges.

The source patches in the evidence folders reproduce the exact tracked source changes used in each run on correction commit `764076af3baa38ee9790cefdf1a8b048580e0ef7`. Its published equivalent `c2356b902668eaf17f6a9020c5de4f29499f9fea` has exactly the same repository tree `e60c533cee237d954cf686065af5efde336ee1f3`; only GitHub-assigned commit metadata differs. The correctness run predates the filtered benchmark additions. Later runner changes automatically retain a tracked-source patch; they do not retroactively alter the preserved receipts.

### Commands

Run from the checkout root after a frozen dependency install and `pnpm build:tooling`:

```sh
pnpm exec exo-tsc --noEmit -p experiments/spatial-next/tsconfig.json
node --import tsx experiments/spatial-next/bench/math3d.test.ts
node --import tsx experiments/spatial-next/bench/qualificationStatus.test.ts
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode correctness --software --out-dir .workspace/spatial-reconcile/correctness
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode bench --software --warmup 18 --frames 60 --filter storage-repack-1,storage-persistent-dirty-1,storage-repack-65,storage-persistent-dirty-65,storage-repack-129,storage-persistent-dirty-129,tex16-transp-naive-8k,tex16-transp-array-8k,tex16-transp-wboit-8k --out-dir .workspace/spatial-reconcile/affected-bench
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode three --software --warmup 18 --frames 60 --filter tex16-transp-8k,tex16-transp-single-pass-8k --three <path/to/three.module.js> --out-dir .workspace/spatial-reconcile/three-corrected-scale
```

For physical qualification, omit `--software`, use the pinned Three.js r174 reference and retain the actual RTX 5070 Ti adapter identification. `EXOJS_CHROMIUM_EXECUTABLE` may select an installed Chromium binary. Run correctness first and require exit status zero before timing. Use independent repetitions; retain raw reports and source manifests. The existing runner reports CPU submission and asynchronous GPU timer samples; it does not isolate queue completion, presentation pacing or full frame latency. Those boundaries, fully matched workloads, physical GPU runs and final installed-package qualification belong to the production delivery and remain outstanding here.
