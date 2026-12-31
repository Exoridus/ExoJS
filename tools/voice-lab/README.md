# Icebound

Run an optional proximity radio alongside a local game. This private pnpm workspace uses the repository lockfile and Node 24. No service credentials, audio assets or external runtime endpoints are needed. From the repository root run

```sh
pnpm bootstrap
pnpm exec playwright install chromium
cd tools/voice-lab
pnpm run worker
pnpm run play 2
```

The workspace disables automatic worker installation. Run the worker command only for the local media exercise or supply a compatible worker with `MEDIASOUP_WORKER_BIN`. Policy tests need neither.

With a compatible existing Chromium, set `CHROMIUM` to its executable and skip the browser download. The [mediasoup installer](https://mediasoup.org/documentation/v3/mediasoup/installation/) downloads its platform worker or builds it locally. A source build needs Python, pip, a C++ toolchain and access to upstream dependencies. Use a disposable local browser profile. The launcher enables loopback ICE and turns off local address masking only in that process. Keep unrelated sites closed there. Exit with Ctrl+C.

## Play

- Click **Join audio** in each window. One to four pilots can join. The first runs two extra synthetic publishers. Keep its audio connected for the buoy exercise.
- Tap water or use the arrow keys to steer from West to East. A solid ring admits a new source within 200 m. The dashed 230 m boundary stops forwarding even if a modified listener turns up its gain. A line indicates a selected track. A pulsing ring indicates decoded audio or your own transmission.
- **Test noise** opens a synthetic source. **Stop noise** releases it. **Team only** restricts both directions to the pilot's assigned crew. Ice buoys are turquoise and Ember buoys are coral.
- **Enable mic** requests capture. Choose the input before enabling it. Changing devices releases the current mic. Hold V or the talk button, or toggle **Push to talk** to **Open mic**. Use headphones. **Mute** gates sending, **Deafen** also drops incoming subscriptions, and **Release mic** stops the device. Listen again after a connection loss and explicitly re-enable the mic.
- The strip reports received feeds, the change in browser RTP payload byte counters per second and ICE round-trip time. ICE pending means the receiving path is still negotiating. The server and client never record audio.

`pnpm start` instead prints private pilot links for a separately launched browser on the same host. Treat each link as a bearer credential. A link can reconnect its assigned pilot during the 30-minute fixture lifetime. Only one session per link is admitted. The page removes the fragment, so reload using the original link. A browser without local ICE support can connect to signaling and still have silent audio.

## Integrate

`VoiceSession` takes an application-supplied ticket callback, a signaling URL, optional [ICE servers](https://mediasoup.org/documentation/v3/mediasoup-client/api/) and an ExoJS AudioSystem. Call join from a gesture, update listener position and call link.place for each visible source. ExoJS already advances audio in an application. This fixture drives preFrame itself. Leave before destroying the mixer. Your app owns reconnect to its gameplay service.

Implement `VoiceAccess` on the trusted side. Redeem a short-lived single-use voice ticket for a fresh session key. Return current permissions and authoritative positions for that key from read. Return undefined on expiry or loss of authority. Call revoke immediately on logout or moderation and update after each policy tick. Override the policy for block lists or group membership. Room isolation, visibility and the distance limit apply even with a custom policy. The fixture uses 10 updates per second, four retained sources per listener and at most two new sources per update. It favors continuity over replacing an existing source with a nearer arrival.

The [dedicated session](../../packages/exojs-server/README.md) authenticates the link and assigns a member in the inlet. A fresh connection gets fresh pilot and buoy keys. Gameplay and private ticket replies use its ordered subchannel. Only the server can issue an eight-second, single-use voice ticket for a key owned by that member. Buoys lose their tickets and live media if their pilot is hidden, loses publishing permission or leaves the room. Disconnect removes those keys, invalidates pending tickets and revokes media. Seats expire immediately in this lab. A new login requires an explicit audio join. A gameplay credential, member ID or resume token cannot authorize voice.

The local application validates steering and projects server-owned NetworkAuthority objects into a filtered view. The browser has no subscription command. The service creates [paused consumers](https://mediasoup.org/documentation/v3/communication-between-client-and-server/) and checks access again when resuming. DTLS-SRTP protects each WebRTC hop. The SFU is trusted with media. There is no end-to-end encryption.

The listener and both signaling sockets are loopback-only. For a network deployment, replace demo grants with authenticated application sessions, secure signaling over HTTPS/WSS, restrict origins, configure reachable [media addresses and ports](https://mediasoup.org/documentation/v3/mediasoup/api/), and supply short-lived [TURN credentials](https://webrtc.org/getting-started/turn-server) on both transports. Test relay-only paths. Enforce server bans, per-account quotas, reporting and retention rules before public use. Traffic shaping and worker sizing require separate tests.

## Verify

```sh
pnpm run check
pnpm test
pnpm run bench
pnpm run media
```

The benchmark prints JSON for simulated policy decisions with no WebRTC traffic. The media command launches headless Chromium, measures real WebRTC forwarding using generated noise, then checks the map and microphone controls using a browser fake device. No real microphone is needed. It saves local screenshots under the repository's `.workspace/voice/`. Click-to-meter timing includes browser automation, decode and meter sampling. It does not measure speaker hardware or acoustic delay.
