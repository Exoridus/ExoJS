# SFZ sample mappings

Import the optional SFZ mapping subset from `@codexo/exojs/audio-fx`. `parseSfz(text)` returns normalized region definitions without loading audio. `loadSfz(text, loadSample, { signal })` creates a native `AudioInstrument` using the caller's decoded WAV samples.

```ts
import { loadSfz, type SfzSampleLoader } from '@codexo/exojs/audio-fx';

export const loadKit = (loadSample: SfzSampleLoader, signal: AbortSignal) =>
  loadSfz(
    `
      <control> default_path=Kit/
      <group> loop_mode=one_shot amp_veltrack=0
      <region> sample=Kick Soft.wav key=36 lovel=1 hivel=63
      <region> sample=Kick Loud.wav key=36 lovel=64 hivel=127
    `,
    loadSample,
    { signal },
  );
```

The callback receives a normalized relative path such as `Kit/Kick Soft.wav` and the optional abort signal. Resolve paths from a caller-owned file collection or asset scope. Load each as a full decoded `Sound` and keep those sounds alive for the lifetime of the instrument. The importer loads distinct paths once per call, in order, and leaves the sounds with the caller if loading fails or is cancelled. Pass the signal to the underlying acquisition to interrupt a read in progress.

## Supported syntax

- Lowercase `<global>`, `<group>` and `<region>` headers. A single optional `<global>` comes before groups or regions. More specific settings inherit and override global and group values. All matching regions remain eligible for playback in declaration order.
- One optional leading `<control>` header with `default_path` ending in a slash. `sample` refers to an unquoted relative `.wav` path. Internal spaces and Windows-style backslashes are supported. Paths use child directories and plain names.
- Integer MIDI values in `key`, `lokey`, `hikey`, `pitch_keycenter`, `lovel` and `hivel`. Bounds are inclusive, and `key` sets both key bounds and root pitch. Use `key` or the explicit bounds and root within each header. Unspecified ranges span 0 through 127 and the default root is MIDI 60.
- `transpose` in integer semitones from -127 through 127, `tune` in integer cents from -100 through 100, and `volume` as attenuation from -144 through 0 dB.
- `amp_veltrack=100` uses squared normalized velocity and is the default. `amp_veltrack=0` keeps amplitude independent of velocity. All regions in the same mapping use the same setting.
- Explicit `loop_mode=no_loop` gives a gated sample with the SFZ 1.0 default 1 ms release. `loop_mode=one_shot` plays through note-off. The profile uses unlooped samples in both modes so embedded WAV loop defaults cannot change playback.
- `//` line comments, including trailing comments.

The parser rejects unsupported syntax or behavior with a line-numbered `SfzFormatError` before calling the sample loader. This includes SF2/SF3 banks, preprocessing, note-name spellings, sample metadata modes, custom envelopes, looping regions, controllers and round-robin selectors. Limits are 1,048,576 UTF-16 code units per mapping, 4,096 characters per active line, 1,024 regions and 256 distinct sample paths. The caller controls the size of decoded samples.

[SFZ 1.0 specification](https://sfzformat.com/legacy/) · [SFZ headers](https://sfzformat.com/headers/) · [Loop modes](https://sfzformat.com/opcodes/loop_mode/) · [Velocity response](https://sfzformat.com/opcodes/amp_veltrack/)
