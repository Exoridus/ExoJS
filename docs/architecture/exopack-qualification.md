# Native ExoPack qualification

This report covers the native content implementation on 2026-12-15. It distinguishes tested production paths, measured costs, environment limitations and integration gates. The normative bytes are specified in [the format specification](exopack-format.md); the [architecture decisions](exopack-architecture.md), [pipeline guide](exopack-pipeline.md), [security evidence](exopack-security.md) and [bundle comparison](exopack-bundles.md) provide the associated contracts.

## Baseline and integration status

Development uses an isolated feature branch based on `next` commit `647838f4ade3628ca14c1d5e41c55bd73b2aed2b`. Remote `next` was rechecked during qualification and had not advanced. The latest published release was still v0.21.0; the actual released-v0.22 reconciliation is a remaining integration gate. No package publication, release or merge is part of this result. ExoA remains available for the pending release and migration; its retirement is explicitly gated in the [migration guide](exopack-migration.md).

The Draft is [PR #1313](https://github.com/Exoridus/ExoJS/pull/1313). The implementation, formal format, tests, consumer harnesses and research are reviewable together. Human visual acceptance, the required CI verdict for the final head and released-baseline reconciliation remain distinct from local test success.

## Implemented vertical workflows

| Area                   | Implemented behavior and evidence                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary consumers     | Existing loose-file Loader/base-path behavior remains available without ExoPack, build tooling, a key provider or new npm runtime dependencies.                                                                                 |
| Logical content        | Typed imports remain passive descriptors. Handwritten paths, generated descriptors and mounted entries converge on the existing source/resource identities; actual stored format selects decoding after cooking.                |
| Mount and acquisition  | Metadata-only mount, explicit collision policy, multiple packs, captured in-flight providers, bounded priority scheduling, cancellation, verified persistent cache, whole assets and independently acquired partial spans.      |
| Ownership              | Existing LoaderScope/resource claims remain authoritative. Unmount does not destroy legitimately owned resources; explicit pack close cancels its I/O.                                                                          |
| Build tooling          | Conservative multi-root discovery, globs/rules/groups/targets, source-preserving generic processing, JSON compaction, optional official KTX cooking, content-addressed cache, deterministic definitions and incremental builds. |
| Security               | SHA-256 verification, externally trusted Ed25519 signatures and independent AES-256-GCM blocks. Durable supplied nonce allocation is Linux-qualified; readers use standard WebCrypto.                                           |
| Updates and inspection | Compact/patch layouts, verified unchanged-block reuse, missing-block reconstruction, extraction of actual cooked bytes, safe staging, inspect/list/verify/diff/compact commands.                                                |
| Future integrations    | Existing source/key/config/deployment contracts and explicit missing transaction/host layers are described in [integration contracts](exopack-integration-contracts.md).                                                        |

This does not advertise universal progressive texture/audio/geometry decoding. The generic pack reader can acquire partial bytes; each resource format still needs an appropriate incremental decoder/upload contract. Likewise, generic storage of JavaScript or Wasm never executes that content.

## 100,000-entry production storage experiment

The [storage harness](../../scripts/qualification/exopack-performance.ts) uses the actual built runtime and writer, not the smaller index prototype. Its workload contains 100,000 approximately 100-byte structured assets, an 8 MiB Float32 geometry array, a real PNG and a real OGG: 100,003 logical entries and 19,625,539 source bytes. This intentionally stresses per-entry metadata; it is not representative of a catalog dominated by large textures.

The [final raw storage results](../../scripts/qualification/results/exopack/storage-linux-x64.json) bind the runtime and build artifact hashes. Five fresh-process samples of each reader are rotated in order, with no outlier removal. The file-backed transport implements exact Fetch range responses without simulating network latency. Filesystem pages can already be warm after fixture creation. Loose files provide a local I/O lower bound without container verification or HTTP overhead, not an equivalent authenticated browser workload.

| Operation                                |            ExoPack median |                     Existing ExoA median | Loose-file lower bound |
| ---------------------------------------- | ------------------------: | ---------------------------------------: | ---------------------: |
| Open and validate container metadata     |                 395.06 ms |                                348.05 ms |             No catalog |
| Register the open pack with Loader       |                 188.02 ms |       Not an equivalent legacy operation |         Not applicable |
| 10,000 random entry lookups              |                  41.08 ms |                              5,965.34 ms |         Not applicable |
| Read 100 sparse small assets             |                 127.17 ms |                                228.92 ms |               16.09 ms |
| Acquire a 4 KiB slice of the 8 MiB asset |                   8.05 ms |                                131.62 ms |                0.40 ms |
| Source bytes for that slice              |                 239,652 B |                              7,663,783 B |                4,096 B |
| Repeat the same cached slice             | 0.087 ms; no source bytes | Not measured as an equivalent cache path |           Not measured |

ExoA's public reader materializes the complete asset before a caller can select a slice. ExoPack verifies and decodes only covering blocks. Its lookup advantage primarily comes from a retained key map replacing the legacy linear entry search; it does not show that binary encoding intrinsically makes lookup faster than JSON. Conversely, its full metadata validation and integrity work increase startup cost. ExoPack open samples ranged from 325.37 to 509.00 ms; Loader registration ranged from 145.47 to 272.34 ms. Applications should mount large catalogs at controlled loading boundaries. These observations do not establish stall-free mid-frame mounting.

Retained memory must include binary buffers. After explicit GC, the open ExoPack reader has a median checkpoint delta of 8,818,968 heap bytes plus 14,710,226 ArrayBuffer bytes. One buffer checkpoint reaches 29,420,588 bytes; these observations include transport and native API state and are not exact steady-state ownership measurements. Registering the reader with Loader adds a median 16,569,000 heap bytes. ExoA retains 20,790,608 heap bytes; its buffer delta is within measurement noise after parsed input is collected. The lower ExoPack JavaScript heap figure therefore is **not** a claim of lower total memory. Peak process RSS also includes Node/module startup. Recorded GC events include the harness's explicit collections and must not be interpreted as application-only pauses.

Sequential acquisition of the 8 MiB geometry asset takes a median 190.69 ms through verified, independently compressed ExoPack blocks, versus 6.20 ms for a direct loose-file read without verification/decompression. The [initial observations](../../scripts/qualification/results/exopack/storage-initial-linux-x64.json) and [pre-review rerun](../../scripts/qualification/results/exopack/storage-before-review.json.gz) are also retained. Mounting and codec timings vary substantially between runs, including the unchanged ExoA comparator; this host does not establish a causal performance difference from the small cancellation/cooking corrections. These costs motivate format-appropriate block sizes and explicit prefetching. The current implementation does not claim a custom worker pipeline or automatic read coalescing.

### Incremental physical behavior

The initial ExoPack is 24,066,602 bytes; ExoA is 24,517,375 bytes. Both exceed the summed raw input here because 100,000 tiny entries dominate their catalogs. Container-level compression is not a guarantee that every workload becomes smaller than its loose payload total.

One structured asset is replaced. Both update policies reuse 77 blocks and write one 28-byte stored block; 100,002 logical assets remain unchanged. Initial ExoPack writing takes 2.05 seconds; compact and patch updates take 1.99 and 1.88 seconds respectively in these single build observations. They are not repeated build-time medians.

| Physical policy               | Reused blocks moved | Changed physical bytes | Result file | Fixed-1-MiB simulated new chunk bytes |
| ----------------------------- | ------------------: | ---------------------: | ----------: | ------------------------------------: |
| Compact, eight-byte alignment |                  53 |             18,297,275 |  24,066,746 |                            24,066,746 |
| Patch, eight-byte alignment   |                   0 |             14,710,394 |  38,776,954 |                            16,756,858 |

Patch preserves existing payload offsets and changes only five contiguous physical regions in this experiment. It still appends a complete new approximately 14.7 MB index. That metadata growth is a material limit for a huge, frequently updated catalog and is not hidden behind the 28-byte missing-payload result. Smaller independently deployed groups reduce the catalog affected by an update. Periodic compaction recovers obsolete extents but moves live content and changes distribution chunks. Compaction is not secure erasure of historical bytes inside still-live shared blocks.

The simulator hashes fixed 1 MiB physical chunks and compares their identities; it is **not measured SteamPipe behavior**. SteamPipe matching, staging, decompression, filesystem reconstruction and network service costs are outside this local result. The installed update consumer separately demonstrates 1 MiB-aligned patch output and its substantial padding cost for 64 KiB blocks.

### Block size and layout measurements

The [block harness](../../scripts/qualification/exopack-blocks.ts) records [24 fresh-process cells](../../scripts/qualification/results/exopack/blocks.json): eight configurations, each repeated three times. It combines 1,000 structured assets, the same 8 MiB geometry array, PNG and OGG. All 1,152 sparse probes and complete sequential reads verify their payloads. Each configuration produces identical pack bytes across repetitions. The uncompressed, auto-compressed, compact and aligned patch cases use the same logical workload.

| Compact layout with auto compression | Median 4 KiB geometry probe | Stored read amplification | Sequential geometry throughput | Index bytes |
| ------------------------------------ | --------------------------: | ------------------------: | -----------------------------: | ----------: |
| 64 KiB blocks                        |                    1.285 ms |                    15.99× |                   51.676 MiB/s |     167,682 |
| 256 KiB blocks                       |                    3.214 ms |                    59.66× |                   77.147 MiB/s |     152,722 |
| 1 MiB blocks                         |                   10.212 ms |                   231.34× |                   91.135 MiB/s |     149,010 |

Larger blocks reduce requests and improve sequential throughput here while increasing sparse read cost. They bring little compression improvement to this workload: all three store approximately 8.386 MB of payload. This supports an explicit workload choice, not a universal optimum or a change of defaults. The final run retains its 89.13 ms individual tail. The [complete earlier run](../../scripts/qualification/results/exopack/blocks-before-review.json.gz) retains a 240.78 ms probe that also fetched only one block. The harness cannot attribute these delays to scheduling, GC or another cause; neither run removes outliers or treats timing variation as an effect of the unrelated review corrections.

With 256 KiB blocks and auto compression, compact output is 8,539,058 bytes, including 148 bytes of padding. The initial patch layout with 1 MiB alignment is 38,955,330 bytes, including 30,416,420 bytes of padding. Linux allocates 8,540,160 and 8,626,176 disk bytes respectively because the padding is sparse. HTTP range payloads do not acquire those holes. Logical file length, allocated disk bytes and network transfer are therefore separate quantities; another filesystem or distributor can have different reconstruction costs.

### Allocation and GC observations

The [allocation harness](../../scripts/qualification/exopack-allocations.ts) measures four isolated phases three times each. A separate collected-object probe confirms that V8 sampling retains records for allocations collected during the workload. The [readable results](../../scripts/qualification/results/exopack/allocations.json) retain every cell's measurements and GC events; the hash-identified gzip sidecar retains complete call trees and sample records. Values below are medians in decimal MB.

| Profiled phase                           | Estimated cumulative V8 heap allocation | Retained heap delta | Retained ArrayBuffer delta | Workload GC events |
| ---------------------------------------- | --------------------------------------: | ------------------: | -------------------------: | -----------------: |
| Open the 100,003-entry pack              |                               130.45 MB |             8.31 MB |                   14.71 MB |                  5 |
| Construct and attach Loader              |                               103.60 MB |            16.58 MB |                       0 MB |                  2 |
| 1,000 warm reads over 100 prewarmed keys |                                13.79 MB |             0.13 MB |                       0 MB |                  0 |
| Stream the 8 MiB asset                   |                                 4.57 MB |             0.98 MB |                    8.43 MB |                  0 |

Warm reads acquire no source bytes. Sampled sites include validation views/sets and canonical-key registration; mounting a large catalog has real allocation cost. Cumulative sampled heap allocation is not an exact object count or an exact temporary-byte measure. ArrayBuffer backing storage is observed separately, and `arrayBuffers` is already included in `external`. These checkpoints cannot be added into a synthetic peak. The reported workload GC durations have medians of 10.59 ms for opening and 11.75 ms for Loader attachment; explicit retention collections are reported separately. Neither these GC events nor profiled durations are claims of exact browser frame pauses. Use the separate unprofiled measurements for timing.

### Compression and cryptography

The implemented lossless container codecs remain `none` and `deflate-raw`. Representative observations explain the auto policy: deflate reduces 104,225 bytes of structured JSON to 9,213 bytes, while the 5,294-byte PNG saves only 21 bytes and the 706,029-byte OGG saves 8,979 bytes. Already compressed image/audio formats therefore bypass container compression in auto mode.

For the generated 8 MiB Float32 workload, deflate stores 7,663,783 bytes, takes 211.89 ms to encode and averages 93.80 ms to decode over five repetitions. Node's built-in Zstandard prototype stores 7,650,644 bytes, encodes in 21.01 ms and decodes in 33.74 ms. This is useful evidence for future codec evaluation; it is not a shipped browser Zstandard or LZ4 decoder and does not justify importing a mandatory Wasm codec.

The same Node WebCrypto observation records 12.92 ms AES-GCM encryption, 8.73 ms average decryption and 8.43 ms average SHA-256 for 8 MiB. The harness includes its explicit input snapshots and API overhead. These are host-specific observations, not cryptographic hardware throughput guarantees. Security correctness is established separately by independent known-answer and adversarial tests.

## Definitions, cooking and package boundaries

The [pipeline qualification report](exopack-pipeline-qualification.md) records the actual installed TypeScript tests and official KTX tool results. A 100,000-path declaration is 6,000,311 bytes. Median generation is 571 ms, unchanged regeneration 402 ms, full strict compilation 12.65 seconds, cold language-service completion 2.63 seconds and warm completion 91.78 ms. Compiler heap delta is approximately 333 MiB and peak RSS approximately 790 MiB. All paths are included; no narrowing case was removed to obtain a pass. This scale is supported with visible IDE costs, not advertised as free.

The original large-union failure is preserved alongside the corrected result. The flat mapping and deferred membership checks avoid the TS2590 combinatorial expansion exposed by the benchmark. Intentional dynamic/external strings use explicit descriptors in strict projects; permissive projects retain ordinary dynamic string loading.

Official KTX Software 4.4.2 produced and validated eight recipes twice, with byte-identical repeats on the pinned host/tool combination. These include ETC1S/UASTC, mipmaps and usage-specific settings. The tiny 16x16 PNG fixture grows when converted to KTX2; this establishes tooling and metadata interoperability, not a download-size benefit or perceptual-quality qualification for a real art corpus. The installed browser consumer requests the original logical PNG key and exercises the existing native KTX2 decoder on the stored representation.

The same-build [bundle comparison](exopack-bundles.md) measures 1,614 gzip bytes of mandatory Loader integration and 8,896 additional gzip bytes when a consumer opts into AssetPack. The normal Loader/core bundles contain no emitted pack parser, source or crypto implementation modules. All existing runtime size limits pass unchanged; no new npm runtime dependencies were introduced.

The expanded build-tool archive exceeds its old 100 KiB ceiling. The [packaging experiments](../../scripts/qualification/results/exopack/build-footprint.json) preserve declarations, embedded sources and public entries; even their smallest unqualified alternative is 188,142 bytes. An [independent comparison](../../scripts/qualification/results/exopack/build-budget-review.json) measures the actual old package at 82,482 bytes and the canonical new candidate at 211,136 bytes. The maintainer explicitly approved a narrowly scoped 220 KiB build-tool ceiling on 2026-12-15. The final installed archive is 213,569 bytes (208.56 KiB), below the approved 225,280-byte ceiling. The existing package-consumer assertion enforces that ceiling; declarations, original source maps, dependency declarations and runtime budgets remain unchanged.

## Installed consumer and native example evidence

`exopack-installed.ts` packs and installs the actual core, build, CLI and create-exo-app npm archives in a separate consumer directory outside the monorepo. The consumer asserts that the installed runtime has no workspace source directory, compiles both Bundler and NodeNext declarations, invokes the installed CLI, builds with the installed Vite plugin and runs real browser requests.

The Node workflows cover cold/warm cooking (13 misses, then 13 hits), a one-source change (one miss), three content groups, signed/encrypted content with invalid-key rejection, three unchanged reused encrypted blocks, block reconstruction, compaction and cooked extraction. The update fixture changes one of 24 64-KiB blocks: 23 are reused and reconstruction acquires exactly 65,536 bytes. With deliberate 1 MiB alignment, its 25,237,560-byte initial file becomes 26,286,136 bytes; compact output is 1,579,224 bytes. That difference records padding and update-stability costs instead of concealing them.

The installed `exo serve` test uses the default strong-version pack source. The server streams bounded response buffers, provides content-digest ETags and rejects stale `If-Match` requests. Its first request for a previously unseen file version performs a complete streaming server-side hash; it avoids whole-file memory buffering but is not a constant-time metadata-only disk operation. Immutable production hosting can supply an existing strong validator.

The native Playground harness uses the unchanged preview document and real native controls. Seven checks establish metadata-only mounting, two scope owners sharing one resource, residency after unmount, a 1 KiB read through one covering 4 KiB block, continued visible relay motion and final claim release. Its six pack HTTP requests are all 206 responses. Stills and one WebM record observed states and motion, without deterministic frame-count or physical-GPU assertions.

The [final local installed report](../../scripts/qualification/results/exopack/installed-linux-x64.json) passes Node workflows, both TypeScript resolution modes, the installed CLI/plugin and software WebGL2, including actual screenshot pixels. The last capture contains 104,250 colored production pixels and 16,114 cooked-texture pixels. The native example has its own [seven-check summary](../../scripts/qualification/results/exopack/playground-linux-x64.json).

The local Chromium 158 WebGPU workflow remains **failed**. Its final run cannot acquire an adapter. Earlier attempts lost the external GPU instance or returned successful content checks while every rendered canvas remained blank. An engine-independent four-device/canvas probe also failed. The [host diagnosis](../../scripts/qualification/results/exopack/browser-host.json) preserves these outcomes. A new pixel assertion rejects the misleading API-only result, and no local WebGPU interval is presented as valid rendering performance.

The [feature-specific CI workflow](../../.github/workflows/native-exopack.yml) independently rebuilds the exact PR head and installs all four archives using official Playwright Chromium under Xvfb. It runs both existing renderer profiles with the same pixel requirements and preserves failed reports. Its actual result is recorded on the PR; preparing the workflow does not itself establish a pass. This provides a supported environment for the remaining browser qualification without changing existing gates or substituting the local fallback browser.

That workflow subsequently [passed on candidate `9aa9f48fc75e89533bbff2ffc6839b2930532cd9`](https://github.com/Exoridus/ExoJS/actions/runs/49468038100), with the same final production source stamp and reviewed harness hash. The [normalized CI report](../../scripts/qualification/results/exopack/installed-ci-linux-x64.json) preserves both complete browser results, archive identities, raw-report hashes and the original frame observations. Official Chromium 153 under Xvfb uses SwiftShader: WebGL2 and WebGPU each pass all 15 content checks and both required pixel checks. WebGL2 records 97,405 production and 16,117 cooked colored pixels; WebGPU records 86,452 and 16,124. Both browser error lists are empty. This establishes real software rendering on that supported CI environment, without changing the failed local Chromium 158 record or making a physical GPU claim. The successful feature workflow is separate from the required main CI verdict; the latter exposed a test-only CLI source-path mapping, corrected without changing production output.

### Software WebGL2 streaming observations

The final consumer animates 1,000 sprites. After 90 baseline frames it performs four rounds of 64 concurrent 64 KiB logical reads through a separate pack with four acquisition slots and no decoded cache. The bounded local server streams response ranges and hashes each file version once in chunks. This is a short local-software observation, not a physical-GPU frame-pacing claim.

| Wall-clock frame interval | Baseline, 90 frames | Streaming, 36 frames |
| ------------------------- | ------------------: | -------------------: |
| Median                    |            16.80 ms |             27.61 ms |
| p95, nearest rank         |            33.65 ms |             40.00 ms |
| Maximum                   |            38.10 ms |             66.55 ms |

The complete acquisition phase takes 785.96 ms. Streaming therefore has visible CPU/software-renderer frame costs on this host; the result does not establish a 60-fps streaming guarantee. The source data retains every measured interval, separate from the engine's clamped delta. Loose, packed-PNG and cooked-KTX2 acquisition/decoding observations are 18.21, 5.45 and 96.70 ms respectively. These are single requests at different lifecycle points, including first decoder setup, not a controlled format-performance ranking or isolated GPU-upload timing.

## Review and verification

The [independent production review](exopack-independent-review.md) traces 24 critical source files and records their exact digests. It reproduced and then verified fixes for key-provider cancellation, pending mount cancellation and numeric changes in JSON compaction. The three original probes pass against freshly built ESM artifacts. The final selected security/lifecycle/cooking rerun passes 290 tests across 12 files, with no skips or failures; all 53 input digests match before and after that run. The prior 289-pass/one-skip report is preserved. Complete CI exposed two conditional guard skips without a recorded budget. Both negative checks now invoke the real synchronous guard under a temporary unsupported platform identity, restore it before awaiting, and verify that no key or ledger was created. The named nonce/CLI selection passes 27 tests with no skips, and the unchanged skip checker accepts its actual JUnit report. The security report records the selected-suite rerun and preserves its prior result. Simulating the rejection branch does not qualify Windows filesystem durability. Production source and installed-harness hashes remain unchanged. These overlapping suites are not added into a synthetic aggregate test count.

All ordinary runtime size gates pass on the final production build. The only changed ceiling is the explicitly approved build-tool tarball budget. Full CI, including its required verdict, must be checked on the final published head. The report binds production source stamp `844e2ca900e67784a3f52a6fcf6c72f85f9e6694`, runtime JavaScript digest `c43db8c5100cf8fa3a9dea5f1fcea7829a71d5474e63b0dbbe8baf24f95373dd` and build-tool JavaScript digest `2f1d2e854997a09b70306de20a44652f038d2a1db305886c47d606d618c9f672`. Artifact digest conventions are specified in their respective reports.

Production was committed locally as `e2e5772788b1fbed6a534b582ec148edd9c84620`. Git-data publication creates equivalent commits with different author/timestamp metadata; its corresponding published commit is `4cb26eef86bb033d5f687eae5629de56ea78fa9b`, with the exact same tree `24a6deed213992dd6284b6b22087bbc9ce4fd3e9`. Later harness/documentation commits do not replace these source-content checks. Historical results retain their original measured identities and are not relabelled as final measurements.

## Reproduction and remaining platform gates

Core commands, after the normal dependency installation:

```sh
pnpm build:all
pnpm size
node --expose-gc --import tsx scripts/qualification/exopack-performance.ts --count 100000 --repeats 5
node scripts/qualification/exopack-blocks.ts --repeats 3 --out blocks.json
node --expose-gc scripts/qualification/exopack-allocations.ts --file path/to/initial.exopack
xvfb-run -a node --import tsx scripts/qualification/exopack-installed.ts --headed --cooked scripts/qualification/fixtures/exopack/player-uastc.ktx2
node --import tsx scripts/qualification/exopack-playground.ts --browser-executable path/to/chromium
```

The security, type-scale, index-prototype, KTX and bundle documents give their own exact commands, prerequisites, source identities and machine-readable results. Native rendering evidence uses Chromium 158 and software adapters on this host; there is no RTX 5070 Ti measurement. Real hardware streaming/frame-pacing qualification, actual SteamPipe depot upload/download measurement and Windows durable nonce allocation remain explicitly unclaimed.

Linux nonce tests verify persisted reservations and process coordination, not physical power-loss or hostile storage rollback. The implementation has no commercial license service, entitlement backend, desktop host, application bootstrapper or complete transactional updater. Those boundaries are intentionally delegated through the documented existing contracts.
