# Sample instruments

The provisional sample instrument API uses the same AudioSystem, buses, native AudioBufferSourceNodes, effect definitions and spatial graph as existing audio. The note velocity has its own field so an emitter can also retain world-space velocity.

```ts
import { AudioInstrument, AudioInstrumentBank, AudioRegion, InstrumentPerformance, seconds } from '@codexo/exojs';

const lead = new AudioInstrument({
  regions: [
    new AudioRegion({ sound: lower, keyRange: [0, 59], rootNote: 48 }),
    new AudioRegion({
      sound: upper,
      keyRange: [60, 127],
      rootNote: 72,
      loop: [0.05, 0.4],
      envelope: { attack: Time.seconds(0.008), release: Time.seconds(0.16) },
    }),
  ],
});
const bank = new AudioInstrumentBank([
  [0, lead],
  ['lead', lead],
]);
await bank.prepare();

const voice = app.audio.play(lead, { note: 64, noteVelocity: 0.8 });
voice.noteOff();
```

A single region can accept just a loaded Sound. The region borrows the Sound's decoded payload and clip window. It does not use or reserve a slot in the ordinary Sound pool. Key and velocity ranges are inclusive. All matching regions layer into one Voice and one insert chain. Root pitch is MIDI 60 by default. Fixed pitch ignores the key difference while retaining explicit tuning. Loop bounds are sample-relative seconds. A one-shot ignores note-off and finishes its native sample.

Set reusable effects on the instrument or override them on a play request. Bus, sends, volume and spatial options use the existing PlayOptions. Region gain and pan affect that region before the shared voice chain. Spatial playback uses the engine panner. Instruments currently use fixed per-note pitch and do not implement motion-derived Doppler or live pitch-bend automation.

## Preparation and ownership

Load samples through the existing Assets sound loader or create a Sound around an AudioBuffer. AudioInstrument.prepare and AudioInstrumentBank.prepare wait for borrowed sources. Pass an AbortSignal to cancel waiting; the original loader owns its I/O. AudioSystem.prepare(instrument, options) prepares the actual silent note and effect graph after audio unlock. Await its ready promise, then start or cancel the handle.

AudioSystem.play returns an ended handle for a locked context, zero note velocity, an unmatched or unavailable region, or a missed start with the skip policy. It never queues locked input for an unexpected burst after unlock. startAt and noteOff take absolute AudioContext seconds. Pausing retains the remaining attack delay and the note's source and envelope positions. Note-off begins the envelope release; stop cancels the voice immediately unless a fade is provided. Application teardown cancels voices through the normal AudioSystem lifecycle.

Each instrument limits active and scheduled notes per AudioSystem, stealing the oldest note at capacity. The default limit is 32. InstrumentPerformance owns only the notes it plays and provides an independent sustain pedal. Its destroy cancels those notes. AudioInstrument.destroy cancels its notes across systems, while AudioInstrumentBank.destroy just releases bank registrations. Both leave borrowed samples alone. An already-playing note retains its decoded PCM if its borrowed Sound is unloaded, and new notes use the Sound's current load state. PCM is shared between notes and programs.

## Optional musical features

- [Read-only sequence playback](musical-sequence.md) uses the existing TempoMap and explicit AudioContext deadlines. Seeking starts with the next authored attack. Muting and soloing adjust track contribution while retaining the timeline and voice state.
- [SFZ import](sfz-import.md) documents exactly which WAV mappings the opt-in importer accepts. SF2 default modulators and generator layering, SF3 decoding and SMF I/O remain outside this provisional profile.
- MidiInstrumentInput accepts an already-authorized Web MIDI input. The application owns the permission request. The adapter handles channels, velocity, sustain and cleanup without requesting SysEx.
- Round robin, release samples, arbitrary region selection controllers and MIDI pitch bend are future capabilities. Choose a program explicitly for gameplay-triggered variations.

The **Sample Instruments and Musical Cues** Playground example uses generated samples, a keyboard chord surface, a named and numeric bank, a generated SFZ map, and a tempo-changing loop with a spatial rhythm cue.
