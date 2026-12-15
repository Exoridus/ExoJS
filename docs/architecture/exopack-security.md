# ExoPack security and malformed-content qualification

This report records independent format, transport, cryptographic and tooling qualification of the ExoPack development implementation on 2026-12-15. It is scoped engineering evidence. It does not declare a release qualified, replace the repository's complete gates, or imply that unavailable platforms and hardware were tested.

The recorded run passed **162 tests across six files**, with one intentionally skipped check for the unsupported native host branch. The Linux suite separately exercises that branch by temporarily supplying an unsupported host identity and confirming that construction performs no ledger mutation. The [machine-readable report](../../scripts/qualification/results/exopack/security.json) includes individual outcomes, environment information, the implementation commit and SHA-256 identities for the exact source and test files. The file digests bind this evidence to the tested implementation even when later development changes the branch.

## Evidence and reproduction

| Suite                                                                                     | Passing tests | Main boundaries exercised                                                                                                 |
| ----------------------------------------------------------------------------------------- | ------------: | ------------------------------------------------------------------------------------------------------------------------- |
| [Random-access sources](../../test/assets/asset-pack-source.test.ts)                      |            36 | Exact ranges, large offsets, version validators, bounded fallback, cancellation and stable byte ownership                 |
| [Cryptographic primitives and envelopes](../../test/assets/asset-pack-security.test.ts)   |            11 | Published known-answer vectors, exact byte views, AAD encoding, signature trust, malformed envelopes and failure policies |
| [Protected production workflows](../../test/assets/asset-pack-protected.test.ts)          |            20 | Writer/runtime/tooling interoperability, encrypted reuse, protection-policy changes, maximum-size blocks and key rotation |
| [Independent hostile-format fixtures](../../test/assets/asset-pack-adversarial.test.ts)   |            60 | Independent binary encoding, sparse files, unsafe integers, table amplification, invalid extents and decompression bounds |
| [Durable nonce allocator](../../packages/exojs-build/test/pack-nonce.test.ts)             |            14 | Durable reservations, process coordination, damaged state, symlinks, initialization races and exhaustion                  |
| [Inspection and update tooling](../../packages/exojs-build/test/asset-pack-tools.test.ts) |            21 | Safe extraction, signed compaction, version-pinned reconstruction, atomic staging and failed acquisitions                 |

Run the same selected qualification from a clean dependency installation at the repository root:

```sh
pnpm exec vitest run \
  --project=exojs \
  test/assets/asset-pack-source.test.ts \
  test/assets/asset-pack-security.test.ts \
  test/assets/asset-pack-protected.test.ts \
  test/assets/asset-pack-adversarial.test.ts \
  --project=exojs-build \
  packages/exojs-build/test/pack-nonce.test.ts \
  packages/exojs-build/test/asset-pack-tools.test.ts
```

Vitest's JSON reporter can produce fresh machine-readable output using `--reporter=json --outputFile=security-vitest.json`. The checked-in report normalizes paths to repository-relative names and adds source digests. Source and test files also passed the repository ESLint configuration without disabled rules or gate exceptions. Test execution durations are diagnostic observations, not performance benchmarks.

The run used Node 24.24.0, V8 13.6.233.17-node.66, Linux x64 and an AMD EPYC 9V74 host exposing nine logical CPUs. Browser validation, installed-package qualification and production performance evidence belong to their separate reports. The [index representation experiment](../../scripts/qualification/results/exopack/index-prototype.json) evaluates a deliberately smaller prototype schema; it must not be presented as production format parsing performance.

## Cryptographic evidence

The primitive suite checks fixed SHA-256 bytes, the AES-256-GCM zero-key/zero-IV vector retained by [BoringSSL's independent GCM fixtures](https://boringssl.googlesource.com/boringssl/+/5c2ef100a8bcc0ffbe2e4f53557b4df8d80d25b6/crypto/fipsmodule/modes/gcm_tests.txt), and the Ed25519 empty-message vector from [RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html). These expected values are fixed independently of the ExoPack writer. Passing these tests is not CAVP certification or a formal cryptographic proof.

Separate format tests construct AES-GCM ciphertext through the Node cipher API using independently assembled AAD and verify it through the runtime helper. Domain, key identifier, compression identifier, decoded length, decoded hash, nonce, tag and actual key substitutions fail authentication. A tampered encrypted pack has its unkeyed block/index hashes repaired before acquisition, ensuring that the AEAD check itself rejects the modified authentication context. No decoder receives unauthenticated plaintext.

Signed-index tests require a public key provisioned by the caller. An embedded public-key field is ignored as a trust anchor. A wrong trusted key, a changed index, changed header bytes, malformed key identifiers, contradictory feature flags, unavailable cryptographic capability and a missing required signature all fail closed. The encrypted workflow opens metadata without requesting payload keys and can load a deliberately public asset without requesting the content key.

Encryption and index authentication remain separate guarantees. AES-GCM protects independently addressed payload blocks and their AAD; an unsigned index does not establish trusted logical names, dependencies or asset-to-block mappings. Trusted catalog semantics require an externally trusted index signature. Entitlement, expiration, freshness and rollback policy are not implemented by a container signature or a content key.

## Nonce and incremental-build qualification

On Linux, protected workflow tests use the actual `FileNonceSequence`, with a newly generated key for each test. The allocator suite checks concurrent callers, eight concurrent allocator instances and three separate Node processes sharing one ledger. Reservations are persisted before values are exposed, restart abandons unused reserved values, and the 96-bit counter never wraps. Missing state, invalid JSON, a mismatched key fingerprint, fractional counters, oversized files and substituted symlinks are rejected. Initialization is exclusive and cannot silently reset existing or damaged state.

The allocator's production contract requires every writer using the same actual key to share one trusted, durable ledger. Filesystem rollback, deleting the entire ledger, restoring an old copy or copying the key to independent uncoordinated state violates that contract. A lost ledger requires key rotation. Linux host detection does not prove that a network filesystem or storage device supplies the required durability. Physical power-loss tests and hostile filesystem rollback were not performed. Other hosts must provide a native durable `AssetPackNonceSequence`; unsupported hosts fail before filesystem mutation.

Cryptographic interoperability and compaction tests remain enabled on other hosts. They use ephemeral counters only with fresh test-only keys where the Linux allocator is unavailable. This test arrangement does not advertise an in-memory counter as a production replacement for durable nonce allocation.

Encrypted reuse tests show that unchanged compatible blocks retain identical ciphertext and nonces after physical relocation. Changed content receives fresh nonces. Patch layout retains reused physical offsets. Domain changes, versioned key-ID rotation, explicit compression changes and a smaller block-size limit invalidate incompatible reuse. A provider returning duplicate nonces, a nonce colliding with an earlier version, or an incorrectly sized nonce is rejected. Incremental builds cannot implicitly remove an existing signature or encryption policy, and an asset explicitly requesting encryption cannot fall back to plaintext because its key is missing.

## Malformed input, memory bounds and protocol behavior

The adversarial suite constructs its principal binary fixtures without the production encoder. One fixture places eight payload bytes beyond 4 GiB and verifies bounded random access with less than 1 KiB of total source reads. A second writes an actual Linux sparse file with the payload beyond 4 GiB, verifies that allocated disk space stays below 1 MiB, and reads it through `AssetPackFile`. Values beyond JavaScript's safe integer range are rejected before conversion and acquisition.

Mutations cover version fields, required flags, reserved bytes, alignment, inconsistent file lengths, unsupported codecs, key metadata, unsafe block extents, overlapping sections, invalid UTF-8, path traversal, missing types/formats, span references, span sums and metadata sections. Index hashes are recomputed for table mutations so the structural parser is actually exercised. Separate tests leave the index hash incorrect to establish that integrity rejection precedes interpretation.

The string-expansion fixtures use repeated 4,096-byte variants, repeated dependency references and overlapping long logical keys. Both readers reject references exceeding four times the raw index byte length before constructing catalogs. The writer enforces the same rule and ordinary short interned variants remain valid. This closes a class of allocation and CPU amplification that a raw index-size limit alone would not prevent.

A compressed stream whose actual output exceeds its declared decoded size is rejected without retaining a decoded block. Conversely, deterministic incompressible 16 MiB data, explicitly deflated and encrypted, round-trips through both readers even when lossless encoding expands the input by more than 1,024 bytes. The bounded stored-size allowance covers that valid case without relaxing the exact decoded-length requirement.

Source tests simulate HTTP responses with controlled streams. They cover strong ETag pinning, `If-Match`, exact `Content-Range`, total length changes, missing or weak validators, encoded ranges, mismatched byte counts, status errors and cancellation. An unexpected whole-file response is canceled before body consumption by default. An explicitly enabled fallback is bounded even when `Content-Length` is absent or dishonest. These are protocol and lifecycle tests, not measurements of a public CDN, TLS stack or browser network process.

## Filesystem and activation boundaries

Extraction exposes actual cooked suffixes and bytes, leaves packed executable code passive, rejects cooked-name and case-folded collisions, rejects unsafe Windows device names and forbidden characters, refuses symlink ancestors, and preserves existing output. A failed acquisition leaves no activated extraction directory or staging residue. These checks cover untrusted container metadata; they do not claim protection against an administrator maliciously changing filesystem ancestors during every operating-system call.

Compaction verifies stored content, preserves unchanged ciphertext, and requires a signing key before compacting a signed input. Reconstruction reuses verified base blocks by stored hash and acquires only missing blocks. Its fixture deliberately corrupts the target copy of an already available block: reconstruction still succeeds using the verified base copy, while acquiring precisely two missing blocks totaling 128 bytes. A corrupt missing block prevents activation and preserves the previous active file.

Deterministic race fixtures close a reader during its pending open, replace the target pathname after its signed metadata has been acquired, and replace a patch build's previous pathname after opening. Late opens cannot activate handles or catalogs. Reconstruction remains bound to its authenticated metadata snapshots, and patching cannot activate unrelated copied bytes. These tests demonstrate bounded file-level staging and version binding; they do not implement a general application updater, multi-file transactional installer, Steam depot updater or durable cross-platform rollback journal.
