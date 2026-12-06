# Native Basis optimization pass - 6 December 2026

This report qualifies the optimization branch stacked on the native candidate `ad77474dc70c7454750a0e0e4e112257ad828b10`. It compares three implementations over identical inputs, targets and complete authored mip chains: the previously qualified native TypeScript runtime ("original native"), the optimized native TypeScript runtime ("optimized native") and the checked-in official WASM reference. The production default remains the reference worker.

**All timing results in this report are exploratory.** The measuring host was not idle (interactive desktop applications ran throughout, about 60% reported CPU load before the runs), and it is a different machine and Node release from the original qualification. The ratios within one run are comparable; absolute times are not comparable to the [original CPU report](README.md). Controlled idle measurements and physical-GPU acceptance remain assigned to the independent hardware qualification.

## Identity and correctness

| Item                                       | Value                                                                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Measured source                            | `f5f60bcc4a9799f2f1a210c8113a7def509f6333` (clean tree)                                                                            |
| Original native bundle (`transcoder.mjs`)  | SHA-256 `2d8ca6a495c0f83e9819bfa56f545349e0f8713769430c63d2e56e544c4ccfa7`, identical to the original CPU report's measured bundle |
| Optimized native bundle (`transcoder.mjs`) | SHA-256 `66860cffbfd4264c59082d251435df24943557118af4a64a7c8a565590f813b1`                                                         |
| Reference WASM                             | SHA-256 `8ea3599c891965c651eae9495bf90a19be797db908ad739ea7db044f5ce8eb89`                                                         |
| Host                                       | AMD Ryzen 7 3700X 8-Core Processor, 16 logical CPUs, 64 GiB, Windows 10.0.26200, Node v24.14.1 (V8 13.6.233.17-node.44)            |

Every measured cell required byte-identical output from all three implementations over every authored mip before timing. Every optimization was additionally checked against the original native bundle's output hashes over the generated corpus at 256-2048 square, and the existing differential suites against the official reference pass. No target, format preference, input, validation rule or test expectation was relaxed. The ETC1S solution tables are now rebuilt from endpoint pairs; their packed entries reproduce the previously embedded upstream tables bit for bit (SHA-256 checked in `test/assets/ktx2-native-etc1s-tables.test.ts`, and the generator refuses to write unless all 61,440 rebuilt entries equal the pinned upstream tables).

Inputs: the deterministic corpus generator at the pinned encoder revision produced detail, atlas, gradient, pixel-art and normal-map textures at 256, 512 and 1024 square, plus detail and atlas at 2048 square, each as ETC1S, UASTC and UASTC with Zstandard (51 containers, 315 compatible source/target cells). The 4096-square corpus could not be regenerated on this host: the documented native encoder build requires a GNU-compatible C++ compiler, and only MSVC is installed. 4096-square results therefore remain the independent qualification's responsibility.

## Consolidated comparison

| Metric                                                                |             Original WASM | Original native TS | Optimized native TS |       Improvement | Qualification status |
| --------------------------------------------------------------------- | ------------------------: | -----------------: | ------------------: | ----------------: | -------------------- |
| ETC1S warm latency, median cell ratio to WASM (105 cells)             |                     1.00x |              3.36x |               2.52x | 0.82x of original | Exploratory          |
| UASTC warm latency, median cell ratio to WASM (105 cells)             |                     1.00x |              3.28x |               2.51x | 0.81x of original | Exploratory          |
| UASTC + Zstandard warm latency, median cell ratio to WASM (105 cells) |                     1.00x |              5.08x |               2.77x | 0.53x of original | Exploratory          |
| Zstandard decompression, detail 2048 square, all mips                 |              Not isolated |           391.9 ms |             29.5 ms |      13.3x faster | Exploratory          |
| Real Node worker queue, four 2048-square textures to RGBA8            |                259-275 ms |          1102.9 ms |            594.5 ms |      1.86x faster | Exploratory          |
| Real Node worker initialization to `ready`                            |                140-146 ms |            59.6 ms |             64.3 ms |         Unchanged | Exploratory          |
| Process peak RSS, median ratio over 12 pairs at 2048 square           |                     1.00x |                  - |               0.78x | 0.99x of original | Exploratory          |
| Minified worker, raw bytes                                            | 1,119,749 (binary + glue) |            628,444 |             474,766 |            -24.5% | Deterministic        |
| Minified worker, gzip (level 6)                                       |                   474,659 |            219,955 |             131,282 |            -40.3% | Deterministic        |
| Minified worker, Brotli (quality 11)                                  |                   376,111 |            182,823 |             105,122 |            -42.5% | Deterministic        |
| Vite-emitted worker in a real consumer build                          |              Not measured |            628,781 |             474,940 |            -24.5% | Deterministic        |
| Private npm package archive                                           |                10,496,997 |         10,032,317 |           9,866,005 |    -166,312 bytes | Deterministic        |
| Byte-identical outputs in measured cells                              |                 Reference |          315 / 315 |           315 / 315 |         Preserved | Verified             |

The reference worker's own small wrapper is excluded from its raw and compressed sizes; the reference package archive is the existing record for source `f1abc7e9b9d2549825b610cd1f6bcb15015f9c74` and is not a same-commit build. The local original-native ratios (3.36x, 3.28x, 5.08x) differ from the original report's 3.06x, 3.24x and 5.14x because host, Node release and corpus differ; they are reproduced here so that all three implementations share one population.

## CPU latency

[Raw samples](optimization-2026-12-06.raw.json) retain all five measured repetitions per implementation and cell, input and output hashes, bundle hashes and environment. Two warmups preceded each cell; the three implementations ran in one of six rotating orders per repetition inside one process.

| Source            | Cells | Optimized / original native | Original native / WASM | Optimized native / WASM | Optimized / WASM range |
| ----------------- | ----: | --------------------------: | ---------------------: | ----------------------: | ---------------------: |
| ETC1S / BasisLZ   |   105 |                       0.82x |                  3.36x |                   2.52x |             1.41-6.83x |
| UASTC             |   105 |                       0.81x |                  3.28x |                   2.51x |             1.86-6.07x |
| UASTC + Zstandard |   105 |                       0.53x |                  5.08x |                   2.77x |             2.07-8.88x |

Per target, each entry is `optimized / original native, optimized / WASM` as median cell ratios:

| Target    | ETC1S / BasisLZ |       UASTC | UASTC + Zstandard |
| --------- | --------------: | ----------: | ----------------: |
| ETC2 RGB  |     0.85 / 2.03 | 0.80 / 2.23 |       0.53 / 2.54 |
| ETC2 RGBA |     0.81 / 2.98 | 0.86 / 2.44 |       0.57 / 2.90 |
| BC1       |     1.01 / 3.10 | 0.80 / 2.52 |       0.49 / 2.67 |
| BC3       |     0.96 / 3.66 | 0.81 / 2.62 |       0.58 / 2.91 |
| BC7       |     0.57 / 2.01 | 0.86 / 2.35 |       0.60 / 2.71 |
| ASTC 4x4  |     0.72 / 3.14 | 0.82 / 3.08 |       0.53 / 3.41 |
| RGBA8     |     0.83 / 2.43 | 0.56 / 2.37 |       0.35 / 2.52 |

Representative cells, complete mip chains:

| Square extent | Content | Source            | BC7 original / optimized / WASM (ms) | RGBA8 original / optimized / WASM (ms) |
| ------------: | ------- | ----------------- | -----------------------------------: | -------------------------------------: |
|           256 | detail  | ETC1S / BasisLZ   |                     13.1 / 9.4 / 5.0 |                        2.3 / 1.8 / 1.2 |
|           256 | detail  | UASTC             |                      5.4 / 4.8 / 2.2 |                        6.8 / 4.7 / 1.8 |
|           256 | detail  | UASTC + Zstandard |                     13.0 / 6.3 / 2.5 |                       11.1 / 4.5 / 1.6 |
|           256 | atlas   | ETC1S / BasisLZ   |                      7.0 / 3.0 / 1.2 |                        2.4 / 2.0 / 0.9 |
|           256 | atlas   | UASTC             |                      4.0 / 3.3 / 1.4 |                        3.6 / 1.6 / 0.6 |
|           256 | atlas   | UASTC + Zstandard |                      6.6 / 4.3 / 1.4 |                        6.1 / 2.1 / 1.0 |
|           512 | detail  | ETC1S / BasisLZ   |                   56.2 / 36.1 / 22.9 |                      11.3 / 10.8 / 5.4 |
|           512 | detail  | UASTC             |                   27.6 / 22.7 / 10.2 |                      18.8 / 12.1 / 5.4 |
|           512 | detail  | UASTC + Zstandard |                   45.9 / 26.6 / 10.8 |                      40.7 / 13.7 / 6.0 |
|           512 | atlas   | ETC1S / BasisLZ   |                     16.8 / 9.6 / 3.0 |                        6.2 / 5.7 / 2.0 |
|           512 | atlas   | UASTC             |                    16.4 / 15.1 / 6.4 |                       17.3 / 6.0 / 2.4 |
|           512 | atlas   | UASTC + Zstandard |                    20.2 / 13.5 / 4.6 |                       23.2 / 9.2 / 2.3 |
|          1024 | detail  | ETC1S / BasisLZ   |                 250.5 / 166.7 / 83.5 |                     22.5 / 20.0 / 10.3 |
|          1024 | detail  | UASTC             |                 122.0 / 107.5 / 44.1 |                    109.2 / 58.2 / 30.6 |
|          1024 | detail  | UASTC + Zstandard |                 215.8 / 113.2 / 41.8 |                    217.4 / 63.7 / 30.6 |
|          1024 | atlas   | ETC1S / BasisLZ   |                   84.7 / 26.1 / 10.1 |                     33.6 / 24.5 / 10.5 |
|          1024 | atlas   | UASTC             |                   76.5 / 62.1 / 18.1 |                      78.7 / 24.6 / 9.5 |
|          1024 | atlas   | UASTC + Zstandard |                   81.1 / 68.5 / 20.8 |                      98.8 / 28.4 / 9.6 |
|          2048 | detail  | ETC1S / BasisLZ   |                808.4 / 485.3 / 247.7 |                    101.9 / 89.9 / 37.0 |
|          2048 | detail  | UASTC             |                378.0 / 335.4 / 138.4 |                  330.0 / 196.2 / 104.6 |
|          2048 | detail  | UASTC + Zstandard |                662.5 / 313.9 / 129.7 |                   652.6 / 206.2 / 95.3 |
|          2048 | atlas   | ETC1S / BasisLZ   |                  241.4 / 79.9 / 35.7 |                     98.6 / 74.3 / 26.5 |
|          2048 | atlas   | UASTC             |                 199.6 / 179.0 / 58.6 |                    243.2 / 81.6 / 26.0 |
|          2048 | atlas   | UASTC + Zstandard |                 271.2 / 195.9 / 59.4 |                   443.4 / 122.6 / 47.8 |

Isolated Zstandard decompression of all mips, excluding UASTC block conversion and worker scheduling (four alternating separate-process rounds, five repetitions after two warmups each):

| Input                          | Original native (ms) | Optimized native (ms) | Optimized / original |
| ------------------------------ | -------------------: | --------------------: | -------------------: |
| atlas-1024x1024-uastc-zstd     |                15.62 |                  4.42 |                0.283 |
| detail-1024x1024-uastc-zstd    |                83.59 |                  7.83 |                0.094 |
| gradient-1024x1024-uastc-zstd  |                69.00 |                 13.52 |                0.196 |
| normal-1024x1024-uastc-zstd    |                60.38 |                 12.37 |                0.205 |
| pixel-art-1024x1024-uastc-zstd |                 2.42 |                  1.27 |                0.524 |
| atlas-2048x2048-uastc-zstd     |                42.50 |                 11.38 |                0.268 |
| detail-2048x2048-uastc-zstd    |               391.86 |                 29.52 |                0.075 |

Running three implementations in one process inflates some small cells and occasionally inverts a ratio: a few cells (for example 1024-square pixel-art UASTC + Zstandard to BC3) appeared slower than the original in the combined run. Each such cell was re-measured in alternating separate processes with only one target per process, where none was slower than the original by more than measurement noise (0.75-1.02x). ETC1S to BC1 and BC3, whose code path is now the original one apart from lazily rebuilt solution tables and word-assembled BC3 alpha selectors, measured at parity with the original (0.97-1.06x) in eight alternating rounds.

## Real worker behavior

The unchanged worker harness exercised actual Node worker threads through `BasisKtx2Runtime`, with source copies, transfers and output verification: [original native](optimization-worker-baseline-2026-12-06.raw.json) and [optimized native](optimization-worker-candidate-2026-12-06.raw.json) runs, each with its own reference measurements. Warm end-to-end latency medians:

| Input (2048 square) | Target | Original native (ms) | Optimized native (ms) | Reference (ms) |
| ------------------- | -----: | -------------------: | --------------------: | -------------: |
| detail-etc1s        |      6 |               1047.7 |                 517.9 |          257.1 |
| detail-etc1s        |     13 |                144.0 |                  76.8 |           35.1 |
| detail-uastc        |      6 |                362.9 |                 307.1 |          131.8 |
| detail-uastc        |     13 |                360.1 |                 178.8 |           88.8 |
| detail-uastc-zstd   |      6 |                728.4 |                 306.9 |          126.2 |
| detail-uastc-zstd   |     13 |                722.0 |                 212.2 |           96.4 |
| atlas-etc1s         |      6 |                238.4 |                  90.4 |           36.3 |
| atlas-etc1s         |     13 |                106.3 |                  76.7 |           27.7 |
| atlas-uastc         |      6 |                262.4 |                 172.9 |           66.5 |
| atlas-uastc         |     13 |                250.2 |                  75.0 |           34.7 |
| atlas-uastc-zstd    |      6 |                302.5 |                 191.0 |           68.1 |
| atlas-uastc-zstd    |     13 |                294.2 |                  73.4 |           26.8 |

Synchronous submission stayed at about 0.6 ms for every implementation. The recorded maximum gap of a nominal 1 ms parent timer was about 16 ms for every implementation, which is the Windows timer granularity rather than an observed stall. In both native runs the Node cancellation sample completed the texture before the worker received the cancel message (receipt at the texture's completion time), as the original worker report already documents for Node's port draining; the optimized worker completes sooner and posts far fewer task turns, and it neither improves nor worsens that Node-specific behavior. The browser cancellation cases, which abort a partially processed 4096-square mip, pass on Chromium WebGL2 and WebGPU.

## Process memory

The unchanged isolated-process harness measured OS-reported peak RSS in 72 fresh children per run: [original native](optimization-memory-baseline-2026-12-06.raw.json) and [optimized native](optimization-memory-candidate-2026-12-06.raw.json). Medians of three repetitions:

| Input (2048 square) | Target | Original native (MiB) | Optimized native (MiB) | Reference (MiB) | Optimized / original | Optimized / reference |
| ------------------- | -----: | --------------------: | ---------------------: | --------------: | -------------------: | --------------------: |
| detail-etc1s        |      6 |                 103.9 |                  102.1 |           120.1 |                0.983 |                 0.850 |
| detail-etc1s        |     13 |                 112.4 |                  112.1 |           143.9 |                0.997 |                 0.779 |
| detail-uastc        |      6 |                 103.7 |                  103.2 |           131.6 |                0.995 |                 0.784 |
| detail-uastc        |     13 |                 123.5 |                  119.9 |           156.2 |                0.971 |                 0.768 |
| detail-uastc-zstd   |      6 |                 111.0 |                  111.6 |           140.4 |                1.005 |                 0.795 |
| detail-uastc-zstd   |     13 |                 129.4 |                  127.1 |           166.6 |                0.982 |                 0.763 |
| atlas-etc1s         |      6 |                 100.9 |                  101.6 |           117.0 |                1.007 |                 0.869 |
| atlas-etc1s         |     13 |                 109.8 |                  109.6 |           142.4 |                0.998 |                 0.770 |
| atlas-uastc         |      6 |                 104.2 |                  104.3 |           132.2 |                1.001 |                 0.789 |
| atlas-uastc         |     13 |                 129.7 |                  120.4 |           159.2 |                0.928 |                 0.756 |
| atlas-uastc-zstd    |      6 |                 103.0 |                  101.2 |           126.4 |                0.982 |                 0.801 |
| atlas-uastc-zstd    |     13 |                 119.9 |                  116.9 |           154.5 |                0.975 |                 0.757 |

Peak RSS is effectively unchanged against the original native runtime and remains 13-24% below the reference. The smaller worker source is offset by the lazily built 61,440-byte solution tables of the target in use; neither change is visible at process scale.

## Distribution

Both bundles were built by `scripts/build-native-basis-candidate.ts`, and both private packages by the existing package and consumer qualification scripts from fresh engine builds of their own commits. Both passed the WASM-free artifact audit for the standalone codec and the full engine scope. The consumer installs each tarball offline, checks public ESM imports and declarations under Bundler and NodeNext resolution, and performs a real Vite production build: [original](optimization-consumer-baseline-2026-12-06.raw.json) and [optimized](optimization-consumer-candidate-2026-12-06.raw.json) records. The original Vite worker reproduces the original qualification's hash `b9a08d79385092c2a4446662329f070a4925614a78ea589aed7fdef7ecf0d4fd`. The optimized Vite worker is 474,940 bytes (130,404 gzip, 104,485 Brotli), SHA-256 `c4e387e9cbabf6c42b3bc14cd87501f7d0c4523a2d22e7c1ca6c6c40af3e4233`. The package archive contains both worker copies (bundled and ESM), so its delta is roughly twice the worker delta; only one copy is ever downloaded at runtime.

Module-level contribution to the minified worker (esbuild `bytesInOutput`; each input is counted once):

| Component                                                            | Original native (bytes) | Optimized native (bytes) |
| -------------------------------------------------------------------- | ----------------------: | -----------------------: |
| Generated lookup tables (ETC1S solutions, BC, BC7, EAC, ASTC, UASTC) |                 544,319 |                  389,118 |
| ETC1S code                                                           |                  26,999 |                   26,958 |
| UASTC code                                                           |                  22,690 |                   23,527 |
| Zstandard code                                                       |                  15,080 |                   15,639 |
| Shared KTX2 container, descriptor and format infrastructure          |                  15,617 |                   15,617 |
| Worker and transcoder entry                                          |                   3,738 |                    3,906 |

The four ETC1S color solution tables now ship only their endpoint pairs (two `Uint8Array` literals each, about 80-95 KB raw per table) instead of packed 32-bit entries; that removes most of the tables' entropy because the 16-bit error column dominated it. Production engine size budgets are unaffected (`pnpm size` passes): the native worker is not part of the ordinary production bundles.

## Optimizations retained

| Area                                   | Change                                                                                                                                                                | Measured effect (exploratory)                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Zstandard                              | Two Huffman symbols per 32-bit load from a packed symbol/length table; single-load sequence bit reads; local sequence state; byte-loop short literal and match copies | Decompression 1.9-13x faster; UASTC + Zstandard cells 0.53x of original         |
| ETC1S BC7                              | Word-assembled mode 5 blocks; exact integer neighbor chroma per codebook endpoint; postfilter fit, weights and refinement in locals; branch-free weight mapping       | ETC1S BC7 cells 0.57x of original                                               |
| UASTC RGBA8                            | Interior blocks decoded straight into the level image through an optional row stride; unrolled channel interpolation                                                  | UASTC RGBA8 cells 0.56x, UASTC + Zstandard RGBA8 0.35x of original              |
| UASTC BC7 and ASTC                     | Sequential block bit writer; ASTC weights packed from the top of the block through a byte-reversal table                                                              | 10-25% in isolated A/B                                                          |
| UASTC ETC and BC1/BC3                  | Single-pass subblock statistics and selector choice; fitting statistics in locals; word-assembled ETC2/BC4 alpha selectors                                            | 10-22% in isolated A/B                                                          |
| ETC1S ETC, EAC, BC3 alpha, RGBA8, ASTC | ETC1 selector words precomputed per codebook entry; EAC/BC3 selectors in two 24-bit words; per-block RGBA8 palettes; four-word ASTC blocks                            | ETC2 0.81-0.85x, ASTC 0.72x, RGBA8 0.83x of original                            |
| Lookup tables                          | Endpoint pairs only; errors rebuilt lazily per used table with the reference generator's metric; 320 ASTC errors that predate that metric stay stored                 | Worker -40% gzip, -42% Brotli; table rebuild 1.5-5 ms once per worker and table |
| Worker scheduling                      | Task turn after at least 2 ms of work instead of every 256-block checkpoint                                                                                           | Removes 5-17% scheduling overhead on 1024/2048-square textures                  |

## Rejected and reverted attempts

- **Per-block if-chain selector maps for ETC1S BC1.** Data-dependent branches mispredicted on detailed content and made BC1/BC3 up to 1.5x slower; the regression was masked in a multi-target measurement process and found by the three-way run. A packed-shift map was still up to 8% slower than the original two-lookup loop in isolated rounds, so the original translation was restored. The branch-free packed map was kept for ETC1S BC7, where it measured about 9% faster.
- **Bulk UASTC field reader.** Reading consecutive endpoint and weight fields through a local bit cursor showed no measurable change and was not committed.
- **Repeat offsets in a typed array** inside Zstandard sequence execution measured 7-13% slower than locals; locals were kept.
- **Base64-encoded table data.** Against the numeric endpoint arrays it saved 174 KB raw and about 7 ms of module parsing, but gzip was equal and Brotli only 2 KB smaller. Rejected to keep the generated tables auditable plain numeric source.
- **XXH64 checksum optimization.** The pinned encoder writes KTX2 Zstandard frames without content checksums, so the checksum never ran in the measured workloads; not pursued.

## Assessed but not changed

- **Bounded parallel transcoding.** Independent textures are CPU-bound and would parallelize across workers, but `BasisKtx2Runtime` is shared with the production reference worker, its serial ordering is a tested contract, and each extra worker duplicates initialization and table memory. Changing it would alter production loading behavior and is outside this candidate's scope; it is a measured-opportunity follow-up for the asset pipeline, not part of this branch.
- **Main-thread source copy.** The runtime copies one source per dispatch because the source cache must keep its buffer undetached. Removing the copy would change the cache ownership contract; the copy measured about 0.6 ms synchronous submission for 1-5.6 MB sources on this host.

## Remaining bottlenecks

- **Demonstrated opportunities:** UASTC block unpacking (endpoint/weight field extraction and unquantization) is about a quarter of every UASTC target's time; the ETC1S BC7 postfilter's per-block float fit remains about half of ETC1S BC7 time; ETC1S BC1/BC3 stay at about 3-3.7x WASM because their remaining cost is entropy decoding and per-block mapping search.
- **Theoretical possibilities:** caching the best selector mapping per (endpoint, selector range) pair in ETC1S codebooks; bounded multi-worker queues; Node-specific cancellation receipt.
- **Unresolved issues:** none known in correctness. The local libzstd in Node 24.14.1 accepts one malformed concatenated-frame vector that the Zstandard review test expects libzstd to reject (`cannot read an earlier concatenated frame as match history`); the native decoder's own assertion is unaffected, and CI's Node release passes it.
- **Diminishing returns:** further Zstandard work (now a small share of UASTC + Zstandard time) and further table compression (gzip/Brotli already near the binary entropy of the endpoint data).

## Browser and rendering verification

On this host, `test/rendering/browser/webgl2-ktx2-native.test.ts` passed 89 of 89 cases on Chromium WebGL2 and `test/rendering/browser/webgpu-ktx2-native.test.ts` passed 77 cases with 12 explicit format-support skips on Chromium WebGPU; the original native commit shows the identical 77/12 split on this host, so the skips are adapter capabilities rather than a change. Exact-head CI runs the full browser matrix. No physical RTX 5070 Ti or lower-end-device qualification, sustained frame pacing measurement or human visual acceptance is claimed here.

## Reproduction

Generate the corpus, build the original native bundle at `ad77474dc70c7454750a0e0e4e112257ad828b10` and the optimized bundle at this branch's head with `scripts/build-native-basis-candidate.ts --output <directory>`, then run on an idle host:

```sh
node --import tsx scripts/generate-native-basis-corpus.ts --output .workspace/bench/corpus-small --sizes 256,512,1024 --patterns detail,atlas,gradient,pixel-art,normal
node --import tsx scripts/generate-native-basis-corpus.ts --output .workspace/bench/corpus-2048 --sizes 2048 --patterns detail,atlas
node --import tsx scripts/qualification/native-basis-optimization.ts --baseline <original>/transcoder.mjs --candidate <optimized>/transcoder.mjs --inputs .workspace/bench/corpus-small,.workspace/bench/corpus-2048 --repetitions 5 --warmups 2 --output .workspace/native-basis-optimization.json
node --import tsx scripts/qualification/native-basis-worker-performance.ts --inputs .workspace/bench/corpus-2048 --targets 6,13 --repetitions 5 --warmups 2 --queue 4 --output .workspace/native-basis-worker.json
node --import tsx scripts/qualification/native-basis-memory.ts --inputs .workspace/bench/corpus-2048 --targets 6,13 --repetitions 3 --output .workspace/native-basis-memory.json
```

Run the worker and memory harnesses once in a checkout of each commit. [Optimization evidence checksums](OPTIMIZATION_SHA256SUMS) cover the seven raw files.

## Handoff to independent hardware qualification

- Re-run the three-way CPU harness, worker and memory harnesses on the idle qualification host, including the 4096-square corpus, and treat this report's timings as exploratory.
- Run the native lab captures on physical WebGL2 and WebGPU (`native-basis-browser.ts --hardware --headed`) and the coordinated distribution and Playground delivery runners against this branch's head.
- Pay particular attention to ETC1S BC1/BC3 (parity with the original native runtime, not faster), the time-sliced worker yield (cancellation latency now up to about 2 ms plus one 256-block batch in browsers, and at most 64 checkpoints when a coarsened clock does not advance) and the lazily rebuilt solution tables (first use of a target rebuilds its table once per worker).

An automated cross-model source review of the complete optimization diff traced the Zstandard bounds and FSE-state invariants, repeat-offset handling, BC7/ASTC/BC4/EAC bit layouts, floating-point equivalence of the ETC1S postfilter, the strided RGBA8 bounds and the table rebuild, and reported no correctness defects. Its one low-severity note, that a coarsened `performance.now()` could stretch the yield interval, is addressed by the checkpoint-count bound. This is engineering review, not maintainer acceptance.
