# Icebound

## Restore the signal

Use Node 24, the repository's pinned pnpm and OpenSSL 3. From the repository root run

```sh
pnpm bootstrap
pnpm network:play
```

Open two to four different private links from the terminal. The lead takes the gold ring. A second pilot takes the blue ring. Stay inside together for two seconds to light the relay. Cross the inlet to restore three relays. The lead can start another run. Tap water or use the arrow keys to steer.

The first active pilot leads. Open Radio & connection and choose Reconnect to hand command to the next pilot. The host reserves your seat for 15 seconds and restores your last confirmed position. A resumed connection gets a fresh media identity. Rejoin audio explicitly. If a browser loses the private link on reload, wait for the seat to expire and reopen the original link. These disposable 30-minute links are loopback credentials.

The header shows the selected transport and application echo round trip, including polling. Open connection details to see received snapshots, simulated drops and local queued bytes. Insert `?ws` before the link's # to force WebSocket or `?fallback` to try an unavailable HTTP/3 port first. Use `?ws&lag=90&jitter=30&loss=12` to delay incoming snapshots by 90 ms with up to 30 ms variation and discard about 12 percent. This simulation happens after transport delivery. It leaves TCP, QUIC, reliable messages and voice untouched. Use `pnpm network:play --ws` to omit the local QUIC listener.

[Server](server.ts) verifies each player and owns steering, crew order, reset permission and timing. [World](world.ts) advances Core NetworkAuthority objects at 20 Hz. A fresh input replaces the previous destination. [Client](client.ts) predicts travel using the same speed limit, resends the latest target until acknowledged and corrects against authoritative snapshots. Ordered traffic carries stage changes and private responses. A lost snapshot never requires a delta chain. Use Core NetworkPrediction for games that need a queue of individual input steps.

## Enable voice

Run `pnpm --filter exojs-voice-lab worker` once and then `pnpm network:play --voice`. Use the printed links, or run `pnpm --filter exojs-voice-lab play 2 --rescue` instead of starting the server yourself. This opens two pilots in a disposable Chromium profile with loopback ICE enabled. See browser setup below. If the worker is absent or fails, continue playing without radio. Join audio starts listening. Enable mic is a separate permission request. Release mic stops capture. No account or public STUN service is required.

## Exercise proximity with synthetic buoys

From the repository root run

```sh
pnpm bootstrap
pnpm exec playwright install chromium
cd tools/voice-lab
pnpm run worker
pnpm run play 2
```

The workspace disables automatic worker installation. Run the worker command only for the local media exercise or supply a compatible worker with `MEDIASOUP_WORKER_BIN`. Policy tests need neither.

With a compatible existing Chromium, set `CHROMIUM` to its executable and skip the browser download. The [mediasoup installer](https://mediasoup.org/documentation/v3/mediasoup/installation/) downloads its platform worker or builds it locally. A source build needs Python, pip, a C++ toolchain and access to upstream dependencies. Use a disposable local browser profile. The launcher enables loopback ICE and turns off local address masking only in that process. Keep unrelated sites closed there. Exit with Ctrl+C.

### Buoy controls

- Click **Join audio** in each window. One to four pilots can join. The first runs two extra synthetic publishers. Keep its audio connected for the buoy exercise.
- Tap water or use the arrow keys to steer from West to East. A solid ring admits a new source within 200 m. The dashed 230 m boundary stops forwarding even if a modified listener turns up its gain. A line indicates a selected track. A pulsing ring indicates decoded audio or your own transmission.
- **Test noise** opens a synthetic source. **Stop noise** releases it. **Team only** restricts both directions to the pilot's assigned crew. Ice buoys are turquoise and Ember buoys are coral.
- **Enable mic** requests capture. Choose the input before enabling it. Changing devices releases the current mic. Hold V or the talk button, or toggle **Push to talk** to **Open mic**. Use headphones. **Mute** gates sending, **Deafen** also drops incoming subscriptions, and **Release mic** stops the device. Listen again after a connection loss and explicitly re-enable the mic.
- The strip reports received feeds, the change in browser RTP payload byte counters per second and ICE round-trip time. ICE pending means the receiving path is still negotiating. The server and client never record audio.

## Integrate

Build the [local package candidates](../../packages/exojs-server/README.md#install-from-a-checkout). Import VoiceSession from `@codexo/exojs-voice`. Import VoiceTickets, Forwarding and the VoiceAccess contract from `@codexo/exojs-voice/node`. The browser library uses mediasoup-client 3.29.2. The host supplies ws 8 and mediasoup 3.40.0 as optional peers. Both mediasoup packages declare ISC. Review the [upstream license](https://mediasoup.org/license/), native worker dependencies and notices for each image you distribute. The tarball contains no native binary. Provision a matching worker in the server image only. Pin the platform and verify provenance in your build system. A managed SFU is unnecessary.

Bind one VoiceTickets instance to a trusted lookup. Only call issue after checking that the gameplay connection owns the requested key. A fresh grant replaces a previous peer for that key, including a half-open connection. Reserve handshake capacity for reconnects. Old peers, revoked grants and unauthorized joins receive terminal code 4003. Call `Forwarding.close()` on worker loss or shutdown to send retryable code 1012. A ticket callback must reject while unavailable and return null only for an authorization denial. The client retries four times with fresh grants. It restores listening only. Icebound attempts one worker replacement per game. Keep tickets inside authenticated private replies. The default table holds 256 unexpired grants and replaces the previous grant per key. Call revoke on both the ticket table and Forwarding at logout. Call update after changing permissions and positions. Forwarding takes an Opus router, access, an optional policy and options. Default admission is 64 sockets including pending handshakes. Set maxSockets and enforce separate origin, connection and payload limits before calling attach. Call close on shutdown and close the router and worker you created.

`VoiceSession` takes an application-supplied ticket callback, a signaling URL, optional [ICE servers](https://mediasoup.org/documentation/v3/mediasoup-client/api/) and an ExoJS AudioSystem. Call join from a gesture, update listener position and call link.place for each visible source. ExoJS already advances audio in an application. This fixture drives preFrame itself. Leave before destroying the mixer. Your app owns reconnect to its gameplay service.

Implement `VoiceAccess` on the trusted side. Redeem a short-lived single-use voice ticket for a fresh session key. Return current permissions and authoritative positions for that key from read. Return undefined on expiry or loss of authority. Call revoke immediately on logout or moderation and update after each policy tick. Override the policy for block lists or group membership. Room isolation, visibility and the distance limit apply even with a custom policy. Forwarding uses a 200 m entry radius and a 230 m exit radius, four sources per listener and at most two additions per update. Only the standalone select function accepts custom Limits. The fixture updates at 20 Hz. Removing publish permission stops the producer and local capture while preserving permission to listen. It favors continuity over replacing an existing source with a nearer arrival.

The [dedicated session](../../packages/exojs-server/README.md) authenticates the link and assigns a member in the inlet. A fresh connection gets fresh pilot and buoy keys. Gameplay and private ticket replies use its ordered subchannel. Only the server can issue an eight-second, single-use voice ticket for a key owned by that member. Buoys lose their tickets and live media if their pilot is hidden, loses publishing permission or leaves the room. Disconnect removes those keys, invalidates pending tickets and revokes media. The synthetic buoy fixture releases seats immediately. A new login requires an explicit audio join. A gameplay credential, member ID or resume token cannot authorize voice.

The local application validates steering and projects server-owned NetworkAuthority objects into a filtered view. The browser has no subscription command. The service creates [paused consumers](https://mediasoup.org/documentation/v3/communication-between-client-and-server/) and checks access again when resuming. DTLS-SRTP protects each WebRTC hop. The SFU is trusted with media. There is no end-to-end encryption.

The listener and both signaling sockets are loopback-only. For a network deployment, replace demo grants with authenticated application sessions, secure signaling over HTTPS/WSS, restrict origins, configure reachable [media addresses and ports](https://mediasoup.org/documentation/v3/mediasoup/api/), and supply short-lived [TURN credentials](https://webrtc.org/getting-started/turn-server) on both transports. Test relay-only paths. Enforce server bans, per-account quotas, reporting and retention rules before public use. Traffic shaping and worker sizing require separate tests.

## LAN and deployment checklist

- Keep the printed-link server on loopback. For a LAN, serve the client and configuration on HTTPS using a host name and certificate trusted by every device. Replace local grants with an authenticated bootstrap and omit the demo certificate pin. Use the [dedicated listeners](../../packages/exojs-server/DEPLOYMENT.md), with the same room owner for UDP and TCP. Configure exact browser origins and paths for upgrades. Limit signaling to 16 KiB, disable compression and cap pending handshakes at the edge. Restrict connect-src to the deployed addresses.
- Supply Forwarding with a listenInfos entry using protocol udp, the host's LAN ip and portRange with min 40000 and max 40100. Open that UDP range. Behind NAT use announcedAddress for the reachable host and forward those ports. Size the range for two transports per participant plus turnover. Keep the 127.0.0.1 default local.
- In VoiceAdmission set iceServers to your own STUN and TURN records, for example URLs `stun:relay.example.org:3478` and `turns:relay.example.org:5349?transport=tcp` with username and credential from a short-lived authenticated grant on the TURN record. Never embed the signing secret. Set iceTransportPolicy to relay for a relay-only test. Verify ICE and decoded audio in both directions. A signaling connection alone proves neither.
- Request capture from a gesture in a [secure context](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia). Explain who can listen. Never restore an open microphone after a disconnect. Stop tracks on departure. Exclude credentials, device IDs and raw frames from logs. Test origin rejection, packet loss, delayed permissions, revoked membership and worker death before opening access.
- Before a public rollout qualify real LAN and Internet paths, relay-only networks, longer load with the chosen public HTTP/3 binding and SFU, and recovery of application-owned simulation state after process loss. Next priorities are operator-controlled bans across hosts and measurements of per-recipient bandwidth under congestion.

## Verify

```sh
pnpm run check
pnpm test
pnpm run bench
pnpm run coop
pnpm run coop --voice
pnpm run media
```

The coop check launches separate browsers and a dedicated process. With --voice it verifies decoded noise before stopping its own worker, then verifies automatic listener recovery, explicit republication and decoded audio on a new worker before completing the rescue. Set ENGINE to firefox or webkit to use that browser as the WebSocket wing. The lead uses Chromium over HTTP/3.

The benchmark prints JSON for simulated policy decisions with no WebRTC traffic. The media command launches headless Chromium, measures real WebRTC forwarding using generated noise, then checks the map and microphone controls using a browser fake device. No real microphone is needed. It saves local screenshots under the repository's `.workspace/voice/`. Click-to-meter timing includes browser automation, decode and meter sampling. It does not measure speaker hardware or acoustic delay.
