# Platform, content and packaging contracts

This document defines the native boundary and the responsibilities of the adjacent content, CLI, security and Store work. It describes the implemented protocol and explicitly labels future extensions. The runtime entry points are in `native/runtime/typescript`; they are private source contracts, not a published npm API or an addition to the Core export map.

## Browser and native responsibilities

The built application's ordinary entry module constructs and owns its ExoJS `Application`. Rendering, scene updates, Web Audio, workers, asset decoding and resource ownership remain in the browser. The host launches a valid built page without understanding its scene graph. Importing the optional desktop adapter in a normal browser does not automatically probe the network or load native code.

The native host owns an application configuration, a native window, one browser environment, authorized filesystem roots and resource requests. A frozen `window.__EXO_DESKTOP__` marker enables discovery. `connectDesktop()` returns `null` when the marker and explicit development endpoint are absent. An unsupported protocol rejects instead of silently adopting a guessed shape. The marker is not a secret or an authorization credential.

### Capability layers

| Layer          | Example                                                                                           | Authority                                            |
| -------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Build target   | Native integrations or a rendering backend included in generated JavaScript                       | Build profile and tree-shaking result                |
| Host           | Name/version, architecture, browser version, enabled roots, request limits, fullscreen capability | Native handshake                                     |
| Browser        | `navigator.gpu`, WebGL2, AudioWorklet, Worker, secure context, cross-origin isolation             | Feature probes in the actual page                    |
| Adapter/device | Features, limits, fallback status, context/device loss                                            | Actual acquired WebGL/WebGPU objects and diagnostics |
| Application    | Required backend, optional audio/input services, content formats                                  | Application bootstrap and requirements policy        |

`environment.rendering.configured` is a requested policy, not proof that a GPU initialized. The host's browser version comes from the live browser environment; the SDK version is separate. A failed hardware requirement must produce an explicit application failure or a permitted existing ExoJS fallback. It must not be relabeled as success through software rendering.

## Deployment manifest

The native manifest is data for an already-built application. It is not a second project configuration system. All deployment-relative paths resolve from the manifest directory, never the launching shell's current directory. The current schema uses:

```json
{
  "formatVersion": 1,
  "id": "com.example.mygame",
  "name": "My Game",
  "version": "1.0.0",
  "entry": "index.html",
  "content": "game",
  "profile": "release",
  "window": {
    "width": 1280,
    "height": 720,
    "minWidth": 320,
    "minHeight": 240,
    "fullscreen": false
  },
  "runtime": {
    "rendering": "auto",
    "distribution": "fixed",
    "path": "runtime"
  },
  "capabilities": {
    "files": { "saves": true, "config": true, "cache": false },
    "window": { "fullscreen": true }
  },
  "crossOriginIsolation": true
}
```

The entry resolves inside the content directory. Installed content is read-only. Save/config/cache permissions default to disabled. Fullscreen means borderless window management; it does not request exclusive display ownership. Unknown manifest versions and malformed values fail before browser launch. Runtime `auto` leaves backend selection with the application; it does not authorize an arbitrary native graphics fallback.

Development, debug, profiling and release are explicit profiles. A development server URL is a separate launch input authorized only for a development profile and exact loopback origin. It must not be an arbitrary network URL saved in a release manifest. Production content cannot enable remote debugging through a native control request.

## Transport version 1

For CEF, set `runtime.distribution` to `cef` and omit `runtime.path` so staging can place the pinned browser payload alongside the player. For WebView2, use `fixed` with the bundle-relative runtime directory or select `evergreen` in a nonrelease profile.

The native browser adapter handles `https://app.exo.invalid` without a public server. The software qualification server exercises the same HTTP-shaped resource service outside the player.

The pinned CEF host serves dedicated and shared workers and AudioWorklets from this origin. Service-worker registration remains unavailable. In native Windows execution, an ordinary fetch of the script returned JavaScript from the CEF context handler. Chromium sent the separate `Service-Worker: script` request through its network loader without calling the handler, and the reserved host returned `ERR_NAME_NOT_RESOLVED`. Content that depends on a service worker needs a separate delivery target. The installed desktop bundle already reads its assets locally.

| Route                      | Request                                                                       | Result                                                                |
| -------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `/__exo/runtime`           | `GET`                                                                         | Versioned host/capability/limit JSON                                  |
| `/__exo/fs/content/<path>` | `HEAD`, `GET` with optional single byte range                                 | Installed content metadata or binary data                             |
| `/__exo/fs/saves/<path>`   | Authorized `HEAD`, ranged `GET`, bounded `PUT`                                | Conventional application save files                                   |
| `/__exo/fs/config/<path>`  | Authorized `HEAD`, ranged `GET`, bounded `PUT`                                | Application configuration files                                       |
| `/__exo/fs/cache/<path>`   | Authorized `HEAD`, ranged `GET`, bounded `PUT`                                | Replaceable application cache files                                   |
| `/__exo/control`           | `POST` with a defined JSON action                                             | Fullscreen, quit or shutdown acknowledgement                          |
| `/__exo/cancel`            | Trusted `POST`, `Content-Type: application/json`, matching `X-Exo-Request-Id` | Requests native cancellation when the host advertises that capability |
| Ordinary application paths | `GET`, `HEAD`                                                                 | Built HTML/modules/assets using normal MIME and URL semantics         |

The native service validates the origin and operation before opening storage. The typed client also validates input and responses, bounds allocations, rejects redirects and omits cookies. These client checks are defense in depth; applications can bypass a TypeScript wrapper, so native authorization remains mandatory.

`openFile(root, path)` returns a `DesktopFileSource` with `size: bigint`, `read(offset: bigint, length: number, signal?)` and `close()`. `HEAD` establishes the size. Each nonempty read requires a correct `206` response, matching `Content-Range` and exact byte count. Zero-length reads return an empty array after bounds validation. Integer offsets do not pass through floating-point JSON numbers. The protocol supports unsigned 64-bit addressing, with actual file-system limits still applying.

Reads are limited to the negotiated `maxReadBytes` (at most 16 MiB); writes to `maxWriteBytes` (at most 4 MiB). The client limits active requests through body completion and has a bounded queue. Excess work fails explicitly. This avoids base64 expansion and unbounded per-request buffers. It still copies received bytes into the result array, and writes take one snapshot to prevent a queued write observing later caller mutations. No zero-copy claim is made.

`close()` aborts that source's queued and active browser fetches. `dispose()` aborts all requests belonging to the client without requesting application exit. `AbortSignal` cancellation is observable at the client. When metadata advertises `capabilities.cancellation`, the client assigns a unique native request identity and sends a separate cancellation request on abort. Native shutdown also has a shared stop token that prevents new work and cancels supported active file operations. These are separate cancellation boundaries; an aborted JavaScript promise is not a rollback guarantee or proof that a kernel read stopped at the same instant.

Native request identities use `X-Exo-Request-Id`, containing 1-64 ASCII letters, digits or hyphens; the typed client uses UUIDs. The Windows host links a request's worker and response stream to the same stop source. `/__exo/cancel` runs outside the bounded file-work queue, looks up that identity and returns `{ "ok": true, "requested": true }` when an active source was found, or `requested: false` otherwise. This acknowledges a stop request, not completion or rollback. The registry retains weak references to at most 128 active identities, rejects duplicates, and releases entries with their request/stream lifetime. Cancellation arriving after an atomic write committed cannot undo it. A cancellation racing admission can find no active request. The portable software HTTP harness does not advertise this Windows-specific capability; its fetch cancellation remains best effort.

### File identity and replacement

A source is a rooted URL plus a size snapshot. Each request owns its native response handle, but the client does not retain one OS handle across all requests. A changed size is rejected by range validation. Same-size file replacement is not an immutable snapshot guarantee. Content must remain immutable while being read; versioned paths or content-addressed generations are the intended integration. Writable files need application-level coordination if several processes edit them.

`writeFile()` replaces a single bounded file through the native atomic-write operation. This is not a multi-file transaction, cloud synchronization or a power-loss durability claim. Save formats and recovery policy remain application responsibilities. There is no arbitrary absolute-path access, native `eval`, process launch, shell API or general dynamic plugin loader.

On Windows, publication uses a same-directory temporary file, an explicit data flush and `SetFileInformationByHandle(FileRenameInfoEx)` with replacement and POSIX semantics. That operation preserves already-open native read handles while subsequent opens select the replacement. `FILE_SHARE_DELETE` alone does not provide this replacement behavior through legacy `MoveFileEx`; see Microsoft's [rename contract](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information) and [Win32 rename structure](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info). This is a per-native-handle guarantee, not an immutable snapshot across several requests made through one TypeScript source.

Writable application storage targets a local NTFS volume on the qualified Windows version. The underlying filesystem must accept the requested rename semantics; an unsupported operation fails instead of degrading into delete-then-copy publication. FAT/exFAT, network shares, redirected profiles, filter-backed storage and ReFS are not admitted by the NTFS test result. Qualify an additional filesystem explicitly before advertising it. Flushing file data does not establish a general power-loss guarantee for directory metadata, storage hardware or multiple save files.

## Storage ownership

| Data                                    | Ownership and default policy                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------- |
| Built application and installed content | Read-only deployment tree; no native script execution on content mount                      |
| Saves                                   | Explicitly enabled per-application user-data root; suitable for future Store save discovery |
| Configuration                           | Explicitly enabled per-application root, separate from installation                         |
| Cache                                   | Optional replaceable data; not a save backup                                                |
| Browser profile                         | Host-owned cookies, IndexedDB and caches; separate from application save files              |
| Temporary write files                   | Native operation-owned, cleaned on completion/cancellation where possible                   |
| Diagnostics                             | Host-owned logs/evidence; no filesystem root automatically exposed to JavaScript            |

The Windows adapter uses `%LOCALAPPDATA%/ExoJS/<application-id>/` with separate `saves`, `config`, `cache`, `logs` and a host-specific browser directory (`browser/cef` or `browser/profile`). It does not default writable data to a protected installation tree. The browser profile persists across launches, preserving origin storage such as IndexedDB. A shared per-application process mutex rejects a simultaneous second instance of the same application identity with an explicit error. Distinct application IDs can run independently. Multiple windows or concurrent instances sharing one profile are not implemented.

[Microsoft's user-data guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder) requires suitable permissions and warns against network profile locations. The host does not delete the persistent profile on ordinary shutdown. A future explicit reset/removal operation must wait for process-group shutdown. Browser-profile persistence also means future application updates must account for prior IndexedDB schemas and service-worker/cache state; protocol version 1 does not implement a browser-storage migration or application updater.

## Security model

The trusted executable, its deployment manifest and the installed built application are publisher-controlled. The renderer is sandboxed and may process hostile inputs or suffer a script compromise. Remote pages, downloaded documents, manifests and filesystem path strings are untrusted. A user who can replace the executable or operate as the same OS account is not prevented from inspecting their own game assets; this boundary is not DRM.

| Boundary or attack                               | Required protection                                                                                   | Qualification                                                                                    |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Remote navigation, popup or redirect             | Exact origin navigation policy; new remote content cannot inherit the privileged context              | Native navigation tests                                                                          |
| Frame invokes host operations                    | Native source/origin checks, main-document marker policy, no inherited broad bindings                 | Cross-origin frame and request tests                                                             |
| Traversal, encoded separator, ADS or device path | Strict rooted relative-path syntax; no drive/UNC, `..`, NUL, alternate stream or Windows device names | Shared native and TS cases                                                                       |
| Symlink/junction paths                           | Reject reparse/link components and authorize native file objects within roots                         | OS-specific link tests; hostile same-account filesystem races are outside this renderer boundary |
| Malformed range or huge allocation               | Checked integer arithmetic, single-range policy, transfer bounds and bounded concurrency              | Boundary/overflow/concurrency tests                                                              |
| Native bridge abuse                              | Fixed operation set and manifest capabilities; no shell/eval/exported native pointer                  | Denied-method and denied-capability tests                                                        |
| Untrusted script/content execution               | Correct MIME, `nosniff`, CSP, restricted navigation and browser sandbox                               | ESM/WASM/worker tests and negative content tests                                                 |
| Development endpoint                             | Explicit loopback URL and exact origin, development profile only                                      | Release-rejection and port/origin mismatch tests                                                 |
| Shutdown with I/O                                | Stop admission, cancel pending work, release response handles, close browser lifecycle                | Repeated launch/exit and active-I/O termination tests                                            |
| Debug port exposure                              | No release debug endpoint; explicit development policy                                                | Listener and profile inspection on Windows                                                       |

Origin validation does not make an application XSS harmless: script running at the trusted origin can use capabilities granted to that application. Keep grants small, deny optional permissions by default, avoid remote executable content, and treat content updates as a separate authenticated activation operation. Browser permission prompts, autoplay, pointer lock and clipboard semantics are not globally bypassed.

`crossOriginIsolation` enables COOP/COEP policy for applications that need SharedArrayBuffer. It changes which cross-origin resources can load; consumers must test their actual fonts, workers and media. It is not appropriate to disable web security or certificate validation to resolve a failing resource.

The initial packaged-content policy confines network connections and resource loads to the application origin and explicitly admitted local Blob/data uses. Remote APIs, multiplayer WebSockets and CDN assets are not enabled by this manifest. A future narrow network-origin allowlist needs its own schema, CSP generation and tests; it must not grant remote documents native capabilities. Existing games using those network services therefore require that separate capability before release in this host.

ExoJS's existing AudioWorklet registration builds a Blob URL from a bundled processor string. The CSP must explicitly permit that script source while retaining the prohibition on remote scripts and arbitrary string evaluation. `worker-src blob:` alone does not cover AudioWorklets: the [CSP request-destination rules](https://www.w3.org/TR/CSP3/#effective-directive-for-a-request) place audio worklets under script policy. The qualification consumer must exercise both external worklet modules and this actual engine Blob pattern. Blob asset reads also need their own connection policy and regression check.

## ExoPack and content integration

The runtime supplies byte sources, read limits, cancellation and authorized storage roots. ExoPack v1 logical IDs, parsing, indexes, manifests, compression/encryption, cooking and Loader ownership live in `@codexo/exojs/exopack` and `@codexo/exojs-build`. A native source has no second asset identity and cannot create or destroy ExoJS textures or sounds.

Installed `.exopack` files are read by the existing browser `HttpAssetPackSource` / `AssetPack` fetch and range reader over the host's local origin. The native resource service serves `.exopack` and `.exoa` with their engine MIME types, advertises `Accept-Ranges`, emits a strong `ETag` derived from the opened file identity, and evaluates `If-Match` before range processing, returning `412` on mismatch. The qualification consumer verifies that transport against a real installed ExoPack: authenticated header/index and block reads, deflated and multi-block payloads, a cooked KTX2 entry, a repeated cache-served block read, and `Loader.mount()` literal JSON resolution. The typed `DesktopFileSource` remains available for explicit source adapters; compare offsets, byte counts and read order before selecting any bridge optimization. Optional native cache/mapping/shared-buffer paths require a demonstrated benefit and preserved ownership/cancellation semantics.

The random-access reference file covers byte transport, not container parsing. Do not label arbitrary binary test data as ExoPack compatibility. Future native key/crypto providers may operate on opaque key references and explicit algorithms, but protocol version 1 does not implement a licensing service, key vault or new cryptographic primitive.

## Session C: CLI, build and packaging

The existing ExoJS CLI/build packages remain the project interface. Runtime contributor scripts build and qualify native artifacts; they do not create a competing project CLI. Session C can consume these narrow inputs and outputs:

| Integration          | Contract                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Discovery/doctor     | Manifest validation, target architecture, host version, browser-runtime presence/version, required file inventory  |
| Acquisition          | Platform/architecture/version artifact ID, trusted source, digest, byte size and notices; verify before extraction |
| Development launch   | Native executable plus manifest and explicit loopback development URL                                              |
| Release launch       | Native executable plus manifest; no Node, package manager or server                                                |
| Build specialization | Explicit definitions consumed by the ordinary bundler; prove removed branches with bundle inspection               |
| Portable directory   | Host, required loader/runtime files, manifest, complete application output and notices                             |
| Content packaging    | Existing `exo assets init/types/analyze/pack`, Vite plugin and `exo serve` produce and serve `.exopack` content    |
| Installer/signing    | Consume the same directory inventory; add platform metadata, ACL preparation and signatures                        |

The native qualification consumer is built with the same `writeAssetPack` writer and library resolution used by `exo assets pack`; its fixture is a real ExoPack v1 file rather than a renamed reference blob. `exo serve` and the native resource service share the engine content types (`application/vnd.exojs.pack`, `image/ktx2`, `application/wasm`) and strong-ETag range semantics. The future unified `exo dev/build/run --target ...` commands are not claimed merely because a native launcher exists. The first artifact consumer should fail on unsupported architecture, mismatched digest or incomplete runtime instead of downloading an unpinned fallback. Installer work can use established tooling such as WiX; no custom installer framework is needed here.

The current browser dependency input is [dependencies.lock.json](../dependencies.lock.json). `webview2Fixed` gives the vendor CAB URL, archive SHA-256, exact version, architecture, expected extraction root, file count and expanded bytes. `extractedTreeSha256` hashes an ordinally sorted, UTF-8 inventory of relative path, byte length and per-file SHA-256; `inventoryAlgorithm` defines the precise serialization. Staging must validate the archive or an exact extracted tree and retain every vendor file. The `cefWindows` entry pins the SDK archive and the complete flattened redistribution tree, including bootstrap and vendor notices. Build-time SDK and loader pins remain in the native CMake configuration.

## Session D: security and updates

Update units are separate: native host, browser runtime, built executable web content and data-only content. Stage new generations outside active read roots; verify provenance/signatures before activation. A restart can switch the native host/browser/application generation. Data-only activation must respect live file-source lifetimes and Session A's identities. There is no implicit JavaScript execution when mounting content.

The runtime exposes controlled user storage and cooperative restart/shutdown boundaries; it does not implement an updater or license server. A later key provider should return opaque operation capabilities, not secrets copied into renderer logs. Use established OS/cryptographic APIs and document extraction limits. Signing a release does not make a script bridge intrinsically safe.

### Browser security update policy

Track supported upstream releases and security notices. A runtime update changes the pinned artifact/digest and requires clean native compilation, protocol/security tests, both rendering backends, offline content consumers and repeated startup/shutdown. Retain the previous qualified generation for a controlled rollback while making the security consequences explicit. Release patches should not wait for unrelated engine features.

Evergreen forward-compatibility needs routine checks because its engine can change independently. Fixed WebView2, CEF and Electron require the publisher to ship updated components. Record the browser version actually launched; a lockfile entry alone is not execution evidence. A pinned version with a known unresolved critical issue is not acceptable merely because its benchmarks are stable.

## Session E: Store services and publishing

The native host has a natural initialization point before browser/GPU startup and an owned shutdown sequence after application teardown. A future Store adapter may initialize its SDK there, pump callbacks, and expose explicit asynchronous services. Keep achievements, identity, entitlements and DLC state distinct from filesystem transport. Absent SDKs or a non-Store launch must remain a supported standalone path where the application permits it.

Cloud Save integration should use conventional save roots and the Store's synchronization model; it does not belong inside every file read. Steam Input can add controller services later, while the initial application keeps the browser Gamepad API. Overlay activation/focus and Store-specific relaunch require actual integration tests. The selected windowed host has no certified Steam Overlay or Steam Deck compatibility; [the research report](research.md#overlay-is-a-separate-architecture-gate) records the presentation constraint.

## Redistribution and signing readiness

| Component                             | Required release preparation                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| ExoJS native host and contracts       | Include repository license and exact source/version identity                                                   |
| WebView2 SDK/loader and Fixed Runtime | Retain applicable Microsoft terms/notices; acquire official distributions and preserve their required files    |
| CEF Windows distribution              | Retain CEF BSD terms plus Chromium and bundled third-party notices; use the archive's redistribution inventory |
| Electron comparison                   | Keep the control's own Electron/Chromium/Node notices; do not include it in production packages                |
| Optional codecs or Store SDKs         | Separate terms, binary inventory and qualification; no implied right from the host's license                   |

The [CEF license](https://github.com/chromiumembedded/cef/blob/master/LICENSE.txt) permits redistribution subject to its conditions. WebView2's applicable download terms are presented by Microsoft's [official download page](https://developer.microsoft.com/en-us/microsoft-edge/webview2/); archive the terms with the exact selected package instead of copying an old third-party license mirror. This integration record is not a substitute for checking the terms of a specific shipping product.

Authenticode signing is optional for Windows portable packages. Microsoft Defender SmartScreen may warn when Windows opens an unsigned download. Publishers who sign should use a trusted code-signing certificate after customizing the executable, verify the signatures and timestamps, and test the resulting distribution. Preserve existing vendor runtime signatures. [Microsoft SmartScreen guidance](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

Future macOS builds require their own framework and helper signing, entitlements and notarization. [CEF signing guidance](https://chromiumembedded.github.io/cef/code_signing.html)
