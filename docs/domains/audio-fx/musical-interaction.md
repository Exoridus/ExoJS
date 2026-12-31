# Authored musical interaction

`MelodyReference`, `MelodyMatcher`, `TempoMap` and `AudioCalibration` run on plain data in a browser or Node. A `PitchDetector` can supply observations live. A recording analysis or a test fixture can supply the same timestamps and continuous MIDI pitches offline.

## From a tuner reading to duration evidence

A tuner can compare its latest estimate with the expected pitch. Checking that reading once per animation frame gives different totals on different displays, counts stale readings during pauses, and misses short notes between frames. Author the intervals once and submit each analysis observation once instead.

```ts
import { Time } from '@codexo/exojs';
import { MelodyMatcher, MelodyReference, TempoMap } from '@codexo/exojs/audio/music';

const tempo = new TempoMap([
  { beat: 0, bpm: 120 },
  { beat: 4, bpm: 90 },
]);
const chart = new MelodyReference([
  { start: tempo.beatToTime(0), end: tempo.beatToTime(1), midi: 69, phraseId: 'call' },
  { start: tempo.beatToTime(1), end: tempo.beatToTime(2), midi: null },
]);
const comparison = new MelodyMatcher(chart, { referenceStartAudioTime: 10, maxGapSeconds: Time.seconds(0.1) });

// Four observations projected from a live detector or produced offline.
for (const audioTime of [10, 10.02, 10.04, 10.06]) {
  comparison.observe({ audioTime, midi: 69.25, voiced: true });
}
const first = comparison.result(0);
// About 0.06 seconds observed and correct; mean absolute pitch error is 25 cents.
```

In a live consumer, pass the detector observation itself to `observe`. `audioTime` is the signal analysis time (the center of the detector window), in the same seconds-based clock used for `referenceStartAudioTime`. UI delivery time and the right edge of that analysis window can differ from its center. Chart time is `audioTime - referenceStartAudioTime - offsetSeconds`. The default origin and offset are zero. `reset()` discards all results and chronology, allowing a replay from an earlier time. Construct a new matcher when a new take changes the chart's origin or the offset.

`MelodyReference` copies its input into frozen, ordered, nonoverlapping `[start, end)` intervals in seconds from chart zero. Author rests with `midi: null`; unauthored gaps have no target and accrue no statistics. `noteAt` returns the interval including any optional `phraseId`, or `null` in a gap. Fractional MIDI targets in 0..127 represent detuned notes. Group `result(index)` values by the corresponding chart entries for phrase summaries.

Between consecutive observations the matcher holds the earlier estimate and apportions the interval across note boundaries. A gap longer than `maxGapSeconds` (default 0.1) earns zero duration across that whole gap. An epoch change or a missed sequence number also breaks continuity. A stale epoch, repeated timestamp or repeated sequence cannot add coverage. Untagged observations can form their own contiguous segment without erasing the highest tagged epoch or its last accepted sequence. A newer tagged epoch breaks continuity even when its timestamp rewinds. Order offline estimates by increasing analysis time. For a clock rewind, `reset()` explicitly starts over. The first and last observations each need an adjacent observation to establish any duration. Use unvoiced observations (`midi: null`, `voiced: false`) for measured absence of a pitch. Loud noise can also be unvoiced. Missing data establishes neither an unvoiced interval nor a held pitch.

For a microphone take, retain the `AudioInput` alongside its voice. A muted or ended stream can still supply zero-valued graph samples; rejecting their pitch does not establish a measured rest. Stop the take when `input.state !== 'live'`, retaining the evidence already collected. Subscribe to `onStateChange` and check current availability before forwarding each window: direct writes to a track's `enabled` property and `track.stop()` can change state without a notification. The melody-matching example implements this policy and releases its input subscription with the take.

| Result                                     | Interpretation                                                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observedSeconds`                          | Duration covered by accepted observation intervals inside this note or rest.                                                                                                |
| `voicedSeconds`                            | Covered duration carrying a pitch. Available for rests too.                                                                                                                 |
| `correctSeconds`                           | Voiced time within `toleranceCents` for a note, or measured unvoiced time for a rest.                                                                                       |
| `meanAbsoluteErrorCents`                   | Duration-weighted absolute pitch error over voiced note coverage, using the configured octave and transposition policy. Null for rests or when no voiced time was observed. |
| `onsetErrorSeconds`, `releaseErrorSeconds` | Signed time of the observed entry into or exit from the pitch tolerance, relative to the authored start or end. Negative is early. Null without an attributable transition. |

A transition can match a nearby edge on either side of the authored time. The nearest eligible note edge within `timingWindowSeconds` (default 0.15) wins; a tie goes to the earlier edge. Each note keeps the closest observed transition for each edge. Contiguous same-pitch notes with no observable pitch or voicing transition have no independent measured attack. Vibrato that crosses the tolerance can produce a transition. Timing resolution depends on detector window, hop and voicing decisions. `transposeSemitones` shifts the targets and `octaveTolerant` optionally measures distance to the nearest octave equivalent. Defaults are zero transposition, octave-sensitive matching and an inclusive 50-cent tolerance. Positive tolerance boundaries allow floating-point rounding in the authored MIDI-to-cents conversion. A zero tolerance compares the represented values exactly.

The matcher retains one previous estimate and one accumulator per authored interval. `result(index)` returns a detached snapshot on demand. A game can divide correct duration by full authored duration to penalize missing input, or by observed duration to grade only the evidence collected. Decide how much coverage a grade needs before dividing. Phrase weights, combos, difficulty and scoring remain application choices.

## Authored tempo and note names

A `TempoMap` begins at beat zero. Each change specifies an increasing beat and a finite positive BPM. `beatToTime` and `timeToBeat` integrate the constant tempo of each segment. The first tempo extends backward for count-ins and the last extends beyond the final change. `quantizeBeat(beat, step)` returns the nearest multiple of a positive step in beats (one by default), with ties toward the later beat. Decimal midpoint comparisons allow floating-point rounding up to one part in a trillion of a subdivision. Convert input time to a beat, quantize and convert back to get a position on the authored grid. For input error, subtract the target time from the original unquantized time. Scheduling and clock selection belong to the caller. The map models instantaneous tempo changes and a single beat unit.

`frequencyToMidi` and `midiToFrequency` use twelve-tone equal temperament and default A4 to 440 Hz, with optional positive `referenceHz`. Fractional or extended numeric pitches are supported where conversion is finite and representable. `centsBetween(observedHz, targetHz)` is signed and positive for a sharp observation. `midiToNoteName` rounds a pitch in 0..127 to a scientific-pitch name with sharps, e.g. MIDI 60 is `C4`. `noteNameToMidi` accepts the letters A-G (either case), an optional ASCII `#` or `b`, and a signed octave, e.g. `Db4` or `C-1`.

## Mapping paired event times

```ts
import { AudioCalibration } from '@codexo/exojs/audio/dsp';

const calibration = AudioCalibration.estimate(
  [
    { referenceTime: 1, observedTime: 1.08 },
    { referenceTime: 2, observedTime: 2.09 },
    { referenceTime: 3, observedTime: 3.08 },
    { referenceTime: 4, observedTime: 4.07 },
  ],
  'Synthetic chart clock and detector clock, equal origins',
);
const referenceTime = calibration.toReferenceTime(5.08); // 5 seconds
```

Identify the same physical or logical event in each clock before supplying its pair. The fixed offset is the median of `observedTime - referenceTime`. Positive means the observation arrives late in the supplied domains. Pass `calibration.offsetSeconds` to a matcher accepting raw observations, **or** map each time with `toReferenceTime` and leave the matcher offset at zero. If the measured offset already includes clock origin differences, select the matcher origin in the resulting reference domain. Applying a single measured delay twice shifts all scores.

`sampleCount`, `provenance` and `jitterSeconds` retain measurement context. Jitter is the median absolute deviation about the fixed offset, in seconds, and is null for a single pair. `driftPpm` is a diagnostic offset trend in microseconds per reference second. At least four distinct reference events are required. The estimator sorts the events by reference time, pairs the earliest half with the latest half (skipping the middle event for odd counts), then takes the median of those slopes. A sustained nonzero trend can indicate a clock-rate mismatch. Small sample counts, short calibration spans, changing latency and poor event correspondence can dominate the estimate. Drift is reported separately from the fixed mapping.

Include the clock domains, measurement method, routing and device configuration in `provenance`. A tap-to-click experiment includes the player's timing and UI/input path. A synthetic pair tests the mapping formula. Hardware input/output latency and acoustic timing require measurement with an appropriate physical reference. Recollect pairs when routing or devices change.
