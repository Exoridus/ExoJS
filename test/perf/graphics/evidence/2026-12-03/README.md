# Graphics evolution qualification evidence

The implementation is delivered as two dependent Draft pull requests: [WebGPU MSAA #1245](https://github.com/Exoridus/ExoJS/pull/1245) and [native Graphics #1246](https://github.com/Exoridus/ExoJS/pull/1246), above the unchanged Gallery prerequisite #1243 and ultimately targeting `next`.

## Review and execution records

- [Original source review](source-review.md) records the exact production inventory, design decisions, repaired correctness findings, and earlier execution boundaries.
- [Follow-up source review](source-review-followup.md) independently covers bounded cache admission, the pipeline-key memo, and the schema-2 measurement observers and validator. Its combined production inventory digest is `c81951f189696d0ef24c674b9bd95e18a067929ae75bd1afe071a1bc4c3a6218`; its runtime `src/` digest is `9b9c0ac90b48409b3205c9cb4d3a4e572b221c549dfd63054d5a0f259e2ea429`.
- [Completed CI checkpoints](ci-checkpoints.md) records prior exact-head hosted results and their original logs/JUnit provenance. Later source changes require their own successful required verdict.
- The current Draft descriptions identify the published head and tree, exact-head CI, fresh size results, matched measurements, and visual attachments. Source-review readiness, executed tests, measured performance, hardware coverage, and human visual acceptance are separate claims.

## Reproduction

Use the [Graphics benchmark procedure](../../README.md) for the four-variant, nine-workload matrix. The controlled qualification uses 20 warmup frames and 80 measured frames per cell, two backends, three separate measurement modes, and one repetition: 216 fresh-browser cells. The actual MSAA PR base is the primary reference; exact `next` and the original CompiledGraphics candidate remain distinct comparisons. The historical compiled checkout has a different merge base and snapshot/ownership model.

The initial complete schema-1 matrix at `5c4b29f270ac3c25aaf892980ce0107a2b06f2c9` is preserved, including the mixed-workload cache regression. Schema-2 observations measure API buffer work and native pack reuse separately from partial native upload accounting. The schema-2 matched base/native results are the primary later comparison; changing observer cost prevents a causal before/after timing ratio between the two schemas. Allocation-mode API/pack observers remain disabled with explicit null values.

Use the [matched native pixel procedure](../../../graphics-visual/README.md) for identical authored drawings, target dimensions, effective sample counts, deterministic motion, crops, and the independent four-fill coverage calculation. Target resolution multipliers and browser display DPR are recorded separately. Motion playback from deterministic authored steps is not a measured runtime frame rate.

Raw measurement records, frozen identities, report/validation helpers, logs, screenshots, crops, and recordings are supplied as downloadable evidence linked from the Draft descriptions. Captures remain untracked under `.workspace/visual-review/current/` according to the repository's visual-review policy. The archive and per-file hashes preserve original identities; later publication metadata never relabels earlier executions.

## Scope and limits

The local comparison host uses Chromium with SwiftShader. Software-adapter CPU/GPU measurements do not establish physical-GPU performance. WebGL timer support is nullable; WebGPU timestamps cover render passes rather than queue uploads. Native GPU memory is an estimate, and API capacity/source-write counters are not physical transfers or driver allocations. CPU submission excludes the later completion wait and includes the documented observer overhead. One 80-frame window does not estimate run-to-run uncertainty; nearest-rank p99 is its maximum sample.

Hosted Chromium and Firefox qualification is reported for the exact tested head and capabilities. The local ordinary WebGPU canvas route has a matched baseline/candidate host limitation, so local offscreen success is not a canvas-presentation claim. The seven native Playground labs expose real controls and diagnostics; unavailable values remain labeled.

Public Mesh children, transforms, authored arrays, ownership, and ordering are retained. Active Boolean cuts keep their authored triangulation. General analytic cubic/path filling, adaptive Boolean refinement, physical-GPU performance qualification, and the CompiledGraphics constructor/provenance reconciliation with separate gameplay PR #1241 are explicit remaining boundaries. Neither Draft grants human visual acceptance, merge authorization, or release approval.
