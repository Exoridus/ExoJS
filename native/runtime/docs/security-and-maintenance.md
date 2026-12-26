# Native runtime security and maintenance

This document defines the first desktop host's security boundary and the release maintenance work that follows from bundling a browser. It is an implementation and review contract. Native Windows security tests, physical GPU execution and signed distribution remain separate admission gates described in [windows-handoff.md](windows-handoff.md). The selected host does not provide DRM, a commercial license service, authenticated updates or Store entitlement enforcement.

## Trust boundaries

The publisher controls the native executable, deployment manifest, browser runtime and installed application code. The browser renderer is sandboxed and may process hostile game data. Code at the authorized application origin can invoke the capabilities granted to that application; a script compromise at that origin therefore has those same grants. The bridge cannot distinguish legitimate gameplay code from injected code already executing with the application's authority.

| Surface                                         | Trust and authority                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Native executable and browser binaries          | Trusted local executable code; packaging binds exact artifact hashes                         |
| Deployment manifest                             | Publisher-controlled configuration, parsed and validated before application execution        |
| Installed application modules                   | Authorized executable web content under the reserved local origin                            |
| Asset/manifests/path strings                    | Untrusted data, even when supplied by application code; native validation applies            |
| Renderer and workers                            | Browser sandbox plus explicit application capabilities; no Node or unrestricted host objects |
| Development server                              | Trusted developer code only after an explicit development launch at an exact loopback origin |
| Remote documents and network content            | No inherited native privileges; remote navigation and popups are blocked                     |
| Same-account native programs and administrators | Outside the renderer containment boundary; they can inspect or replace their own files       |

The distinction between hostile renderer input and a hostile process running as the same Windows account matters. Rooted file access prevents a game request such as `../private-file`, a device path, an alternate stream or a link component from selecting an unauthorized object. It does not claim to prevent an administrator from replacing the application, defeating an operating-system access check or extracting assets available to an authorized player.

## Enforced browser policy

Packaged content uses `https://app.exo.invalid`, intercepted inside the browser host. The released application does not open a loopback listener or contact a public server to load its built HTML and modules. Ordinary browser security, TLS validation and the renderer sandbox remain enabled. The native controller restricts navigation, denies new windows and downloads, denies undeclared permission requests, and disables unused web-message and host-object mechanisms. See [the WebView2 adapter](../windows/webview2_host.cpp), [Microsoft's embedding security guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security), and [CEF's sandbox bootstrap contract](https://chromiumembedded.github.io/cef/sandbox_setup). The [CEF request context](../cef/resource_handler.hpp) refuses unmanaged resource requests and authenticates native routes through Chromium's request initiator. Its renderer adds only the discovery marker to the trusted top document. The packaged network contract covers application resource requests. Operating-system-wide egress enforcement is a separate boundary.

The shared response policy supplies MIME types, `nosniff`, same-origin resource policy, restricted referrers and CSP. Cross-origin isolation adds COOP/COEP when configured. Workers, WASM and streaming content require actual browser tests with those headers; disabling browser security is never an accepted compatibility fix. ExoJS's bundled AudioWorklet processors use Blob modules, so the script policy permits that specific source class. Blob/data asset handling is separately admitted by the appropriate resource directives. No general JavaScript `unsafe-eval`, remote script source or arbitrary native execution endpoint is provided.

The initial packaged profile does not expose a configurable network-origin allowlist. Remote API calls, multiplayer WebSockets, CDN dependencies and embedded remote pages require a later explicit capability design. Development-server operation is a separate profile with trusted developer code; it is not an implicit release networking exception. See [platform-contracts.md](platform-contracts.md#security-model) for the current limits.

Disabling Developer Tools in release reduces unintended diagnostic exposure; it does not protect application source or content from the machine's owner. Native code is also inspectable. Neither mechanism is represented as copy protection.

## Native request boundary

Native operations use exact reserved routes, methods and schemas. The service verifies the trusted origin, requested root and method before filesystem access. The discovery marker contains a protocol version and endpoint, not a credential. It is installed only in the authorized top-level document. Native validation remains necessary because application code can bypass the TypeScript convenience wrapper.

| Operation                 | Bound                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| File metadata and reads   | Installed content or explicitly enabled saves/config/cache roots; checked 64-bit ranges          |
| Native read result        | At most 16 MiB per request; larger content uses repeated ranges                                  |
| Save/config/cache writes  | At most 4 MiB per atomic file replacement; installed content is read-only                        |
| Window controls           | Fixed JSON actions and explicit fullscreen capability                                            |
| Cancellation              | Bounded request identities and stop sources; acknowledgement requests a stop, not rollback       |
| Bulk transfer             | Binary fetch/resource streams; no base64 or giant JSON byte arrays                               |
| Unsupported native access | No shell, arbitrary process execution, generic native method dispatch or exported native pointer |

Path validation rejects absolute paths, drive/UNC syntax, empty/dot components, encoded separators, nested percent escapes, Windows device names, alternate streams, control characters and unsafe trailing characters. The platform file implementation rejects link/reparse components and uses positional reads rather than one mutable shared file cursor. The Windows-specific behavior must still be exercised on Windows; portable parser tests do not establish native reparse-point semantics. The implementation is in [filesystem.cpp](../src/filesystem.cpp), with common request policy in [runtime.cpp](../src/runtime.cpp).

Windows publication uses `FileRenameInfoEx` replacement with POSIX semantics so an existing native response handle can finish reading the old file while later opens see the new one. It requires a filesystem that supports that operation; local NTFS is the initial writable-storage qualification target. The host does not emulate replacement by removing the target first, and it does not broaden readers to permit in-place writes. Ancestor directory handles request traversal and attributes and continue to deny deletion/rename of the directory during access. Microsoft's [rename documentation](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information) explains both the old-handle semantics and the directory access combination.

Writes replace one bounded file. They do not form a multi-file transaction, cloud-save operation, power-loss durability guarantee or automatic recovery scheme. Once replacement commits, cancellation cannot reverse it. Native cancellation also races admission: an identity not yet active can return `requested: false`. Applications requiring a saved-state guarantee must wait for successful completion and define their own save-format recovery policy.

## Profiles, storage and lifecycle

The application owns conventional `%LOCALAPPDATA%/ExoJS/<id>/saves`, `config`, `cache` and `logs` locations. These are separate from the installed application. The persistent browser profile is `browser/profile`; IndexedDB and browser caches retain their normal origin storage lifetime. Ordinary shutdown does not remove that profile.

A native mutex and WebView2 exclusive-profile access reject a simultaneous second instance of the same application identity. Different identities have independent roots and process groups. Future multiple windows or multi-instance tools need an explicit ownership extension rather than sharing a directory accidentally. A browser-storage reset must wait until the owning process group has exited; it must never erase another application's profile.

Application shutdown is cooperative through `exo:shutdown`, allowing ordinary `Application.destroy()` cleanup and an acknowledgement. The host then cancels work, closes the controller and observes its browser process. Log entries distinguish browser closure from observed browser exit. A late initialization callback, renderer failure, active I/O and teardown timeout are mandatory Windows tests. A forced termination is a failed lifecycle cell, even when the test harness successfully removes the failed child tree afterward.

Environment/controller/bootstrap work has a 30-second startup deadline. The first shutdown request starts a separate 10-second failure deadline that also applies while initialization or I/O is pending. A responsive native UI pump is required to service these timers. On timeout, `host.shutdown-timeout` records initialization/request/ownership/exit state; the host attempts termination only through its recorded owned browser handle and exits with code 75 rather than hanging indefinitely in a worker join. Missing browser identity is not proof of process exit. Cleanup of descendants in these faults must be measured on Windows and is not represented as a clean shutdown guarantee.

Release manifests cannot be converted into development profiles through command-line overrides. Remote debugging, developer tools, GPU diagnostic flags and timed test exit are nonrelease facilities. The host clears supported ambient WebView2 launch/debug environment overrides and checks the actual Fixed Version browser image location before navigation. Registry policy and local administration still require explicit qualification: inspect the real process arguments and listening interfaces, rather than assuming a manifest proves them. Microsoft's [environment creation reference](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl) documents these configuration sources.

## Dependency provenance and redistribution

[dependencies.lock.json](../dependencies.lock.json) binds the official Fixed Version CAB to a SHA-256, byte length, version and architecture. It also binds the complete extracted runtime to a canonical inventory hash. Acquisition validates the downloaded CAB before extraction and the extracted files before staging. Portable packaging validates the same chain, copies every required runtime file and hashes copied content. The build SDK and static loader have independent pins in [WebView2.cmake](../cmake/WebView2.cmake).

These are packaging integrity checks. The host verifies its supported browser minimum and requested executable location at startup; it does not hash nearly a gigabyte of browser files on every launch. The live browser version is recorded in diagnostics. An artifact receipt is neither an Authenticode signature nor evidence that a package ran successfully on Windows.

Preserve the vendor runtime directory, Microsoft notices, SDK/loader terms, the JSON library license, ExoJS license and application asset notices. The Fixed Version directory includes `show_third_party_software_licenses.bat`, which displays vendor credits on Windows. The publisher must archive and review the applicable Microsoft download terms for the exact shipping runtime; an old third-party copy is not the authoritative release record. [Microsoft's distribution documentation](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) specifies full runtime inclusion and the Windows 10 AppContainer ACL requirements.

CEF Windows packages retain the official sandbox bootstrap, CEF license and Chromium credits. Staging verifies the pinned resource tree and pairs the bootstrap with the client DLL by executable basename. Electron comparison dependencies remain outside production output. A framework or host license does not grant rights to optional proprietary codecs, Store SDKs or separately licensed game assets.

## Browser update procedure

Bundled Fixed Version does not receive Evergreen updates automatically. The application publisher owns timely replacement. This responsibility applies even when ExoJS engine source has not changed. [Microsoft's runtime distribution comparison](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version) describes the difference.

1. Review the upstream runtime release and security notices. Select an official artifact for each supported architecture and retain the metadata that identifies its source.
2. Download it in full, record the archive digest and byte length, inspect its complete file inventory, and update the extracted-tree digest. Check changed license/notice files and required runtime components.
3. Keep SDK and runtime versions separate. Change the build SDK only when required or deliberately qualified; do not infer actual engine capabilities from the SDK package number.
4. Build Debug and Release from a clean committed source tree. Run native policy, filesystem, stream and cancellation tests plus TypeScript contract and artifact tests.
5. Execute the offline content/lifecycle lane and the physical WebGL2/WebGPU consumers on each admitted Windows target. Review failed tests, driver changes, resource-loading differences and presentation regressions before promotion.
6. Preserve the previous qualified generation and its evidence. A rollback must account for the security defects being reintroduced and any application/browser storage schema changes.
7. Sign the final publisher-owned binaries and package only through the authorized distribution process. Recheck signatures after customization and test the actual signed/installable artifact where that claim is required.

Security patches should not wait for unrelated renderer features. Conversely, an available upstream update does not justify silently changing a pinned runtime underneath a benchmark or release qualification. Every evidence set records what actually executed.

## Future security and platform extensions

The update boundary separates native host, browser runtime, executable web application and data-only content. Stage and authenticate a new generation outside active roots. Native/browser/application replacement normally activates on restart. Data-only activation must respect ExoPack's logical identities and live readers; mounting content must not execute scripts implicitly.

Future key providers should expose narrow operations and opaque key references through standard operating-system or cryptographic APIs. They must not send secrets to logs or create custom cryptographic primitives. Store entitlements, achievements and Cloud Saves belong in optional native adapters with their own initialization, callback and teardown tests. No Store SDK is a current runtime prerequisite.

Steam Overlay, Steam Deck, Windows ARM64, native Linux and macOS, installers, signed distribution, automatic updates and commercial licensing remain separate qualification work. Their future interfaces are described in [platform-contracts.md](platform-contracts.md); the presence of extension points is not a compatibility result.
