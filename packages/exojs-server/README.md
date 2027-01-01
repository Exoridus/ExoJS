# Dedicated sessions

Run a game, an editor or another shared state machine on one authoritative writer per session. The optional server package ships ESM and declarations. Core has no server dependency. Only the client entry belongs in a browser bundle. The existing `@codexo/exojs/network` exports and wire protocol stay unchanged.

## Install from a checkout

Use Node 24 and the pinned pnpm. Run `pnpm bootstrap`, `pnpm build` and `pnpm network:pack --verify` at the repository root. The last command builds two optional archives, packs the matching Core, installs the three tarballs with scripts disabled in a temporary project and checks Node imports, TypeScript and a browser bundle. For your own project, pass the matching Core and server .tgz paths in `.workspace/network/` to `npm install`. Add the voice archive only if needed. These are local candidates for next. The generated manifest uses the checkout's Core version, which can still match an older release number before versioning. Use the actual matching tarballs together.

Import DedicatedServer from `@codexo/exojs-server`, listeners from `@codexo/exojs-server/node` and browser code from `@codexo/exojs-server/client`. The workspace authoring manifests stay private until a release explicitly includes the staged packages. WebSocket uses ws. Supply your HTTP/3 binding separately.

## Try it locally

Run `pnpm network:play` for [Icebound](../../tools/voice-lab/README.md), a cooperative rescue for two to four independent browsers. The smaller fixtures below isolate the individual transport features.

Use Node 24, the repository's pinned pnpm and OpenSSL 3 on PATH. From the repository root run

```sh
pnpm bootstrap
pnpm network:server
```

Open [Night Signal](http://127.0.0.1:8794/) and [the same game over WebSocket](http://127.0.0.1:8794/?ws) side by side. Take turns tapping the gold star. Both views follow the confirmed path. Tap again after seven lights to reset. Open [the mosaic](http://127.0.0.1:8794/board) and [a second editor](http://127.0.0.1:8794/board?ws) to paint together. Move a pointer to see remote cursors. The arrow keys and Enter also work. Both examples use the same [client](test/lab/app.ts) and [registration API](test/lab/schema.ts). The game and mosaic have separate clocks, capacity and state.

The lab binds TCP and UDP on loopback. It generates an ephemeral certificate and issues disposable one-hour guest credentials. Keep this setup local. Use `pnpm --filter @codexo/exojs-server lab --ws` without OpenSSL or the optional native binding. Set PORT to move the listeners.

## Register a session

Use application-owned validating codecs. Each decoder must reject invalid types, ranges and unexpected structure. A projection is the complete view permitted for its recipient. Keep private state and authorization data out of it. In this example a stable subject comes from a verified ticket, and only a member with edit access can change the total.

```ts
import { DedicatedServer } from '@codexo/exojs-server';
import type { NetworkCodec } from '@codexo/exojs/network';

const count: NetworkCodec<number> = {
  encode: n => n,
  decode(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 10000) {
      throw new RangeError('Invalid count');
    }
    return value;
  },
};

export const schema = { version: 1, intent: count, view: count, sample: count };
export const createHost = (
  verify: (ticket: string, room: string, signal: AbortSignal) => Promise<string | undefined>,
  mayEdit: (subject: string) => boolean,
) => {
  const host = new DedicatedServer({ authenticate: verify });
  host.register('counter', {
    schema,
    state: count,
    initial: 0,
    admit: subject => subject.length > 0,
    decide: (n, member, increment) => (mayEdit(member.subject) && increment === 1 && n < 10000 ? n + 1 : undefined),
    project: n => n,
    priority: (to, from) => (to.id === from.id ? undefined : 1),
  });
  return host;
};
```

Share just the schema with the browser. Pass an explicit WebSocket endpoint to permit fallback. Omit it to require HTTP/3. A connection error before sending credentials can select the secondary transport. A failed application handshake always fails the join.

```ts
import { connect, SessionClient } from '@codexo/exojs-server/client';
import { schema } from './schema.ts';

export const openCounter = async (credential: string) => {
  const wire = await connect({
    webTransport: 'https://sessions.example.org/session',
    webSocket: 'wss://sessions.example.org/session',
    fallback: () => console.info('Using the ordered WebSocket profile'),
  });
  const client = await SessionClient.join(wire, schema, { session: 'counter', credential });
  client.onView = total => console.log(total);
  client.onResult = (sequence, outcome) => console.log(sequence, outcome);
  const heartbeat = setInterval(() => client.ping(), 3000);
  client.onClose = () => clearInterval(heartbeat);
  const request = client.action(1);
  return { client, request };
};
```

Pump `host.advance(elapsedMs)` with a monotonic clock even during idle and drain. The [listener example](test/lab/serve.ts) uses an 8 ms timer. Each session runs its own fixed clock at 30 Hz by default, catches up at most five steps per pump and discards excess whole steps. A failed step stops that room. Use `host.retire(name)` to checkpoint and remove a single room. Close external simulations when retiring them. `host.metrics()` includes active and retired connections. Session counters track decisions, retries, received samples, filtering and fanout. Observe disconnect reasons through `observe` and avoid logging credentials, private state or complete frames.

### Existing ExoJS simulations

In `connected`, return `simulation.accept(connection)` for a Core NetworkServer. The hook runs before welcome and can reject admission. Start sending after the hook. Call `simulation.advance(1000 / tickRate, simulate)` from `step`, matching the two tick rates. Give `client.connection` to a new NetworkClient, with the original NetworkProtocol, NetworkPrediction and NetworkReplica. The [integration test](test/session.test.ts) exercises a stepped input, an object intent, replication and movement acknowledgement together. The ordered subchannel preserves Core's contiguous command sequences. Its escaped JSON envelope must fit the outer 16 KiB frame. Core peer IDs, simulation state, prediction history and authority epochs are separate from membership. Recreate these on reconnect and issue a new authority epoch when required. An outer checkpoint never serializes a live simulation.

## Wire and policy

| Class       | HTTP/3                               | WebSocket                                        | Application rule                                                             |
| ----------- | ------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------- |
| Ordered     | One reliable stream per direction    | Reliable TCP                                     | Join, confirmation, actions, results, clock, Core frames and projected views |
| Independent | Second reliable stream per direction | Shares TCP with ordered traffic                  | Use `read()` for an independent projected refresh. Ignore older revisions    |
| Latest      | QUIC datagram                        | Replace unsent values, then send reliably on TCP | Send expendable samples only. Ignore reordered or stale values               |

A client drops samples more than one second behind its estimated server tick, even on first contact with a sender. It also ignores duplicate and older ticks from the same sender.

The join names envelope version 2, one exact schema version, the session and the transport profile. Welcome confirms both versions and the profile. A mismatch fails closed. Bump schema version for incompatible codecs or rules. Streams carry UTF-8 JSON tuples with one lane byte and LF framing. Each stream has one lane for its lifetime. There is no cross-lane ordering guarantee. Reliable payloads including the lane byte have a 16 KiB bound. Datagrams use a conservative 1024-byte limit including the envelope. Each wire queues at most 64 writes and 64 KiB including reported socket buffers. Latest traffic gets at most half those limits. Unsent samples coalesce by source, with one write already in progress per lane. Reliable overflow closes the slow peer. A successful send means accepted for writing. The application cannot retract bytes in TCP or control internal QUIC congestion and receive windows.

The host defaults to 64 registered sessions, 256 connections, 32 pending joins, 64 admissions per second and per-wire token buckets of 120 messages and 128 KiB per second, each with a one-second burst. The WebSocket listener counts sockets awaiting a close handshake against its connection limit. Handshake timeout is 5 seconds and idle timeout is 15 seconds. Use cancellation-aware authentication with a real upstream deadline. Unsettled verifications retain their concurrency slot after disconnect. A session defaults to 32 seats including disconnected reservations. Internal state is capped at 1,048,576 serialized code units. Budget the worst case for retained receipts and views. Keep codecs and synchronous callbacks inexpensive. Per-recipient sample scoring scans active senders, then sorts eligible samples. It is quadratic for a full room before sorting. Select at most eight sources by default, in descending score order with least recently served first among equal scores. Return undefined to exclude a sender. Revalidate permission in every decision. Treat pointer or position samples as untrusted hints and use `allowSample` for application limits.

Use `session.snapshot(project)` after a simulation tick for disposable, per-recipient state. Return undefined to omit a recipient. The schema's sample codec covers both directions. Check direction, ownership and permission before acting on an inbound sample. A sender cannot invoke the snapshot channel. The client calls `onSnapshot(value, tick)` at most once per tick and discards stale updates. Keep reliable decisions and non-repeatable effects on the ordered path. Make each snapshot self-contained.

### Authority and recovery

- Pass an AbortSignal as `signal` to connect and join to cancel pending work. Close the returned client to end an active connection. Revoke a live or disconnected seat with `session.revoke(subject)`. Deny future or outstanding logins in the authentication and admission policies.
- A fresh session creates an epoch. Checkpoint format 2 preserves the epoch and receipt window across handover. Older private envelopes and checkpoints are incompatible. Drain before switching both endpoints. A new room with the same name rejects the old resume object.

- The authenticated subject and room select one server-issued member ID. Validate ticket issuer, audience, session scope, expiry and revocation in `authenticate`. Authenticate again on every resume. Enforce room access in `admit`. A server can close a membership via its connection when permissions change. Origin checks alone cannot authenticate a player.
- Intent sequence starts at one. Only the next sequence is eligible for a decision. A gap or a changed replay within the receipt window closes the connection. A pure synchronous decision receives a detached state and returns a replacement or undefined. The server checks its revision again for each successive request in arrival order. Default policy rejects stale writes. Set `allowRebase` only for operations safe to re-evaluate on current state. Views coalesce per pump. A result may arrive before the corresponding view.
- The estimated client tick comes from the welcome, views, every action result and ping responses. Even a timing denial refreshes the estimate after a server stall. At 30 Hz the default window accepts the six preceding ticks through one tick ahead. Configure `pastTicks` and `futureTicks` for the application. Timing admission does not prove when a user acted. A rejected action consumes its sequence. Send a new intent only after handling the rejection. The server never trusts a client timestamp to extend its window.
- Keep the original receipt from `action()` until the result. For a lost result, use `retry(receipt)` with the original ID, sequence, tick, revision and encoded payload. A member retains 32 recent results and a high-water sequence. An older replay yields `expired` without applying again. This is bounded deduplication. No exactly-once network delivery or durable side effects are guaranteed. External writes require the application's transactional idempotency record.
- Save `client.resume` privately. Rejoin with a new wire, a fresh credential for the same subject and the saved `resume` option. Use bounded backoff with jitter while the previous connection is active. The server requires confirmation of a new welcome within five seconds. It holds a confirmed inactive seat for 30 seconds by default. An unknown, expired, wrong-subject or active reservation cannot resume. After expiry reconcile from a new baseline. Never replay a previous member's actions as a new member.
- Remove the old listener from readiness, call `drain()`, keep pumping and let clients finish. After a deadline call `stop()` to fence the writer, close sockets and obtain versioned checkpoints. Stop both listeners and the timer. Transfer the snapshot once via a trusted private channel. It contains subjects, resume tokens and recent payloads. Register the same room, tick rate and schema with the checkpoint on the new host. A deployment must ensure exclusive ownership, clock synchronization and rollback protection. The [handover exercise](test/lab/upgrade.ts) pre-binds a second process, changes the fanout policy, transfers state via IPC, resumes from WebSocket onto HTTP/3 and retries an acknowledged write. It measures the stop-to-welcome gap. There is a disconnect and an application-controlled routing change.

### Media identity boundary

An optional media service can obtain the authenticated room name, member ID, authorization scope and connection lifetime through application callbacks. Issue separate short-lived, audience-bound media grants on the trusted backend. Revoke them on disconnect, room exit or permission changes, then reauthorize on resume. Never reuse a gameplay credential, resume token, client-supplied position or Core player number as a media credential. This package has no voice transport or capture graph.

## Deployment and verification

See [listener setup, browser requirements and test commands](DEPLOYMENT.md).
