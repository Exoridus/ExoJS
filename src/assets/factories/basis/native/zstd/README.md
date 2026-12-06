# Native Zstandard decoder

`NativeZstdDecoder` is an internal, pure TypeScript decoder for the dictionary-free Zstandard frames in supported KTX2 level payloads. It implements raw, RLE and compressed blocks; predefined, RLE, compressed and repeated FSE tables; raw, RLE, Huffman and repeated Huffman literals; concatenated standard frames; skippable frames; and optional XXH64 content checksum verification. It requires no WASM, native module, dynamic code evaluation or network resource.

The caller supplies the exact validated level byte length and the remaining decoded-byte budget. The maximum accepted budget is 256 MiB, consistent with the KTX2 pipeline. Frame content sizes and windows are checked before frame processing; every sequence is checked before copying literals or match bytes. No match can reach outside its current frame or window. External dictionary IDs are rejected explicitly. Dictionary-free streams that attempt to rely on undeclared dictionary history or tables fail the same bounds checks.

Each `decodeNextBlock()` call processes at most one standard block, whose regenerated size cannot exceed 128 KiB, or skips one metadata frame. A return value of `true` means more input remains. A return value of `false` means all input, checksums and the exact output length have been verified. Worker callers can yield and observe cancellation between calls. `finish()` returns the decoder-owned output without performing more decoding. It rejects premature or failed use. Decoder instances do not share mutable history, entropy tables or checksum state.

Besides the exact output allocation, each instance owns a 128 KiB literal scratch buffer, small bounded entropy tables and optional checksum state. It uses the output as frame history instead of allocating a second window. Huffman weight decoding is capped at 255 explicit weights, FSE alphabets at their format limits, and sequence execution at the minimum match length implied by the block output bound. Truncated or contradictory input raises the existing `AssetDecodeError` with `assetType: 'ktx2'`.

## Hot paths

Huffman literals decode two symbols per 32-bit load from a packed symbol/length table while at least 32 unconsumed bits remain; the low end of each stream uses the checked, zero-padded reader. Sequence execution keeps FSE states, repeat offsets and the output cursor in locals and checks one combined output bound per sequence. Literal runs of at most 16 bytes and matches of at most 32 bytes use byte loops, which reproduce overlapping forward copies exactly; longer runs use `set` and doubling `copyWithin`. Every consumed bit, literal count, output bound and match distance is still validated before use; only entropy-table indices that table construction keeps in range are read without an undefined check.

## Source and licenses

The FSE, Huffman and sequence algorithms were adapted from [fzstd](https://github.com/101arrowz/fzstd/blob/4527daeb1fd8e5c3cff89262fc0d779593e5f2fd/src/index.ts), Copyright (c) 2020 Arjun Barrett, MIT. The complete permission notice is in `LICENSE-fzstd.txt`. The adaptation uses readable names, checked reads and writes, full-width offset arithmetic, explicit frame ownership, format-specific alphabets, exact output sizes, block scheduling and checksum verification. The upstream streaming API, browser compatibility shims and unbounded output assembly are not included.

Incremental XXH64 follows the checksum algorithm in [zstdify](https://github.com/bhouston/zstdify/blob/05b6263222174f20939f0b91a8b28aa9c2b69899/packages/zstdify/src/frame/checksum.ts), Copyright (c) 2025 Ben Houston, MIT. The complete permission notice is in `LICENSE-zstdify.txt`. The adaptation retains at most one partial stripe and processes checksum work alongside each decoded block. The encoder, dictionary functionality and other zstdify code are not included.

Both notices must accompany distributions containing these modules. The decoder contract follows [RFC 8878](https://www.rfc-editor.org/rfc/rfc8878.html) and the [KTX2 Zstandard scheme requirements](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html#_zstandard).

## Qualification

Run `pnpm exec vitest run test/assets/ktx2-native-zstd.test.ts --project exojs`. The suite uses Node's independently compiled libzstd encoder and decoder, exercises authored UASTC-Zstandard mip payloads, different compression levels and entropy distributions, concatenated frames, checksums, interleaved instances, exact output budgets, truncation and deterministic malformed-input differential mutations. The Node APIs are test-only and are never imported by the runtime.
