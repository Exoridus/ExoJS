# Independent Graphics and WebGPU MSAA source review

This receipt preserves the earlier source checkpoints and their execution order. The [follow-up source review](source-review-followup.md) covers the subsequent cache, pipeline-key, and measurement repairs. [Completed CI checkpoints](ci-checkpoints.md) preserve exact prior-head results; see the [qualification index](README.md) for current evidence locations.

Date: 2026-12-03.

## Assessment

The reviewed engine source is ready for qualified Draft review. No Critical or Important source finding remains open in the implementation paths covered below. This is a source-readiness assessment, not approval of performance claims, physical hardware behavior, human visual quality, a package-size budget increase, required CI, or a merge.

The review was independent of implementation: the reviewer made no engine, application, example, or test changes. The reviewer performed source inspection and the explicitly identified CPU checks. Native browser executions, broader validation, builds, and measurements attributed to implementation owners below were not rerun by this reviewer.

The final cut-envelope blocker was closed after reading the fixed authored-Boolean fallback and all five new regression cases. The corresponding guide wording now explicitly states that cuts keep authored tessellation while present.

Subsequent CI exposed queue-retry and test-coverage issues, recorded with their repairs below. This assessment applies to the final reviewed repair with 43-file production digest 5eafa500c33aa192c7624e200da1a0251a39912ed050c8dd15105366c5be3a3e; it does not retroactively qualify the earlier failing B publication.

## Reviewed identity and stack

The exact initial reference is b87a6c0c073238305378b358d8945989c1ef11a0. The initial inventory below was captured while both source checkouts still had that HEAD plus uncommitted changes; the reference HEAD alone did not identify the implementation. A final lightweight check then compared the same file sets directly with the committed source.

| Unit                                    | Prepared branch         | Source identity                                                                                         |
| --------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------- |
| A: isolated WebGPU MSAA                 | feat/v021-webgpu-msaa   | 29 changed/new files; inventory digest a84dcdaf4ce1a5ca85ec462e351330a8b29be2933d7cff54107c9a06163e1acf |
| B: integrated native Graphics candidate | feat/graphics-evolution | 43 reviewed production files; digest c945f456f81a4c1b2c165f93e2165e76f21d4b212e733ec148bb6cc9a2a0a832   |

The appendix records the exact file sets. Each digest is SHA-256 over sorted repository-relative paths, with each UTF-8 path followed by NUL, the file's raw bytes, then NUL. The root production digest excludes tests, examples, documentation, build products, and evidence. The A digest includes its entire 29-file prepared inventory.

The committed A file set at d3931d5628d29c0cdbac7c4358046955b4c947eb matches its reviewed digest exactly. A was first published as [Draft PR #1245](https://github.com/Exoridus/ExoJS/pull/1245) at 7575d876617c2350e2572cff5e9ae0af21a45556. The reviewer fetched that PR metadata and independently compared the local Git objects: both commits have complete tree 3a630a83b361b4d0990a9e10416a76e83b49f93b and parent 7e30fe8a871a5bba262f6c991df68eb46247d072. That publication changed commit metadata, not tree contents, so the original local test/capture identities remain valid evidence of those same file bytes. A's later test-only repair and successful current-head CI are recorded in the follow-up below.

The committed B production file set introduced by 6209686fa51768a1b3bd724c2be7c2c3ad422e77, checked at subsequent laboratory commit b523b61d187231f8bb8188d7dbf4242b5de2616d, matches the original c945f456f81a4c1b2c165f93e2165e76f21d4b212e733ec148bb6cc9a2a0a832 digest exactly. These checks preserve that original reviewed-source mapping and do not certify every non-production file in B.

The documentation supplement added exactly one /** @internal */ comment above _updateRenderBounds in each of src/rendering/Container.ts and src/rendering/RetainedContainer.ts. At that checkpoint, the reviewer compared every file in the same 43-file production set against the original reviewed engine commit: those two annotations were the only differences, and removing exactly those added comment lines restored the original file bytes. That supplement made no statement, signature, or other executable changes. Its 43-file digest is 1b26a07c60e3b27147760a40ee0ef6a73f1bb7b9fc394829c6c94d85ed65c0a1. This preserves the comment-only checkpoint separately from the later runtime retry repair and does not relabel earlier benchmark or capture identities.

The resulting generated API diff was independently compared as JSON: site/src/content/api/graphics.json changes the drawShape description; graphics-path.json changes the contours tolerance guidance and ellipse description; graphics-shape.json documents the fixed authored Boolean-cut fallback. Exactly four description values change across three records. No members, signatures, or type fields change, and the internal render-bounds hooks are not published as new API members. The descriptions agree with the reviewed implementation. No additional source-readiness finding was identified.

The independent A inventory was rechecked against its actual changed and new files: 29 expected, 29 present, zero missing, zero unexpected. The initial committed delta added four generated API JSON records, for 33 files total. A structural JSON comparison found only the expected description changes for sampleCount and webglAttributes; final generation/sync validation belongs to the completion owner. Its complete WebGpuMeshRenderer diff contains sample-count keys/descriptors and generic deferred buffer retirement. It contains no GraphicsMesh, automaticMeshBatch, analyticGraphicsFill, _renderDataRevision, or _renderVertices implementation.

The renderer retirement helper is a genuine shared lifetime prerequisite. B should depend on A so their overlapping MeshRenderer and PassCoordinator changes remain separately reviewable.

A further qualification dependency was reviewed after source freeze: existing PR #1243, commit 7e30fe8a871a5bba262f6c991df68eb46247d072. Its six-file diff repairs Gallery smoke selection for runtime-compatible media and captures one real current example when no compatible movie exists. The product already rejects stale runtime fingerprints; the old smoke selected a stale movie and waited for media the product would not display. The diff changes test/workflow code, adds ffmpeg to the existing playground-shell lane, and does not change rendering or lighting algorithms. Reusing the exact prerequisite unchanged is appropriate. The accepted relationship is existing #1243 -> A -> B; it creates two new PRs and keeps A's feature source/test/guide delta at 29 files plus four generated API records. A is based on fix/gallery-ci-media-selection at the exact prerequisite commit, and B is based on feat/v021-webgpu-msaa; their local commit ancestry was verified. The ultimate target is next. Integration and commits were performed by the completion owner. Remote Draft/CI/verdict status for #1243 was supplied by that owner, not independently queried here.

## Review coverage

New native implementation files were read in full: GraphicsMesh, adaptiveGraphicsGeometry, analyticGraphicsFill, automaticMeshBatch, meshRenderRuntime, and the analytic GLSL/WGSL shaders. For existing large files, the review covered all changed implementation hunks and relevant callers/lifecycle paths rather than every unchanged line.

| Area                                          | Source paths and checks                                                                                                                                                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public Mesh compatibility and native geometry | Mesh, Graphics, GraphicsShape, GraphicsPath, graphicsGeometry; public arrays/counts, snapshots, borrowed source updates, explicit tolerance, custom children and ownership                                             |
| Curve detail and analytic coverage            | Projected scale, detail cache bounds, degeneracy/precision fallbacks, endpoint/join behavior, shared rounded-rectangle grid, premultiplied output, encoded Float32 updates                                             |
| Bounds and retention                          | SceneNode, RenderNode, Container, RetainedContainer, MaterialKey, RenderPlanBuilder, RetainedCaptureSlot, renderCommand; render-only envelopes, layout/custom-bounds fallbacks, effect capture, culling and draw order |
| Native batching and lifetimes                 | Both mesh renderers and automaticMeshBatch; ordered compatibility runs, index width, precision boundaries, cache disposal, queued representation revisions and material leases                                         |
| MSAA                                          | Effective count, attachment/resolve storage, continuation, resize/count transitions, stencil replay, pipeline keys/descriptors, native bundles, filters/compositors/output, resource retirement                        |
| Optional renderers                            | Particle and tilemap changes are sample-count pipeline compatibility only; no simulation or gameplay algorithm change was identified                                                                                   |
| Focused evidence code                         | New cut regressions; relevant adaptive, analytic, queue, batching, envelope and MSAA tests; a lightweight source review of the optional four-fill coverage postprocessor and its fixture equations                     |

The review did not qualify the seven laboratories' presentation, the full evolving site/harness implementation, original CompiledGraphics candidate behavior, full application performance, distribution artifacts, or every unchanged line of the large backend classes.

## Findings, reproductions, and repair evidence

These rows distinguish independent observations from implementation-owner executions. A red CPU probe is an observed bad state, not necessarily a framework test failure.

| Finding                                                    | Independent red observation or source evidence                                                                                                                                                                                    | Repair and green evidence                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Omitted contour shifts native subpath selection            | A closed quadratic from (0,0) through (0.1,0) back to (0,0), followed by a rectangle, produced different authored/native contour counts. Index-based selection chose the degenerate native contour for the rectangle.             | Stable internal subpath IDs advance through every boundary. Public contour objects remain points/closed only. Source reread and the reviewer's 59-test CPU run covered the regression.                                                                                                                                                                                                                                   |
| Analytic fringe lies outside order/cull bounds             | The actual plan reordered three mixed analytic draws from [0,1,2] to [0,2,1] although their fractional coverage overlapped beyond mathematical bounds.                                                                            | A fixed envelope covers every admitted padded hull before collection, including Float32 rounding. Source reread and the reviewer's envelope tests passed.                                                                                                                                                                                                                                                                |
| Array exposure changes queued representation               | A circle queued as analytic geometry captured 4 vertices/6 indices, then exposed 95 authored vertices/282 indices while the pending material/counts remained analytic.                                                            | Both renderers refresh changed representation revisions before batching or buffer layout. Exposure no longer draws early. The final implementation-owner GL/GPU log reports 28/28 automatic-Graphics cases passing; that log was inspected, but the reviewer did not execute it.                                                                                                                                         |
| Premature flush changes borrowed-source mutation semantics | Baseline borrowed Rectangle updates mutate the live array; the first repair drained its old queued draw before updating the source.                                                                                               | setGeometry/updateRectangle advance the native revision without draining. Teardown/detail preparation retain explicit consumption of old pending data. Source reread completed; owner-run final pixel cases include Rectangle and Circle updates before flush.                                                                                                                                                           |
| Parameterized analytic materials and redraw churn          | 1,000 rounded-rectangle parameter combinations produced 1,000 materials sharing one shader; immediate clear/redraw also replaced the final material owner each frame.                                                             | A 16-vertex grid encodes shape parameters and uses one material pair. Renderer leases retain that pair until disconnect. Independent analytic unit checks passed; native program/pipeline cardinality checks are implementation-owner evidence.                                                                                                                                                                          |
| Whole-path envelope assigned to each child                 | Two 10-unit rectangles separated by 100,000 units gave both children a 100,010-unit render envelope.                                                                                                                              | Each drawShape child uses its own subpath bounds. Independent envelope tests passed.                                                                                                                                                                                                                                                                                                                                     |
| Rotation dirties unchanged encoded geometry                | Through 360 one-degree steps, both a 40x40 circle and 40x20/radius-4 rounded rectangle advanced Geometry.version 206 times although the encoded vertex data was unchanged.                                                        | Comparison uses the actual Float32 positions/UVs. The reviewer reran the same probe: zero version changes for both rotations; a real 2x scale change still invalidated. This is structural evidence, not a timing result.                                                                                                                                                                                                |
| Cut result inherits the removed source extent              | A 100,000x10 rectangular path cut down to a 10x10 remnant had public bounds (0,0,10,10), render bounds (-99990,0,100000,10), and filter resolution 0.04096 with a 4096 limit. The surviving width was only 0.4096 capture pixels. | While cuts exist, fixed authored Boolean geometry uses its own triangle bounds and remains automatically batchable. Last-cut removal restores native refinement on the same child unless its arrays were already exposed. Final source and five new regressions were read. The implementation owner recorded 4 failing/1 passing cut cases before repair, then 82/82 tests across eight neighboring suites after repair. |

The initial suggestion that public material replacement needed another captured queue field was withdrawn: Mesh.material is getter-only, and ordinary Mesh instances retain revision zero. That unsupported mutation route is not an outstanding finding.

## Checks executed by the independent reviewer

These were named CPU-only runs in the combined working tree during the repair sequence:

```text
pnpm exec vitest run --project=exojs test/rendering/graphics-adaptive-geometry.test.ts test/rendering/graphics-render-envelope.test.ts test/rendering/analytic-graphics-fill.test.ts
Result: 3 files passed, 59 tests passed.

pnpm exec vitest run --project=exojs test/rendering/webgpu-msaa.test.ts test/rendering/webgpu-msaa-pipelines.test.ts test/rendering/webgpu-msaa-retirement.test.ts test/rendering/pass/web-gpu-pass-coordinator.test.ts
Result: 4 files passed, 61 tests passed.
```

The reviewer also executed the contour/order/bounds and queue-state CPU probes, the rotation red and repaired green probe, the cut-remnant plan probe, and repeated git diff --check. The final source, inventory, and diff checks passed.

The 59-test and 61-test runs preceded later queue/cut repairs. They are not represented as a complete final-tree regression run. No browser, benchmark, physical GPU, production build, or whole-project test was run by this reviewer.

## Reported or inspected implementation-owner evidence

| Evidence                               | Provenance and boundary                                                                                                                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Final automatic Graphics native pixels | Final execution log inspected: WebGL2 and WebGPU files both passed, 28 tests total. Executed by the implementation owner.                                                                                                                   |
| Cut fallback                           | Owner reports red 4/5 cases followed by 82 tests in eight suites green, core typecheck, test typecheck over 1,470 files with zero errors, and targeted lint/format checks. Final source/tests independently inspected.                      |
| Rotation repair                        | Owner reports both new 360-step tests failed before repair and 25 analytic units passed after repair. The reviewer independently reran the small rotation/real-scale probe.                                                                 |
| Isolated MSAA                          | Owner reports 244 tests across 21 suites, core/test/particle/tilemap typechecks, targeted lint/format checks, and 11/11 new native MSAA browser cases. The reviewer inspected isolation and source, not a rerun of those isolated commands. |
| MSAA disposal regression               | Owner reports both 1x and 4x open-pass cases failed before deferred buffer retirement and passed afterward. The reviewer independently ran the combined-tree retirement/coordinator suites.                                                 |

After A publication, the reviewer inspected its completion receipt and underlying static-result, unit-log, size, and capture metadata without rerunning the checks. The actual-base unit log records 1,029 files passed and one skipped, with 17,792 tests passed and 46 skipped; rendering allocation checks add 18 passing tests. The selected 13 static checks and six package typechecks passed with documented launcher/heap accommodations. The literal affected-gates wrapper stopped on the host's denied tsx Unix socket; its unchanged scripts continued through node --import tsx, and repository lint passed with a process-local 4 GB heap after its original heap failure. This is not a claim that the literal wrapper passed as one invocation.

The final fresh-dist size records compare A with its actual prerequisite parent: core gzip 440,819 to 442,143 bytes, an increase of 1,324 bytes (0.30%); all seven budgets pass, with zero overshoot and no budget changes. Those A records do not establish B's final size. The 46 unit skips comprise 42 unavailable independent Naga validations, three real-GPU capability guards, and one opt-in renderer sweep, reconstructed from source guards and the launcher environment rather than per-test runtime skip telemetry. Hosted strict shader/backend qualification, exact-head CI/verdict, and human visual acceptance remain required. These inspected owner executions do not become independent reviewer test reruns.

## CI follow-up and repaired source

This supplement records defects found after the initial Draft publications and supersedes their source-readiness status where stated. It preserves the earlier red/green evidence rather than treating a repaired working tree as the already-tested published head.

The first A head, 7575d876617c2350e2572cff5e9ae0af21a45556, failed its required Chromium WebGPU row in [CI run 47121404232](https://github.com/Exoridus/ExoJS/actions/runs/47121404232). The reviewer inspected the complete log and downloaded JUnit: 957 cases passed and one failed because an exact retained-replay descriptor expectation omitted the newly explicit sampleCount: 1. The new MSAA cases passed 11/11, canvas-presentation cases 24/24, and custom-material cases 3/3 on the hosted Chromium 153 SwiftShader adapter. Those passes do not erase the required failure; the following WebGPU Media row did not run. The same run's unit JUnit proves all 42 existing Naga cases actually executed and passed with the strict flag, comprising 21 authored and 21 stripped sources. Firefox 155 WebGL2 executed successfully, while Firefox WebGPU Core was informational unsupported and its dependent rows did not run.

A's current published head is 341814e7af9439afd59a4a6d4c72c05c4e874fcf, complete tree 59e321e0fce28b2593f45e75a0d9b7fdd926efd6. Its only change from the first published head is the exact sampleCount: 1 browser-test expectation. The reviewer read that one-line correction; the build-count, replay and pixel assertions remain intact. The implementation owner reports a focused local retry with one passing case and six cases excluded by the name filter. This adds one browser test file to A's original 33-file delta. [Repaired-head CI run 47125426132](https://github.com/Exoridus/ExoJS/actions/runs/47125426132) is successful: the reviewer independently fetched the run through the exact head and confirmed all 20 jobs, including required verdict 144331785599, succeeded. Detailed counts from that repaired run are a separate follow-up; the old failed run's counts above are not relabeled as its results. Human visual acceptance, physical hardware qualification, and merge authorization remain outstanding.

B's initial published head, 9e03138cefc3356cd45d996bcb4e84e27d31f45b, retained the documentation-supplement digest 1b26a07c60e3b27147760a40ee0ef6a73f1bb7b9fc394829c6c94d85ed65c0a1. Its full unit run exposed four failing assertions across three files: both view-restoration tests lost queued draws after a failed flush, and two retention fixtures used an incomplete fake Mesh without the new release hook. The implementation owner reproduced exactly four failures and one pass locally before repair; the reviewer inspected those red logs. The original view-restoration files remain byte-for-byte unchanged from the exact initial baseline.

The repaired mesh renderers clear queued records and release native render-data leases only after successful consumption, including deliberately clipped work. Failed flushes preserve the old-view CPU queue for retry. WebGPU's failed GPU-pass discard does not consume that CPU queue. Disconnect explicitly discards pending CPU work and releases its leases. WebGPU also resets transient custom-material draw/vertex/index totals on failure so layout recomputation cannot accumulate upload sizes across retries.

The independent follow-up identified a related GraphicsMesh lifetime defect: clearing its pending callback before invoking it lost retry ownership when the callback threw. An initial restoration approach then failed the explicit-release-during-throw case. The final implementation keeps the pending lease authoritative during execution, uses a saved active-callback guard against self-recursion, clears only the consumed callback after success, and preserves replacement callbacks. Explicit release therefore remains cancelled even if the callback throws. This is a bounded callback-state repair, not a claim of atomic rollback for GL commands already issued before an exception.

The owner added native Graphics tests for two consecutive failed destruction attempts followed by a successful draw before teardown, identical positive analytic upload byte counts across three attempts, second-renderer transfer, replacement callbacks, same-callback reentry, release during failure, and disconnect cleanup. The initial native suite was red at four failures/one pass; the cancellation regression was separately red at one failure/six passes. The final named set passed 51/51 tests across eight files. Retention fixtures now contain a real Mesh and additionally assert its release hook. Final core types, test types over 1,475 source files with zero errors, and owned-file lint/format checks passed. These are implementation-owner executions whose logs and final file hashes were inspected; the reviewer did not rerun them.

A separate four-file test-only patch closes the analytic shader-catalog omission. The helper resolves the actual regular and batch native materials, retains only their shader strings, and releases its temporary fill. Naga and Dawn gain both programs in authored and stripped forms; GLSL gains both native stage pairs with transform includes resolved and both authored/stripped link coverage. The reviewer read the helper, all catalog changes, and their native composition/lifetime callers. Owner-run focused browser checks passed 12 GLSL cases and four Dawn cases on the final source; 170 and 62 unrelated cases were excluded by the name filter, respectively. The four newly added Naga cases have not run locally because the pinned binary is absent. The old head's 42 Naga passes do not qualify those additions; strict validation of all 46 remains required on the repaired B head.

The final reviewed repair changes exactly GraphicsMesh.ts, WebGl2MeshRenderer.ts and WebGpuMeshRenderer.ts within the same 43-file production inventory. Its digest is 5eafa500c33aa192c7624e200da1a0251a39912ed050c8dd15105366c5be3a3e under the path/NUL/bytes/NUL definition above. The original implementation and comment-only checkpoint mappings remain recorded separately. No Critical or Important source finding remains open in this repaired working tree. Reconcile this digest with the subsequent published B head and requalify the complete affected contract; the initial published B head is not represented as repaired or CI-green.

## Qualification limits

The implementation team's matched-baseline investigation reports the same default WebGPU canvas/presentation failure on the candidate and exact b87a baseline, including an ordinary Application and a bare native canvas-clear probe. Offscreen RenderTexture tests operate on a different path. This review does not qualify default WebGPU canvas presentation, spontaneous loss/reacquisition on this host, physical GPU behavior, or another browser family.

An expanded isolated MSAA browser run also encountered an unchanged custom-material fixture that could not acquire a WebGPU adapter on its canvas route. The completion owner subsequently ran the same fixture/configuration on exact b87a and isolated A: both reported one pass, one runtime skip, and one initialization failure before the rendering assertion. The reviewer inspected this final comparison receipt. The matched failure is a host limitation, not a passed or skipped qualification of that path.

Analytic envelopes deliberately include conservative padding; an ellipse's render-envelope dimensions can approach twice its shape dimensions. This can affect capture allocation/resolution near device texture limits. No performance or visual claim about that boundary is made here.

Drawings with active Boolean cuts retain authored tessellation, including disjoint cuts. They still follow source/cut edits and support automatic packing, but this change does not promise adaptive Boolean accuracy at arbitrary zoom. Finite recursion and vertex limits also bound the uncut adaptive error target.

Existing PR #1241 is a separate integration boundary. Its original CompiledGraphics candidate at 8aa1b1d1739ed35b797d8832c9c2bebda61b6afa checks mesh.constructor !== Mesh in inspectMesh, after inspectSource obtains the ownership-validated _getImmediateMeshes list. The new ordinary GraphicsMesh remains instanceof Mesh but fails that strict constructor check. The guard and internal provenance contract must be reconciled in a future combination of the two PRs; arbitrary external Mesh subclasses must not be admitted solely to bypass the check. The candidate was kept unchanged for comparison measurements. This review covers the identified guard and caller only, not a combined CompiledGraphics implementation. No gameplay-owned source was changed by the reviewed work.

The optional coverage postprocessor's equations and units were source-reviewed: exact vertical intersections plus midpoint quadrature in x; decoded linear-sRGB least-squares scalar coverage; integrated logical areas divided by the square of the target density. The 128-to-256 comparison is observed convergence, not a universal bound. Maximum per-pixel coverage error is dimensionless, not a geometric distance. The scalar projection does not separately measure RGB error orthogonal to the known foreground/background line. This review did not execute the postprocessor or accept its measured results. The revised fixture distinguishes requested sample count from the backend's effective count, including the baseline WebGPU single-sample fallback, and the postprocessor records its own SHA-256. Fresh baseline/A WebGPU capture manifests were inspected: each contains four stills and 32 crops, with empty error lists and fixture hash 174f04d8c9aaa4d2405ed3b88b928cc880efd4fac4878bba1a79ad526f753a68. The baseline reports effective one for both requested counts; A reports effective one/four. This is metadata inspection, not human visual acceptance or an MSAA motion claim. B captures and all derived numerical measurements remain outside this review; old records must not be relabeled as fresh evidence.

## Completion and publication handoff

The following data remain PENDING for the completion owner to supply or verify:

- B's final published base/head identity and equivalence to the reviewed content, including the documented comment-only supplement; review of any later implementation changes. A's verified published identity is recorded above.
- B's applicable lane selection and complete required validation on the repaired published head, including strict shader/backend checks, builds/generated artifacts, site/example checks and newly relevant tests.
- B's fresh-dist size results against its actual PR base, reporting compressed growth, current-budget overshoot, and any requested budget separately. A's inspected size results are recorded above; no size-budget increase is approved here.
- Matched baseline/native/original-compiled/raster-cache measurements and raw provenance, including unsupported/failed cells and their limits. No speedup, GPU-time or allocation conclusion is granted here.
- Published PNG and motion attachments with verified URLs and scenario captions; required human visual acceptance remains pending.
- Required CI and successful verdict on B's repaired published head, independent review of later changes, and separate merge authorization. A's successful current-head CI is recorded above.

Repository policy permits this text receipt. Visual captures must not be committed. Draft status must remain while required visual acceptance or evidence is pending. This receipt does not authorize bypassing hooks, changing gates, enabling auto-merge, or merging either PR.

## Appendix A: reviewed production file set

```text
packages/exojs-particles/src/renderers/WebGpuParticleRenderer.ts
packages/exojs-tilemap/src/webgpu/WebGpuTileChunkRenderer.ts
src/core/SceneNode.ts
src/core/application/ApplicationOptions.ts
src/rendering/Container.ts
src/rendering/RenderNode.ts
src/rendering/RenderTarget.ts
src/rendering/RetainedContainer.ts
src/rendering/filters/WebGpuShaderFilterPass.ts
src/rendering/material/MaterialKey.ts
src/rendering/mesh/Mesh.ts
src/rendering/mesh/automaticMeshBatch.ts
src/rendering/plan/RenderPlanBuilder.ts
src/rendering/plan/RetainedCaptureSlot.ts
src/rendering/plan/renderCommand.ts
src/rendering/primitives/Graphics.ts
src/rendering/primitives/GraphicsMesh.ts
src/rendering/primitives/GraphicsPath.ts
src/rendering/primitives/GraphicsShape.ts
src/rendering/primitives/adaptiveGraphicsGeometry.ts
src/rendering/primitives/analyticGraphicsFill.ts
src/rendering/primitives/graphicsGeometry.ts
src/rendering/primitives/shaders/analytic-graphics-batch.vert
src/rendering/primitives/shaders/analytic-graphics-batch.wgsl
src/rendering/primitives/shaders/analytic-graphics-coverage.wgsl
src/rendering/primitives/shaders/analytic-graphics.frag
src/rendering/primitives/shaders/analytic-graphics.vert
src/rendering/primitives/shaders/analytic-graphics.wgsl
src/rendering/webgl2/WebGl2MeshRenderer.ts
src/rendering/webgl2/meshRenderRuntime.ts
src/rendering/webgpu/WebGpuBackdropBlendCompositor.ts
src/rendering/webgpu/WebGpuBackend.ts
src/rendering/webgpu/WebGpuMaskCompositor.ts
src/rendering/webgpu/WebGpuMeshRenderer.ts
src/rendering/webgpu/WebGpuNativeRetainedReplay.ts
src/rendering/webgpu/WebGpuOutputPass.ts
src/rendering/webgpu/WebGpuPassCoordinator.ts
src/rendering/webgpu/WebGpuPipelineVariantCache.ts
src/rendering/webgpu/WebGpuScalableSpriteRenderer.ts
src/rendering/webgpu/WebGpuSpriteRenderer.ts
src/rendering/webgpu/WebGpuStencilClipper.ts
src/rendering/webgpu/WebGpuTextRenderer.ts
src/rendering/webgpu/WebGpuVideoRenderer.ts
```

## Appendix B: initial isolated MSAA inventory

```text
packages/exojs-particles/src/renderers/WebGpuParticleRenderer.ts
packages/exojs-tilemap/src/webgpu/WebGpuTileChunkRenderer.ts
site/src/content/guide/rendering/render-targets.mdx
src/core/application/ApplicationOptions.ts
src/rendering/RenderTarget.ts
src/rendering/filters/WebGpuShaderFilterPass.ts
src/rendering/webgpu/WebGpuBackdropBlendCompositor.ts
src/rendering/webgpu/WebGpuBackend.ts
src/rendering/webgpu/WebGpuMaskCompositor.ts
src/rendering/webgpu/WebGpuMeshRenderer.ts
src/rendering/webgpu/WebGpuNativeRetainedReplay.ts
src/rendering/webgpu/WebGpuOutputPass.ts
src/rendering/webgpu/WebGpuPassCoordinator.ts
src/rendering/webgpu/WebGpuPipelineVariantCache.ts
src/rendering/webgpu/WebGpuScalableSpriteRenderer.ts
src/rendering/webgpu/WebGpuSpriteRenderer.ts
src/rendering/webgpu/WebGpuStencilClipper.ts
src/rendering/webgpu/WebGpuTextRenderer.ts
src/rendering/webgpu/WebGpuVideoRenderer.ts
test/rendering/browser/webgpu-msaa.test.ts
test/rendering/color-format-capabilities.test.ts
test/rendering/color-memory-accounting.test.ts
test/rendering/filters/lut-filter.test.ts
test/rendering/filters/shader-filter-webgpu.test.ts
test/rendering/pass/web-gpu-pass-coordinator.test.ts
test/rendering/webgpu-msaa-pipelines.test.ts
test/rendering/webgpu-msaa-retirement.test.ts
test/rendering/webgpu-msaa.test.ts
test/rendering/webgpu-native-retained-replay.test.ts
```
