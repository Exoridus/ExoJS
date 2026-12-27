# Monophonic pitch and input level

Use `PitchDetector` for one singer, note or oscillator on a live audio tap. Supply an existing bus, voice, stream or audio node. The detector borrows its source. Its zero-output capture worklet adds no audible monitor. Open microphone input through the application's explicit user-gesture flow. For recorded, externally generated or decoded mono PCM, use `PitchEstimator` directly.

```ts
import { PitchDetector } from '@codexo/exojs/audio/dsp';

const tuner = new PitchDetector({ source: voice, minHz: 65, maxHz: 1200, referenceHz: 442 });
tuner.onError.add(error => console.error(error));
await tuner.ready;
tuner.onObservation.add(frame => {
  if (frame.voiced) {
    console.log(frame.audioTime, frame.frequencyHz, frame.midi, frame.cents);
  }
});
// When the source seeks, call tuner.reset(). At the end of the scene, call tuner.destroy().
```

```ts
import { PitchEstimator, type PitchObservation } from '@codexo/exojs/audio/dsp';

const estimator = new PitchEstimator(buffer.sampleRate);
const observations: PitchObservation[] = [];
estimator.push(buffer.getChannelData(0), frame => observations.push({ ...frame }));
```

## Window and observation

`push(samples, observe, startFrame?)` consumes any length of Float32 mono PCM. Its first unstamped sample is frame zero. Subsequent unstamped blocks continue at the next frame. An explicit noncontiguous start, invalid sample or `reset()` discards overlap and smoothing. Empty input emits nothing. A full valid window is required after a discontinuity. The estimator reuses its callback object and scratch arrays. Copy an observation before retaining it. Resetting inside a callback discards the rest of that push. Calling push recursively from that callback throws.

| Field                           | Meaning                                                                                                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `epoch`, `sequence`             | Stream segment and zero-based analysis window within it. Compare sequence only within an epoch.                                                                  |
| `centerFrame`, `audioTime`      | Midpoint of the half-open window, in samples and seconds respectively. The midpoint can be a half frame.                                                         |
| `endFrame`, `endAudioTime`      | Exclusive window end, in samples and seconds. The observation can first be calculated here.                                                                      |
| `voiced`, `frequencyHz`         | Periodic estimate accepted in range. Frequency is null otherwise.                                                                                                |
| `midi`, `cents`                 | Continuous equal-tempered note number with MIDI 69 at `referenceHz`, and signed cents from the nearest semitone. Both are null when unvoiced.                    |
| `periodicity`                   | Normalized similarity of the selected period, or the strongest candidate when rejected. Zero without a candidate. It is an uncalibrated signal descriptor.       |
| `rms`, `peak`, `clippedSamples` | Linear full-scale RMS, absolute peak and count at or above absolute amplitude 1 in the raw window. A full-scale sample alone does not establish analog clipping. |
| `active`                        | AC RMS (after subtracting DC) exceeds `silenceRms`. Broadband noise can be active and unvoiced. Energy and periodicity do not identify speech.                   |

The live sample clock is the shared audio context's render clock. For external PCM, frame zero is the origin chosen by the caller. The intrinsic center-to-end latency is `windowSize / (2 * sampleRate)` seconds. At 48 kHz the default midpoint precedes completion by 23 ms. Input devices, graph processing, block formation, worker transfer and notification can add latency. These timestamps cannot identify physical onset or the time sound reaches the ear.

## Configuration

| Option                      | Default                                                           | Accepted values                                                          |
| --------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `minHz`, `maxHz`            | 55, 1600                                                          | Finite ordered limits, from 20 Hz through one quarter of the sample rate |
| `windowSize`                | Ceiling of the larger of 46 ms and 2.5 periods at `minHz`         | Integer 64..32768, at least `ceil(2 * sampleRate / minHz) + 2`           |
| `hopSize`                   | 12 ms rounded to whole samples, clamped to the supported interval | Integer from `ceil(windowSize / 16)` through `windowSize`                |
| `referenceHz`               | 440                                                               | 1..20000 Hz; changes MIDI and cents only                                 |
| `silenceRms`                | 0.001                                                             | 0..1 in linear full-scale units                                          |
| `minPeriodicity`            | 0.85                                                              | 0.01..1                                                                  |
| `maxAgeSeconds` (live only) | 0.1                                                               | Positive finite seconds measured from the window end                     |

The supported sample rate is 8000..192000 Hz. Invalid numeric configurations fail with a RangeError. At high rates with a very low floor, choose a long enough window. A large hop or window increases the delay before changed notes can be observed.

## Live delivery and lifetime

The live detector waits for the shared context to run. `ready` covers both the capture worklet and the dedicated DSP worker. Setup failure rejects readiness. Destroying a pending detector rejects with AbortError. `onError` reports a terminal processor or worker error. The worker uses the same estimator as external PCM. Content Security Policy must permit blob workers and the capture worklet module.

The worklet captures discrete channel zero with three transferable blocks. Each block contains the largest of 256 frames, one configured hop and 10 ms rounded up. The UI thread copies admitted blocks into a single reusable worker transfer buffer. While that buffer is outstanding, additional blocks are dropped. Capture overload, source changes, stale input and context suspension discard continuity. Each subsequent analysis segment warms up from a complete new window. Busy or suspended applications can therefore have periods with no observations. DSP runs off the UI and audio render threads.

The worker returns its buffer and every completed window in frame order. A block can produce at most `ceil(blockFrames / hopSize)` observations, so short hops preserve their original sequence numbers within a bounded delivery. The main thread checks freshness per window and suppresses stale generations, including the rest of a batch when an observation listener resets or destroys the detector. `onObservation` supplies stable snapshots. Poll `latest` to enforce freshness against the context clock. It returns null after expiry, reset, detected gaps, teardown and while suspended. Retaining a previous snapshot does not extend its freshness. Reassigning the same source preserves continuity. Changing sources or calling `reset()` invalidates the displayed result immediately. During a microphone mute the graph may supply genuine silent samples. Destroy the detector to release its worker and capture tap. Source routing, track ownership and the shared context belong to their existing owners.

## Estimator and limits

The estimator computes the normalized square difference function from zero-padded, unwindowed FFT autocorrelation and lag-dependent overlap energy. It discards DC, ignores the zero-lag lobe, and fits a parabola to the strongest local maximum in each subsequent positive lobe. It chooses the earliest candidate above the configured floor and 93% of the strongest interpolated height. A near-perfect double-period candidate can replace an octave-high estimate if it improves periodicity by more than 0.001 and a Hann-weighted projection detects its faint fundamental. Candidates up to 0.5% outside a configured boundary are clamped to allow interpolation error at an exact endpoint. This is an original implementation based on McLeod and Wyvill's MPM. [A Smarter Way to Find Pitch](https://www.cs.otago.ac.nz/graphics/Geoff/tartini/papers/A_Smarter_Way_to_Find_Pitch.pdf)

Adjacent voiced estimates less than 30 cents apart mix 80% current and 20% previous log frequency. Larger transitions pass through immediately. An unvoiced frame clears smoothing. A window that straddles a transition can still reject or misidentify either note. A dominant harmonic, an out-of-range note, polyphony, resonant percussion and inharmonic spectra can all yield plausible but wrong estimates. The output supplies one periodic component per window. It does not separate voices, transcribe chords, detect speech or infer musical intent.

## Generated qualification

The named Vitest files `test/dsp/pitch-qualification.test.ts` and `test/dsp/pitch-spectrum.test.ts` print counts and errors. The comparison uses a direct, fixed-support YIN implementation with cumulative mean normalization, a 0.15 trough threshold and parabolic interpolation. Both methods use identical input windows, frequency range and energy floor. YIN timing varies with the first accepted lag. MPM spends most of its time in two FFTs at a fixed transform size. [YIN, a fundamental frequency estimator for speech and music](https://doi.org/10.1121/1.1458024)

At 24 kHz, each row covers 148 windows across four pitches and independent seeded phases. Errors are absolute cents among voiced windows only. A gross error exceeds 50 cents. An octave error lies within 50 cents of a 1200-cent error. Read rejection counts alongside the errors.

| Signal                                            | MPM voiced / 148 | MPM p95 cents | MPM gross / octave | YIN voiced / 148 | YIN p95 cents | YIN gross / octave |
| ------------------------------------------------- | ---------------: | ------------: | -----------------: | ---------------: | ------------: | -----------------: |
| Sine                                              |              148 |          0.06 |              0 / 0 |              148 |          1.52 |              0 / 0 |
| Harmonic stack                                    |              148 |          0.14 |              0 / 0 |              148 |          1.58 |              0 / 0 |
| Missing fundamental (partials 2 and 3)            |              148 |          0.16 |              0 / 0 |              148 |          1.55 |              0 / 0 |
| Faint fundamental (amplitudes 0.03 and 0.85)      |              148 |          0.10 |              0 / 0 |              111 |       1201.17 |          111 / 111 |
| Hard clipping                                     |              148 |          0.34 |              0 / 0 |              148 |          1.82 |              0 / 0 |
| 5 Hz vibrato, +/-50 cents                         |              148 |          6.45 |              0 / 0 |              148 |         12.94 |              0 / 0 |
| Glissando, 1.2 octaves/s                          |              148 |          4.44 |              0 / 0 |              148 |         11.69 |              0 / 0 |
| Octave step, including an out-of-range upper note |              128 |          0.07 |              3 / 3 |              127 |          1.53 |              2 / 2 |
| 20 dB SNR                                         |              148 |          2.72 |              0 / 0 |              148 |          5.29 |              0 / 0 |
| 10 dB SNR                                         |              148 |         15.55 |              0 / 0 |              148 |        102.83 |             37 / 0 |
| 0 dB SNR                                          |                0 |             - |              0 / 0 |                0 |             - |              0 / 0 |

Both methods rejected every silence, DC-only, seeded white-noise and sparse impulse window (148 each). Raising MPM's relative peak cutoff from 0.93 to 0.999 in isolation resolved the faint-fundamental fixture but caused 91 gross errors on the 10 dB fixture. This trade-off motivated the narrow double-period check.

The spectral sweep covers 61 frequencies across 55..1600 Hz at 8, 16, 22.05, 44.1, 48 and 96 kHz. Sine, triangle and square had zero gross errors in 366 windows each. Band-limited saw had 2/366, missing fundamental 5/362, and faint fundamental 11/343 voiced with 23 rejected. A harsh 19-partial stack with slowly decaying amplitudes had **38 gross errors in 366 windows**, 35 of them octave errors. Few samples per cycle and substantial high harmonics make octave selection particularly fragile. These results cover generated mono signals only.

On a shared AMD EPYC 7763 host under Node 24, 332 timed default hops after a one-second warmup on the faint-fundamental fixture gave the following descriptive costs. They exclude capture, message transfer and browser scheduling.

| Rate     | Window / hop | Estimator typed-array bytes | Median / p95 / p99 time per hop |
| -------- | -----------: | --------------------------: | ------------------------------: |
| 8 kHz    |     368 / 96 |                      17,452 |        0.076 / 0.107 / 0.129 ms |
| 44.1 kHz |   2029 / 529 |                      77,528 |        0.434 / 0.707 / 1.936 ms |
| 48 kHz   |   2208 / 576 |                      80,032 |        0.389 / 0.569 / 0.610 ms |
| 96 kHz   |  4416 / 1152 |                     160,044 |        1.156 / 1.642 / 8.692 ms |
| 192 kHz  |  8832 / 2304 |                     320,066 |        2.866 / 3.580 / 3.689 ms |

At 24 kHz, the test measured median MPM/YIN costs of 137/88 microseconds on the 10 dB fixture and 138/358 microseconds on white noise. The estimator's fixed scratch space and the worker credit bound memory use independently of stream length. These measurements do not establish device capture latency, hard timing guarantees or performance on phones.
