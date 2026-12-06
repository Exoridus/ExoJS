# Native Basis: isolated-process resident memory qualification

The native worker had lower median absolute OS-reported process peak RSS in all twelve measured 4096x4096 source/target pairs: **17.7-33.4% below the reference worker** on this host. Every authored mip was byte-identical to an independently prepared reference output. These measurements cover a fresh Node process, its parent runtime and one actual texture worker through completed worker cleanup. They do not measure exact peak temporary JavaScript allocations or establish browser/device memory savings.

This is a separate memory-only qualification. Its additional observations and fresh-process setup are unsuitable for timing comparisons. The earlier [CPU report](README.md) and [real-worker timing report](worker.md) retain their original scope and results.

## Evidence and environment

- [Complete canonical raw report](memory-2026-12-06.raw.json), SHA-256 `80f752d542f30e4f7b3ea72e732e6fb46d71c8d2d2479e4484f4eabbae2c45d8`.
- [Authentic fixture provenance](fixtures-4096.json), including the pinned official encoder revision, unmodified source pixels, matching small WASM/native encoder controls and all container hashes.
- [Memory controller](../../native-basis-memory.ts), [plain-Node child](../../native-basis-memory-child.ts), [observation wrapper](../../native-basis-memory-worker.ts) and [shared observations](../../native-basis-memory-common.ts).
- [Reproducible small protocol and evidence-integrity regressions](../../native-basis-memory-smoke.ts).

Preparation began on 2026-12-06 at 05:22:40.738 Europe/Berlin (04:22:40.738 UTC). The measured children ran from 05:22:52.665 through 05:24:26.843 Europe/Berlin (04:22:52.665-04:24:26.843 UTC). The host was Linux 6.18.64, x64, Intel Xeon Platinum 8370C at 2.80 GHz, with 9 reported logical CPUs, Node v24.22.3 and V8 13.6.233.17-node.63. Other development builds, compilers, tests, encoders and profilers were explicitly idle during the measurement window. Filesystem caches were not cleared.

The development checkout was `b657717addb8a55836e97b03bd4927e72506cda8` with uncommitted memory qualification files. Exact source and bundle hashes, the reference WASM hash, the complete fixture metadata, the manifest hash and explicit successful completion status are in the raw report. The runtime, both production worker sources and the existing Node bridge were unchanged. Source, artifact and prepared-oracle hashes were checked again at completion.

## Isolation, ownership and observations

There are **72 distinct child processes**: six authentic fixtures, BC7 and RGBA8 targets, native and reference implementations, and three independent repetitions per cell. Each plain-Node child creates exactly one real `worker_threads` texture worker through the existing `BasisKtx2Runtime` constructor seam, executes one texture request, verifies its output, destroys the runtime and awaits actual worker termination. Implementations alternate order between repetitions. No child is reused for another texture.

All five bundles are built by the controller before any measured child starts. The measured children do not run a TypeScript loader, esbuild or other compiler. The original Node bridge initializes the unchanged browser-worker source and supplies the same local reference-WASM path as the timing harness. The memory-only wrapper adds observations; it does not change codec processing, runtime queueing, transfer lists or worker cleanup.

Twelve additional reference-only children prepare immutable per-mip output digests before measurement. Their memory observations are excluded from this report's result populations. The prepared output manifest has SHA-256 `eb579e09e96dd0ede96ccda0ee647c40e88c519eaeafce4a7950dd0240e82a7b`. Every measured child validates the container hash and length, parsed width/height, alpha, transfer function and exact ETC1S/UASTC/Zstandard mode. It checks all output mip geometry and hashes, the unchanged retained source hash, and actual detachment of the runtime's transferred input copy.

Each sample contains twelve named snapshots, for **864 snapshots** in total. The phases observe parent startup, validated resident source, worker readiness, parent readiness before dispatch, source-copy transfer, worker receipt before codec work, worker result before transfer/cleanup, parent result receipt, the worker's next event-loop turn after its synchronous `finally`, the parent's receipt of that cleanup observation, completed output/source verification, and awaited worker termination. Parent and worker observations have their own timestamps and thread identities; their arrival order is not interpreted as a global execution trace.

The reference worker closes and deletes its `KTX2File` in `finally` after posting a successful result. The extra next-turn observation therefore avoids treating the earlier result-post snapshot as completed reference cleanup. It does not imply that unreachable JavaScript objects have been collected. No forced garbage collection is used. Source and output buffers remain observably retained through the final post-termination snapshot. `Worker.terminate()` returned exit code 1 in every case, as expected for explicit termination; all measured child processes themselves completed with exit code 0.

## Absolute process peak through worker cleanup

The endpoint for this table is the parent snapshot after the worker's post-`finally` observation and **before qualification-only output hashing**. `peakThroughCleanupBytes` is the absolute OS-reported process high-water RSS through that endpoint, not a difference from baseline. It includes Node, loaded code, the source cache, the runtime's transferred source copy, worker memory, codec state, outputs, allocator retention and observation overhead.

Node reports [`process.resourceUsage().maxRSS`](https://nodejs.org/docs/latest-v24.x/api/process.html#processresourceusage) in KiB. Every raw `maxRssBytes` value is exactly `maxRssKiB * 1024`. Table values are MiB, meaning bytes divided by 1,048,576. Values are medians, with observed minimum and maximum in brackets; **n = 3 fresh processes per implementation/cell**. These ranges are observations, not confidence intervals.

| 4096x4096 source         | Target |   Native process peak, MiB | Reference process peak, MiB | Native/reference median |
| ------------------------ | ------ | -------------------------: | --------------------------: | ----------------------: |
| Detailed ETC1S           | BC7    | 107.621 [106.059, 108.082] |  134.277 [133.738, 139.875] |                  0.8015 |
| Detailed ETC1S           | RGBA8  | 167.078 [166.348, 167.551] |  243.301 [243.027, 243.738] |                  0.6867 |
| Detailed UASTC           | BC7    | 137.504 [136.441, 137.672] |  185.281 [183.152, 189.285] |                  0.7421 |
| Detailed UASTC           | RGBA8  | 200.777 [200.547, 202.445] |  301.426 [296.102, 301.906] |                  0.6661 |
| Detailed UASTC + Zstd    | BC7    | 155.230 [153.312, 159.965] |  203.023 [202.684, 207.820] |                  0.7646 |
| Detailed UASTC + Zstd    | RGBA8  | 224.844 [212.480, 224.984] |  315.480 [314.375, 319.496] |                  0.7127 |
| Alpha atlas ETC1S        | BC7    | 101.930 [101.672, 103.496] |  128.805 [128.055, 128.887] |                  0.7914 |
| Alpha atlas ETC1S        | RGBA8  | 158.805 [158.621, 159.402] |  237.027 [231.934, 238.000] |                  0.6700 |
| Alpha atlas UASTC        | BC7    | 136.562 [136.535, 137.152] |  187.277 [185.723, 189.688] |                  0.7292 |
| Alpha atlas UASTC        | RGBA8  | 201.254 [201.246, 201.297] |  301.848 [297.375, 302.156] |                  0.6667 |
| Alpha atlas UASTC + Zstd | BC7    | 120.793 [120.422, 122.309] |  146.844 [142.961, 146.863] |                  0.8226 |
| Alpha atlas UASTC + Zstd | RGBA8  | 185.215 [184.770, 185.656] |  254.348 [254.195, 260.148] |                  0.7282 |

Both implementations return all thirteen authored mip levels. Their total output storage is exactly 22,369,648 bytes for BC7 and 89,478,484 bytes for RGBA8. The detailed textures are opaque; the atlas contains alpha. All six authored containers use sRGB transfer metadata. This experiment does not cover every transfer/alpha contract or every GPU target in the larger conformance suite.

## Baseline, verification and termination

Initial parent RSS before reading the input ranged from 37.195 to 37.695 MiB for native samples and 37.094 to 37.695 MiB for reference samples. These baselines confirm the measured children began as separate small Node processes. They are not subtracted to infer temporary texture allocations.

The raw `peakThroughTerminationBytes` counter includes subsequent output/source hashing, verification, worker termination and the final observation. Forty-five of the 72 samples set a slightly higher high-water mark after the table's cleanup endpoint. The largest increase was 0.375 MiB for native and 0.250 MiB for reference. Across all native cases, this final high-water counter ranged from 101.922 to 225.109 MiB; across reference cases it ranged from 128.055 to 319.496 MiB. The endpoint remains the final recorded snapshot, not an assertion about later stdout serialization or process-exit memory.

Current RSS after worker termination, while the parent still retained source and outputs, ranged from 92.457 to 179.008 MiB for native and 81.871 to 176.020 MiB for reference. These are endpoint observations across different files and targets. Allocator retention, collection timing and the differing endpoint populations prevent interpreting their aggregate ranges as a live-storage efficiency ranking.

The raw `process.memoryUsage()` counters accompany every snapshot. As [Node documents](https://nodejs.org/docs/latest-v24.x/api/process.html#processmemoryusage), RSS describes the whole process while the other counters describe the calling thread. `arrayBuffers` is included in `external`; those fields must not be added together. The report neither sums parent/worker RSS nor treats `heapUsed` as all texture storage. Unreachable allocations and allocator-retained resident pages can remain visible after cleanup.

## Reproduction and evidence-integrity checks

Generate the original fixtures using the [pinned native encoder procedure](../../NATIVE_BASIS.md#reproduce-the-4096x4096-corpus). From the repository root, run:

```sh
node --import tsx scripts/qualification/native-basis-memory-smoke.ts

node --import tsx scripts/qualification/native-basis-memory.ts \
  --inputs .workspace/basis-performance-native-4096 \
  --targets 6,13 --repetitions 3 \
  --output .workspace/native-basis-memory-4096.json
```

The smoke test checks eight fresh small children, four independently prepared output oracles, all twelve snapshot phases, real transfer detachment and exact output/source hashes. It also checks five contradictory manifest fields and proves that a failed preparation replaces a previous successful report with explicit failure evidence. The controller writes a non-passing initial marker before reading the manifest or building bundles; all later failures are persisted. Partial arrays cannot be mistaken for a completed run. Nonempty inherited `NODE_OPTIONS` is rejected so unexpected loaders or memory/profiling flags cannot silently alter measured children.

Strict ESLint and scripts typechecking passed before the canonical run. Independent source review closed the preparation-status and metadata-validation findings before measurement. The archived canonical JSON is an exact byte-for-byte copy of the successful controller output, not a transformed summary.

Final independent review recomputed every table row and prose value, checked the complete phase/thread/unit/ownership/geometry populations, and verified all nine recorded source hashes, five bundle hashes, the reference WASM, fixture manifest, six KTX2 inputs and both original RGBA source hashes. No arithmetic, provenance or claim-scope blocker remained.

## Remaining memory qualification

This experiment establishes a lower absolute process peak RSS for the native implementation under the stated fresh-process Node conditions. It does not establish exact peak live temporary JavaScript allocations, a per-codec peak allocation budget, absence of intermediate allocation spikes, browser memory, GPU upload/storage memory, repeated-load memory stability or physical-device behavior. The runtime's 256 MiB output/intermediate-chain limit remains distinct from total process RSS.

Precise peak-live allocation profiling and browser/device memory evidence remain open. The measured native timing slowdown and pending rendering/device gates also remain unchanged; this memory result is not sufficient to enable the candidate as the production default.
