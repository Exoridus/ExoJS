# Sample instruments

An instrument can be a single borrowed `Sound`. Play it through the application's existing `AudioSystem`; the returned handle owns that note and its sample layers.

```ts
import { AudioInstrument } from '@codexo/exojs/audio';

const piano = new AudioInstrument(pianoSample);
const note = app.audio.play(piano, { note: 60, noteVelocity: 0.8 });
note.noteOff();
```

The default root is MIDI 60, so key 72 plays twice as fast and one octave higher. `noteVelocity` is normalized musical attack strength; `velocity` remains the existing spatial movement vector. Instruments reuse the native buses, insert effects, sends, spatial graph, audio context and application lifetime. A note uses native `AudioBufferSourceNode` playback without reserving an ordinary `Sound` pool slot.

## Explicit mappings

Plain region options and immutable `AudioRegion` instances work together. Use a region when its mapping is useful to name or reuse; it is optional for ordinary authoring.

```ts
import { AudioInstrument, AudioInstrumentBank, AudioRegion } from '@codexo/exojs/audio';
import { Time } from '@codexo/exojs';

const lead = new AudioInstrument({
  regions: [
    { sound: lower, keyRange: [0, 59], rootNote: 48 },
    new AudioRegion({
      sound: upper,
      keyRange: [60, 127],
      rootNote: 72,
      loop: [0.05, 0.4],
      envelope: { attack: Time.seconds(0.008), release: Time.seconds(0.16) },
    }),
    { sound: attack, velocityRange: [0.7, 1], oneShot: true, gain: 0.2 },
  ],
  maxVoices: 64,
});

const bank = new AudioInstrumentBank([
  [0, lead],
  ['lead', lead],
]);
await bank.prepare();
app.audio.play(lead, { note: 64, noteVelocity: 0.8 });
```

| Mapping           | Contract                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keys and velocity | Inclusive key and normalized velocity ranges. Eligible unnamed regions layer. Zero attack velocity produces an ended handle.                                         |
| Pitch             | `rootNote` is the recorded pitch; `transpose` is semitones, `tune` is cents. `fixedPitch` ignores key transposition while retaining explicit tuning and pitch bend.  |
| Sample window     | `start` and `end` are half-open seconds relative to the borrowed `Sound` or clip. Preparation validates the decoded window.                                          |
| Loop              | Explicit half-open seconds within the region window; the sustain repeats until release. A loop and one-shot are mutually exclusive.                                  |
| One-shot          | Plays to the sample window's end, ignores note-off, remains subject to stop, stealing and choke groups.                                                              |
| Envelope          | Linear attack and decay; sustain level; exponential release with time constant `release / 3`. The native source stops at the release deadline plus release duration. |
| Gain and pan      | Region gain/pan occur before the shared note insert chain. `volume`, bus and spatial settings retain the existing voice contracts.                                   |
| Voice limit       | Active and future scheduled notes count toward the per-instrument, per-`AudioSystem` limit. The oldest is stopped at capacity. Default 32.                           |

## Reproducible sample variations

Named `variation` groups select one eligible alternative; independent groups and unnamed layers remain simultaneous. The default selector is round-robin. `selection: 'random'` hashes an unsigned seed and occurrence index; `'shuffle'` uses a seeded repeating permutation, with no adjacent repetition while the eligible group stays the same and contains more than one region. Changing velocity or articulation can change the eligible group and therefore the selected sample.

```ts
const snare = new AudioInstrument({
  regions: takes.map(sound => ({ sound, variation: 'snare', fixedPitch: true, oneShot: true })),
  selection: 'shuffle',
  seed: 20814,
});

app.audio.play(snare, { note: 38, variationSeed: 20814, variationIndex: 7 });
```

An explicit `variationIndex` makes the result independent of other players. Without it, `AudioInstrument` counts valid unlocked attacks per MIDI key and audio system. `InstrumentPerformance` has independent per-key counters and a configurable seed. Selectors advance through intentional silent positions; locked and zero-velocity input does not advance. `sequence: [position, length]` selects a one-based cycle position; `randomRange: [low, high]` selects a half-open interval of the deterministic per-note random value. These selectors can combine with named alternatives and velocity layers. The bounded SFZ importer uses these same native selectors.

## Expression, articulation and sustain

```ts
import { InstrumentPerformance } from '@codexo/exojs/audio';

const performance = new InstrumentPerformance(app.audio, lead, { seed: 20814 });
const voice = performance.noteOn(60, { noteVelocity: 0.8 });
performance.sustain = true;
performance.noteOff(60);

voice.setExpression({ pitchBend: 2, expression: 0.7, pan: -0.2 }, audioTime + 0.1, 0.02);
performance.sustain = false;
performance.destroy();
```

`pitchBend` is semitones in [-48, 48], `expression` is a multiplicative gain in [0, 1], and `pan` is post-layer stereo pan in [-1, 1]. Expression does not overwrite the voice's volume. `setExpression(values, at, transition)` uses absolute `AudioContext` seconds and a default 10 ms transition. Gain, pan and playback-rate ratio interpolate linearly. Native buffer-source playback rate is a k-rate parameter; pitch changes therefore follow render-quantum parameter sampling, while note start/stop and gain deadlines remain sample-addressed. Musical pitch bend is independent of motion-derived Doppler; sample instruments currently do not implement spatial Doppler.

A write replaces the named parameters' changes at and after its deadline. Unspecified parameters retain their schedules. Getters report targets, including future targets. A voice retains at most 128 pending changes per parameter and removes completed history as live changes arrive. Pause freezes source position, pending onset delay, envelope and expression progress. Resume reconstructs future native automation at the retained musical position. `InstrumentPerformance.setExpression` also changes the defaults for subsequently played notes immediately; it is a live performer, not a separately scheduled channel-state timeline. `setNoteExpression` targets the currently held key.

`trigger: 'first'` and `'legato'` select according to explicit `legato` state; `InstrumentPerformance` supplies it from held keys. This is sample selection, without automatic portamento or transition synthesis. A `'release'` region retains its sample with the original note and starts once the note gate releases, including after sustain. Release regions are one-shot and share the note's routing and voice limit. A pending future `noteOff(at)` can be retimed until release begins; calling it after release has begun does not retrigger the tail. Release regions use the attack note's velocity and deterministic selection index, not separate release velocity.

`group` and `offBy` implement percussion exclusion. A new nonzero attack group chokes earlier eligible layers whose `offBy` matches it, at the incoming attack's audio deadline. Other layers continue. Order follows audio deadlines even when the caller submits future notes out of order. `offMode: 'fast'` fades for 5 ms; `'normal'` uses the region's exponential release and duration. Release regions may receive chokes through `offBy`, but cannot originate a group attack.

Future choke requests belong to the initiating note. Preparation alone cannot choke an existing note. Cancelling or pausing the initiating note before its attack withdraws its future request, restoring the affected layer's source position, envelope and original gate. Native source-stop deadlines cannot be cancelled, so restoration replaces only the affected native source while retaining its PCM position and expression. A choke that has already begun remains effective when its initiating note ends. Pausing both notes retains their pending relative timing; a paused note can still be excluded by another performer whose clock continues. Independent instruments have independent choke ownership. There are no controller-switched articulations, monophonic legato synthesis, or full MPE zone management in this profile.

## Preparation and ownership

Load samples through the existing Loader or wrap a decoded `AudioBuffer` in `Sound`. `AudioInstrument.prepare({ signal })` and bank preparation wait for distinct borrowed sources. Cancellation stops waiting; it does not cancel an unrelated owner's source load or destroy shared samples. Destroying an instrument rejects its outstanding preparation waits. `AudioSystem.prepare(instrument, options)` prepares the actual silent note and effect graph after audio unlock. Await its readiness, then start or cancel the handle.

Prepared notes retain their own graph but do not reserve sounding polyphony. Only their first actual start applies the instrument's `maxVoices` limit and oldest-started-note stealing rule. Cancelling an unused preparation releases its graph and leaves sounding notes intact. A started note retains its reservation during pause; resuming it does not perform another steal.

`AudioSystem.play` returns an ended handle for a locked context, zero note velocity, unmatched or unavailable mappings, or a missed start with `late: 'skip'`. Locked input is never saved for a later burst. `startAt`, `noteOff` and expression deadlines use audio-context seconds, not render time or wall-clock time. Note-off begins release, while `stop()` cancels the voice through the existing lifecycle. Independent playback state belongs to voice/performance/timeline instances; reusable sample mappings do not share transport state.

`InstrumentPerformance.destroy()` stops its own notes; `AudioInstrument.destroy()` stops the instrument's notes across systems; `AudioInstrumentBank.destroy()` forgets borrowed registrations. These operations do not destroy shared Sounds. An already sounding note retains its decoded `AudioBuffer` even when its source Sound is unloaded, including through pause/resume and pending release samples. New direct notes use the source's current load state. Retained timeline playback snapshots decoded buffer references and immutable mappings without copying PCM. Explicit destruction remains different from releasing a Loader claim.

## Optional integration and qualification

Use the native musical timeline for directly bound sample and instrument tracks. [SFZ import](sfz-import.md) documents the exact mapping subset; [Web MIDI input](midi-instrument-input.md) documents channel controls and application-owned permissions. SF2/SF3 parsing, embedded sample-loop discovery and arbitrary sampler modulation matrices are not implemented.

The **Native Instrument Studio** Playground uses generated samples, a native playable keyboard, velocity layers, deterministic variations, envelope presets, sustain, pitch bend, SFZ maps and a numeric/named instrument bank. Its explicit MIDI action requests no SysEx. The samples are generated in source and need no third-party recording license.

Native correctness tests render PCM at 44.1, 48 and 96 kHz, compare pitch/expression/pan with independently constructed Web Audio graphs, verify exact note and release boundaries, and verify pause/choke continuation against numerical references. The reproducible evidence command below optionally writes JSON and WAV artifacts; normal browser CI runs the same correctness assertions without writing evidence. Performance workloads use 32, 64 and 128 simultaneous notes with two layers, report actual allocated graph-node counts separately, retain raw batch timings and make no hardware-output-latency claim.

```sh
EXOJS_AUDIO_EXECUTABLE=/path/to/chromium pnpm exec vitest run \
  --config scripts/qualification/musical-audio/instrument-evidence.config.ts \
  test/audio/browser/instrument-expression.audio.test.ts \
  test/audio/browser/instrument-workload.audio.test.ts --maxWorkers=1
```

References: [Web Audio buffer-source scheduling and k-rate playbackRate](https://www.w3.org/TR/webaudio/#AudioBufferSourceNode), [AudioParam automation](https://www.w3.org/TR/webaudio/#AudioParam), [SFZ trigger semantics](https://sfzformat.com/opcodes/trigger/), [SFZ choke behavior](https://sfzformat.com/opcodes/off_mode/).
