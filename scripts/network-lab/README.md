# Undertow · ExoJS Network Lab

Steer two submarines onto separate gold rings and stay there together for a second. Each pair lights the next two beacons. A third or fourth pilot can take over either ring. The server owns the score, movement limits, target layout and charge time.

## Run locally

From the repository root with Node 24 and the pinned pnpm version, run the following commands.

```sh
pnpm bootstrap
pnpm network:lab
```

Open [the reef](http://127.0.0.1:8787/) and choose **Open second pilot**. Keep the two windows visible. Click or tap a destination, or steer with WASD or the arrow keys. Use **Disconnect** followed by **Reconnect** to join as a new pilot. Closing the server with Ctrl+C ends the session.

The simulation controls affect **outgoing targets in this window only**. They apply seeded random loss before sequencing, then one-way delay with symmetric jitter, clamped to zero and FIFO order. At most 20 samples wait for dispatch. A sample dropped here never enters the WebSocket. The display shows server tick, presentation tick, acknowledged/sent sequences, queued and discarded samples, socket bytes waiting to send and discarded stale snapshots. A 100% setting eventually trips the idle timeout. A throttled background tab can also lose its connection.

[Client](client.ts) · [Authority and listener](server.ts) · [Rules and codecs](game.ts) · [Canvas presentation](scene.ts). This standalone two-window example requires a listener, so it runs outside the static Playground. The server bundles the browser module once on startup. Restart after editing.

## First session

The provisional entry point is `@codexo/exojs/network`. The built package has no network imports from the root, rendering or spatial entry points. Browser clients use the platform WebSocket. The lab uses the workspace's development dependency `ws` for Node. Bring your own listener in a deployed game.

Run this example with the built package in an ESM project. Both endpoints use the same validated codec. The server accepts direction only and advances position once per tick.

```js
import { MemoryConnection, NetworkClient, NetworkServer } from '@codexo/exojs/network';

const number = {
  encode: x => x,
  decode(x) {
    if (!Number.isSafeInteger(x)) throw new Error('Expected integer');
    return x;
  },
};
const protocol = {
  version: 1,
  input: {
    ...number,
    decode(x) {
      if (Math.abs(number.decode(x)) > 1) throw new Error('Bad direction');
      return x;
    },
  },
  snapshot: number,
};
const [local, remote] = MemoryConnection.pair();
const server = new NetworkServer(protocol);
server.accept(remote);
const client = new NetworkClient(local, protocol);
let position = 0;
const step = (tick, players) => {
  position += players[0]?.input ?? 0;
  return position;
};
client.poll(0);
server.advance(0, step);
client.poll(0);
client.send(1);
server.advance(100, step);
client.poll(100);
console.log(client.latest); // tick 3, acknowledged 1, value 3
console.log(client.sample(2.5, (a, b, t) => a + (b - a) * t)); // 2.5
client.close();
server.close();
```

For separate processes share the protocol and replace the pair. In the browser, construct the client with an owned socket and call `poll(elapsedMs)` on each frame. Observe `state` before sending.

```ts
import { NetworkClient, WebSocketConnection } from '@codexo/exojs/network';
import { protocol } from './game.ts';

const lifetime = new AbortController();
const socket = new WebSocket('wss://game.example/play');
const client = new NetworkClient(new WebSocketConnection(socket, { signal: lifetime.signal }), protocol);
// Call lifetime.abort() to cancel even during the handshake.
```

On the server, after admission, call `server.accept(new WebSocketConnection(ws))` on each accepted socket. See [server.ts](server.ts) for the complete timer, upgrade, size limits and shutdown path. Socket construction errors such as invalid URLs throw synchronously. Asynchronous failures close the connection. Inspect `reason` locally. The remote side may see only a disconnect.

## Time, ownership and delivery

- Give each connection to exactly one server or client. Pump it from one non-reentrant owner. The transport queues incoming text and exposes its state. No library timers, reconnect loops or global registrations run in the background. Use monotonic elapsed milliseconds. Close the client, server and your listener separately.
- The server admits up to four endpoints including pending joins. It assigns increasing IDs after an exact positive integer version match. A fresh client starts at sequence zero. Rejoining creates a fresh identity and history. No resume token or identity persistence exists.
- Each `advance` drains input before stepping ExoJS's fixed accumulator. At 30 Hz by default, at most five steps run per pump. Excess whole steps are discarded. The callback receives only current peers, with the most recent validated control, its sequence and the tick at which it was read. The actor list is rebuilt from live peers. Multiple commands cannot buy extra simulation turns. The lab stops following a target after 12 ticks without input. Send controls periodically even at rest. Both sides default to 10 seconds of silence before expiry, checked on pump.
- The ordered JSON frames are `["hello",version]`, `["welcome",version,id,hz]`, `["input",sequence,payload]` and `["state",tick,ack,payload]`. Require contiguous input sequences starting at one. Acknowledgement covers the latest command available to that simulation step. Intermediate controls can be superseded. Do not model one-shot purchases or other durable events as held controls. Codecs supply JSON-safe payloads, validate unknown input and throw on invalid data. Errors in local simulation and encoding are application errors and propagate to the owner.
- Treat decoded snapshots as immutable. The client keeps 32 ascending ticks, ignores stale ones and clamps outside history. The lab advances a fractional presentation clock using the negotiated rate, bounded to the last four ticks. It interpolates matching actor IDs. The server never uses the display clock. Prediction can later retain unacknowledged controls and replay them against the local actor after a snapshot. There is no prediction here.
- The raw `NetworkConnection` contract requires reliable ordered traffic. Check `latest` before requesting optional lossy delivery. The memory pair can drop every Nth latest message deterministically. WebSocket always reports false and refuses latest sends. The session protocol uses only ordered frames. A future WebTransport adapter would need explicit channel negotiation, packet size checks and tick-based stale rejection before moving snapshots off the ordered stream.
- Default ceilings are 16 KiB UTF-8 per frame, 64 received frames per endpoint and 64 KiB of outbound WebSocket buffering. Raw sends return false on rejection. A rejected session write closes that peer. The receiving WebSocket adapter closes on binary, oversized or overflowing traffic. Browser receive buffering before delivery is outside this bound. Enforce a frame limit at the listener too.

## Deployment and limits

Keep the lab on loopback. For a trusted remote test, put an authenticated TLS reverse proxy in front of `127.0.0.1:8787`, set `LAB_ORIGIN=https://game.example` to the exact public origin without a trailing slash and serve the page over HTTPS. Forward the original Origin header, HTTP/1.1 Upgrade and Connection headers for `/play`. The page selects WSS on HTTPS. Route all peers to the same process. Configure proxy idle timeouts and deny unrelated routes. Validate the public certificate and test reconnect through the proxy.

The lab checks browser origin and path. Origin is forgeable outside browsers. There is no account authentication, authorization or abuse protection beyond local bounds. Before public exposure authenticate the upgrade, authorize room membership, enforce per-user connection and message rates and budget handshake resources. Never accept client positions, scores, claimed IDs or elapsed time. See the [OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html) and [browser WebSocket limits](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket).

Packaged CEF uses [a restrictive connect-src](../../native/runtime/src/runtime.cpp) and [intercepted resource requests](../../native/runtime/cef/resource_handler.hpp). Its [packaged profile](../../native/runtime/docs/security-and-maintenance.md) has no multiplayer origin grant. Leave it isolated. A separately reviewed, narrow WSS origin capability and native tests are prerequisites for packaged play.

## Reproduce the checks

```sh
pnpm exec vitest run --project=exojs test/network
pnpm exec playwright install chromium
pnpm exec tsx scripts/network-lab/check.ts
```

The browser check starts its own loopback server on port 18787 and records desktop and compact clients under `.workspace/visual-review/current/network`. It checks scoring under artificial impairment and a new identity on rejoin. Local checks cover neither public WSS infrastructure nor WAN latency, device performance, native hosts or hostile traffic at scale.

Follow-up packages can qualify authenticated WSS admission and operational limits, add local prediction with reconciliation, then evaluate WebTransport with a negotiated latest channel. Treat native permissions as an independent host change.
