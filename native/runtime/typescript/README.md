# Optional desktop contracts

This private, unpublished module exposes native services without adding native code or dependencies to `@codexo/exojs`. Imports have no side effects. An ordinary browser returns `null` from `connectDesktop()` without a network request. A trusted host injects a protocol marker in its authorized main document; the host independently checks origin, path, method and manifest permissions on every request.

```typescript
import { connectDesktop } from './native/runtime/typescript/src/index.ts';

const desktop = await connectDesktop();

if (desktop !== null) {
  const source = await desktop.openFile('content', 'world/region-data.bin');

  try {
    const data = await source.read(5n * 1024n ** 3n, 4096);
    // Hand data to the existing browser content reader or application decoder.
  } finally {
    source.close();
  }
}
```

The explicit `endpoint` option accepts the packaged origin or a loopback HTTP origin with an explicit port. It is useful for independent native resource tests; it does not authorize an origin at the host. Arbitrary remote endpoints, credentials and endpoint paths are rejected. The marker is discovery information, not a secret or an authorization credential.

## Ownership and bounds

`openFile(root, path)` obtains a 64-bit size with HEAD. A source supports `read(offset: bigint, length: number, signal?)` and `close()`. Each read is an independently validated ranged fetch, returns exactly the requested bytes, and never converts bulk data to JSON or base64. Empty reads at EOF do not dispatch. Ignored ranges, different sizes, truncated bodies and oversized bodies reject.

The source is size-bounded, not an immutable snapshot. The host opens fresh response handles. Replacing a file with different bytes of the same size is not detected. Content and update tooling should use immutable versioned files while readers remain open. No asset identity, compression, ExoPack format or content ownership model is introduced here.

The initial host permits 16 MiB per read, 4 MiB per write and eight concurrent requests. The client holds an active slot until the body finishes and permits 64 queued operations by default. `maxQueuedRequests` can reduce that allowance. Writes snapshot caller bytes once before dispatch so queued writes cannot observe later caller mutations; each queued write therefore retains up to its bounded payload size.

`close()` cancels the source's pending work. `dispose()` cancels a client's queued and active work. A pre-aborted or canceled queued operation never dispatches. Once the host advertises `capabilities.cancellation`, dispatched requests carry unique identifiers; abort sends an independent, bounded cancellation message outside the data queue. The handshake does not assume this optional service exists. Cancellation remains best-effort until the native stop request is received, and it cannot undo a write already committed atomically. No zero-copy behavior is claimed.

## Storage and controls

The read-only `content` root refers to installed application content. `saves`, `config` and `cache` are separate application user-data roots and require explicit manifest capabilities. Paths are portable relative paths. Traversal, encoded separators, drive paths, alternate streams, Windows device aliases and invalid UTF-8 representations are rejected by both client validation and the authoritative native root resolver.

```typescript
if (desktop?.environment.capabilities.files.saves) {
  await desktop.writeFile('saves', 'slots/one.json', new TextEncoder().encode(JSON.stringify({ score: 42 })));
}

desktop?.onShutdown(async () => {
  await app.destroy();
});
```

The shutdown helper acknowledges completion only after teardown resolves. Do not call `desktop.dispose()` inside that callback before the acknowledgement is sent. A teardown failure produces an `exo:shutdown-error` event and does not acknowledge success. A normal standalone browser teardown can instead destroy the application and dispose its optional client explicitly.

`setFullscreen(true)` requests borderless fullscreen when permitted; it does not promise exclusive display modes or VSync control. `quit()` requests cooperative exit. These methods use explicit control messages; no command execution or generic native invocation API exists. Input and rendering remain browser-native and require no per-frame bridge messages.

## Capabilities and specialization

`environment` is an immutable record of host identity, browser version, profile, available native services, request limits and the configured rendering requirement. Actual WebGL2/WebGPU availability, device limits and adapter identity remain dynamic engine checks. See the [consumer implementation](../consumers/src/main.ts) for enforcement of an application requirement before ordinary `Application` initialization.

The [specialization adapter](../tools/specialization.ts) defines optional build constants for a future unified CLI. Its executable proof removes every native-contract byte from the browser variant while retaining dynamic hardware validation. It does not claim that existing engine rendering backends have been specialized by this assignment.

```sh
pnpm exec tsc --noEmit -p native/runtime/typescript/tsconfig.json
node --test native/runtime/typescript/test/desktop-runtime.test.ts
```

Tests cover protocol negotiation, caller permissions, 64-bit ranges, body bounds, cancellation, backpressure, write ownership and shutdown ordering. Real native HTTP tests and portable artifact verification are described in the [tooling guide](../tools/README.md). Windows execution and physical GPU qualification are separate gates.
