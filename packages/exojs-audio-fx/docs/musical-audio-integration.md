# Native musical audio: integration and acceptance

This development follows qualified production `next` at `647838f4ade3628ca14c1d5e41c55bd73b2aed2b`. It is outside the completed v0.22 release. [Draft PR #1306](https://github.com/Exoridus/ExoJS/pull/1306) is the integration boundary; its checks and evidence handoff identify the published source revision. Merge, release publication and maintainer visual/listening acceptance remain separate actions.

## Preserved foundations

The original provisional branches are preserved, not rewritten or silently merged into production:

| Foundation                                                                             | Preserved head                             | Disposition                                                                                                                    |
| -------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| [#1270: Native Sample Instruments](https://github.com/Exoridus/ExoJS/pull/1270)        | `25ce5af01da0b4c568c6f23c29beecbded3c9b47` | Incorporated, corrected and extended in #1306. Do not separately merge the stale branch.                                       |
| [#1271: Musical Sequencing, SFZ and MIDI](https://github.com/Exoridus/ExoJS/pull/1271) | `427e9e5bbc171d3c4d5835921a77e796b70e5649` | Incorporated over the qualified engine; the provisional player becomes an internal implementation of direct timeline playback. |

The original engineering attachments remain available: [original evidence 1](https://github.com/user-attachments/assets/e47ef954-9cee-4c9e-9427-966b052f1fd3), [original evidence 2](https://github.com/user-attachments/assets/5d0af118-a707-4fa0-969a-feeec8266512), and [original evidence 3](https://github.com/user-attachments/assets/d940147e-2fd4-4463-9d98-29acaebabd0f). They describe their original heads; new qualification does not relabel those artifacts.

## Completion matrix

| Foundation / requirement      | Implemented behavior                                                                                                                                       | Boundary or acceptance condition                                                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1270 simple instrument       | `new AudioInstrument(sound)` and direct region/options construction; native AudioSystem play/prepare                                                       | Uses the existing shared context and graph.                                                                                                                                                  |
| #1270 mapped samples          | Key/velocity splits, layers, root pitch, tuning, transposition, sample windows, loops, one-shots, gain/pan and ADSR                                        | SFZ frame indices require known encoded sample-rate metadata. Unknown encoded rates are not guessed from resampled PCM.                                                                      |
| #1270 note ownership          | Note off, sustain, release tails, limits, oldest-started-note stealing and cancellation                                                                    | Preparation owns its graph but does not steal a sounding note until start.                                                                                                                   |
| #1270 resource ownership      | Shared decoded Sound; playing and prepared timelines retain the captured PCM epoch                                                                         | Unloading one asset does not destroy another owner's sample. Explicit timeline destruction stops its instances.                                                                              |
| Instrument expression         | Deterministic round-robin/random/shuffle, release/first/legato mappings, choke groups, native pitch/expression/pan automation                              | Bounded sampler semantics; no commercial sampler or complete SFZ claim.                                                                                                                      |
| #1271 score and tempo         | Immutable MusicalSequence, TempoMap and TimeSignatureMap; quarter-note authoring and explicit seconds conversion                                           | Tempo changes are piecewise constant; additional points can approximate a ramp. Perceived pulse is not silently converted to notation.                                                       |
| #1271 playback simplification | AudioTimeline directly binds Sound, AudioRegion or AudioInstrument; AudioSystem returns an independent AudioTimelinePlayback                               | MusicalSequencePlayer is internal. There is one scheduler implementation and no second mixer or resource cache.                                                                              |
| Transport                     | Native deadline scheduling; seek policies, pause/resume, loops/intro, tempo/rate changes, held controls, mute/solo/volume and complete teardown            | Default seek skips previous attacks; `retrigger` reconstructs a fresh envelope rather than reconstructing arbitrary prior DSP state.                                                         |
| Adaptive editing              | Future edits, stable track IDs, quantized layer changes, fades and cues; active notes retain ownership                                                     | Each explicit update synchronously recompiles the complete validated score snapshot; work and memory scale with authored score size. Refill limits do not impose a total authoring-size cap. |
| #1271 SFZ                     | Native Loader dependencies, relative samples, bounded parsing, inheritance, supported mappings and diagnostics                                             | Unsupported opcodes are diagnosed; SF2/SF3 and arbitrary script/include execution are not implemented.                                                                                       |
| #1271 live MIDI               | Channel notes, velocity, sustain, bend, volume/expression/pan, disconnect cleanup, timestamped controller/clock callbacks                                  | Permission remains application-owned. No SysEx requirement, physical-device claim or automatic external-clock following.                                                                     |
| SMF 0/1                       | Bounded VLQ/running-status parser, tempo/meter, FIFO notes, ordered sustain gates, programs/banks, controls and metadata                                   | PPQ only; format 2, SMPTE and nonstandard notation scaling fail explicitly. No MIDI export.                                                                                                  |
| Native assets                 | Seven typed formats, shared dependency claims, cancellation, Node-safe format descriptors and installed-package declarations                               | Serialized definitions contain data, not executable callbacks.                                                                                                                               |
| Live beat intelligence        | Existing worklet architecture retained; guarded phase-period correction, onsets, continuous phase and expiring revision-bearing predictions                | Support scores are not probabilities. Stable tempo does not establish downbeat or notation.                                                                                                  |
| Offline analysis              | Cancellable/progress-reporting bounded analysis, versioned BeatMap, source/configuration identities, non-causal beat paths and conservative cycle evidence | Cooperative execution by default; callers may run it in a worker. Caller source identity is not an automatic PCM content hash or persistent cache.                                           |
| Independent accuracy          | Exact synthetic controls, existing reviewed music and untouched external expert annotations; rejected algorithms and adverse tracks retained               | Syncopated Candombe holdout remains poor. Use authored or reviewed/corrected maps for authoritative game scoring there.                                                                      |
| Synchronization               | Authoritative MusicalClock snapshots/boundaries versus estimated BeatDetector forecasts; AudioOutputClock and AudioCalibration                             | No mandatory Audio dependency on VFX, Lighting, Spatial or animation. Physical acoustic/display/input latency remains separately measured.                                                   |
| Native interaction            | Timeline/adaptive/rhythm studio, instrument studio, beat laboratory and audio-reactive lighting/VFX garden                                                 | Existing melody matching retains timestamped duration weighting. No new arbitrary polyphonic transcription claim.                                                                            |

## Small public workflow

```ts
import { AudioInstrument } from '@codexo/exojs';
import { AudioTimeline } from '@codexo/exojs/audio-fx';

const piano = new AudioInstrument(pianoSample);
const timeline = new AudioTimeline({ bpm: 120, length: 4, loop: true, seed: 7 });
timeline.addTrack(piano).note(0, 'C4', 1).note(1, 'E4', 1).note(2, 'G4', 1).chord(3, ['C4', 'E4', 'G4'], 1);
timeline.addTrack(kick).trigger(0).trigger(2);

const playback = app.audio.play(timeline);
playback.setTrackVolume(1, 0.8, { division: 'bar', fadeBeats: 4 });
const boundary = playback.quantize({ division: 'bar' });
```

Ordinary Sound and Music playback keeps its existing API. The optional module is imported for musical authoring, MIDI/SFZ, analysis and asset types. Separate authored data from playback state through `toSequence()` and `fromSequence()` when useful; simple playback does not require the application to construct a player object.

## Clock and timing interpretation

Authored positions use quarter notes; AudioContext deadlines use seconds. `TempoMap` integrates across tempo changes for both note attacks and release gates. A time signature describes notation only when supplied authoritatively. Detected acoustic pulses and inferred accent cycles remain a different domain. The playback clock supplies stable revisioned boundaries; a detector forecast additionally expires and may be invalidated by new evidence, source discontinuity or reset.

The scheduler submits native starts, stops and AudioParam automation ahead of time. Scheduled arrangement starts (`startAt`), quantized mix changes and cues use this clock. General future pause, seek and stop commands are not exposed; those transport operations take effect when called. A measured main-thread stall shorter than the submitted horizon is covered by the native graph; an arbitrary stall beyond that horizon is not a sample-accurate guarantee. Queue bounds fail explicitly instead of dropping dense notes silently. Render frames are used to paint phase and input feedback, not to schedule normal note playback.

PCM tests independently inspect the rendered samples. They cover onset/release, sample pitch, gain/pan/expression, sustain/chokes, tempo changes, transitions, loops, edit continuity, source eviction and tail transport. The final timeline run exercises the actual AudioSystem and capture worklet during an observed main-thread stall, not only a timestamp-carrying mock.

## Research and adverse evidence

See [beat-intelligence research](beat-intelligence-research.md) for primary sources, competing techniques, source identities and per-track results. The guarded live phase correction improves the controlled 120-to-150 BPM ramp from 0.490566 to 0.962963 beat F1; its separate tempo-accuracy score remains poor. An unconditional correction damaged expressive jazz and was rejected.

The independent three-excerpt Candombe evaluation remains unfavorable: live F1 is 0, 0.015748 and 0.184397; offline F1 is 0, 0.551181 and 0.348485. Live downbeat F1 and offline downbeat recall are zero on those excerpts. No parameters were retuned against them. Those results rule out a universal music-understanding or automatic rhythm-chart accuracy claim.

Native browser PCM, Node/V8 worklet-cost observations, scheduler submission costs, actual device input and physical acoustic latency are reported separately. Shared-host p95 and worst observations are retained; host outliers are not hidden behind a favorable average. Voice workloads identify simultaneous notes, sample layers, effects, native node counts and shared PCM bytes. The isolated scheduler benchmark has zero native nodes and measures preparation/planning/submission only.

## Reproducible gates

The branch uses the repository's existing gates and unchanged size budgets. Relevant focused commands are:

```sh
pnpm build
pnpm exec vitest run --project=exojs test/audio --maxWorkers=2
pnpm exec vitest run --project=exojs-audio-fx --maxWorkers=2
EXOJS_AUDIO_EXECUTABLE=/path/to/chromium node --import tsx scripts/qualification/musical-audio/timeline.ts
EXOJS_AUDIO_EXECUTABLE=/path/to/chromium pnpm exec vitest run --config scripts/qualification/musical-audio/vitest.config.ts --maxWorkers=1
pnpm exec vitest run --project=release-dist test/release/musical-installed-package.test.ts --maxWorkers=1
node --import tsx scripts/qualification/musical-audio/bundles.ts --baseline=/path/to/built-qualified-next --output=.workspace/musical-bundles
pnpm size
```

Bundle comparison requires independently fresh built distributions. Comparable ordinary 2D and Sound/Music consumers use identical source strings in both arms. New optional features have no fictitious zero-cost baseline. The data-only format descriptor consumer must emit no playback runtime. No size-limit allowance is raised for this change.

The audiovisual harness serves freshly built native modules and authored Playground examples, uses actual user-gesture playback, and records the existing context output together with the canvas. Its WAV trace verifies one epoch, consecutive sequence numbers and contiguous audio-frame ranges, as well as reported drops. It does not establish sample-zero alignment between encoded video and WAV or physical audiovisual latency. Generated example samples are original procedural material; existing and research recordings retain their own attribution.

Combined graphics/audio captures on the device-less Chromium 158.0.8127.0 host exposed repeated native AudioWorklet `currentFrame`/`currentTime` values followed by forward jumps. Three bounded diagnostic runs recorded 76 clock mismatches across 20,672 callbacks, despite continuously populated stereo inputs and available capture buffers. Removing MediaRecorder or adding a silent output did not remove the failure. These failed captures are retained separately; their concatenated PCM is not a continuous audio reference. Production capture guards remain unchanged. The observations identify the timestamp discontinuity but do not independently establish an audible glitch or its underlying browser cause.

## Additional local hardware acceptance

1. Build the exact published PR head and open the four named native Playground examples using the normal site workflow. Confirm audio unlock from a user gesture and inspect the browser console. Listen through the intended output device at a comfortable volume.
2. In Musical Timeline Studio, edit future steps during playback, switch exploration/combat, launch the victory cue, seek, change tempo, mute/solo and pause/resume. Check transitions by ear and use the audio-time trace for numerical questions. The embedded tap exercise reports input observations, not a physical round-trip calibration.
3. In Instrument Studio, compare the single-sample, mapped and variation programs; try low/high velocity, sustain, pitch bend, pan and envelopes. Use its explicit MIDI action to request ordinary Web MIDI access. Verify Note On/Off, CC64, pitch wheel, expression, channel isolation, device unplugging and reconnecting. No device or SysEx permission is requested by the qualification harness.
4. In Beat Intelligence Lab, compare authored versus inferred meter and live versus offline analysis. Include syncopated, compound, seven-pulse, sparse and changing-tempo cases. Unknown meter or expired predictions must remain visible.
5. In Musical Light Garden, compare continuous authored pulses with detected timing, add intensity on a bar boundary, and inspect lighting/particle synchronization. Approve visual and listening quality separately from automated numerical results.
6. If physical latency matters, use an independently measured electrical/acoustic loopback and display/input procedure. Record browser/OS, sample rate, device/driver, base/output timestamp support, measured offset and uncertainty. Browser timestamp estimates alone are not end-to-end acoustic latency.

Chromium and Firefox qualifications identify their exact versions and supported API coverage. Firefox 155 lacks the OfflineAudioContext suspension API used by six instrument cases; Chromium executes those cases. A virtual output sink enables real Firefox graph execution in a device-less environment but is not physical output hardware. WebKit, physical MIDI, microphone and acoustic measurements require an available corresponding environment and are never inferred from Chromium success.

## Integration order

Review #1306 against its stated base, including the preserved original PR evidence and the independent review closures. Confirm its final published-head checks, installed package, bundle measurements and audio artifacts, then perform maintainer visual/listening acceptance. Integrate the coherent audio branch once; do not merge #1270/#1271 again. Other rendering, lighting, VFX and spatial-asset sessions consume the narrow clock interfaces through optional imports and retain their own engineering ownership.
