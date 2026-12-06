# Native Basis Universal transcoding

This internal implementation is qualified against the established Basis runtime before admission to ordinary asset loading. The existing texture factory, KTX2 parser, backend format ranking and upload representations remain the integration boundary. No new application-facing texture option or transcoder API is required. The reference runtime remains the production default until codec, worker, rendering, performance and distribution qualification are complete.

## Source profile and target contract

The supported source scope is non-array, single-face 2D ETC1S/BasisLZ RGB or RGBA and UASTC LDR 4x4 RGB or RGBA, with authored mip levels. UASTC accepts uncompressed and dictionary-free Zstandard-supercompressed levels. Linear/sRGB transfer and straight/premultiplied association remain KTX2 metadata; the codec does not silently convert either. Standalone `.basis`, HDR, XUASTC, texture video, other channel models, arrays, cubemaps and volumes are outside this profile.

| Target ID | Storage                  | Authored alpha |
| --------- | ------------------------ | -------------- |
| 0         | ETC1-compatible ETC2 RGB | Opaque only    |
| 1         | ETC2 RGBA                | Preserved      |
| 2         | BC1                      | Opaque only    |
| 3         | BC3                      | Preserved      |
| 6         | BC7                      | Preserved      |
| 10        | ASTC 4x4                 | Preserved      |
| 13        | RGBA8                    | Preserved      |

The numeric IDs intentionally match the independent reference. The existing `basisTargets.ts` maps these bytes to the backend's linear or sRGB format identity. Base dimensions not divisible by four retain the existing RGBA8 fallback; odd lower mip dimensions retain their padded compressed blocks. Native KTX2 `vkFormat` payloads continue to bypass Basis entirely.

The complete engine-format mapping is below. Every row is implemented for ETC1S/BasisLZ, uncompressed UASTC and UASTC with Zstandard. The backend still determines which rows are available and their preference order.

| Linear engine format   | sRGB engine format    | Target ID | Alpha contract                                              |
| ---------------------- | --------------------- | --------- | ----------------------------------------------------------- |
| `bc1-rgb-unorm`        | `bc1-rgb-unorm-srgb`  | 2         | Opaque source only                                          |
| `bc1-rgba-unorm`       | `bc1-rgba-unorm-srgb` | 2         | Opaque source only; authored alpha is not reduced to cutout |
| `bc3-rgba-unorm`       | `bc3-rgba-unorm-srgb` | 3         | RGB or full RGBA                                            |
| `bc7-rgba-unorm`       | `bc7-rgba-unorm-srgb` | 6         | RGB or full RGBA                                            |
| `etc2-rgb8unorm`       | `etc2-rgb8srgb`       | 0         | Opaque source only                                          |
| `etc2-rgba8unorm`      | `etc2-rgba8srgb`      | 1         | RGB or full RGBA                                            |
| `astc-4x4-unorm`       | `astc-4x4-srgb`       | 10        | RGB or full RGBA                                            |
| RGBA8, linear metadata | RGBA8, sRGB metadata  | 13        | RGB or full RGBA fallback                                   |

BC2, BC4/5/6H, EAC, ETC2 cutout and other ASTC footprints are not Basis targets in the current engine. Existing native KTX2 payloads for supported formats keep their existing direct upload path. The normal-map qualification image uses three linear numeric channels; it does not introduce a new Basis-to-BC5 path.

## Ownership and bounded work

`NativeBasisTranscoder` owns one texture's decoding operation. ETC1S codebooks and prediction state are private to that texture. UASTC uses reusable block scratch; it does not allocate a full-image RGBA intermediate for compressed output. Direct mapping, authored hint paths and the reference's bounded per-block fallback are kept together so that target-specific rounding and selection rules remain auditable.

The worker repeats structural validation and checks the result against the descriptor supplied by the asset pipeline. The input limit is 256 MiB. The sum, over all mips, of the greater of output bytes and UASTC intermediate bytes is also limited to 256 MiB. This is a per-resource chain budget, not a 256 MiB peak-resident-memory promise: output and one decompressed mip can coexist, with additional bounded codebooks, row predictors and source-cache storage. The BC7 ETC1S filter retains two auxiliary bytes per block. Qualification reports exact output sizes and separately labels sampled allocation deltas. The codec reaches a checkpoint after at most 256 source blocks or codebook entries, after each Zstandard block of at most 128 KiB and between mips. The worker yields a task turn at a checkpoint once at least 2 ms of uninterrupted work have passed since its previous turn, or after 64 checkpoints when a coarsened clock has not advanced, and checks for cancellation after each turn; yielding at every checkpoint cost 5-17% of transcoding time in measured 1024- and 2048-square textures. The loader transport retains at most 32 pending requests and 256 MiB of active plus queued input, transfers one copied source at a time and waits for cancellation cleanup before admitting the next texture. The cache's original buffer is never detached. A worker crash rejects current requests and permits a fresh worker on the next request; loader destruction is terminal.

## References and attribution

- [Khronos KTX 2.0.4 specification](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html), including BasisLZ global data, ETC1S bitstreams, DFD contracts and per-level supercompression.
- [Official Basis Universal source used by the shipped reference](https://github.com/BinomialLLC/basis_universal/tree/99f52d63aa6799cbdaecfe977111dc5ec3b31d47/transcoder). Codec modules and generated tables identify their adaptations and retain Apache-2.0 notices.
- [Khronos Data Format specification](https://registry.khronos.org/DataFormat/specs/1.4/dataformat.1.4.html), for GPU block layout, channels and interpolation.
- [Zstandard compression format](https://github.com/facebook/zstd/blob/dev/doc/zstd_compression_format.md). The Zstandard directory documents the permissively licensed TypeScript foundations, validation changes and notices.

The development oracle uses the checked-in reference binary. The corpus generator uses the pinned official encoder only as development tooling. Neither is imported by the native worker. See the codec-specific READMEs for bit-level qualification and the procedural fixture README for provenance and reproduction commands.

## Admission criteria

Every compatible source/target pair must pass differential checks, including all UASTC modes, ETC1S coding paths and authored mips. Byte identity is required where the reference path is reproduced; a different valid block needs independent pixel decoding and an explicit, justified comparison before acceptance. Malformed input, concurrent ownership, cancellation and repeated recovery must be exercised independently of successful decoding. Actual WebGL2 and WebGPU upload/readback, native visual comparisons, controlled performance repetitions and production artifact scans are separate requirements. Passing byte-array tests alone does not establish integration readiness.

## Review package and qualification commands

The [qualification tools](../../../../../scripts/qualification/NATIVE_BASIS.md) document reproducible fixture generation, CPU measurements, real worker tests, package checks and the native rendering lab. The [recorded CPU results](../../../../../scripts/qualification/results/native-basis/README.md) retain independent repetitions and describe the measured host and remaining hardware evidence.

`scripts/build-native-basis-package.ts` creates an isolated, private review package from a fresh ordinary engine build. It substitutes the native worker at the same bundled and ESM worker URLs, preserving automatic texture loading. It does not publish the package or change the production default. Both worker copies retain their source licenses and notices. `scripts/verify-native-basis-artifacts.ts` audits the standalone codec, or a full extracted engine tree with `--scope engine`, for Basis binaries, generated reference glue, unaudited archives and forbidden worker dependencies or evaluation. The engine's optional general-purpose WASM asset API is outside this texture-runtime audit.

The existing release machinery copies these worker locations into npm, bundled ESM, the Playground's ESM vendor tree and the full ZIP vendor tree. Those paths must all use the qualified native build before production cleanup. The review package's native workers are independent of the compiled reference; the lab intentionally serves a separate development-only reference worker for matched comparisons. Final admission still requires passing exact-head CI, review of measured performance and memory, representative browser/device measurements, visual acceptance and maintainer approval. Until then, the reference binary and glue remain available to ordinary production loading.
