# ExoJS native desktop runtime

This is the optional post-v0.22 desktop runtime source and qualification workspace. The Windows target is a C++ Win32 host over windowed WebView2. Portable distributions bundle a pinned Fixed Version Runtime and ordinary built web content. Core ExoJS has no native dependency or runtime import.

The implementation is under qualification. A native build, software content test, physical GPU run, signed distribution and Store compatibility are separate evidence classes. See the [qualification plan](docs/qualification-plan.md) and the eventual exact-head qualification record before using a distribution as a released runtime.

## Architecture and integration

- [Browser-host research](docs/research.md): CEF, WebView2, Electron, Tauri/WRY and relevant alternatives, using primary sources.
- [Architecture decisions](docs/decision.md): Windows backend, local content origin, optional package boundary and presentation policy.
- [Platform contracts](docs/platform-contracts.md): filesystem, native requests, deployment manifest, ExoPack/CLI/security/Store boundaries and licensing.
- [Qualification plan](docs/qualification-plan.md): required consumers, measurement boundaries and Windows/RTX acceptance.
- [Windows hardware handoff](docs/windows-handoff.md): prepared build, artifact, comparison and manual qualification workflow.
- [Security and maintenance](docs/security-and-maintenance.md): enforced trust boundaries, dependency provenance and browser security updates.

The executable launches `application.json` beside itself by default. `--app PATH` selects another deployment manifest. Release manifests require a complete bundle-local Fixed Runtime. Development manifests can explicitly choose Evergreen and launch `--url http://localhost:5173`. `--devtools`, `--debug-port PORT`, `--gpu-diagnostics` and timed test exit are nonrelease facilities. The host rejects arbitrary browser flags and remote application navigation.

One process owns one application window and an exclusive persistent browser profile. A second process with the same application ID fails clearly; different application IDs can run independently. Browser IndexedDB and caches persist across launches. Native saves, configuration and content caches use separately authorized directories below LocalAppData/ExoJS/application-id. The installed content directory is read-only.

## Contributor builds

Windows needs Visual Studio 2022 C++ tools, a Windows 10/11 SDK, CMake 3.24 or newer and an x64 build shell. CMake downloads only the exact pinned WebView2 SDK and JSON header and verifies SHA-256. These are contributor dependencies; neither Node.js nor CMake is a player dependency.

```powershell
cmake -S native/runtime -B .workspace/runtime/windows -A x64
cmake --build .workspace/runtime/windows --config Release --parallel 2
ctest --test-dir .workspace/runtime/windows -C Release --output-on-failure
cmake --install .workspace/runtime/windows --config Release --prefix .workspace/runtime/host-windows-x64
```

The host build is separate from the roughly 985 MB complete Fixed Runtime. Acquire and verify that runtime using the committed dependency lock:

```powershell
pwsh -File native/runtime/tools/acquire-runtime.ps1
```

For offline contributor builds, supply the already verified SDK/header paths accepted by CMake and an existing CAB to the acquisition script. Do not remove runtime files based only on whether one sample application starts.

The shared native core also builds on Linux for file/protocol correctness tests. This is not a Linux desktop-host support claim:

```sh
cmake -S native/runtime -B .workspace/runtime/build -DCMAKE_BUILD_TYPE=Debug
cmake --build .workspace/runtime/build --parallel 2
ctest --test-dir .workspace/runtime/build --output-on-failure
node --experimental-strip-types --test native/runtime/typescript/test/*.test.ts native/runtime/tools/tests/*.test.ts
```

The Linux-only `exo-runtime-test-server` is a bounded loopback test adapter over the actual C++ resource service. Windows production uses resource interception and opens no local listening socket. The test adapter is not distributed to players.

## Optional application contract

The private source package in `typescript/` has no side effects and performs no network request unless a native marker or explicit development endpoint exists. Applications can connect when they need native services:

```ts
import { connectDesktop } from '@codexo/exojs-runtime-contracts';

const desktop = await connectDesktop();
if (desktop) {
  const file = await desktop.openFile('content', 'world/region-data.bin');
  try {
    const header = await file.read(0n, 64);
    // Pass source bytes to an application decoder; ExoPack content uses AssetPack directly.
  } finally {
    file.close();
  }
  desktop.onShutdown(() => app.destroy());
}
```

The package is unpublished while the protocol and Windows implementation are qualified. The example is an integration contract, not an instruction to install an available npm release. File bytes use binary fetch/Range; small explicit controls use JSON. Installed `.exopack` files are consumed through the existing browser `AssetPack` range reader and `Loader.mount()`: the native resource service supplies the ExoPack MIME type, `Accept-Ranges`, a strong `ETag` and version-bound `If-Match` checks instead of parsing or owning ExoPack identities, decoding, encryption or resource lifetime. Project builds produce those packs through the existing `exo assets pack` / Vite asset pipeline. Native request cancellation is negotiated as a capability; an atomic write that has already committed cannot be undone by cancellation.

## Scope and distribution

The initial packaged security profile permits local content, Blob resources and data assets, while remote API/CDN/network allowlists remain future manifest work. Application entry points still construct and destroy their own ExoJS `Application`. The native host does not select scenes or replace the engine's backend lifecycle. Hardware and browser feature availability remain dynamic facts.

CEF is a separate comparison target using the official Windows sandbox bootstrap and client DLL. Electron is an isolated comparison control. Neither is a mandatory production dependency. Linux, macOS, Steam Overlay, installers, signatures, updaters and Store SDK integrations are not advertised as qualified by this source implementation.

No package publication, release creation, merge, installer trust or signing is implied by a successful native build.
