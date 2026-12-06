# Native ETC1S / BasisLZ transcoding

This internal implementation reads ExoJS's supported ETC1S KTX2 profile and produces ETC2 RGB, ETC2 RGBA, BC1, BC3, BC7, ASTC 4x4, or RGBA8 bytes. `Etc1sTranscoder` accepts the existing validated KTX2 descriptor. Ordinary asset loading, target selection, transfer functions, alpha metadata, worker ownership, and GPU upload remain the responsibility of the existing texture pipeline.

## Source identity and licensing

The entropy algorithms, block conversions, BC7 compatibility postfilter, and lookup data are adapted from [Binomial LLC's Basis Universal reference](https://github.com/BinomialLLC/basis_universal/tree/99f52d63aa6799cbdaecfe977111dc5ec3b31d47/transcoder), revision `99f52d63aa6799cbdaecfe977111dc5ec3b31d47`. The adapted code and data retain the upstream Apache License 2.0, Copyright (C) 2019-2026 Binomial LLC; the complete upstream license is included in `LICENSE`. ExoJS's independently authored container integration, resource checks, and qualification tests remain under the repository license. Retain the upstream license and attribution when distributing the adapted modules or bundled output.

Changes from the reference include TypeScript typed arrays, explicit byte order and integer packing, bounded entropy consumption and allocation, validation before processing, per-texture palette ownership, resumable codebook and image processing, caller-owned block scratch, and implementation only of ExoJS's two-dimensional LDR texture profile. No generated C++ compiler output, asm.js, WebAssembly, dynamic code evaluation, global decoder state, or remotely loaded code is used.

The authoritative format references are the [Khronos KTX 2.0 specification](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html), the [Basis ETC1S format description](https://github.com/BinomialLLC/basis_universal/wiki/.basis-File-Format-and-ETC1S-Texture-Video-Specification), and the pinned implementation above. The shipped `basis_transcoder.mjs` and `basis_transcoder.wasm` remain the independent differential oracle during qualification; production removal is a separate integration decision.

## Supported profile

| Source property                                                              | Behavior                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| ETC1S in KTX2 with BasisLZ supercompression                                  | Supported                                                                                         |
| Local raw selector palettes                                                  | Supported                                                                                         |
| Local XOR/Huffman selector palettes                                          | Supported                                                                                         |
| Grayscale and RGB endpoint palettes                                          | Supported                                                                                         |
| Opaque RGB and a separate alpha slice                                        | Supported                                                                                         |
| Left, upper, upper-left, and delta endpoint prediction                       | Supported                                                                                         |
| Endpoint predictor runs, selector history, short and escaped selector runs   | Supported                                                                                         |
| All authored mip levels and non-block-aligned dimensions                     | Supported; RGBA output crops edge blocks                                                          |
| Linear, sRGB, straight alpha, premultiplied alpha                            | Encoded samples are preserved; the existing descriptor and target selection carry these contracts |
| Video, external global/hybrid selector palettes, arrays, cubemaps, 3D images | Outside the existing ExoJS profile; rejected                                                      |

| Target ID | Target bytes                                    | Opaque source                       | Alpha source                   |
| --------- | ----------------------------------------------- | ----------------------------------- | ------------------------------ |
| 0         | ETC1-compatible ETC2 RGB, 8 bytes per 4x4 block | Supported                           | Rejected by the alpha contract |
| 1         | ETC2 RGBA, 16 bytes per block                   | Supported, opaque alpha synthesized | Supported                      |
| 2         | BC1, 8 bytes per block                          | Supported                           | Rejected by the alpha contract |
| 3         | BC3, 16 bytes per block                         | Supported, opaque alpha synthesized | Supported                      |
| 6         | BC7 mode 5, 16 bytes per block                  | Supported                           | Supported                      |
| 10        | ASTC 4x4 LDR, 16 bytes per block                | Supported                           | Supported                      |
| 13        | RGBA8, 4 bytes per authored pixel               | Supported                           | Supported                      |

Compressed output is derived from endpoint and selector indices. BC1, BC3, ETC2, and ASTC do not materialize an intermediate image. BC7 follows the shipped reference's chroma postfilter: qualifying blocks reconstruct sixteen RGB pixels, adjust chroma using neighboring ETC1S endpoints, and refit the BC7 mode 5 color endpoints and selectors. This compatibility step uses one reusable 48-byte pixel scratch buffer and preserves the alpha plane; it does not allocate or recompress a full RGBA image. BC7 blocks are assembled as four little-endian 32-bit words and stored once. ETC1 selector bits are likewise precomputed once per selector codebook entry, EAC, BC3 and BC1 selectors are assembled in words, and ASTC blocks reuse the UASTC sequential block writer. The postfilter's neighbor chroma is precomputed once per texture as exact integers (`r - b` and `2g - r - b` per codebook endpoint); because the reference values are exact quarter units, the integer threshold tests and the unchanged floating-point interpolation select the same blocks and produce the same bytes. `Math.fround` preserves the reference's float32 rounding at the arithmetic boundaries that affect block bytes.

ASTC intentionally matches the shipped Emscripten profile, where `BASISD_SUPPORT_ASTC_HIGHER_OPAQUE_QUALITY` defaults to zero. Solid blocks use a void extent; blocks with at most two colors per plane use lossless endpoints and one-bit weights; other blocks use the reference's 48-level endpoint mapping and dual-plane two-bit weights. The optional larger opaque-quality tables are not shipped.

## Processing and memory ownership

`initializeBatch(maxEntries)` advances palette reconstruction, and `startLevel(level, target)` creates a separate mip job with `nextBatch(maxBlocks)`. The internal worker wrapper is responsible for yielding between batches and checking cancellation. A batch size must be an integer from 1 to 65536. The default internal batch size is 1024; the worker may choose a smaller one. BC7 filtering is also incremental. A transition from the final block batch to filtering performs at most one batch of each operation.

Each texture owns its codebooks and entropy readers. Each mip job owns endpoint prediction rows, selector history, output, and target scratch. Independent requests and simultaneous mip jobs share only immutable lookup data. No input view is detached or modified here. These classes do not create workers or queues, and no new public runtime configuration is introduced.

The format bounds each endpoint and selector count to 65535. Endpoint storage is four bytes per entry, selector storage is seven bytes per entry, and selector history is at most 8191 two-byte entries per slice. Image prediction state uses two endpoint rows plus one predictor byte per block column. BC7 additionally stores one two-byte endpoint index per block. Compressed output uses its target block size; RGBA8 output uses exactly `width * height * 4` bytes. Each output allocation is checked against the existing 256 MiB native decoding budget; the surrounding worker also checks the aggregate request budget.

Huffman lookup allocation is bounded by the sixteen-bit maximum code length, with at most 65536 four-byte entries per table. Codec-specific alphabet limits are checked before code lengths are allocated. Undefined codes, oversubscribed or incomplete trees, invalid length repeats, truncated consumed bits, overflowing variable-length values, image-edge prediction, invalid selector history, and runs past the image are rejected. Zero lookahead at the end of a Huffman stream does not permit reading absent consumed bits.

## Generated lookup data

Regenerate from a local checkout of the exact upstream revision:

```sh
node --import tsx scripts/generate-native-etc1s-tables.ts /path/to/basis_universal
```

The generator is offline and verifies SHA-256 for every consumed upstream file. Its allowlist includes the main transcoder source and only the BC1, BC7, and ASTC lookup inputs actually used by this profile. `basisu_transcoder.cpp` must have SHA-256 `244cf0da60941c0311feed5e9c01b9225d6ca796292391d808a4fa3cf9e406f2`; the remaining digests are recorded in the generator. Tables are plain numerical TypeScript source rather than binary assets or encoded executable content.

Color solution entries pack the low endpoint in bits 0-7, the high endpoint in bits 8-15, and squared error in bits 16-31. The index is `(intensity * 32 + color5) * 60 + selectorRange * 10 + selectorMapping`. Only the endpoint pairs are generated source, as two `Uint8Array` literals per table. `buildSolutionTable` rebuilds each entry's error from its pair with the reference generator's metric when the table is first used, so a texture builds only the tables of its target, once per worker. The generator rebuilds every entry and refuses to write unless all 15360 entries of each table equal the upstream table. The one exception is the ASTC group with intensity 7 and the full selector range: the upstream ASTC table predates the published generator's weighting there, so its 320 stored errors are kept verbatim. Dropping the stored errors removes about 40% of the gzip-compressed worker; rebuilding a table takes a few milliseconds of worker time. Smaller alpha and solid-color tables retain their separately documented packing at their call sites. BC1 single-color matching and ASTC 48-level unquantization/nearest/single-color tables are reproduced by readable generator algorithms.

## Qualification

Run the focused checks from the repository root:

```sh
pnpm exec vitest run --project=exojs test/assets/ktx2-native-etc1s.test.ts test/assets/ktx2-native-etc1s-entropy.test.ts test/assets/ktx2-native.test.ts
pnpm typecheck
pnpm typecheck:test
pnpm exec eslint src/assets/factories/basis/native/etc1s scripts/generate-native-etc1s-tables.ts test/assets/ktx2-native-etc1s.test.ts test/assets/ktx2-native-etc1s-entropy.test.ts
```

Differential tests require byte-for-byte equality with the shipped official transcoder for every compatible target and authored mip in the opaque, alpha, linear, sRGB, odd-dimension, gradient, detailed, pixel-art, atlas, normal, and transparent-edge fixtures. An independent ETC1 block decoder checks resulting RGB pixels without importing native conversion helpers or native lookup data. Interleaved initialization and simultaneous mip jobs check state ownership.

The entropy suite independently writes valid format streams covering raw and XOR-Huffman selector palettes, all four endpoint predictors, predictor repetition, selector history, short and escaped selector runs, and all four Huffman length-repeat opcodes. These streams also pass through the official transcoder for every supported target. Malformed-input regressions include code lengths, alphabet bounds, truncated streams, invalid predictors, and oversized runs. Deterministic entropy mutations either fail with bounded work or produce pixels identical to the official reference.

These codec tests establish the tested byte-level compatibility and validation behavior. Device performance, native WebGL2/WebGPU rendering, worker cancellation/recovery, distribution contents, and final production acceptance are qualified by the surrounding integration suites and reports; the codec tests do not claim those results by themselves.
