# Native ExoPack architecture and decisions

ExoPack is a storage source for the existing ExoJS asset architecture. The existing Loader, descriptors, source/resource identity, codecs, scopes, reload and residency still create and own resources. The optional `@codexo/exojs/exopack` entry point implements container acquisition; importing the ordinary engine does not import the pack reader, compression or cryptographic implementation.

This document records implementation decisions. [The binary specification](exopack-format.md) is normative for bytes. [Pipeline documentation](exopack-pipeline.md), [security qualification](exopack-security.md) and [overall qualification](exopack-qualification.md) define the consumer workflows and measured support boundary. Comparative primary sources and rejected alternatives are recorded in [format research](exopack-research-format.md) and [pipeline research](exopack-research-pipeline.md).

## Baseline and release isolation

Implementation started from qualified `next` commit `647838f4ade3628ca14c1d5e41c55bd73b2aed2b`, tree `2c898d6faf0a61b0ac8883c30570c6255c781f78`, in an isolated `feat/native-exopack` worktree. The remote published release at baseline verification was v0.21.0; a local v0.22 candidate is not a remotely released baseline. The pending hardening and spatial/glTF branches are not silently incorporated into this assignment.

ExoA remains a compatibility path in this Draft. Its implementation and source migration are explicitly covered by the [migration guide](exopack-migration.md). Removal belongs after released-v0.22 reconciliation and consumer acceptance. This branch neither changes the pending release's requirements nor publishes a package.

## ADR 1: acquisition extends Loader

An application uses its existing Loader:

```ts
import { AssetPack } from '@codexo/exojs/exopack';

const pack = new AssetPack('/content/base.exopack');
await app.loader.mount(pack);
const texture = await app.loader.load('textures/player.png');
```

Mount opens, bounds-checks and verifies metadata before atomically registering logical names. It does not decode payloads or create claims. Registration is serialized in invocation order, so concurrent mounts have deterministic collision behavior. The default collision policy rejects the complete mount. `collision: 'replace'` explicitly installs an override; unmounting it exposes the previous active provider. Explicit absolute URLs bypass logical mounts.

The Loader captures the provider used by an acquisition. Removing a mount changes future resolution, while already acquired resources retain their existing owners and in-flight requests finish against their captured source. Authentication failures propagate; they never become an unprotected loose-file retry. A reload can deliberately select a newly mounted representation while preserving the existing resource identity rules.

Mounts borrow `AssetPack` instances. Neither Loader destruction nor unmount closes a pack that another application may use. Applications close a pack after its users finish. Calling `pack.close()` explicitly cancels pending pack I/O and releases its source; decoded resources already owned by applications remain ordinary managed resources. Sharing a descriptor never shares application-specific GPU ownership.

## ADR 2: logical identity survives cooking and relocation

The key `textures/player.png` identifies the logical asset. The entry's `format: 'ktx2'` selects decoding of cooked bytes. The logical location still provides the origin for relative dependency resolution, so a parent and its dependency may reside in separate containers. The actual format reaches existing codecs and resource factories without synthesizing a fake production directory.

Source variants and resource-relevant options retain their existing roles. Packed decoding options supply defaults; explicit caller options win and participate in the normal resource key. Content deduplication reuses byte blocks, never resource identities. Identical bytes under two logical keys do not force the resulting resources into one owner or resource key.

The current index has one selected representation per logical key. Platform/quality variants are selected by build target and the packs the application explicitly mounts; the reader does not guess a GPU capability and replace resources behind the caller's back. Variant metadata does not introduce a second resource registry.

## ADR 3: bounded binary index with lazy row access

Both JSON and fixed-row binary indexes were prototyped before selecting the format. A compact index that is immediately expanded into thousands of JavaScript row objects does not automatically improve retained memory. The selected browser reader keeps verified binary bytes, a key lookup map and bounded validation state, and materializes an entry only when requested. Tooling exposes a materialized manifest for inspection and rebuilding; its memory profile is intentionally separate.

The index prototype includes 1k/10k/100k catalogs, isolated processes, rotated repetitions, heap and lookup measurements. It is not a substitute for the production parser benchmark: production additionally verifies hashes and validates every table, reference, string and allocation bound. Both results are kept in qualification evidence. The index remains readable without importing the engine, a GPU backend or an external binary-parser dependency.

Offsets are u64 on disk and validated against JavaScript's safe integer limit before conversion. Indexes, blocks and individual materialized reads have separate limits. A >4 GiB source can therefore be tested through sparse positional reads without allocating that file in memory. Arbitrary payload types are permitted; mounting code, HTML or Wasm bytes never executes them.

## ADR 4: asset-aware independent blocks

The writer defaults to 256 KiB independently encoded blocks. Large assets use multiple spans. Nearby small assets with compatible compression/security settings can share a block; this reduces request and index overhead at the cost of read amplification. The Playground intentionally exposes that behavior in live counters.

`pack.read(key, { offset, length })` acquires only covering blocks and returns an owned byte view. `pack.stream()` emits bounded pieces. Neither API implies that every Texture, Audio or geometry decoder can progressively upload a resource. Existing full-resource codecs still require their complete input. Partial streaming is a real acquisition capability and a contract for format-specific consumers, not an advertised universal progressive decoder.

Fixed boundaries within a large asset make equal-position modifications simple and deterministic. Content-defined chunking can improve byte-insertion updates, but adds processing and boundary policy; it is not implemented in v1. Semantic chunking belongs in an actual format processor when mip, mesh or audio semantics justify it. Neither approach is hidden behind an unmeasured automatic preset.

The runtime uses bounded I/O concurrency, a bounded priority queue, shared in-flight blocks, cancellation per waiter, and a byte-budgeted decoded LRU. A foreground waiter can promote a queued prefetch. Optional persistent cache entries contain stored bytes addressed by their SHA-256; every hit is reverified before use. Corrupt entries become misses, while failures of the trusted acquisition or authentication path remain errors. No generic middleware chain or global manager is introduced.

## ADR 5: independent compression and protection

The implemented container codecs are `none` and `deflate-raw`. Auto mode avoids already compressed texture/audio/video formats and only keeps a deflate result when it is smaller. Browser decoding uses the native `DecompressionStream` API with a strict output bound. Node Zstandard measurements inform future decisions but do not imply a shipped Zstandard or LZ4 container decoder. KTX2's own compression remains an asset-format concern and uses the existing native texture path.

SHA-256 detects corrupted acquired and cached bytes. Ed25519 authenticates the fixed header and exact index against application-provisioned trusted keys. AES-256-GCM protects independently decryptable payload blocks. These capabilities are distinct: a hash from an unsigned untrusted index is not proof of authorship, and encrypted payloads alone do not authenticate logical filename mappings. Protected applications must require a trusted signature according to their policy.

GCM authenticated metadata binds the security domain, key identifier, codec, decoded size and plaintext hash. Physical offsets are excluded so an authenticated block can move during compaction. The signed index authenticates its placement and logical use. Changed blocks receive new durable nonces; reuse preserves an unchanged authenticated ciphertext exactly. The supplied durable nonce allocator is qualified on Linux only and refuses unsupported hosts before mutating state. Custom allocators must uphold the same actual-key nonce uniqueness contract.

## ADR 6: one format, compact and patch physical policies

Compact writes only live blocks followed by the current index. Patch preserves compatible prior block placements and appends changed blocks and a new index. Both use the same reader. A changed header and appended index are expected; storing an index hash in a filename does not make all historical bytes disappear.

Patch mode defaults to 1 MiB alignment, while compact defaults to eight bytes. The larger value is an explicit physical-distribution trade-off, independent of logical block size. It can substantially increase padding when blocks are small. A project may choose a smaller alignment; qualification compares changed bytes, moved blocks, file growth and fixed-1-MiB chunk reuse. Those estimates are not SteamPipe output. Compaction is an explicit operation because it trades reclaimed space for offset changes and distribution work.

Compaction is not secure erasure. A block still used by one asset may contain unreferenced bytes from a former neighbor, and eligible ciphertext is intentionally preserved. Rebuild without previous-block reuse into a new output when removal of such historical byte ranges is required; deletion of old files and storage-level erasure are separate platform operations.

An unchanged authenticated block can be reused after a small edit within its larger asset, subject to decoded bytes, codec, size, security domain and key policy. The writer verifies old bytes before retaining or relocating them. Signed/encrypted incremental input cannot silently lose its protection because options were omitted; an intentional protection-policy change requires an explicit rebuild without `previous`.

## ADR 7: conservative discovery, small cooking contract, flat types

One canonical project configuration supports a simple root and optional pack, then explicit roots/prefixes, globs, rules, groups and targets. Every included root asset is conservatively discovered. Runtime string construction is not guessed by a fragile static analyzer. Known static imports and declared dependencies cannot disappear silently through exclusion. Shared and regional groups reflect loading and distribution, not forced type categories.

Cooking is an explicit small processor contract. Source bytes, dependency content, settings, processor/version, selected target and tool identity form cache inputs. Generic payloads remain byte-preserving; JSON compaction and the optional official KTX encoder provide actual processing. Native spatial/audio formats remain the work of their existing codecs and qualified converters. No alternative scene, animation or material serialization is introduced.

Generated declarations augment the existing Loader path map. Strict mode does not retain a broad string overload that defeats missing-path errors; intentionally dynamic/external inputs use explicit descriptors. The generated structure is a flat mapping rather than combinatorial template unions. Types, schemas and optional catalogs regenerate independently of packaging, including watch/check modes. The 100k language-service benchmark measures the actual installed declarations and records the cost rather than promising free large-project completions.

## Trade-offs that remain visible

Mount validation is synchronous JavaScript after asynchronous metadata hashing. A large catalog can therefore stall a frame; applications should mount content at controlled boundaries, and measured costs are reported. This implementation does not claim a custom worker parser or automatic read coalescer. The runtime validates and caches complete blocks; very small reads can amplify I/O. Signed index verification temporarily constructs the signature message because WebCrypto's Ed25519 interface consumes a complete message. Whole-asset reads allocate their requested output once; protected or compressed blocks necessarily have additional bounded intermediate bytes.

Browser range delivery requires exact 206 semantics and a pinned resource version. A strong ETag is the default version binding; immutable content-addressed URLs require an explicit immutable source policy. An unsupported range server is rejected by default. A caller may opt into a bounded full-body fallback for small known content, never an accidental unbounded multi-gigabyte download.
