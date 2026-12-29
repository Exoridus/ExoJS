# Native musical timelines

`AudioTimeline` binds samples and instruments directly to authored tracks. Each `AudioSystem.play()` call creates an independent native voice. The immutable `MusicalSequence` remains the reusable score and serialization format; applications do not construct a separate sequence player.

```ts
import { AudioInstrument } from '@codexo/exojs/audio';
import { AudioTimeline } from '@codexo/exojs/audio/music';

const piano = new AudioInstrument(pianoSample);
const timeline = new AudioTimeline({ bpm: 120, length: 4, loop: true, seed: 7 });
timeline.addTrack(piano, { name: 'Piano' }).note(0, 'C4', 1).note(1, 'E4', 1).note(2, 'G4', 1).chord(3, ['C4', 'E4', 'G4'], 1);
timeline.addTrack(kick).trigger(0).trigger(2);

await timeline.prepare();
// Start from an audio-ready interaction or AudioSystem.onUnlock.
const music = app.audio.play(timeline);
music.setTrackMute(1, true, { division: 'bar', fadeBeats: 4 });
```

A Sound track supports both pitched `note()` events and natural-pitch `trigger()` events. A trigger preserves the sample's natural duration, gain, mute and playback-rate defaults, ignores its default looping flag, and has no authored note-off. Its velocity and track gain multiply the captured sample gain. Instrument and region tracks use `note()` and `chord()`. Overlapping regions remain layers. `repeat(count, span)` duplicates the current authored phrase at explicit beat offsets without introducing another clip or pattern hierarchy. Trailing rests use the timeline's explicit `length`.

`timeline.toSequence()` produces an immutable score. `AudioTimeline.fromSequence(score, sources)` binds a reused or imported score to one Sound, AudioRegion, or AudioInstrument per track. `MusicalSequence.toJSON()` and `fromJSON()` use `exojs.musical-sequence`, version 1. This format contains no JavaScript and no runtime audio nodes. Source resource dependencies belong to the asset definition or the application's binding list.

## Time domains

All authored positions and note durations use quarter-note beats. `TempoMap` converts attacks and releases separately, so a held note can cross an authored tempo change. `TimeSignatureMap` separately maps zero-based notated bars and beats: one notated eighth-note beat in 6/8 is half a quarter-note authoring beat. Every time-signature change begins a new bar; a preceding partial bar counts as a bar. This explicit authored interpretation is independent of an estimated live meter or a listener's perceived pulse.

`playback.seekBeat(beat)` names quarter notes. The native `Seekable`-compatible `seek(seconds)` and `time` use seconds from score zero. `AudioTimelinePlayOptions.startAt` names absolute AudioContext seconds. `playbackRate` multiplies musical tempo without changing sample pitch; pitch bend remains an instrument control. `setTempo(map)` keeps the current musical position and retimes not-yet-released notes and future attacks. Assigning `bpm` replaces future tempo changes with the chosen constant tempo.

The native scheduler uses the AudioContext clock and one bounded lookahead refill timer per playback instance. Scene and render frames do not submit musical attacks. Default lookahead is 100 ms; the default capacity is 4,096 attacks and 4,096 control segments per refill, configurable up to 65,536. Capacity exhaustion stops that playback with an explicit error. Timer failures dispatch `onScheduleError` before deterministic teardown. Long main-thread stalls can still exhaust the lookahead and skip expired attacks; a precise event timestamp alone cannot guarantee an audible deadline. Required browser qualification measures rendered PCM separately from scheduling traces.

The existing TweenSystem advances simulation animation once per frame. AnimationController clips likewise apply poses in their animation-system domain. Audio authoring therefore remains specialized rather than moving musical playback onto these frame callbacks. Both domains can consume an explicit clock mapping without changing their execution ownership. The native Web Audio scheduling and AudioParam automation semantics are specified in the [Web Audio API](https://webaudio.github.io/web-audio-api/).

## Playback and ownership

`pause()` retains sounding and queued voices and freezes their pending attack and release delays. `resume()` continues the same transport. Browser AudioContext suspension freezes audio time; its state-change event resumes refilling when the context runs again. Playing while locked returns an ended capability-bearing voice and never queues a later burst of attacks. `AudioSystem.prepare(timeline)` builds a silent aggregate graph and starts no notes until the prepared handle starts.

A loop plays its intro once, repeats a half-open range, and gates crossing held notes at its boundary. One-shot regions and natural-duration triggers retain their natural tails. Normal completion waits for the owned release tails; pause and resume still control those tails after the score reaches its end, without starting the score again. `stop()` ends that playback voice; play the authored timeline again to obtain an independent run. `destroy()` also removes the scheduler, buses, cues and native voice resources. Teardown attempts every owned release before propagating the first failure, including failures from application note-end callbacks.

Seeking defaults to `next-attack`: earlier attacks do not replay. The explicit `retrigger` policy restarts still-held authored notes with new sample envelopes and the remaining gate duration. It does not claim to reconstruct the historical waveform or oscillator phase of the interrupted note.

The authoring timeline borrows explicitly supplied instruments and Sounds. When a playback starts or is prepared, it retains the existing decoded AudioBuffer references through private native Sound descriptors and copies the immutable instrument mappings. PCM is shared, never copied or decoded again. These descriptors preserve sample clip windows and original sample-rate metadata. Evicting or destroying a source handle cannot silence future notes in that playback; changing a resource's decoded buffer does not replace a playback's captured sample epoch. Bind a new source to adopt replacement audio deliberately. New playback requires every referenced sample loaded with a nonempty window; `await timeline.prepare()` waits for loading without unlocking audio. Cancelling preparation or destroying that authoring timeline aborts only its own wait; shared sample loading and borrowed instruments remain owned by their callers.

Each playback has independent voice limits, variation state and sample pools. Removing a track reclaims its buses and retained descriptors after its last native voice ends. The aggregate owns its scheduler, native buses, retained descriptors and cues, so AudioSystem and scene teardown stop the complete operation through the existing voice lifecycle. Explicit `timeline.destroy()` stops the instances created from that timeline and releases implicit instruments, while borrowed source assets remain owned by their original caller.

## Live edits and adaptive music

Tracks are editable authoring objects. Change or remove future note attacks with `track.clear(from, through)`, append new notes, add or remove tracks, and call `music.update(timeline)` to apply a new snapshot. Already sounding voices keep their current notes and release tails. Queued future attacks are cancelled and rebuilt, so an edit neither duplicates an attack nor stops an unrelated audible note. An edit does not retrospectively change an envelope that has already started. Runtime tempo, volume, mute, solo and pending quantized mix changes survive note-only edits. Changing an authored tempo map or track mix setting explicitly replaces that setting; changing the authored tempo also retimes pending releases. Use `setTempo()` to change an individual playback instance directly. Optional track IDs preserve identity when rebuilding authoring data, and imported sequence IDs remain intact. Changing `timeline.loop` and applying `update()` changes the playback's loop range; a changed loop starts a new unwrapped iteration at the current local beat. Invalid score or loop edits, and newly bound samples that are not ready, are rejected before existing attacks are cancelled.

`setTrackVolume`, `setTrackMute` and `setTrackSolo` accept an optional `{ division, fadeBeats }`. Numeric divisions are quarter-note subdivisions; `'bar'` uses authored time signatures. Native GainNode automation performs the transition at the audio-clock boundary and across tempo changes. Tracks keep independent active fades, and only future commands occupy the bounded transition queue. All tracks retain phase while muted. This supports percussion entering on a bar, exploration layers fading into combat, or a continuous stem mix without restarting the arrangement.

`track.control(beat, { pitchBend, expression, pan }, transitionBeats)` authors optional channel controls. Pitch bend is in semitones, expression is normalized gain, and pan is in [-1, 1]. Native pitch ramps interpolate playback-rate ratio; gain and pan ramps interpolate their native parameters in AudioContext seconds between converted musical endpoints. Notes beginning inside a ramp receive the analytical current value and its remaining transition. Overlapping ramps, pause/resume and main-thread refill recovery preserve that state. A tempo edit anchors the current gain, pan and pitch-ratio values before converting the remaining ramp duration, preventing a discontinuity when only future tempo changes. Adaptive track fades use the same continuity policy. Transitions longer than 60 audio seconds are submitted as bounded native segments. Notes with no controls allocate no controller automation or extra stereo node.

`music.cue(sample, { division: 'bar' })` schedules an independently routed stinger. It shares the authored clock and remains owned by the aggregate voice. An instrument cue accepts a note and a positive quarter-note duration, defaulting to one beat. Explicit transport discontinuities stop outstanding cues; ordinary mix changes do not.

## Synchronization

`music.read(reusableSnapshot)` writes an authoritative musical position, tempo, quarter-note phase, notated bar phase and revision without allocating a new snapshot. A visual consumer can derive a continuous pulse from `beatPhase` instead of restarting a particle or lighting effect every frame. This interface imports no Lighting, VFX, Spatial or animation package.

`music.quantize({ division: 0.5 })` returns a future authored boundary with an AudioContext timestamp, quarter-note position and revision. `isCurrent(boundary)` rejects expired boundaries and mappings invalidated by a pause, seek, tempo change, rate change or score update. A live BeatDetector estimate is a different authority and must not be passed off as this authored clock.

`AudioOutputClock` already correlates AudioContext time with `performance.now()` and uses the browser's output timestamp where available. Use it to compare input events or choose a visual presentation time. Output-device latency, render latency, input latency and acoustic travel remain separate measurements; applying an additional output-latency correction to an output-timestamp correlation would count it twice.

## Reproducible qualification

Run `EXOJS_AUDIO_EXECUTABLE=/path/to/chromium node --import tsx scripts/qualification/musical-audio/timeline.ts --output=.tmp/musical-timeline` from the repository root. The command records exact source SHA-256 identities, host metadata, complete native and benchmark logs, per-fixture PCM measurements, and all raw scheduler timing samples. Set `EXOJS_AUDIO_BROWSER=firefox` or `webkit` with the corresponding installed Playwright browser to qualify another engine.

The native render suite independently measures attacks and release gates at 44.1 kHz and 48 kHz, chords, tempo changes, intro and loop wraps, compound-meter fades, pause/resume during gates and release tails, controller retiming, and continuity when held and newly entering notes share a tempo-edited channel ramp. The live test uses the complete AudioSystem timeline graph and a real PcmCapture AudioWorklet, including an intentional main-thread stall inside the submitted lookahead. Neither test measures speakers, acoustic latency or physical MIDI.

The scheduler benchmark separates 1, 5 and 16-track scores (256 events per track) into preparation, refill, explicit future-score update, and adaptive gain-plan costs. It uses inert deadline-aware voice handles to isolate scheduler work. Native node creation, sample-layer count, DSP execution and hardware output costs belong to the separate instrument and worklet measurements; they must not be inferred from these scheduler timings.
