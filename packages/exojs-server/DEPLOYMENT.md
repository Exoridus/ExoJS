# Deploying the dedicated server

## Choose two browser endpoints

Use an HTTPS application and an explicit HTTPS WebTransport URL. The [browser contract](https://www.w3.org/TR/webtransport/) and [Chromium guide](https://developer.chrome.com/docs/capabilities/web-apis/webtransport) describe reliable streams, datagrams and the separate readiness and closure promises. Availability of the constructor does not prove that the route supports HTTP/3. Check both promises, enforce a setup deadline, require unreliable capability and check the negotiated datagram size. The client requests this profile first. A supplied WSS endpoint is a separate, authenticated fallback with head-of-line blocking. Restrict both addresses with the application's connect-src policy. Test actual target versions and networks, including clients behind UDP-blocking enterprise proxies.

For public service use a trusted certificate chain and matching hostname. The lab pins the SHA-256 digest of a seven-day P-256 leaf via serverCertificateHashes on a trustworthy loopback origin. [Certificate hash rules](https://developer.mozilla.org/en-US/docs/Web/API/WebTransport/WebTransport) require a currently valid short-lived X.509 certificate. Stay below two weeks, use P-256 and avoid RSA in hash mode. Distribute pins over an authenticated channel, overlap old and new hashes during rotation and expire cached pins. Do not disable TLS validation. A valid certificate authenticates the endpoint. Applications must still verify the user.

## Run the listeners

Use a dedicated upgrade listener for `listenWebSocket`. It rejects other paths. For a shared port, route upgrades yourself with exact path, origin, size and admission checks before handing accepted sockets to `socketWire` or voice. See the [Icebound host](../../tools/voice-lab/server.ts).

Node 24 runs the TypeScript sources through tsx. In a separate deployment project pin the audited versions of [ws](https://github.com/websockets/ws) and [FAILS WebTransport](https://github.com/fails-components/webtransport) and its matching libquiche module. The browser listener accepts a fresh Http3Server with a request callback. Only the server process needs those packages. Keep native installation and its build script out of browser builds. Check the upstream binary matrix, Node ABI, libc and platform in the deployment image. Use verified build inputs and trusted registries. A failed native installation must fail the HTTP/3 health check.

```ts
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:https';
import { Http3Server } from '@fails-components/webtransport';
import type { DedicatedServer } from '@codexo/exojs-server';
import { listenBrowserTransport, listenWebSocket } from '@codexo/exojs-server/node';

export const listen = async (host: DedicatedServer, cert: string, key: string) => {
  const origin = 'https://app.example.org';
  const tcp = createServer({ cert, key }, (_request, response) => response.writeHead(404).end());
  const udp = new Http3Server({
    host: '0.0.0.0',
    port: 443,
    defaultDatagramsReadableMode: 'bytes',
    cert,
    privKey: key,
    secret: randomBytes(32).toString('hex'),
  });
  const stopUdp = await listenBrowserTransport(host, udp, 'https://sessions.example.org/session', origin, console.error);
  const stopTcp = listenWebSocket(host, tcp, origin);
  tcp.listen(443);
  return () => {
    host.stop();
    stopTcp();
    stopUdp();
    tcp.close();
  };
};
```

Supply secrets and PEM material from a secret manager. Run unprivileged with an appropriate port mapping. Pump the host separately and drain it before invoking this final cleanup. Gate readiness on both listener startup and a successful authenticated probe. Wire server errors to monitoring. Fail closed on startup failure, and supervise native code at the process boundary. The standalone listener matches the configured authority, path, scheme, CONNECT method and exact browser Origin before acceptance. The [WebTransport over HTTP/3 draft](https://datatracker.ietf.org/doc/html/draft-ietf-webtrans-http3) requires verification of browser origins. Reject missing origins on this browser endpoint. Do not share its automatic route table with other applications. Limit pending native setup, handshake rates, connection counts and source bandwidth at the edge as well. The JS adapter bounds pending session readiness to 32 slots for five seconds each. It cannot police packets before the native stack hands over a session.

The local lab and load harness use [MoQ's native Node binding](https://github.com/moq-dev/web-transport) 0.2.1 to run real QUIC without a separate build step. Its Request API does not expose Origin. That listener is restricted to 127.0.0.1 and never serves as the public adapter. Load results for this binding do not establish throughput for libquiche. The two bindings share the same stream framing, session logic and codecs.

## Routing

- Permit UDP for QUIC and TCP for WSS. Both can use port 443. A normal HTTP reverse proxy with HTTP/3 on the frontend can still lack WebTransport forwarding. Terminate directly on the session host or verify support for extended CONNECT, session-associated streams and HTTP datagrams end to end. For [layer-four UDP forwarding](https://nginx.org/en/docs/stream/ngx_stream_proxy_module.html) preserve connection affinity and test NAT rebinding, connection IDs, idle timeouts and path MTU. Simple five-tuple routing can break migration.
- For WSS, [forward WebSocket upgrades explicitly](https://nginx.org/en/docs/http/websocket.html), preserve Origin, set request and idle limits, and use a private backend network or re-encrypt. Keep timeouts above the heartbeat interval. Never rely on client-provided forwarding headers or implicit cookies for identity.
- Route one room to one fenced owner on both ports. Drain old owners, transfer confidential checkpoints over authenticated IPC or storage, and coordinate routing before inviting clients to reconnect. Use independently authenticated endpoints and short-lived scoped tickets. Limit per-principal reconnects across processes. Test cancellation, slow readers, certificate rotation, incompatible schemas, failed upgrades, and application recovery after process loss before public deployment.

## Repeat the checks

Run from the repository root after bootstrap. Set CHROME to a local Chromium executable or install the repository browser with `pnpm exec playwright install chromium`.

```sh
pnpm --filter @codexo/exojs-server typecheck
pnpm exec vitest run packages/exojs-server/test test/network test/rendering/package-color-contract.test.ts test/release/release-coherence.test.ts
pnpm --filter @codexo/exojs-server browser
pnpm --filter @codexo/exojs-server handover
pnpm --filter @codexo/exojs-server load
pnpm build
pnpm size
```

For the additional public listener test, install the optional pair locally under the ignored fixture node_modules. The native module may download an upstream binary or build from source. Use the same version for both packages. The following commands use a POSIX shell.

```sh
npm install --prefix packages/exojs-server/test/lab --no-save --no-package-lock @fails-components/webtransport@1.6.14 @fails-components/webtransport-transport-http3-quiche@1.6.14
QUICHE=1 pnpm --filter @codexo/exojs-server browser
```

The [browser exercise](test/lab/browser.ts) requires actual WebTransport and WebSocket connections in one session, cross-profile pointer samples, independent refreshes, seven alternating moves, reset, keyboard and touch edits, and automatic fallback against an unavailable QUIC endpoint. Keep UDP port 18991 unused. The additional libquiche run attempts a foreign-origin connection with the correct pin and requires rejection. Captures go under `.workspace/server` at the repository root. The [handover](test/lab/upgrade.ts) and load exercises use the default binding with QUICHE unset. Run the tests separately. The default ports are 8795 for browser, 8797–8798 for handover and 8874–8875 for load.

The [load driver](test/lab/load.ts) launches a separate [server process](test/lab/worker.ts) per case. Set CLIENTS to comma-separated client counts from 1 to 128 (default 4,32,128) and PROFILES to a subset of ws,h3,loss. The loss profile relays actual encrypted UDP packets, adding 15–25 ms each way and a seeded 2% discard decision after admission. The relay shares the driver process. The direct cases use loopback without injected delay or loss. All clients share the same physical host. The server samples RSS every 8 ms. CPU uses process user plus system time divided by elapsed time, with 100% representing one logical CPU. One second of idle sampling precedes a separate active window including final convergence. Short samples can include startup, scheduling and garbage collection noise.

By default 100 iterations target 20 Hz. Each client attempts one position sample per iteration and one reliable counter increment every tenth iteration. The middle spike at iterations 60–79 sends four samples per iteration and synchronizes increments every fourth iteration. At most four of the nearest twelve eligible neighbours receive attention per recipient. Actual writes, queue peaks, coalescing, forwarded samples and received callbacks are separate counters. The test allows a 30-tick past and five-tick future window and re-evaluates commutative increments. Result RTT uses nearest-rank p50, p95 and p99 including timing denials. Rates use tagged application bytes divided by active wall time, excluding LF, QUIC/TLS, TCP, retransmission and packet headers. The test verifies every result and final view against committed increments. These short runs characterize the selected host, workload and policy only.
