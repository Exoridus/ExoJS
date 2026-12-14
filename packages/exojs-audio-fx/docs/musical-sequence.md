# Native musical timelines

`AudioTimeline` binds samples and instruments directly to authored tracks. Each `AudioSystem.play()` call creates an independent native voice. The immutable `MusicalSequence` remains the reusable score and serialization format; applications do not construct a separate sequence player.

```ts
import { AudioInstrument } from '@codexo/exojs';
import { AudioTimeline } from '@codexo/exojs/audio-fx';

const piano = new AudioInstrument(pianoSample);
const timeline = new AudioTimeline({ bpm: 120, length: 4, loop: true, seed: 7 });
timeline.addTrack(piano, { name: 'Piano' }).note(0, 'C4', 1).note(1, 'E4', 1).note(2, 'G4', 1).chord(3, ['C4', 'E4', 'G4'], 1);
timeline.addTrack(kick).trigger(0).trigger(2);

await timeline.prepare();
// Start from an audio-ready interaction or AudioSystem.onUnlock.
const music = app.audio.play(timeline);
music.setTrackMute(1, true, { division: 'bar', fadeBeats: 4 });
```

A Sound track supports both pitched `note()` events and natural-pitch `trigger()` events. A trigger preserves the sample's natural duration, ignores its default looping flag, and has no authored note-off. Instrument and region tracks use `note()` and `chord()`. Overlapping regions remain layers. `repeat(count, span)` duplicates the current authored phrase at explicit beat offsets without introducing another clip or pattern hierarchy. Trailing rests use the timeline's explicit `length`.

`timeline.toSequence()` produces an immutable score. `AudioTimeline.fromSequence(score, sources)` binds a reused or imported score to one Sound, AudioRegion, or AudioInstrument per track. `MusicalSequence.toJSON()` and `fromJSON()` use `exojs.musical-sequence`, version 1. This format contains no JavaScript and no runtime audio nodes. Source resource dependencies belong to the asset definition or the application's binding list.

## Time domains

All authored positions and note durations use quarter-note beats. `TempoMap` converts attacks and releases separately, so a held note can cross an authored tempo change. `TimeSignatureMap` separately maps zero-based notated bars and beats: one notated eighth-note beat in 6/8 is half a quarter-note authoring beat. Every time-signature change begins a new bar; a preceding partial bar counts as a bar. This explicit authored interpretation is independent of an estimated live meter or a listener's perceived pulse.

`playback.seekBeat(beat)` names quarter notes. The native `Seekable`-compatible `seek(seconds)` and `time` use seconds from score zero. `AudioTimelinePlayOptions.startAt` names absolute AudioContext seconds. `playbackRate` multiplies musical tempo without changing sample pitch; pitch bend remains an instrument control. `setTempo(map)` keeps the current musical position and retimes not-yet-released notes and future attacks. Assigning `bpm` replaces future tempo changes with the chosen constant tempo.

The native scheduler uses the AudioContext clock and one bounded lookahead refill timer per playback instance. Scene and render frames do not submit musical attacks. Default lookahead is 100 ms; the default capacity is 4,096 attacks per refill, configurable up to 65,536. Capacity exhaustion stops that playback with an explicit error. Long main-thread stalls can still exhaust the lookahead and skip expired attacks; a precise event timestamp alone cannot guarantee an audible deadline. Required browser qualification measures rendered PCM separately from scheduling traces.

The existing TweenSystem advances simulation animation once per frame. AnimationController clips likewise apply poses in their animation-system domain. Audio authoring therefore remains specialized rather than moving musical playback onto these frame callbacks. Both domains can consume an explicit clock mapping without changing their execution ownership. The native Web Audio scheduling and AudioParam automation semantics are specified in the [Web Audio API](https://webaudio.github.io/web-audio-api/).

## Playback and ownership

`pause()` retains sounding and queued voices and freezes their pending attack and release delays. `resume()` continues the same transport. Browser AudioContext suspension freezes audio time; its state-change event resumes refilling when the context runs again. Playing while locked returns an ended capability-bearing voice and never queues a later burst of attacks. `AudioSystem.prepare(timeline)` builds a silent aggregate graph and starts no notes until the prepared handle starts.

A loop plays its intro once, repeats a half-open range, and gates crossing held notes at its boundary. One-shot regions and natural-duration triggers retain their natural tails. Normal completion waits for the owned release tails. `stop()` ends that playback voice; play the authored timeline again to obtain an independent run. `destroy()` also removes the scheduler, buses, cues and native voice resources.

Seeking defaults to `next-attack`: earlier attacks do not replay. The explicit `retrigger` policy restarts still-held authored notes with new sample envelopes and the remaining gate duration. It does not claim to reconstruct the historical waveform or oscillator phase of the interrupted note.

The timeline borrows explicitly supplied instruments and Sounds. Its implicit single-sample instruments do not own decoded PCM. Individual native source nodes retain the PCM they already use. The aggregate voice owns its native track buses, scheduler and cue voices, so AudioSystem and scene teardown can stop the complete musical operation through the established native voice lifecycle.

## Live edits and adaptive music

Tracks are editable authoring objects. Change or remove future note attacks with `track.clear(from, through)`, append new notes, add or remove tracks, and call `music.update(timeline)` to apply a new snapshot. Already sounding voices keep their current notes and release tails. Queued future attacks are cancelled and rebuilt, so an edit neither duplicates an attack nor stops an unrelated audible note. An edit does not retrospectively change an envelope that has already started. Use `setTempo()` for deliberate retiming of pending release deadlines.

`setTrackVolume`, `setTrackMute` and `setTrackSolo` accept an optional `{ division, fadeBeats }`. Numeric divisions are quarter-note subdivisions; `'bar'` uses authored time signatures. Native GainNode automation performs the transition at the audio-clock boundary and across tempo changes. All tracks retain phase while muted. This supports percussion entering on a bar, exploration layers fading into combat, or a continuous stem mix without restarting the arrangement.

`music.cue(sample, { division: 'bar' })` schedules an independently routed stinger. It shares the authored clock and remains owned by the aggregate voice. An instrument cue accepts a note and a positive quarter-note duration, defaulting to one beat. Explicit transport discontinuities stop outstanding cues; ordinary mix changes do not.

## Synchronization

`music.read(reusableSnapshot)` writes an authoritative musical position, tempo, quarter-note phase, notated bar phase and revision without allocating a new snapshot. A visual consumer can derive a continuous pulse from `beatPhase` instead of restarting a particle or lighting effect every frame. This interface imports no Lighting, VFX, Spatial or animation package.

`music.quantize({ division: 0.5 })` returns a future authored boundary with an AudioContext timestamp, quarter-note position and revision. `isCurrent(boundary)` rejects expired boundaries and mappings invalidated by a pause, seek, tempo change, rate change or score update. A live BeatDetector estimate is a different authority and must not be passed off as this authored clock.

`AudioOutputClock` already correlates AudioContext time with `performance.now()` and uses the browser's output timestamp where available. Use it to compare input events or choose a visual presentation time. Output-device latency, render latency, input latency and acoustic travel remain separate measurements; applying an additional output-latency correction to an output-timestamp correlation would count it twice.
