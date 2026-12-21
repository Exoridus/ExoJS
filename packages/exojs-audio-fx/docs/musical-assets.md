# Musical assets, MIDI and format boundaries

Simple musical authoring uses native classes directly. `new AudioInstrument(sound)` and `timeline.addTrack(sound).trigger(0)` need no asset document, bank or separate player. Serializable resources use the same Loader, dependency scopes, source codecs, cache identity and resource claims as other ExoJS assets.

## Native loading

Install the optional musical formats on the application that needs them. Ordinary Sound and Music playback do not import `audio-fx`.

```ts
import { Application } from '@codexo/exojs';
import {
  audioInstrumentType,
  audioInstrumentBankType,
  audioTimelineType,
  beatMapType,
  MidiFile,
  musicalSequenceType,
  sfzType,
} from '@codexo/exojs/audio-fx';

const app = new Application({
  extensions: [
    {
      id: 'my-game.music',
      assets: [
        audioInstrumentType,
        audioInstrumentBankType,
        audioTimelineType,
        beatMapType,
        MidiFile.assetType,
        musicalSequenceType,
        sfzType,
      ],
    },
  ],
});

const instrument = await app.loader.load({ type: audioInstrumentType, source: 'music/piano.instrument.json' });
const timeline = await app.loader.load({ type: audioTimelineType, source: 'music/exploration.audio-timeline.json' });
await timeline.prepare();
// Invoke after the application's normal audio unlock gesture.
app.audio.play(instrument, { note: 60, noteVelocity: 0.8 });
const playback = app.audio.play(timeline);
playback.setTrackVolume(1, 0.85, { division: 'bar', fadeBeats: 4 });
```

| Resource                                 | Stable type id        | File suffix             | Serialized format                   |
| ---------------------------------------- | --------------------- | ----------------------- | ----------------------------------- |
| Sample instrument                        | `audioInstrument`     | `.instrument.json`      | `exojs.instrument`, version 1       |
| Instrument bank                          | `audioInstrumentBank` | `.instrument-bank.json` | `exojs.instrument-bank`, version 1  |
| Bound timeline                           | `audioTimeline`       | `.audio-timeline.json`  | `exojs.audio-timeline`, version 1   |
| Immutable authored score                 | `musicalSequence`     | `.sequence.json`        | `exojs.musical-sequence`, version 1 |
| Analyzed, authored or corrected beat map | `beatMap`             | `.beat-map.json`        | `exojs.beat-map`, version 1         |
| Standard MIDI File                       | `midi`                | `.mid`, `.midi`         | SMF format 0 or 1, PPQ division     |
| SFZ instrument mapping                   | `sfz`                 | `.sfz`                  | Explicitly supported SFZ subset     |

The definitions are declarative: unknown fields, unsupported versions, malformed numbers and executable callbacks are rejected. File suffixes are deliberately specific so an instrument document cannot silently be treated as an ordinary JSON asset. An application's existing generic JSON loader remains available when explicitly selected.

Dependencies resolve relative to the authored document before the Loader applies its configured base path. Shared sample paths converge through the Loader's existing identity rules. Instruments and banks load dependencies in batches of eight; the native JSON readers bound collection sizes to 4,096 regions, programs or tracks and 500,000 total score events. Cancellation flows through the existing dependency scope and is checked between batches. Validation does not create an audio context or unlock playback.

## Instrument and bank documents

```json
{
  "format": "exojs.instrument",
  "version": 1,
  "maxVoices": 32,
  "seed": 7,
  "regions": [
    { "sample": "samples/piano-low.wav", "keyRange": [0, 59], "rootNote": 48 },
    { "sample": "samples/piano-high.wav", "keyRange": [60, 127], "rootNote": 72, "envelope": { "attack": 0.005, "release": 0.15 } }
  ]
}
```

Region gain and velocity use linear normalized values; pan lies in `[-1,1]`. Native sample start, end, loop and envelope times use seconds. Pitch bend is measured in semitones, tuning in cents, and authored musical positions in quarter notes. SFZ's sample-frame indices are converted separately using the encoded source sample rate, not the AudioContext's resampled rate. See [Sample instruments](sample-instruments.md) and [SFZ import](sfz-import.md) for variation, articulation, sustain, choke and ownership semantics.

```json
{
  "format": "exojs.instrument-bank",
  "version": 1,
  "programs": [
    { "program": 0, "source": "piano.instrument.json" },
    { "program": "0:0:12", "source": "mallets.sfz", "type": "sfz" },
    { "program": "percussion:0:0:0", "source": "drums.instrument.json" }
  ]
}
```

A bank maps explicit program keys to existing instruments. It does not imply a bundled General MIDI sound set. Duplicate aliases are rejected. A bank owns its alias table; its instruments and decoded samples remain dependency-owned and can be shared by other banks.

## Authored score and bound timeline

An immutable score contains musical events and time maps without resource references:

```json
{
  "format": "exojs.musical-sequence",
  "version": 1,
  "tempo": [
    { "beat": 0, "bpm": 120 },
    { "beat": 4, "bpm": 96 }
  ],
  "timeSignatures": [{ "beat": 0, "numerator": 4, "denominator": 4 }],
  "length": 8,
  "tracks": [
    {
      "id": "piano",
      "name": "Piano",
      "notes": [{ "beat": 3, "duration": 2, "note": 60, "velocity": 0.8 }],
      "triggers": [],
      "sustain": [],
      "controls": []
    }
  ]
}
```

The note above begins at 1.5 seconds and releases at 2.625 seconds: the duration crosses the tempo change. Gate times are converted separately. These are authored clock deadlines; native PCM tests independently verify the rendered attack and release.

```json
{
  "format": "exojs.audio-timeline",
  "version": 1,
  "sequence": "phrase.sequence.json",
  "tracks": [{ "source": "piano.instrument.json", "type": "instrument", "volume": 0.7 }],
  "loop": { "start": 4, "end": 8 },
  "seed": 7
}
```

The binding count must match the score's track count. `type` is `sound`, `instrument` or `sfz`; each binding can set name, volume, mute and solo. A score can also be embedded inline. The loop retains an intro before its half-open repeat range. `AudioTimeline.fromSequence()` provides the same binding directly through class APIs.

## Standard MIDI File import

```ts
const file = await app.loader.load({ type: MidiFile, source: 'music/chart.mid' });
const bank = await app.loader.load({ type: audioInstrumentBankType, source: 'music/bank.instrument-bank.json' });
const timeline = file.createTimeline(bank, { loop: true, seed: 11 });
const music = app.audio.play(timeline);
console.log(file.diagnostics);
```

Alternatively, `createTimeline((track, index) => source)` resolves each channel/program partition through an application callback. The returned timeline uses the existing musical scheduler and graph. The importer creates no MIDI-specific player.

| SMF feature                         | Behavior                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Format 0 and 1                      | Supported; deterministic global tick order across tracks                                                                       |
| PPQ time division                   | Converted to quarter-note authored positions                                                                                   |
| Delta times / VLQ                   | Bounded four-byte quantities and explicit chunk limits                                                                         |
| Running status                      | Supported for channel messages; cleared by meta and SysEx events                                                               |
| Note pairing                        | FIFO for overlapping same-key notes within a channel; velocity-zero Note On means Note Off                                     |
| Tempo / time signature              | Native TempoMap and TimeSignatureMap; the SMF notated-32nds-per-quarter field must be 8; clocks-per-click metadata is retained |
| Program and bank                    | Preserved at note attack; late program changes create a separate source binding                                                |
| Sustain / volume / expression / pan | Pedal compiled into effective note gates in source-event order; native channel automation crosses program partitions           |
| Pitch bend                          | Native semitone automation within ±48 semitones; default two-semitone sensitivity and RPN sensitivity changes                  |
| Modulation / pressure               | Preserved as metadata with explicit unsupported-playback diagnostics                                                           |
| All Notes Off / All Sound Off       | Gates owned notes; immediate hard truncation for All Sound Off is explicitly diagnosed as unsupported                          |
| Text / marker / lyric meta events   | Bounded metadata; no automatic karaoke transcription or text renderer                                                          |
| SysEx                               | Skipped with diagnostics; does not request Web MIDI SysEx permission                                                           |
| Format 2 / SMPTE division           | Rejected with explicit errors                                                                                                  |
| Export                              | Not implemented in this stage                                                                                                  |

Input limits default to 16 MiB, 256 tracks and 500,000 events. Malformed chunk lengths, truncated payloads, invalid data bytes and overflowed timings fail explicitly. Unsupported information is not silently described as an implemented synthesizer feature. See the [MIDI Association's SMF overview](https://midi.org/standard-midi-files) and [official MIDI file explanation](https://midi.org/about-midi-part-4midi-files) for the distinction between performance events and sound resources.

Pedal ordering is significant even at the same tick. A pedal-down before Note Off holds that note; pedal-down after Note Off does not. The importer resolves these gates once, retaining the original controller metadata and leaving the generated score's sustain track empty to avoid applying the pedal twice. Release envelopes and release samples start at the effective gate, not a separately reconstructed physical key-up articulation. All Notes Off respects the current pedal; Reset All Controllers releases already lifted pedal-held notes. All Sound Off closes owned gates without silently claiming hard sample truncation.

Nonstandard SMF notation scaling (`bb != 8`) and an actual requested pitch bend outside the native ±48-semitone range fail with `MidiFileError` at the offending event's byte offset. A larger declared bend sensitivity is allowed while all resulting bend values remain supported. Selecting an NRPN deselects the RPN, so unrelated Data Entry cannot alter pitch-bend sensitivity.

Bank resolution first uses `msb:lsb:program`; bank-zero melodic programs may fall back to a numeric program key. MIDI channel 10 (zero-based 9) requires the explicit `percussion:msb:lsb:program` key. Missing programs fail before playback instead of silently substituting an unrelated sample. The score remains reusable with different bindings.

## Typed imports and generated manifests

The optional Node-safe `@codexo/exojs/audio-fx/formats` subpath contains data-only descriptors. Add `musicalAudioImports` to the existing build plugin's `assetTypes` list:

```ts
import { defineConfig } from 'vite';
import { exojs } from '@codexo/exojs-build';
import { musicalAudioImports } from '@codexo/exojs/audio-fx/formats';

export default defineConfig({ plugins: [exojs({ assetTypes: musicalAudioImports })] });
```

An imported `.instrument.json` is then a typed native descriptor; `loader.load(descriptor)` infers `AudioInstrument`. The same path works for all seven formats and the existing asset manifest generator. Runtime type registration remains explicit on the application. No audio-specific registry, bundler, dependency cache or PCM cache is introduced. Installed-package qualification compiles the actually generated descriptors with both bundler and NodeNext resolution, using the packed declarations without source aliases or `skipLibCheck`.

## PCM lifetime and eviction

Loader eviction releases its resource claim and dependency claims. It does not call the explicit stop operation of an instrument or bound timeline while independent playback still owns notes. A sounding native source retains its AudioBuffer. A prepared or started timeline also captures the existing AudioBuffers and immutable region mappings through private Sound descriptors, keeping future attacks valid after the original asset is unloaded. These references share the existing PCM allocation; they do not copy, re-decode or cache another recording.

New playback still requires loaded sources. To adopt a replaced sample, start a new playback or explicitly bind and apply the new source. Destroying a user-owned timeline is an intentional stop for its playback instances. Destroying an instrument stops that instrument's own notes while shared Sound resources remain borrowed. Scene and AudioSystem teardown release their existing voice owners, including pending transport work. MIDI input teardown removes listeners and releases its notes; the application owns device permission and port selection.

## SoundFont decision

SF2 and SF3 were evaluated as optional future importers and are not implemented or advertised as compatible. The native region and bank model can represent basic sample splits, tuning, envelopes and exclusive groups. Complete SoundFont behavior additionally requires generator composition, default and custom modulators, stereo/sample links, bank/preset inheritance and format-specific units. A basic RIFF reader alone would not meet that contract.

SF3 adds individually compressed Ogg Vorbis samples and changes the interpretation of sample index fields. It reduces encoded distribution size, but does not remove decoded PCM residency or the semantic requirements inherited from SF2. The [FluidSynth format description](https://www.fluidsynth.org/wiki/SoundFont3Format/) and [maintained loader implementation](https://github.com/FluidSynth/fluidsynth/blob/master/src/sfloader/fluid_sfont.c) are useful primary references. This stage keeps native SFZ and SMF production paths complete instead of introducing a partly compatible SoundFont parser or a second synthesizer runtime.

Sample-library licenses are separate from parser or format licenses. The new native showcases use original generated PCM. Real evaluation recordings retain their source identities, annotation provenance and applicable license in the [evaluation fixture manifest](../../../scripts/qualification/musical-audio/candombe-subset.json).
