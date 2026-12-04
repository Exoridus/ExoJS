# Live input ownership and encoded recording

`AudioInput` owns capture separately from `InputVoice`, the graph control handle. No analyser requests a microphone. Call `AudioInput.open` from an explicit user action, handle browser permission exceptions, and track both resources with their scene. A permission request can remain pending indefinitely; supply an `AbortSignal` when the owner can disappear.

```ts
const pending = new AbortController();
const mic = await AudioInput.open({
  deviceId: { exact: selectedDeviceId },
  sampleRate: { ideal: 48000 },
  channelCount: { ideal: 1 },
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  signal: pending.signal,
});
scene.track(mic);
const voice = scene.app.audio.open(mic);
scene.track({ destroy: () => voice.stop() });
```

Abort while the permission prompt is pending to reject immediately. The browser prompt itself is not dismissed by the engine. A stream granted after cancellation is stopped immediately. A browser permission or device exception keeps its identity; for example, `NotAllowedError`, `NotFoundError`, and `OverconstrainedError` are distinct failures.

## Devices, processing and ownership

`AudioInput.enumerateDevices()` returns only audio-input entries and never calls `getUserMedia`. Labels and stable identifiers can be unavailable before permission. Refresh this list on the browser's `navigator.mediaDevices` `devicechange` event; remove the listener with its owner. A device preference string retains native preference semantics. Use `{ exact: deviceId }` when falling back to an unintended input would be wrong.

A device switch is explicit: acquire the replacement, create its input voice, retarget analysis, and only then stop the previous voice and destroy the previous owned input. Acquisition failure leaves the old source available. Some devices cannot be opened concurrently; an application can offer a separate release-and-retry action without silently closing a working source. Multiple `AudioInput` instances have independent ownership, settings and capture states.

`new AudioInput(externalStream)` borrows the stream. Destroying it removes its listeners but does not stop WebRTC or other externally owned tracks. `{ ownsTracks: true }` explicitly transfers stop responsibility. `AudioInput.open()` always owns the acquired stream. Destroying an input is idempotent and completes directly; calling `MediaStreamTrack.stop()` does not produce an `ended` event to await.

Ownership retains the original tracks even if application code removes them from the mutable stream without an event. Tracks observed on native track-set events and tracks still present at destruction are also released. An owned stream is not a general track-transfer registry: do not add and remove unrelated tracks behind its owner. Borrowed streams never stop their tracks.

`getSettings()` returns the actual capture settings for every audio track in stream order. `getCapabilities()` returns the capability ranges or `null` for a track when unsupported. A requested rate or channel count is not a negotiated guarantee, and Web Audio may resample to the shared context's rate. Requesting the three browser processing flags as false expresses a preference; inspect settings before calling the input unprocessed. These APIs do not promise access to hardware-native PCM.

`state` reports `live`, `muted`, `ended` or `destroyed`. A temporarily muted device and a deliberately disabled track produce silence. `enabled` changes every audio track's enabled flag, including borrowed tracks, without releasing them. `onStateChange` covers native mute/unmute/end events and explicit changes through this wrapper; direct external writes to `track.enabled` do not dispatch a browser event, though the state getter remains current. Context suspension and bus routing are separate from device state.

## Monitoring and analysis

An input voice is analysis-only by default. Adding/removing effects, changing its selected bus or disabling monitoring must not make it audible. `voice.routeTo(bus)` explicitly enables monitoring and `voice.routeTo(null)` disables that route. A bus that is not ready is awaited; the input never bypasses it to the destination. Disabling or changing the monitoring route preserves separately connected analysis edges. Input volume is the existing voice gain, with its normal 0..1 range.

Use headphones for deliberate microphone monitoring. Release the input separately when leaving a scene; stopping its voice disconnects that voice, not the physical device. A borrowed external stream stays under its original owner's control.

## Encoded recording

`voice.record(duration: Seconds, options?: InputRecordingOptions): Promise<Sound>` retains its existing seconds contract. Use `Time.seconds(2)` for two seconds. Invalid, negative, nonfinite or browser-timer-overflowing durations reject before a recorder starts. Zero retains the existing immediate-stop behavior.

The options are `signal?: AbortSignal`, `mimeType?: string`, and `audioBitsPerSecond?: number`. They select or cancel one recording independently of other recordings and voice routing. A stopped voice does not cancel recording; the recorder captures its underlying stream rather than the voice's gain/effects. To capture processed PCM instead, use `PcmCapture` on the appropriate graph source.

Recording snapshots the stream's audio tracks when called, borrowing those tracks without cloning or stopping them. Video tracks in a mixed external stream are excluded. Later edits to the source stream's track set do not replace the recording's track set.

The resolved `Sound` belongs to the caller. Startup failure, recorder error, early stop, cancellation and decoding failure remove listeners and stop timers. Cancellation stops only that recorder, never stream tracks. Cancellation during decoding discards the eventual buffer without constructing a retained `Sound`.

MediaRecorder is encoded capture with browser-controlled batching, codec delay and container support. Timer duration is not sample-accurate PCM duration, a bitrate preference is not a memory cap, and `timeslice` is not a real-time clock. Use bounded `PcmCapture` for custom sample analysis and explicit loss accounting. Applications retaining PCM must impose a separate storage limit; a bounded transfer pool does not bound caller-owned copies.

## Specification basis

- [Media Capture and Streams](https://www.w3.org/TR/2026/CRD-mediacapture-streams-20261119/): permission, constraints/settings, mute/end and track stopping.
- [MediaStream Recording](https://www.w3.org/TR/2026/WD-mediastream-recording-20260316/): asynchronous final data/stop ordering and codec/container behavior.
- [Web Audio 1.1](https://www.w3.org/TR/2026/WD-webaudio-1.1-20260922/): shared-context processing and live-source resampling. These specifications do not establish this implementation's cross-browser qualification.
