# Undertow · ExoJS Network Lab

Steer two submarines onto separate gold rings and stay there together for a second. Each pair lights the next two beacons. A third or fourth pilot can take over either ring. The server owns the score, movement limits, target layout and charge time.

## Run locally

From the repository root with Node 24 and the pinned pnpm version, run the following commands.

```sh
pnpm bootstrap
pnpm network:lab
```

Open [the reef](http://127.0.0.1:8787/) and choose **Open second pilot**. Keep the two windows visible. Click or tap a destination, or steer with WASD or the arrow keys. Use **Disconnect** followed by **Reconnect** to join as a new pilot. Closing the server with Ctrl+C ends the session.

Choose **Test boost** from rest to see the server deny extra thrust. A coral ring marks the correction. Toggle **Prediction on / off** to exchange the solid pilot and the dashed comparison outline. Open **Compare response & tune latency** to change the outbound delay and jitter (initially 180 and 30 ms). These controls affect only this window. [LabLink](link.ts) skips seeded control samples before sequencing and holds up to 64 outgoing frames in FIFO order with symmetric jitter and nonnegative delay. No ordered WebSocket messages are deliberately lost. At 100% sample loss the server eventually times out. A throttled background tab can also lose its connection.

[Client](client.ts) · [Authority and listener](server.ts) · [Rules and codecs](game.ts) · [Canvas presentation](scene.ts). This standalone two-window example requires a listener, so it runs outside the static Playground. The server bundles the browser module once on startup. Restart after editing.

## Undertow III · The airlock

Open [the airlock](http://127.0.0.1:8787/lock) after starting the same listener. One page contains two independent WebSocket clients with separate prediction histories, observed states and simulated outbound delays. Change transport to start a fresh in-memory session. The source selector below the views shows the TypeScript used to build the lab.

- Open the door on A. Cut power on B while the door is open. The server rejects the request. Add a late joiner and check all three door revisions.
- Toggle together. Both requests cite the same revision. The first valid request wins. The second receives a stale result. With the door closed, turn off the breaker to block opening.
- Tap the water or focus the canvas and use the arrow keys. Swim more than 320 units from the center to lose access. Disconnect one pilot, change the door and reconnect. The new pilot receives the current devices and a fresh ID. Reset starts a new room.

### Replicate selected objects

Use a discriminated state union for multiple object kinds. Supply a separate intent codec. Both codecs use JSON-compatible values and validate without side effects. Keep application state immutable and deterministic across a round trip. The lab's [complete schema and reducer](lock.ts) use a two-element tuple for each device. Here is a single-door version using the existing movement protocol and a game-provided permission check.

```ts
import { NetworkAuthority, NetworkClient, NetworkReplica, type NetworkSchema, NetworkServer } from '@codexo/exojs/network';

type Door = { isOpen: boolean };
const schema: NetworkSchema<Door, 'toggle'> = {
  version: 1,
  state: {
    encode: door => door.isOpen,
    decode(value) {
      if (typeof value !== 'boolean') throw new Error('Bad door');
      return { isOpen: value };
    },
  },
  action: {
    encode: intent => intent,
    decode(value) {
      if (value !== 'toggle') throw new Error('Bad intent');
      return value;
    },
  },
};

// Server. Allocate a fresh epoch per server lifetime.
const objects = new NetworkAuthority(schema, {
  epoch,
  decide(player, door, intent, tick) {
    if (intent === 'toggle' && canUse(player, door.id, tick)) return { isOpen: !door.state.isOpen };
    return undefined;
  },
});
const server = new NetworkServer(protocol, { replication: objects });
const doorId = objects.spawn({ isOpen: false });

// Client. Discover IDs from the baseline or associate them with game-level keys.
const replica = new NetworkReplica(schema);
const client = new NetworkClient(connection, protocol, { replication: replica });
const detach = replica.observe((id, door) => {
  if (door) drawDoor(id, door.state.isOpen);
  else removeDoor(id);
});
// After admission and object discovery, in an interaction handler
replica.request(doorId, 'toggle', result => showReceipt(result));
```

Register one observer to dispatch by ID for a large scene. For an individual panel, subscribe in the component's onAttach hook and call detach in onDetach. The [tested component](../../test/network/replication.test.ts) works on SceneNode and Node3D. Neither scene parentage nor visibility grants ownership. Only the server can set, spawn or despawn. Passing a current player ID to spawn assigns lifetime ownership and removes the object on departure. The default owner is zero and survives departures. Decide separately whether an owner, teammate or any player may act.

Keep smooth state in the existing tick snapshot. [The two views](views.ts) use NetworkPrediction for the local submarine and NetworkClient.sample for remote positions. Apply device state directly on receipt. The moving hatch is a presentation effect. Never replay a toggle from a movement reducer. NetworkPrediction retains exclusive control of the client pump and movement sequence.

### Ordered delivery and bounds

- Both sides opt in. The hello negotiates the movement mode and schema version in addition to the protocol version. A fresh positive server epoch and a fresh player ID identify each replication stream. Do not reuse a client, replica, predictor or outstanding request after reconnect.
- Admission sends live objects in ID order. Each server advance publishes changed objects even without a simulation step. Multiple writes before publication coalesce to the latest whole object. Equal encoded values produce no delta. IDs only increase. Each changed value increments its object revision. Old batches and revisions are ignored. Gaps on the ordered stream close the session. Reconnect for a fresh baseline.
- Requests carry an observed revision and their own contiguous sequence. The synchronous reducer receives the session-assigned player ID and the last completed tick before simulation. It must be pure and return a replacement or undefined. The server never takes a client state or claimed player ID. Validate permissions, distance and game rules against server state. Authenticate peers at admission in a deployed game.
- A true request return queues a receipt. The server acknowledges accepted, denied, stale and limited actions independently of movement. A receipt can precede its delta. A duplicate latest request repeats the cached result. Older duplicates are ignored. A sequence gap disconnects. Pending callbacks get closed on shutdown, which leaves the remote outcome unknown. Check the new baseline before issuing fresh intent.
- Defaults are 1024 live objects, 2048 UTF-8 bytes per encoded state or intent, 16 pending requests per client and four requests per peer per tick. Over twice that rate closes the peer. Keep each row and its envelope within transport limits. Batches target the default 16 KiB frame limit. Provision the inbox and high-water mark for the whole initial burst. A failed send closes the affected peer. There is no background retry or unbounded backlog.
- Run `node --conditions=@codexo/exojs-source --import tsx scripts/network-lab/traffic.ts` to measure 1024 objects with 2 and 4 clients at 20 Hz. After 200 warmup ticks it measures 1000 ticks, with 0, 4 and 64 changes per tick. Bytes cover both directions of application frames, excluding transport headers. Object bytes isolate the ordered batches. CPU includes the server, movement, clients and byte accounting in one process. Timing is diagnostic.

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

## Predict one local actor

Start with the same validated `protocol` from the first session. Change the version on both ends and opt into step commands. The following ES module code replaces the example from `MemoryConnection.pair()` onward. Add `NetworkPrediction` to the import.

```js
const stepped = { ...protocol, version: 2, inputMode: 'step' };
const [local, remote] = MemoryConnection.pair();
const server = new NetworkServer(stepped, { tickRate: 20, commandCapacity: 32 });
server.accept(remote);
const client = new NetworkClient(local, stepped);
const move = (position, direction) => position + direction;
const prediction = new NetworkPrediction(client, {
  capacity: 32,
  select: position => position,
  step: move,
  distance: (before, after) => Math.abs(before - after),
  present: (current, before, after, ms) => current + (before - after) * Math.max(0, 1 - ms / 100),
});

let position = 0;
const turn = (tick, players) => {
  const direction = players[0]?.input ?? 0;
  // Only the authority knows the gate is closed on tick 2.
  if (tick !== 2) position = move(position, direction);
  return position;
};
prediction.advance(0); // hello
server.advance(50, turn); // welcome and first world
prediction.advance(100, () => 1); // two steps ahead
console.log(prediction.current, prediction.pending); // 2, 2
server.advance(50, turn); // consume and reject the first move
prediction.advance(0); // restore 0, replay the second move
console.log(prediction.current, prediction.visible, prediction.replayed); // 1, 2, 1
server.advance(100, turn);
prediction.advance(100); // poll without sending
console.log(prediction.current, prediction.visible, prediction.pending); // 1, 1, 0
prediction.close();
server.close();
```

[Undertow's shared mission and reducer](game.ts) show the multi-actor version. The selector extracts the local actor by server ID. The input codec accepts a bounded target and a boolean boost request. Only the server chooses speed, spawn, charge and score. This mission disables boost, so the server consumes the request at normal thrust. A rejected action must still advance the acknowledgement. Invalid payloads instead close the offending connection.

### Two clocks and one owner

1. Give the predictor exclusive ownership of an unused step-mode client. Call `prediction.advance(frameMs, sample)` once per frame. Read `client.latest` and `client.sample(...)` freely. Never call `client.send` or `client.poll` separately. The negotiated rate drives the same five-step fixed accumulator on each side, without assuming matching frame phases. The client starts from its first world. Return `undefined` to skip a command. Keep live connections active with periodic valid input.
2. Keep inputs, selected state and snapshots immutable. Supply canonical inputs that survive codec round trips, including quantization. Return a new local state from a pure `step(state, input, sequence)`. Share rules, rounding and any seeded randomness. Never depend on wall time, side effects, a mutable scene or a guessed server tick. A single input represents one fixed turn. Idle turns must not require predicted commands. The server may apply additional constraints. External contacts, other players, nondeterministic physics, changing obstacles and unsynchronized random events can still cause corrections. Predict only reproducible state. Leave irreversible effects to the authority.
3. On each poll the newest valid world subsumes earlier ones. Drop the acknowledged prefix, select fresh state even when the ack is unchanged, and replay the pending suffix exactly once in order. `current` changes immediately. By default `visible` snaps to it. An optional pure `present` uses the latest nonzero correction and its age for drawing. A later correction replaces that offset. Decay it to zero or snap for teleports. Never feed it into simulation.
4. Sample remote actors separately in server ticks. Undertow uses a fractional cursor up to four ticks behind the latest snapshot, clamped to history. Only matching remote IDs are interpolated. The local actor bypasses that delay in both modes. Keep authoritative scores on the latest server clock.
5. The connection is the epoch. Close the predictor and discard simulated queues, timers and UI state before creating a new connection, client and predictor. Never move a pending suffix between sessions, even if an ID repeats after a server restart.

### Limits and measurements

Step mode uses `["hello",version,"step"]` and rejects a held-mode mismatch. All other frame layouts stay the same. The server drains ordered frames into a FIFO of at most `commandCapacity` per peer (default 64). Each turn consumes at most one, retaining its original receipt tick. Empty turns expose undefined input and retain the last ack. Late contiguous commands wait their turn. Bursts can increase queueing delay until idle turns drain the backlog. Gaps, duplicates, reordered commands and overflow disconnect only the offending peer. Sequence zero means no commands. Safe integer counters never wrap. Reconnect before exhaustion. A newer snapshot cannot regress the ack, acknowledge unsent input or advance by more commands than elapsed ticks. Duplicate and stale ticks are ignored. Full prediction history (default 64) pauses sampling without sending or evicting any commands. Monitor `stalls` and size both budgets for the expected round trip.

`correction` measures distance between the old and rebased simulation **after** replay. `replayed` counts those reducer calls, `pending` includes new commands from the current frame. `rttMs` samples the newest newly acknowledged command from submission to poll, including simulated delay, queueing, server tick and frame scheduling. It is not a transport ping. The lab records pointer or key handling to the first changed local position drawn by each path, before display scanout. Start from rest. Both positions use identical inputs, acknowledgements and network conditions. The toggle selects which path draws the solid pilot. The other path runs as a dashed outline, so this measures responsiveness without comparing CPU cost.

## Time, ownership and delivery

- Give each connection to exactly one server or client. Pump it from one non-reentrant owner. The transport queues incoming text and exposes its state. No library timers, reconnect loops or global registrations run in the background. Use monotonic elapsed milliseconds. Close the client, server and your listener separately.
- The server admits up to four endpoints including pending joins. It assigns increasing IDs after an exact positive integer version match. A fresh client starts at sequence zero. Rejoining creates a fresh identity and history. No resume token or identity persistence exists.
- Each `advance` drains input before stepping ExoJS's fixed accumulator. At 30 Hz by default, at most five steps run per pump. Excess whole steps are discarded. In default held mode the callback receives only current peers, with the most recent validated control, its sequence and the tick at which it was read. The actor list is rebuilt from live peers. Multiple commands cannot buy extra simulation turns. The default example expires held targets after 12 ticks in its game rules. Send controls periodically even at rest. Both sides default to 10 seconds of silence before expiry, checked on pump.
- The default held-mode ordered JSON frames are `["hello",version]`, `["welcome",version,id,hz]`, `["input",sequence,payload]` and `["state",tick,ack,payload]`. Require contiguous input sequences starting at one. Acknowledgement covers the latest command available to that simulation step. Intermediate controls can be superseded. Do not model one-shot purchases or other durable events as held controls. Codecs supply JSON-safe payloads, validate unknown input and throw on invalid data. Errors in local simulation and encoding are application errors and propagate to the owner.
- Treat decoded snapshots as immutable. The client keeps 32 ascending ticks, ignores stale ones and clamps outside history. The lab advances a fractional presentation clock using the negotiated rate, bounded to the last four ticks. It interpolates matching actor IDs. The server never uses the display clock.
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
node --import tsx scripts/network-lab/check.ts
node --conditions=@codexo/exojs-source --import tsx scripts/network-lab/measure.ts
```

The browser check starts its own loopback server on port 18787 and records desktop and compact clients under `.workspace/visual-review/current/network`. It checks scoring under artificial impairment, 12 paired first-motion probes, a denied boost and a new identity on rejoin. The deterministic memory run reports nearest-rank percentiles across 100 departures per condition, with a denied boost every fifth departure and 10 ms render frames. It asserts final convergence and reports the peak reconciliation per departure. Local checks cover neither public WSS infrastructure nor WAN latency, device performance, native hosts or hostile traffic at scale.

Follow-up packages can qualify authenticated WSS admission and operational limits, then evaluate WebTransport with a negotiated latest channel. Treat native permissions as an independent host change.
