# Musical sequences

A `MusicalSequence` describes a score in quarter-note beats, including any trailing rest. Each track can have overlapping notes. Put tempo changes in a `TempoMap` and assign an instrument to each track when constructing the player.

For example, given an existing `scene` and its loaded `instrument`:

```ts
import { MusicalSequence, MusicalSequencePlayer, TempoMap } from '@codexo/exojs/audio-fx';

const score = new MusicalSequence({
  tempo: new TempoMap([
    { beat: 0, bpm: 120 },
    { beat: 4, bpm: 90 },
  ]),
  length: 8,
  tracks: [
    {
      name: 'Lead',
      notes: [
        { beat: 0, duration: 1, note: 60 },
        { beat: 3.5, duration: 1, note: 67, velocity: 0.75 },
      ],
    },
  ],
});

const player = scene.track(new MusicalSequencePlayer(scene.app.audio, score, [{ instrument }], { loop: { start: 0, end: 8 } }));

// Call from an audio-ready interaction or an AudioSystem.onUnlock callback.
player.play();
```

Play and resume return false when the audio context is locked. The player borrows its instruments and any supplied audio buses. Keep it with its owning scene or call `destroy()` to cancel the refill timer and stop its voices. When a scene can pause or suspend, connect those events to `pause()`. Resume only if the transport was paused.

The player converts note attack and release beats separately, so a held note can cross an authored tempo change. Optional per-track `sustain` events use `{ beat, down }` to hold notes through their written gate. A change at the gate beat takes effect before the release. A loop boundary still releases gated voices. A short lookahead submits both deadlines to Web Audio on the audio-context clock. It works independently of scene frames. Main-thread stalls that exhaust the lookahead can skip late attacks. Dense windows use a bounded refill, and the instrument's voice limit can steal notes, including notes queued ahead of an attack.

`pause()` retains notes already scheduled or sounding. Each voice holds its remaining attack or release delay until `resume()`. `seek(beat)` cancels those voices and starts scheduling from that beat, including any attack precisely at the new position. Notes whose attacks precede the seek position do not retrigger. `stop()` also rewinds to beat zero.

A loop plays its intro once, repeats the half-open interval from start to end, and schedules the release of crossing notes at the loop boundary. One-shot layers continue to their natural end. Seeking to or beyond the loop end returns to the loop start. Looping can repeat across tempo changes. Track volume, mute and solo use zero-based track indices and affect queued as well as sounding voices. Set the instrument or track bus to route effects independently from the authored score.
