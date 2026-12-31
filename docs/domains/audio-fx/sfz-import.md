# SFZ sample mappings

`parseSfz(text)` validates a bounded SFZ subset and returns normalized definitions without loading audio. `loadSfz(text, loadSample, { signal })` builds the existing native `AudioInstrument`; it does not create another playback engine, mixer or resource cache.

```ts
import { loadSfz, type SfzSampleLoader } from '@codexo/exojs/audio/music';

export const loadKit = (loadSample: SfzSampleLoader, signal: AbortSignal) =>
  loadSfz(
    `
      <control> default_path=Kit/
      <group> loop_mode=one_shot amp_veltrack=0 seq_length=2
      <region> sample=Snare A.wav key=38 seq_position=1
      <region> sample=Snare B.wav key=38 seq_position=2
    `,
    loadSample,
    { signal },
  );
```

The callback receives a normalized relative WAV path and the optional abort signal. Resolve paths from a caller-owned file collection or Loader scope. A distinct path loads once per import, sequentially; repeated regions share the same borrowed Sound. Cancellation and errors leave those Sounds with their original owner. Forward the signal to the underlying acquisition to interrupt its I/O. Use full samples, rather than cropped Sound clips, for frame-addressed SFZ mappings.

## Supported profile

| Area               | Supported behavior                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Headers            | Lowercase `<control>`, `<global>`, `<group>`, `<region>`; one optional leading control and global header; global/group/region inheritance with explicit overrides.                            |
| Paths              | `default_path` child directory; relative unquoted `.wav` sample names, internal spaces and backslashes. Absolute paths, parent traversal and URLs are rejected.                               |
| Key mapping        | `key`, `lokey`, `hikey`, `pitch_keycenter`; MIDI integers or scientific note names with C4 = 60. Ranges inclusive; default root 60.                                                           |
| Velocity           | `lovel`, `hivel` in [0, 127]; `amp_veltrack=100` gives squared velocity amplitude, `0` fixed amplitude. All regions must agree on amp_veltrack.                                               |
| Pitch and balance  | `transpose` integer [-127, 127], `tune` integer cents [-100, 100], `pitch_keytrack` 0 or 100, attenuation-only `volume` [-144, 0] dB, `pan` [-100, 100].                                      |
| Window             | `offset` and inclusive `end` in original source sample frames; native region conversion is half-open seconds.                                                                                 |
| Loops              | An explicit `loop_mode` is required: `no_loop`, `one_shot`, or `loop_continuous`. Continuous loops require ordered explicit `loop_start` and inclusive `loop_end` inside the playback window. |
| Amplitude envelope | `ampeg_attack`, `ampeg_decay`, `ampeg_release` in [0, 100] seconds; `ampeg_sustain` in [0, 100] percent. Defaults are immediate attack/decay, full sustain, 1 ms release.                     |
| Variations         | `seq_length`, `seq_position` in [1, 128], and half-open `lorand`/`hirand` in [0, 1]. Deterministic native seed/index selection.                                                               |
| Articulation       | `trigger=attack`, `release`, `first`, or `legato`. Release samples are one-shot and respond to the native note gate/sustain owner.                                                            |
| Exclusion          | Nonnegative integer `group`, `off_by`; `off_mode=fast` uses a 5 ms fade; `normal` uses the region release envelope.                                                                           |
| Comments           | `//` line comments, including trailing comments.                                                                                                                                              |

Frame offsets use `Sound.sourceSampleRate`, which records the original encoded PCM rate. `AudioBuffer.sampleRate` may differ after decoding and is not a valid substitute. For example, an original 44.1 kHz file decoded into a 48 kHz context still maps `loop_start=4410` to 0.1 seconds. A direct `new Sound(buffer)` uses its buffer rate; a caller that decoded resampled material can supply `{ sourceSampleRate: originalRate }`. The native WAV Loader preserves the original WAV rate. Unknown original rates are `null`; frame-addressed imports reject them with a line-numbered diagnostic instead of silently shifting the sample window. Non-frame-addressed mappings do not require this metadata.

`sequence` uses a per-key attack occurrence counter, shared by that key's native mapping in one performer. This reproduces usual same-key round-robin sets; it does not emulate every sampler's per-region counter advancement when eligibility changes with velocity or controllers. Explicit variation indices make authored timeline playback independent of live performer history. Random ranges are deterministic selections, not acoustic randomness. Release regions use attack velocity and the original selection occurrence. Keytrack 0 preserves explicit transpose/tuning and subsequent native pitch bend.

## Rejected and bounded behavior

Unsupported opcodes and syntax produce a line-numbered `SfzFormatError` before sample acquisition. There is no preprocessing, includes, macros, opcode expressions, embedded WAV-loop discovery, `loop_sustain`, release-key trigger, controller-switched articulation, arbitrary keytrack slopes, crossfade modulation, filter generator, SF2/SF3 bank parsing or complete commercial-sampler compatibility. A release region ignores loop selection and plays once; it can receive an `off_by` choke but cannot originate a nonzero `group` attack. The native envelope uses linear attack/decay and an exponential release, so its contour is explicit rather than an unspecified replica of another sampler.

Limits are 1,048,576 UTF-16 code units per mapping, 4,096 characters per active line, 1,024 regions and 256 distinct sample paths. The caller owns decoded-size limits and Loader residency. Parser syntax, frame bounds, shared-path loading and cancellation are covered by named tests; physical MIDI devices and external sample-library compatibility require separate qualification.

References: [SFZ headers](https://sfzformat.com/headers/), [frame end](https://sfzformat.com/opcodes/end/), [loop end](https://sfzformat.com/opcodes/loop_end/), [round-robin sequencing](https://sfzformat.com/opcodes/seq_length/), [random selection](https://sfzformat.com/opcodes/lorand/), [velocity response](https://sfzformat.com/opcodes/amp_veltrack/).
