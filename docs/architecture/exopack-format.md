# ExoPack version 1

This is the binary contract. Use the [production pipeline](exopack-pipeline.md) to create a pack and the [qualification record](exopack-qualification.md) to identify tested cases. Integers are unsigned little-endian. All byte ranges are half-open. The extension is `.exopack`; no payload is executed by opening a pack.

## Fixed header

The header occupies exactly 160 bytes. Reserved bytes must be zero. Readers reject unsupported major/minor versions and unknown required flags. Unknown optional flags may be ignored only when they do not reinterpret existing fields.

| Offset | Size | Meaning                                                    |
| ------ | ---- | ---------------------------------------------------------- |
| 0      | 8    | ASCII `EXOPACK` followed by NUL                            |
| 8      | 2    | Major version, 1                                           |
| 10     | 2    | Minor version, 0                                           |
| 12     | 4    | Header size, 160                                           |
| 16     | 4    | Required flags: bit 0 signed index, bit 1 encrypted blocks |
| 20     | 4    | Optional flags, initially zero                             |
| 24     | 8    | Complete file length                                       |
| 32     | 8    | Index absolute offset                                      |
| 40     | 8    | Index byte length                                          |
| 48     | 8    | Signature envelope absolute offset, or zero                |
| 56     | 4    | Signature envelope byte length, or zero                    |
| 60     | 4    | Payload alignment, positive power of two, at least 8       |
| 64     | 32   | SHA-256 of exact index bytes                               |
| 96     | 64   | Reserved                                                   |

Physical offsets use u64. JavaScript implementations must read them as BigInt, reject values above `Number.MAX_SAFE_INTEGER` before conversion, and validate every sum without integer wrap. Version 1 limits accessible file length to 9,007,199,254,740,991 bytes. Large file support does not imply a correspondingly large allocation.

## Binary index

The index is one integrity-checked byte sequence, optionally authenticated by a trusted signature. Its 64-byte header starts with ASCII `XIDX`, u16 version 1, u16 flags 0, then six u32 counts at offsets 8 through 28: assets, blocks, spans, dependency references, UTF-8 string bytes, and JSON metadata bytes. Offsets 32/36 hold the security-domain string's offset/length. Bytes 40 through 63 are zero.

Immediately following are asset rows (112 bytes each), block rows (112), spans (16), dependency references (8), the string table and the metadata table. Their extents are derived from checked counts; no padding appears between these sections. The exact calculated extent must equal the index length. String offsets are relative to the string table; metadata offsets are relative to the metadata table. UTF-8 decoding is fatal on invalid input. Strings are interned by the writer; no terminators are stored.

String lengths stored in offset/length pairs count UTF-8 bytes. Semantic string limits instead count UTF-16 code units, matching ECMAScript `String.length`: a supplementary Unicode scalar counts as two units. The security domain is 1-1,024 units; resource type, actual format and nonempty key identifiers are 1-128 units; logical keys, dependency keys and variants are at most 4,096 units. Logical and dependency keys must be nonempty; an absent variant and an unencrypted block's key identifier use zero length. Strings contain no U+0000-U+001F or U+007F controls. Writers reject unmatched UTF-16 surrogates instead of allowing UTF-8 encoding to replace them. Signing key identifiers follow the same 1-128-unit and character restrictions even though their envelope stores JSON strings. The UTF-8 reference budget below is distinct from these UTF-16 semantic limits.

The sum of referenced UTF-8 byte lengths must not exceed four times the complete index byte length. Count the security-domain reference, all four string fields of every asset row, every block key-id reference, and every dependency-table row exactly once, including repeated or overlapping references. Readers check this sum with safe integer arithmetic after validating table extents and before decoding strings or allocating row catalogs. This version 1 rule prevents a small interned string area from expanding into excessive parsing work or retained names. Writers must enforce the same rule; there is no optional flag that disables it.

### Asset row

| Offset       | Size   | Meaning                                                                                                  |
| ------------ | ------ | -------------------------------------------------------------------------------------------------------- |
| 0, 8, 16, 24 | 8 each | String offset/length pairs: logical key, resource format type id, actual format suffix, optional variant |
| 32           | 8      | Decoded asset length                                                                                     |
| 40           | 8      | Stored bytes of referenced blocks, counted once per asset                                                |
| 48           | 32     | SHA-256 of decoded asset bytes                                                                           |
| 80, 84       | 4 each | First span and span count                                                                                |
| 88, 92       | 4 each | First dependency reference and reference count                                                           |
| 96, 100      | 4 each | Optional JSON decoding-options offset and length; zero length means absent                               |
| 104          | 8      | Reserved                                                                                                 |

Rows are ordered by normalized logical key using ECMAScript code-unit ordering, independent of host locale. Keys are nonempty NFC relative slash-separated paths. Empty segments, dot segments, parent traversal, backslashes, controls, URL schemes, percent escapes, query strings, and fragments are not canonical keys. Names are case-sensitive. Writers reject collisions after NFC normalization. Dependencies use canonical logical keys and may refer to another pack; dependency cycles are legal and are handled by the existing Loader dependency machinery. Entries with identical content remain distinct logical resources.

The span ranges, dependency-reference ranges and JSON metadata ranges partition their respective tables exactly in asset-row order. For each of these three tables, the first asset starts at zero and every later asset starts immediately after the previous asset's range, including zero-length ranges. The final asset ends exactly at the table's declared total. Shared or overlapping auxiliary ranges, gaps, and orphan records are invalid. This rule does not prohibit different span records from referencing the same payload block or different string references from sharing interned bytes.

The type id selects the installed asset format. The actual format suffix describes the bytes, independently of the logical key's extension. Options are JSON values, bounded by the metadata budget. All numbers must be finite after conversion to the ECMAScript Number representation. The root value has depth zero; an object property value or array element increases depth by one. Maximum value depth is 64, so an empty array or object at depth 64 is permitted but a child value at depth 65 is not. Readers bound nesting before invoking a general JSON parser and validate the resulting finite values. A zero-byte asset has no spans and the SHA-256 of the empty sequence.

### Block row

| Offset | Size   | Meaning                                                   |
| ------ | ------ | --------------------------------------------------------- |
| 0      | 8      | Absolute physical offset                                  |
| 8, 12  | 4 each | Stored and decoded byte lengths                           |
| 16     | 2      | Codec: 0 none, 1 deflate-raw                              |
| 18     | 2      | Encryption: 0 none, 1 AES-256-GCM                         |
| 20, 24 | 4 each | Encryption key-id string offset and length                |
| 28     | 12     | GCM nonce; zero for unencrypted blocks                    |
| 40     | 32     | SHA-256 of stored bytes (ciphertext and tag if encrypted) |
| 72     | 32     | SHA-256 of decoded plaintext                              |
| 104    | 8      | Reserved                                                  |

All live block extents are disjoint, aligned, inside the file and outside the current header, index and signature. Unreferenced old physical content may remain after append updates. Multiple spans may reference one block. Each span contains u32 block index, decoded block offset, byte length, and reserved zero. Asset spans are ordered by logical byte position; their lengths sum exactly to the asset length. A dependency row is a string offset/length pair.

## Verification and protection

Opening validates the bounded header, reads the bounded index and envelope, checks the index hash and required signature, and only then parses the index. Every acquired block, including a persistent-cache hit, is SHA-256 verified before decryption/decompression. Decompression must stop at the declared decoded size and also obey a configured absolute block limit. Decoded block hashes are verified. Whole-asset reads additionally verify the asset hash. Partial reads and streams authenticate complete independently addressed blocks; no unverifiable sub-block HTTP optimization is used.

The signature envelope is UTF-8 JSON `{ "algorithm": "Ed25519", "keyId": "...", "signature": "lowercase hex" }`, at most 4096 bytes. Ed25519 signs the concatenation of UTF-8 `ExoPack/index/v1` plus NUL, the complete fixed header, and the exact binary index. A trusted key comes only from caller policy. An embedded key is never a trust root. A signed pack cannot be opened without verifying its signature. A caller can additionally require all packs to be signed.

AES-256-GCM stores a 128-bit tag after ciphertext. Each block's additional authenticated data is the UTF-8 JSON array `["ExoPack/block",1,domain,keyId,codec,decodedSize,contentHash]`. Codec is its string name. Physical offsets and table ordinals are deliberately excluded; the signed index binds them. This permits relocation of authenticated unchanged ciphertext within the same security domain and key policy. Modified plaintext must receive a fresh nonce. Nonces come from a durable allocator for the actual key, shared across every writer using that key. The allocator reserves and persists a counter before encryption; interrupted builds burn reservations. Copying a key to another nonce-state domain is forbidden. Losing nonce state requires key rotation. Client authorization does not make decrypted content impossible to extract.

Encrypted indexes, alternate signature algorithms, Zstandard, LZ4, executable bootstrapping and automatic entitlement discovery are not version 1 implementations. They require explicit future feature negotiation.

## Layouts and limits

Compact writes payload followed by index and optional signature. Patch writes preserve existing payload offsets and append changed blocks and a new index; only the fixed header and appended regions need differ. Alignment is a physical policy, not a second file format. A 1 MiB alignment preset may suit SteamPipe-like distribution, with padding/storage trade-offs measured separately. Compaction rewrites live blocks and changes offsets but preserves eligible stored ciphertext bytes.

Reader defaults bound index size to 64 MiB, entries and blocks to 1,000,000 each, decoded block size to 16 MiB, a single materialized read to 256 MiB, and decoded cache to 16 MiB. Streaming larger assets uses bounded reads. Unsupported codecs, contradictory metadata, overlapping extents, duplicate keys, invalid references, unsafe numbers, malformed UTF-8, unknown required features, hash failures and authentication failures are fatal. Failed opening registers no assets.

For a configured decoded-block limit `D`, the stored-block acquisition limit is `min(2^32 - 1, D + ceil(D / 1000) + 64)` bytes. This bounded allowance admits lossless compression expansion and an AES-GCM tag, including incompressible 16 MiB inputs explicitly encoded with `deflate-raw`. It does not permit an arbitrarily large compressed stream or change the exact decoded-length requirement. The default stored limit is 16,794,058 bytes.
