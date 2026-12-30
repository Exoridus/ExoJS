# ExoPack integration contracts

Use the [pipeline](exopack-pipeline.md) for implemented workflows and the [binary contract](exopack-format.md) for on-disk records. The session notes below also discuss proposed integrations. Check the exported declarations before depending on an interface. The proposals do not establish another configuration, manifest, licensing service or updater.

## Session B: native desktop sources

`AssetPackSource` is the current random-access boundary:

```ts
interface AssetPackSource {
  readonly byteLength: number;
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
  close?(): void | Promise<void>;
}
```

Construct `new AssetPack(source, options)` after the host opens and pins one file version. A read returns exactly the requested range, with stable immutable bytes for the caller's lifetime; the source must snapshot mutable backing storage before returning. Unsupported, truncated, changed or canceled reads fail. The source must not expose a scratch buffer that a later read overwrites. Closing releases owned file handles and pending I/O. The pack borrows no native-global service locator.

Native file handles and memory mapping can implement this contract. A mapped host view does not by itself guarantee zero-copy delivery across a WebView/CEF IPC boundary. The host must measure transport copies and select its own bounded scheduling. The included Node `AssetPackFile` supports build and inspection workflows; it is not browser code or a native desktop host.

`ContainerBlockStore` remains the optional persistent stored-block cache, with asynchronous `get(hash)` and `put(hash, bytes)`. Cache keys identify the stored representation, including ciphertext when protected. Every consumer revalidates returned bytes; cache trust is never equivalent to source authenticity. A native cache may evict or fail without breaking correctness.

Runtime capability reporting belongs to the host. It must state whether secure-context WebCrypto, Ed25519, AES-GCM, native deflate decompression and required asset decoders are present. V1's `AssetPackKeyProvider` returns a WebCrypto `CryptoKey`; it does not accept an opaque operating-system key handle or promise native decryption. A future host-backed cryptographic operation contract needs an explicit measured design if it cannot provide this interface.

## Session C: unified CLI and application builds

Use the existing canonical `defineConfig` / `resolveAssetConfig` model, `discoverAssets`, `generateProjectAssetDefinitions`, `AssetPipeline`, processor contract and build reports. The project pipeline exposes discovery, types, cooking, build and watch operations. It does not need a competing CLI package. The current CLI commands use these same APIs.

The Vite plugin produces passive descriptors from ordinary relative imports and serves canonical logical paths during development. Production loose files still use the project's normal public-directory/deployment step; enabling descriptor imports alone is not a promise to copy every physical root into a deploy directory. The ExoPack production workflow writes self-contained packs and an `AssetDeploymentManifest`.

The version 1 deployment manifest identifies target and packs by group name, relative output path, complete-file SHA-256 (`fileHash`), index digest (`indexHash`), byte length, optionality and group dependencies. The immutable filename uses `fileHash`, including physical layout and signing metadata, so signing-key changes cannot overwrite the previous artifact URL. A digest alone does not authenticate a publisher; that requires the caller's trusted signature policy. Each pack remains independently usable without the manifest. This deployment structure is separate from the legacy ExoA manifest and any future application manifest. Applications can inspect it, explicitly choose groups and mount the listed ExoPacks; it is not silently interpreted as an old Loader manifest.

Future application metadata may add application identity/version, entry point, declarative options, required runtime capabilities, initial mounts and content dependencies. None of these fields grants execution authority to arbitrary packed JavaScript. Application bundling, worker/worklet emission, code splitting, desktop startup and installers remain the application build system's responsibility.

## Session D: entitlement, keys and staged updates

`AssetPackKeyProvider(keyId, domain, signal)` obtains a nonextractable AES-GCM decryption key using application policy. Trusted Ed25519 public keys are supplied separately through `trustedKeys`, with `requireSignature: true` when all content must be authentic. Key IDs are public identifiers, not credentials. The caller manages trusted-key rotation and revocation. A pack cannot make its own embedded key trustworthy.

Build-time `AssetPackNonceSequence.next()` must return a nonce durably reserved for the actual AES key before encryption. Bind the allocator to that key when constructing it; its public contract deliberately does not choose a filesystem layout or reservation-batch size. The supplied `FileNonceSequence` is Linux-qualified and uses durable counters/leases; all writers using a key share the same trusted state. Restoring old nonce state or copying the key into independent state is prohibited. Losing state requires a fresh key. Windows encryption readers remain supported by the browser interfaces; Windows filesystem nonce durability is not claimed.

The index gives each block a stored hash, plaintext hash, exact stored length, decoding metadata and range. `diffAssetPacks` identifies reused/missing stored blocks and changed logical entries. `reconstructAssetPack` demonstrates acquiring missing verified blocks and reusing matching verified local blocks into a staged target, then validating the resulting live content before atomic publication. It retains target live offsets/header/index/signature but may create zero-filled dead gaps instead of reproducing obsolete historical bytes. The resulting validated active content is equivalent; authenticity additionally requires trusted-signature verification. Whole-file byte identity is not promised for dead padding, so a reconstructed file needs its own complete-file digest before publishing an immutable filename. It must not be served under the target artifact's `fileHash` URL unless exact whole-file byte identity has been verified.

The future updater must add a transaction layer around these primitives:

1. Authenticate a target release/catalog against the application's trusted version policy.
2. Compare stored block identities and pin both source and target versions.
3. Acquire missing bounded blocks; validate hashes before staging.
4. Persist a transaction journal and complete staging without changing active content.
5. Verify the complete staged target and durably activate an application-level version pointer.
6. On interruption, resume or discard staging while retaining the previous qualified version.

The current reconstruction command provides the block reuse and validated file publication reference. It is not a complete persistent transactional updater: it has no entitlement server, rollback protection, distributed activation, power-failure recovery journal or application version selector. Hashes/signatures alone do not prevent rollback to an older authentic release; that belongs to the application's authenticated version policy.

## Session E: stores and publishing

Steam-managed installations continue to use Steam depots and SteamPipe for application updates. ExoPack controls the bytes and physical layout of content files; it does not implement Valve's distribution protocol or claim its own block boundaries are SteamPipe chunks. The recorded fixed-1-MiB reuse simulation is labeled as a simulator and cannot substitute for a real depot upload/download measurement.

Epic, GOG, itch.io, Steam and standalone publishing can distribute the same ordinary files and optional deployment manifest. Store SDKs and entitlement adapters remain external. No Store library enters the engine or the pack format. Installation roots, offline access and per-user writable caches belong to the desktop/application layer, not logical asset names.
