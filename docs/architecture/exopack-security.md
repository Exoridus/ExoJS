# ExoPack security and malformed-content qualification

This report records independent format, transport, cryptographic and tooling qualification of the ExoPack development implementation on 2026-12-15. It is scoped engineering evidence. It does not declare a release qualified, replace the repository's complete gates, or imply that unavailable platforms and hardware were tested.

The recorded Linux run passed **290 tests across 12 files**, with **no skipped or failed tests**. The unsupported-host constructor check executes under a tightly scoped simulated `win32` identity and confirms that construction performs no ledger mutation. This checks the actual early rejection guard; it does not qualify Windows filesystem durability or nonce allocation.

The [machine-readable report](../../scripts/qualification/results/exopack/security.json) includes individual outcomes, actual timings, environment information and implementation commit `e2e5772788b1fbed6a534b582ec148edd9c84620`. The checkout HEAD at measurement was `f0afdd424c9e1058aa534d999cd9f7f07013aad4`, with the recorded working-tree correction to the selected nonce-allocator test. Its 53 SHA-256 input identities cover 36 runtime asset/build source files, 12 selected test files and five package/test configuration inputs. All 36 production source inputs matched the implementation commit, and all 53 digests matched before and after the run. They bind this evidence to the tested implementation even when later development changes the branch.

The [complete earlier report](../../scripts/qualification/results/exopack/security-before-platform-guards.json.gz) preserves its original 289 passing tests, one conditional skip, timings and input identities. Only the selected nonce-allocator test differs between the two recorded input sets. The current report identifies that archive by its compressed and uncompressed SHA-256 digests; the earlier result is not relabelled as a zero-skip run.

## Evidence and reproduction

| Suite                                                                                      | Passing tests | Main boundaries exercised                                                                                                 |
| ------------------------------------------------------------------------------------------ | ------------: | ------------------------------------------------------------------------------------------------------------------------- |
| [Random-access sources](../../test/assets/asset-pack-source.test.ts)                       |            36 | Exact ranges, large offsets, version validators, bounded fallback, cancellation and stable byte ownership                 |
| [Cryptographic primitives and envelopes](../../test/assets/asset-pack-security.test.ts)    |            11 | Published known-answer vectors, exact byte views, AAD encoding, signature trust, malformed envelopes and failure policies |
| [Protected production workflows](../../test/assets/asset-pack-protected.test.ts)           |            20 | Writer/runtime/tooling interoperability, encrypted reuse, protection-policy changes, maximum-size blocks and key rotation |
| [Independent hostile-format fixtures](../../test/assets/asset-pack-adversarial.test.ts)    |            60 | Independent binary encoding, sparse files, unsafe integers, table amplification, invalid extents and decompression bounds |
| [Durable nonce allocator](../../packages/exojs-build/test/pack-nonce.test.ts)              |            15 | Durable reservations, process coordination, unsupported-host rejection, damaged state, symlinks, races and exhaustion     |
| [Inspection and update tooling](../../packages/exojs-build/test/asset-pack-tools.test.ts)  |            26 | Safe extraction, whole-asset integrity, signed compaction, version-pinned reconstruction and atomic staging               |
| [Runtime payload integrity](../../test/assets/asset-pack.test.ts)                          |             5 | Verified cache bytes, distinct identities, whole-asset hashes and bounded materialization                                 |
| [Reader agreement and metadata limits](../../test/assets/exopack-index-validation.test.ts) |            27 | Exact table partitions, JSON depth and values, Unicode names and large offsets                                            |
| [Shared acquisition lifecycle](../../test/assets/exopack-acquisition.test.ts)              |            11 | Queued cancellation, priority promotion, stalled cache/key providers and cache-size limits                                |
| [Loader integration and ownership](../../test/assets/exopack-loader.test.ts)               |            42 | Failed authentication, no loose-file downgrade, canceled mounts, base paths, claims, reload and dependency prefetch       |
| [Incremental block reuse](../../packages/exojs-build/test/exopack-block-reuse.test.ts)     |            18 | Changed subranges, compression policies, key/domain rotation and whole-asset integrity before publication                 |
| [Project cooking and publication](../../packages/exojs-build/test/asset-pipeline.test.ts)  |            19 | Verified caches, immutable signed artifacts, protected compact reuse, preserved JSON values and watch updates             |

Run the same selected qualification from a clean dependency installation at the repository root:

```sh
pnpm exec vitest run \
  --project=exojs \
  --project=exojs-build \
  test/assets/asset-pack-source.test.ts \
  test/assets/asset-pack-security.test.ts \
  test/assets/asset-pack-protected.test.ts \
  test/assets/asset-pack-adversarial.test.ts \
  test/assets/asset-pack.test.ts \
  test/assets/exopack-index-validation.test.ts \
  test/assets/exopack-acquisition.test.ts \
  test/assets/exopack-loader.test.ts \
  packages/exojs-build/test/pack-nonce.test.ts \
  packages/exojs-build/test/asset-pack-tools.test.ts \
  packages/exojs-build/test/exopack-block-reuse.test.ts \
  packages/exojs-build/test/asset-pipeline.test.ts
```

Vitest's JSON reporter can produce fresh machine-readable output using `--reporter=json --outputFile=security-vitest.json`. The checked-in report normalizes paths to repository-relative names and adds source digests. Repository lint, typechecking, installed artifacts and the complete test gates are separate qualification work. The selected runner completed in approximately 4.11 seconds from Vitest start to the last suite completion. This duration and individual test durations are diagnostic observations, not performance benchmarks.

The run used Node 24.24.0, V8 13.6.233.17-node.66, Linux x64 and an AMD EPYC 9V74 host exposing nine logical CPUs. Browser validation, installed-package qualification and production performance evidence belong to their separate reports. The [index representation experiment](../../scripts/qualification/results/exopack/index-prototype.json) evaluates a deliberately smaller prototype schema; it must not be presented as production format parsing performance.

## Cryptographic evidence

The primitive suite checks fixed SHA-256 bytes, the AES-256-GCM zero-key/zero-IV vector retained by [BoringSSL's independent GCM fixtures](https://boringssl.googlesource.com/boringssl/+/5c2ef100a8bcc0ffbe2e4f53557b4df8d80d25b6/crypto/fipsmodule/modes/gcm_tests.txt), and the Ed25519 empty-message vector from [RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html). These expected values are fixed independently of the ExoPack writer. Passing these tests is not CAVP certification or a formal cryptographic proof.

Separate format tests construct AES-GCM ciphertext through the Node cipher API using independently assembled AAD and verify it through the runtime helper. Domain, key identifier, compression identifier, decoded length, decoded hash, nonce, tag and actual key substitutions fail authentication. A tampered encrypted pack has its unkeyed block/index hashes repaired before acquisition, ensuring that the AEAD check itself rejects the modified authentication context. No decoder receives unauthenticated plaintext.

Signed-index tests require a public key provisioned by the caller. An embedded public-key field is ignored as a trust anchor. A wrong trusted key, a changed index, changed header bytes, malformed key identifiers, contradictory feature flags, unavailable cryptographic capability and a missing required signature all fail closed. The encrypted workflow opens metadata without requesting payload keys and can load a deliberately public asset without requesting the content key.

Encryption and index authentication remain separate guarantees. AES-GCM protects independently addressed payload blocks and their AAD; an unsigned index does not establish trusted logical names, dependencies or asset-to-block mappings. Trusted catalog semantics require an externally trusted index signature. Entitlement, expiration, freshness and rollback policy are not implemented by a container signature or a content key.

## Nonce and incremental-build qualification

On Linux, the [protected writer/runtime suite](../../test/assets/asset-pack-protected.test.ts) uses the actual `FileNonceSequence`, with a newly generated key for each test. The allocator suite checks concurrent callers, eight concurrent allocator instances and three separate Node processes sharing one ledger. Reservations are persisted before values are exposed, restart abandons unused reserved values, and the 96-bit counter never wraps. Missing state, invalid JSON, a mismatched key fingerprint, fractional counters, oversized files and substituted symlinks are rejected. Initialization is exclusive and cannot silently reset existing or damaged state.

The allocator's production contract requires every writer using the same actual key to share one trusted, durable ledger. Filesystem rollback, deleting the entire ledger, restoring an old copy or copying the key to independent uncoordinated state violates that contract. A lost ledger requires key rotation. Linux host detection does not prove that a network filesystem or storage device supplies the required durability. Physical power-loss tests and hostile filesystem rollback were not performed. Other hosts must provide a native durable `AssetPackNonceSequence`; unsupported hosts fail before filesystem mutation.

The simulated unsupported-host test changes `process.platform` only around the synchronous constructor call. It restores the original property descriptor in `finally`, verifies that restoration, and then awaits the directory inspection. The real Linux durability tests continue to execute with the actual Linux host identity; the simulation supplies no Windows durability evidence.

Cryptographic interoperability and compaction tests remain enabled on other hosts. They use ephemeral counters only with fresh test-only keys where the Linux allocator is unavailable. This test arrangement does not advertise an in-memory counter as a production replacement for durable nonce allocation.

The focused block-reuse and project-publication fixtures use fresh test-only keys with ephemeral sequences on all hosts. They exercise ciphertext reuse and publication policy; the separate allocator suite supplies the durable-ledger evidence.

Encrypted reuse tests show that unchanged compatible blocks retain identical ciphertext and nonces after physical relocation. Changed content receives fresh nonces. Patch layout retains reused physical offsets. Domain changes, versioned key-ID rotation, explicit compression changes and a smaller block-size limit invalidate incompatible reuse. A provider returning duplicate nonces, a nonce colliding with an earlier version, or an incorrectly sized nonce is rejected. Incremental builds cannot implicitly remove an existing signature or encryption policy, and an asset explicitly requesting encryption cannot fall back to plaintext because its key is missing.

The final block-reuse suite also modifies bytes inside a larger asset and checks that compatible leading and trailing blocks are reused in both compact and patch layouts, including protected content. A changed actual key under the same key identifier fails to authenticate earlier ciphertext. Whole-asset reuse verifies the composed asset digest before replacing any output; valid individual block hashes cannot hide a false asset-level digest. These are byte-level reuse and integrity checks, not measured SteamPipe distribution results.

## Malformed input, memory bounds and protocol behavior

The adversarial suite constructs its principal binary fixtures without the production encoder. One fixture places eight payload bytes beyond 4 GiB and verifies bounded random access with less than 1 KiB of total source reads. A second writes an actual Linux sparse file with the payload beyond 4 GiB, verifies that allocated disk space stays below 1 MiB, and reads it through `AssetPackFile`. Values beyond JavaScript's safe integer range are rejected before conversion and acquisition.

Mutations cover version fields, required flags, reserved bytes, alignment, inconsistent file lengths, unsupported codecs, key metadata, unsafe block extents, overlapping sections, invalid UTF-8, path traversal, missing types/formats, span references, span sums and metadata sections. Index hashes are recomputed for table mutations so the structural parser is actually exercised. Separate tests leave the index hash incorrect to establish that integrity rejection precedes interpretation.

The string-expansion fixtures use repeated 4,096-byte variants, repeated dependency references and overlapping long logical keys. Both readers reject references exceeding four times the raw index byte length before constructing catalogs. The writer enforces the same rule and ordinary short interned variants remain valid. This closes a class of allocation and CPU amplification that a raw index-size limit alone would not prevent.

A compressed stream whose actual output exceeds its declared decoded size is rejected without retaining a decoded block. Conversely, deterministic incompressible 16 MiB data, explicitly deflated and encrypted, round-trips through both readers even when lossless encoding expands the input by more than 1,024 bytes. The bounded stored-size allowance covers that valid case without relaxing the exact decoded-length requirement.

Independent reader-agreement fixtures require span rows, dependency rows and per-asset JSON regions to partition their tables exactly, including empty ranges. Overlaps, gaps, backwards ranges and orphan rows are rejected by both readers. JSON decoding metadata rejects nonfinite numbers and values beyond depth 64; brackets inside strings do not count as nesting. Logical identifiers reject controls and unmatched UTF-16 surrogates while preserving valid Unicode scalar values and canonical normalization.

Source tests simulate HTTP responses with controlled streams. They cover strong ETag pinning, `If-Match`, exact `Content-Range`, total length changes, missing or weak validators, encoded ranges, mismatched byte counts, status errors and cancellation. An unexpected whole-file response is canceled before body consumption by default. An explicitly enabled fallback is bounded even when `Content-Length` is absent or dishonest. These are protocol and lifecycle tests, not measurements of a public CDN, TLS stack or browser network process.

Acquisition tests cancel one caller without disrupting another owner, release queued records under repeated cancellation, promote a queued prefetch when a foreground caller joins, and avoid reads for an already canceled open. Stalled persistent-cache reads and writes release acquisition slots when their final waiter cancels. The final canceled waiter also releases a stalled key-provider slot when the provider ignores cancellation; a subsequent public read proceeds and a late provider failure is handled. A key acquisition shared by another live waiter remains active. An oversized cached value is rejected before creating a snapshot.

Loader fixtures verify that authentication and acquisition failures never retry through the loose network, failed mounts register no source, unmounting preserves existing resource claims, and failed reloads preserve the earlier qualified resource. Unmounting or destroying a Loader during stalled metadata acquisition cancels its mount without canceling another Loader's shared acquisition; a following queued mount can proceed. Fragment-bearing mount base paths are rejected before opening metadata, while a percent-encoded hash remains a valid path segment. Cross-pack dependency prefetch deduplicates cycles, bounds concurrency and propagates cancellation and authentication failures.

## Filesystem and activation boundaries

Extraction exposes actual cooked suffixes and bytes, leaves packed executable code passive, rejects cooked-name and case-folded collisions, rejects unsafe Windows device names and forbidden characters, refuses symlink ancestors, and preserves existing output. A failed acquisition leaves no activated extraction directory or staging residue. These checks cover untrusted container metadata; they do not claim protection against an administrator maliciously changing filesystem ancestors during every operating-system call.

Compaction verifies stored and decoded blocks plus each composed whole-asset digest, preserves unchanged ciphertext, and requires a signing key before compacting a signed input. Empty, single-block and multi-block assets with a false asset digest are rejected before replacing output, even when individual block hashes remain correct. Unreferenced preserved blocks are still authenticated. A shared compressed block serving 256 small assets is decoded once during each complete verification or compaction pass rather than once per asset. Reconstruction reuses verified base blocks by stored hash and acquires only missing blocks. Its fixture deliberately corrupts the target copy of an already available block: reconstruction still succeeds using the verified base copy, while acquiring precisely two missing blocks totaling 128 bytes. A corrupt missing block prevents activation and preserves the previous active file.

Project publication tests distinguish the physical file hash from the embedded index hash. Unsigned-to-signed upgrades and signing-key rotation produce separate immutable paths even when the index bytes remain identical, and earlier files remain unchanged. Identical protected compact builds reuse ciphertext without allocating new nonces. Removing signing or encryption options rejects before replacing the active deployment manifest. A different target cannot replace another target's deployment in the same output directory. Cooking cache entries are rehashed before use, and direct dependency changes invalidate the affected recipes. Watch fixtures cover additions, edits and deletions of ordinary names and names containing `.d.` without a generated-file loop.

JSON cooking tests preserve the original numeric and quoted tokens while removing insignificant whitespace, including negative zero, integers outside JavaScript's exact range and large exponents. The source file remains unchanged, and a repeated cook uses the verified cached output. Invalid JSON syntax and malformed UTF-8 reject before cooked content is published.

Deterministic race fixtures close a reader during its pending open, replace the target pathname after its signed metadata has been acquired, and replace a patch build's previous pathname after opening. Late opens cannot activate handles or catalogs. Reconstruction remains bound to its authenticated metadata snapshots, and patching cannot activate unrelated copied bytes. These tests demonstrate bounded file-level staging and version binding; they do not implement a general application updater, multi-file transactional installer, Steam depot updater or durable cross-platform rollback journal.
