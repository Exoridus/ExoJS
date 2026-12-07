# Independent review supplement: cache admission, material keys, and measurement observers

Date: 2026-12-03. Status: independently prepared receipt, published by the completion owner. No tracked source, index, commit, or PR change was made by the reviewer.

## Conclusion and scope

No Critical or Important finding remains open in the reviewed cache repair, last-tuple pipeline-key memo, or schema-2 measurement implementation. The source is ready for its normal checkpoint and the planned matched qualification. This is independent source review, not human visual acceptance, physical-GPU qualification, merge authorization, or evidence that the new benchmark matrix has completed.

This supplement reviews the changes listed below. Context reads included Material/MeshMaterial key contracts, renderer registry discovery, GPU buffer retirement, the existing compilation observer, benchmark driver hashing, and allocation attribution. It does not claim another line-by-line review of all 43 production files. Their digest was independently recomputed to identify the exact source covered by this supplement together with the earlier source review.

## Production identities

The original 43-file inventory in Appendix A of test/perf/graphics/evidence/2026-12-03/source-review.md now hashes to c81951f189696d0ef24c674b9bd95e18a067929ae75bd1afe071a1bc4c3a6218. All 747 tracked files under src hash to 9b9c0ac90b48409b3205c9cb4d3a4e572b221c549dfd63054d5a0f259e2ea429. Both values were independently calculated from sorted repository-relative path, NUL, raw file bytes, NUL. The earlier checkpoints retain their original identities and evidence.

The three-file cache repair alone hashes to 059496f4e8f9342c6627cc0523a95521728d7830e83eb4429ed58e0969df57a3 under that same definition. Its published checkpoint is 00de704afefccb2c98a6924d07a25100f75334e3. The completion owner supplied [CI run 47156127399](https://github.com/Exoridus/ExoJS/actions/runs/47156127399), with all 19 jobs successful, including [required verdict 144444519317](https://github.com/Exoridus/ExoJS/actions/runs/47156127399/job/144444519317). The reviewer read the supplied job metadata in cache-repair-ci-checkpoint.json; no new remote CI query or job-log harvest was performed for this supplement. That cache-only run does not qualify the later material memo or measurement changes. No test counts are borrowed from earlier heads.

## Cache repair assessment

Admission is bounded by 256 entries and 1,048,576 packed vertices, retaining the existing 16,384-vertex renderer chunk. Entries already used in the current frame cannot be evicted to admit its tail. A changed membership under a protected first-mesh key declines packing while keeping the original pack alive. Disposal correctly releases the retained/protected counters. The constant-time claim applies to protection bookkeeping and entry-cap rejection; member comparisons and admissible misses still inspect members or resident entries.

WebGPU plans admission exactly once per candidate after pending source revisions are refreshed and before all layout, capacity, and hazard walks. A declined candidate remains scalar as a whole. Failed flush clears planned pack references and custom layout counters but preserves the source queue and leases for retry; success and disconnect clear references and release leases. Packed geometry disposal still uses coordinator retirement. WebGL draws every member of a declined candidate through its ordinary path in painter order without reconsidering suffixes.

The implementation owner reproduced the original churn and admission failures, then passed 41 tests in 11 cache/retry/view/lifecycle/hazard suites and 16 automatic-Graphics pixel tests per backend. The reviewer read the owner receipt and actual green log tails. The initial malformed renderer fixture is explicitly excluded from red evidence. Browser evidence is offscreen RenderTexture coverage, including analytic and triangle fallback beyond the cap, tint/order, and warm motion.

Owner evidence: .workspace/graphics-evolution/cache-repair-verification.json; /tmp/graphics-cache-repair-neighbors.log; /tmp/graphics-cache-repair-webgl.log; /tmp/graphics-cache-repair-webgpu.log. Core types, owned lint/format, symbol naming, source hygiene, and whitespace passed in that receipt. The later shared test-type check below supersedes its pending test-type status.

## Material-key memo assessment

The helper-level memo compares all four live inputs: shader identity, blend mode, depth-write state, and the prejoined attachment-blend descriptor. The hit occurs before descriptor and allocation-closure construction. A miss uses the original intern registry and updates the saved tuple only after successful interning. It adds constant process-local state without changing Material/MeshMaterial getters, mutable blend behavior, bind keys, capture-key identity, or per-material storage. Interleaving and reverting inputs still returns the prior interned identity; interleaved different tuples can miss this single-entry memo.

The completion owner ran the new regression against the original helper: 1,000 warm registry lookups were observed where zero was required. The identity-table case already passed; 40 other cases were excluded by the red name filter. The repaired code then passed 109 tests across seven existing material/capture/depth/grouping/sprite files. The reviewer read both logs and the final two-file diff. No existing expectations were weakened. A final declaration-only test lint cleanup does not change the loop, restoration, checksum, or zero-lookup assertion. This proves avoided warm registry work, not an exact allocation-byte saving or measured frame-time improvement.

Owner evidence: /tmp/graphics-pipeline-key-red.log and /tmp/graphics-pipeline-key-green.log. The owner also reported final owned ESLint, formatting, and whitespace checks passing.

## Measurement review and closed findings

The new counters keep API source-write bytes, object-creation calls, requested storage, and mapped-at-creation capacity distinct from each other and from the partial native accountant. Typed-array element units, ArrayBuffer/DataView byte units, subview bounds, GPU explicit size zero, and GL length-zero remainder semantics were checked against the primary specifications and source. Mapped capacity is not treated as actual mapped writes.

The review identified and closed these implementation or validation gaps:

1. Creation wrappers initially changed unusual argument counts. Fixed fast paths plus argument-preserving forwarding now retain arity, receiver, return value, and exceptions.
2. Pre-reading a Proxy descriptor could change the size seen by the native API and report the wrong capacity. WebGPU now reads the returned buffer's size and immediate map state without a second descriptor evaluation.
3. API counters initially changed before a synchronous exception. Every wrapped API now returns successfully before counters or availability change; five exception-identity regressions preserve the prior observations on failure.
4. Frame observations initially preceded completion drain while window boundaries followed it. New first-frame and measured-frame API/pack observations now follow the existing drain. CPU elapsed time and legacy native/geometry values retain their original pre-drain scope.
5. A null window could conceal an invented numeric middle-frame observation. Strict validation now seeds sticky frame unavailability from warmup and forbids recovery, while allowing a numeric prefix followed by permanent unavailability.
6. Smoke preparation initially compared only some frozen provenance. It now also binds browser label, binary, flags and user agent, host, per-variant lockfile/representation, target/production settings, workload definition, allocation interval, and expected observer availability. Source and harness are bound by bytes; smoke commit metadata and short frame counts may intentionally differ from the final matrix.

Installation is transactional and restores original property descriptors or removes temporary shadows of inherited methods. Cleanup does not overwrite a later observer's replacement, and nested finally blocks attempt all observer restorations. Existing renderer instances are scanned once before construction/measurement; no new runtime module is hard-imported into old comparison checkouts. Missing capabilities remain null with reasons.

The new API and pack observers are disabled in allocation mode before sampling begins. Existing attribution and compilation/geometry hooks remain unchanged. CPU/GPU snapshot objects are outside the CPU interval; wrapper work and native-only pack identity lookups remain observable overhead. Schema-2 records retain cumulative boundaries and frame/window deltas, with strict integer, monotonicity, sum, category, availability, instrumentation, and frozen-identity validation. The report prioritizes the actual A base comparison, preserves nullable GPU timing, and gates API ratios on availability.

The observer owner passed 38 TypeScript tests, 14 synthetic Python validator tests, test-source type checking of 1,481 files with zero errors, and owned lint/format/naming/whitespace checks. The reviewer read /tmp/graphics-benchmark-v2-validation/final/receipt.json, verified all seven referenced log hashes, and read the actual unit/type log tails. These are owner executions, not reviewer reruns. No browser observer smoke had run at that receipt; the planned 12 small capability smokes remain the next step before freezing the new matrix.

## Independently verified file hashes

Each value below is SHA-256 of that file's raw bytes. These identify the reviewed contents, independently of a later commit's metadata.

| Reviewed path                                                 | SHA-256                                                          |
| ------------------------------------------------------------- | ---------------------------------------------------------------- |
| src/rendering/mesh/automaticMeshBatch.ts                      | 4636da5bde5d600046ae11889efdd927e230b0c4295d07cd1ce3e5ed2dcb41a9 |
| src/rendering/webgl2/WebGl2MeshRenderer.ts                    | 3e2ec5345819f9e783701f1b2b3b91739e70fdf6228fc7119d2512ecdd2ae7f3 |
| src/rendering/webgpu/WebGpuMeshRenderer.ts                    | 3dc101ee32359d9f62782ca03da09c1e95e55a934f7e46cc0afbae1cb3210476 |
| src/rendering/material/MaterialKey.ts                         | af473e38ac77eeeaea8f111ae8999661d0bebea51d0e7fe94767fa1651ee2c93 |
| test/rendering/automatic-mesh-cache.test.ts                   | 550e64f33b5eb433c0ae77219dcedd9997822d9855d1e2ecad68fad2d834f29c |
| test/rendering/automatic-mesh-batching.test.ts                | 0e56c8e3803be8b7c99de4acfa3b97eaa61c9e0a8409fd43ae6ccf0b6238a44f |
| test/rendering/browser/_automaticGraphicsSuite.ts             | 33f6ef4effcc0b8bd7d31e8604bc9301a124b28d18ce8009c91fb5065a6bb94d |
| test/rendering/material/material.test.ts                      | 8be131a3c426ad233c2fb2d21f5a842f102cfb4fe58d232c9174a4aeb30440de |
| test/perf/graphics/graphicsBenchmark.ts                       | 7f3bcac1fd3b6b992ea55dc3a4868c61d8ded7e166aaf20ee6e440b79fe96d44 |
| test/perf/graphics/README.md                                  | a5b3c3646579071495c49b7e311555612a23b071824e6a87ca295edfd9cbc568 |
| test/perf/graphics/observerMethods.ts                         | bfa1ce824f68a4c1db43bc5881219a2d883b25ff0cae77217226aafcdb84684e |
| test/perf/graphics/bufferTrafficCounters.ts                   | 8d88a836de914773d7c5dd45a051360a5ba02f8bf1125ad4c625203c60a16dbc |
| test/perf/graphics/packCacheCounters.ts                       | c3840492258f9e8e36314f9c31203fe4629cf12361f4c4b931dae57739394574 |
| test/perf/graphics/instrumentation.ts                         | 31be776b278d451c642200ecde6e154f3af30d1d2d57ac995f75df205c2040dc |
| test/perf/graphics/buffer-traffic-counters.test.ts            | 02c7c074007673bdaa22d0c7d98fdbdd9ae6aa33d961be45f5f9fb23f4ff99c2 |
| test/perf/graphics/pack-cache-counters.test.ts                | 1d4c2b4f16b74840a1033f3fecfbc1b3c26925dbfeb9a919d4e8472d9026b61f |
| .workspace/graphics-benchmark/graphicsComparisonReport.py     | 384cadb3723e6c83b548339ac00802fcf843b2f39c97d69794af94f2658aeee9 |
| .workspace/graphics-benchmark/testGraphicsComparisonReport.py | 5c2ed3b5a373bf41c46c367b36b59fca5512d7101ec7ff542120a089a2a8c5c0 |
| .workspace/graphics-benchmark/freezeGraphicsBenchmark.py      | 5fbd50a840bba1d84ec326bd42137c4311e6734115dc675afd560461ef0cd18e |

The full driver-defined harness digest is 759fde4ff214bce7b776face8cc657e29f3d79e27f5ad88465c3f7b908431b3e. It was independently calculated in the driver's exact order: benchmark config first, then sorted top-level TypeScript files under test/perf/graphics, each encoded as path/NUL/bytes/NUL.

## Evidence preservation and remaining limits

The original 216 schema-1 cells remain separate and unchanged. The reviewer independently verified their preserved report generator at /tmp/graphics-evolution-2026-12-03-four-variants/reproduction/graphicsComparisonReport-v1.py as eb546277be7bc6f5afefdccc5f3c7fadabbd13094f837b4856d1b631cdb38b14, matching the prior reviewed generator. No original cell, profile, manifest, or report was rewritten by this reviewer.

Schema-1 and schema-2 CPU results have different instrumentation overhead. Their ratio cannot isolate the runtime repair. The new matched actual-base/native matrix, its complete strict validation, the final published head's CI/build/API qualification, and subsequent public evidence remain pending. The 12 small observer smokes establish transport, capability, and reconciliation only.

API source-write observations exclude mapped-memory stores, direct WebGL uniforms, textures, and GPU copies/shader writes. Storage capacities are not physical allocations, live GPU memory, or driver traffic. Software-adapter results do not establish physical-GPU performance. The existing ordinary-canvas host limitation and need for human visual acceptance remain; offscreen tests do not establish application presentation. The fixed authored Boolean-cut fallback is unchanged. Earlier integration limitations, including the independent CompiledGraphics strict-constructor seam, remain recorded in the source review.

The reviewer performed source/documentation/specification reads, file/log hashing, and metadata inspection for this supplement. No local test, browser, build, benchmark run, tracked edit, commit, hook, or remote mutation was performed. Only this explicitly requested private receipt was written.
