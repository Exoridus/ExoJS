# ExoPack pipeline qualification

This report covers project discovery, definitions, cooking, build caching, Vite/Rollup descriptor imports, CLI workflows and the actual optional KTX encoder. Runtime storage/security and installed browser qualification have separate harnesses; passing these pipeline tests alone does not qualify every runtime platform or the eventual v0.22 integration baseline.

## Reproducible checks

Run the named suites from the repository after installing its pinned dependencies:

```sh
pnpm --filter @codexo/exojs-build exec exo-tsc --noEmit
pnpm --filter @codexo/exojs-build exec exo-tsc --noEmit -p tsconfig.test.json
pnpm --filter @codexo/exojs-cli exec exo-tsc --noEmit -p tsconfig.test.json
pnpm exec vitest run --project=exojs-build packages/exojs-build/test/asset-pipeline.test.ts packages/exojs-build/test/asset-project-imports.test.ts packages/exojs-build/test/asset-imports.test.ts packages/exojs-build/test/asset-discovery.test.ts
pnpm exec vitest run --project=exojs-cli packages/exojs-cli/test/assets-project.test.ts packages/exojs-cli/test/cli.test.ts packages/exojs-cli/test/assets-types.test.ts packages/exojs-cli/test/assets-pack.test.ts
```

The tests exercise complete roots and prefixes, dynamic-content inclusion, exclusion/dependency diagnostics, group collisions, portable identity collisions, symlink rejection, settings/dependency invalidation, damaged cached blobs, bounded processing concurrency, actual pack writing/reading, cross-block reads, actual cooked extraction suffixes, patch reuse and immutable publication. They check that a failed build preserves the previous deployment manifest, generated files retain unchanged timestamps, check mode is read-only, watching follows additions/deletions and no type-generation command constructs a pack.

Real Vite HTTP requests cover multiple physical roots under logical prefixes, independent runtime URL bases, GET/HEAD, single-range audio reads and unsatisfiable ranges. Real Rollup builds verify relative imports emit passive descriptors and explicitly excluded static imports fail. Existing import tests preserve ordinary JSON, URL/raw, analyzer schemas and legacy asset-root behavior.

CLI tests invoke the existing command dispatcher, initialize/check/generate a project, build, inspect, verify, extract, compact, compare and reconstruct content. On Linux they generate a fresh key/ledger, sign and encrypt, reject wrong keys and missing trust, reuse unchanged encrypted blocks, and check that logs do not disclose secrets. Non-Linux tests assert the filesystem nonce allocator rejects before writing a key. The allocator's Linux durability boundary is explicit; it does not imply Windows encryption reads or ordinary unencrypted builds are unsupported. Windows execution is a CI qualification task, not a local Linux measurement.

The strict installed consumer fixture is `scripts/qualification/fixtures/exopack/strict-paths.ts.fixture`. It checks actual installed declaration exports, typed imports, Loader and LoaderScope return types, arrays/groups/unions, explicit dynamic descriptors and eight required negative cases. A broad string or completion overload must not silently bypass strict project paths. The installed-package harness copies this fixture outside the monorepo and tests both Bundler and NodeNext resolution against packed npm artifacts.

## Actual KTX Software qualification

The encoder used for the recorded run is Khronos [KTX Software 4.4.2](https://github.com/KhronosGroup/KTX-Software/releases/tag/v4.4.2), Linux x86_64. The downloaded release archive's SHA-256 is `a8781bad05f9624edbf910b7f258cd0a4ba7d3e63b49ecc0a0ab440bf6a0a245`; the invoked executable's SHA-256 is `2028e023a18e827e66362a9e184052f40192566b10f92655a337e2eb8ea0829b`. The actual CLI reports `ktx version: v4.4.2`. The tool is an external build dependency and is not committed or bundled into browser code. Its [official repository](https://github.com/KhronosGroup/KTX-Software) documents licensing and supported distributions; the [create reference](https://github.khronos.org/KTX-Software/ktxtools/ktx_create.html) defines encoding, transfer-function and mip options.

```sh
node --import tsx scripts/qualification/exopack-ktx.ts \
  --ktx /absolute/path/to/KTX-Software/bin/ktx \
  --out .workspace/exopack/ktx-qualification.json
```

The script uses the production `Ktx2AssetProcessor`, cooks each recipe twice, invokes the independent official `ktx validate` on every output, compares repeated output bytes and reads the KTX2 dimension/mip/transfer-function metadata. The committed machine-readable result is [`ktx-linux-x64.json`](../../scripts/qualification/results/exopack/ktx-linux-x64.json). Its timings include two short encoder process launches and validation; they are functional qualification timings, not representative throughput estimates.

| Recipe               | Source bytes | Cooked bytes | Dimensions | Mip levels | Result                                           |
| -------------------- | -----------: | -----------: | ---------- | ---------: | ------------------------------------------------ |
| UI color             |          106 |        1,304 | 16 x 16    |          1 | Uncompressed RGBA8 sRGB.                         |
| UI alpha             |           70 |          284 | 1 x 1      |          1 | Alpha retained; no implicit premultiplication.   |
| Pixel art            |          106 |        1,304 | 16 x 16    |          1 | No scaling, mips or lossy encoding.              |
| Linear normal layout |           70 |          272 | 1 x 1      |          1 | UASTC; linear transfer, original channel layout. |
| UASTC with mips      |          106 |          720 | 16 x 16    |          5 | sRGB; complete mip chain.                        |
| ETC1S with mips      |          106 |          716 | 16 x 16    |          5 | BasisLZ supercompression; sRGB.                  |
| UASTC plus Zstandard |          106 |          577 | 16 x 16    |          5 | KTX2 Zstandard supercompression.                 |
| Half-resolution UI   |          106 |          536 | 8 x 8      |          1 | Explicit scale applied, sRGB.                    |

All sixteen outputs passed validation. Every pair was byte-identical on this pinned executable and host. No fixture acquired a premultiplied-alpha flag. These small PNGs are already highly compressed; every tested KTX2 is larger than its source. That is expected for a tiny storage/metadata fixture and provides no evidence of smaller downloads. Choosing GPU-ready representation and compression settings needs representative project art and measured upload/runtime effects.

The 1 x 1 normal-layout fixture is a channel/metadata sentinel, not an authored normal-map visual-quality reference. The run does not quantify perceptual error, normal-map angular error, cross-platform encoder identity or physical-GPU upload performance. Khronos documents encoder differences across hosts; the cache identity includes platform, architecture, tool version and explicit executable bytes, and the adapter uses one encoder thread. The adapter does not invoke the KTX normal-mode channel swizzle because that would require corresponding shader reconstruction semantics.

During actual-tool qualification, the pre-existing `test/fixtures/assets/textures/1x1-white.png` was rejected for an invalid PNG chunk CRC. The valid transparent, color-external and font sentinel fixtures were used instead; the unrelated fixture was not silently repaired or treated as a successful encode. Actual-tool execution also qualified version parsing of the official `v4.4.2` string and transfer-function conversion for color inputs.

## Declaration scalability benchmark

`scripts/qualification/exopack-types.ts` measures 1,000, 10,000 and 100,000 logical texture paths with the actual installed build generator and strict installed engine declarations. It refuses workspace-symlink packages. The pinned repository TypeScript compiler API is only the compiler/tooling dependency; engine and build code come from the supplied consumer's npm installation.

```sh
node --expose-gc scripts/qualification/exopack-types.ts \
  --consumer /absolute/path/to/installed-consumer \
  --out .workspace/exopack/types-qualification.json
```

Each size runs in an isolated process, with three rotated repetitions by default. It records declaration size, generation, unchanged generation with preserved timestamp, a one-entry update, strict full declaration-check time, retained heap and peak RSS. TypeScript `getCompletionsAtPosition` is measured on the first and repeated query at the existing `Loader.load` string argument; the script asserts that all generated paths are returned, including 100,000 entries. The first query constructs a fresh language-service program after a separate compilation in that process; it is not an end-to-end cold editor launch. The consumer checks exact named-group/tuple inference, arrays, unions and eight required failures for missing literals, missing group/tuple entries, broad strings/arrays and unknown template paths.

The recorded run used Node 24.24.0, TypeScript 6.0.3 and an AMD EPYC 9V74 host exposing nine logical CPUs to the environment. The packages are unreleased feature-branch npm artifacts retaining the baseline engine/build version numbers, not a published ExoPack release. The installed generator and asset-load declaration hashes are recorded with the results, and match the actual newly built artifacts. All nine samples passed without excluding any sample. Values below are medians of three independent processes per size; every underlying sample is in [`types-linux-x64.json`](../../scripts/qualification/results/exopack/types-linux-x64.json), with the original checkpoints in [`types-linux-x64.samples.jsonl`](../../scripts/qualification/results/exopack/types-linux-x64.samples.jsonl).

|   Paths | Declaration bytes | Generate, ms | Unchanged generation, ms | Strict full check, s | First completion, s | Repeated completion, ms |
| ------: | ----------------: | -----------: | -----------------------: | -------------------: | ------------------: | ----------------------: |
|   1,000 |            60,311 |         8.87 |                     5.36 |                 3.20 |                1.02 |                    2.98 |
|  10,000 |           600,311 |        48.90 |                    33.18 |                 3.98 |                1.01 |                   12.66 |
| 100,000 |         6,000,311 |       571.20 |                   402.50 |                12.65 |                2.63 |                   91.78 |

|   Paths | Retained compilation heap delta, MiB | Retained language-service heap delta, MiB | Process peak RSS, MiB |
| ------: | -----------------------------------: | ----------------------------------------: | --------------------: |
|   1,000 |                               159.58 |                                     84.31 |                450.82 |
|  10,000 |                               175.76 |                                     97.38 |                488.70 |
| 100,000 |                               333.20 |                                    217.89 |                789.75 |

The one-entry update took median 3.88, 36.67 and 445.37 ms, respectively. At 100,000 entries, full checking ranged from 12.15 to 16.39 seconds, first completions from 2.09 to 3.06 seconds, and repeated completions from 80.92 to 108.89 ms. Every first and repeated query returned all 100,000 expected paths. The process RSS includes synthetic discovery, generation, compiler libraries, compilation and the language service; it is not the memory footprint of a browser application or a single declaration map.

The first qualification attempt exposed TS2590 at only 10,000 paths for an ordinary two-entry named group. A separate controlled run reproduced the failure. The path validator's conditional narrowing forced a generic group entry through the entire catalog union; at 100,000 entries the corresponding resource lookup also exceeded the compiler's representation limit. Separating boolean membership from narrowing and deferring resource lookup removed those expansions without changing strictness or inferred resource types. The final benchmark keeps the failing group case and adds further positive and negative checks. The controlled failure is preserved in [`types-pre-fix.samples.jsonl`](../../scripts/qualification/results/exopack/types-pre-fix.samples.jsonl). An earlier attempt overlapped an unrelated static gate and is explicitly ineligible for latency comparison; its incomplete recording is disclosed in [`types-initial-failure.json`](../../scripts/qualification/results/exopack/types-initial-failure.json).

These measurements justify keeping the flat map and optional catalog design, while documenting a real cost for very large projects. They do not justify truncating completion results, weakening strict paths, or selecting a universal automatic sharding threshold. A 100,000-path strict project is supported, but a first query taking seconds and a roughly 790 MiB process peak must be included in the editor/CI budget. Leave the optional runtime catalog unset unless the application needs it. `types.declarations: false` avoids per-import sidecar files when those imports are not used; it does not eliminate the flat map's compiler cost, and was already used in this measurement. `types: false` is an explicit opt-out for projects that prefer ordinary suffix typing and dynamic descriptors.

The workload deliberately isolates a flat map with a shared resource type. Filesystem discovery, content-specific schemas, cooked payloads, editor rendering of a huge completion list and human interaction latency are outside this microbenchmark. The generator currently renders its optional catalog in memory even when only definitions are emitted; these measurements include that work, and do not claim a cached zero-work regeneration path. Run benchmarks serially to avoid CPU/memory contention. Use a new `--out` path for each attempt: the harness preserves append-only sample checkpoints and refuses to replace an existing checkpoint file.

## Remaining qualification boundaries

Cooking support currently means byte-preserving generic assets, JSON compaction and explicit PNG-to-KTX2 recipes. No atlas generator, mesh optimizer, GLB converter, audio transcoder, encrypted index, license service or application updater is being claimed. The build pipeline reuses existing native asset formats and does not imply that every native decoder supports progressive resource upload merely because ExoPack can stream a byte range.

Installed browser, multi-pack ownership, protected-content runtime, poisoned-cache, malformed-container, sparse offsets above 4 GiB, update-amplification and frame-pacing evidence belong to the separate runtime/installed harnesses and overall qualification report. Final production qualification still requires reconciliation with the actual released v0.22 state and the agreed CI gates. ExoA retirement is explicitly described in the [migration guide](exopack-migration.md).
