# Native UASTC LDR 4x4

This internal implementation covers all 19 UASTC LDR 4x4 modes. It unpacks endpoint bit/trit/quint sequences, all three partition families, anchor weights, luminance-alpha modes and dual-plane component selection. It supports the existing Basis target IDs 0 (ETC2 RGB through ETC1-compatible blocks), 1 (ETC2 RGBA), 2 (BC1), 3 (BC3), 6 (BC7), 10 (ASTC 4x4) and 13 (RGBA8). The KTX2 parser and worker own transfer metadata, alpha contracts, level validation, Zstandard decompression, output allocation, odd-dimension cropping and cancellation.

`UastcTranscoder` owns fixed-size typed-array scratch. `transcodeBlock` reads one 16-byte source block and writes exactly 8, 16 or 64 bytes into caller-owned storage. For RGBA8, an optional row stride writes the four pixel rows straight into a row-major image, so interior blocks of a level need no block scratch or row copies; only edge blocks of non-block-aligned levels are cropped from scratch. BC7 and ASTC blocks are emitted by a sequential bit writer, and ASTC weights are packed from the top of the block a byte at a time through a bit-reversal table. It does not allocate per block, retain the input buffer after unpacking, fetch resources or evaluate generated code. Read-only format and quantization tables are shared; mutable decoding state belongs to each transcoder instance.

## Conversion contracts

ASTC conversion directly repacks endpoint and weight encodings, including inverse weight order and blue-contraction prevention. BC7 conversion maps partitions, endpoints, p-bits, component rotations and selectors directly to the corresponding BC7 modes. Neither path reconstructs a full RGBA image.

BC1 follows the official transcoder's authored hints: hint 0 directly maps first-subset endpoints and first-plane weights; hint 1 retains the encoded selector proposal and solves only the block's endpoints. Blocks without a usable direct hint use the official bounded principal-axis and least-squares fallback on one 4x4 scratch block. BC3 adds the official BC4 alpha conversion. This preserves the reference algorithm and its image quality; it is not a general image decode followed by an independently chosen texture encoder. ETC conversion retains the authored flip, differential, intensity, bias and alpha hints and uses one scratch block to reconstruct the corresponding selectors.

The RGBA32 target uses the same integer interpolation as the shipped Basis reference, which passes `srgb = false` to its low-level unpacker even for sRGB KTX2 content. The container's sRGB designation remains attached to the resulting texture and backend sampling performs transfer conversion. `decodeBlock` additionally exposes the raw ASTC sRGB interpolation rule for conformance tools. No path premultiplies, unpremultiplies or discards authored alpha; opaque-only targets are rejected by the owning texture pipeline when alpha is present.

## Provenance and license

The algorithms and format tables are adapted from [Basis Universal](https://github.com/BinomialLLC/basis_universal/tree/99f52d63aa6799cbdaecfe977111dc5ec3b31d47), Copyright (C) 2019-2026 Binomial LLC, under Apache-2.0. The source reference is `transcoder/basisu_transcoder.cpp` and `transcoder/basisu_transcoder_uastc.h`. The unchanged Apache-2.0 license is retained with the Basis distribution. TypeScript adaptation changes storage, bounds handling, bit access, packing and initialization; it does not mechanically translate the full upstream transcoder.

The [official UASTC specification](https://github.com/BinomialLLC/basis_universal/wiki/UASTC-LDR-4x4-Texture-Specification) and [Khronos Data Format specification](https://registry.khronos.org/DataFormat/specs/1.3/dataformat.1.3.html) describe the block layout, integer sequence encoding and target format rules. No Khronos AssemblyScript/WASM module is used at runtime.

Reproduce the static format tables from an upstream checkout with `pnpm exec tsx scripts/generate-native-uastc-tables.ts /path/to/basis_universal`. Add `--check` to verify without writing. The generator verifies the pinned source SHA-256 `244cf0da60941c0311feed5e9c01b9225d6ca796292391d808a4fa3cf9e406f2` before extracting named tables and checking their exact dimensions.

## Conformance

`pnpm exec vitest run test/assets/ktx2-native-uastc.test.ts` checks byte-for-byte output against the existing official WASM reference. The deterministic block corpus covers all 19 modes and all legal partition indices with independently declared mode codes. The authored corpus adds gradients, detailed content, pixel art, atlases, normal maps and transparent edges, including every authored mip. Small/odd dimensions and deterministic malformed-input fuzzing verify bounded writes and decoder recovery. Random block hints are syntactically valid but need not be optimal for their random pixels; the authored image corpus separately exercises encoder-selected hints.

This module intentionally excludes encoding, HDR, video, arrays, cubemaps and 3D images. Production acceptance also requires the enclosing worker, GPU rendering, performance and distribution qualification; isolated codec tests alone do not authorize replacing the existing production path.
