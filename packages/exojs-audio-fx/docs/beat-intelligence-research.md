# Beat intelligence: algorithm choices and qualification

## Scope and baseline

This development starts from the integrated musical-audio source at `efc7491f`, following production `next` at `647838f4`. The existing live detector already has logarithmic mel novelty, adaptive onset thresholds, fast and slow autocorrelation windows, competing tempo candidates, a phase tracker, onset-supported acquisition, meter evidence, epoch invalidation and expiring forecasts. Those mechanisms remain the live architecture.

The initial named MIR suites were run before implementation. Twelve deterministic synthetic controls and thirteen existing CC0 recordings are retained. Exactly three recordings have reviewed independent annotations: `descend-gameplay`, `vampires-piano` and `2-jazz`. The other ten have structural coverage and unreviewed reference material; they do not have accuracy scores. The existing annotations were prepared independently from ExoJS using external tracking and auditory reference review, as described in `test/fixtures/music/README.md`. Since these fixtures were inspected during development, they are regression material, not a held-out generalization claim.

Beat matching uses the existing independently tested maximum-cardinality, minimum-error one-to-one matcher with a ±70 ms window. Full recording excerpts are scored, including acquisition; no five-second startup trim is applied. These choices must accompany reported numbers. A constant tempo with the wrong phase can score poorly, and duplicated half-period events count as false positives.

## Research selection

| Technique                                                                | Relevant evidence                                                                                                                                          | Production decision                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Log-spectral novelty with frequency-neighbour maxima                     | Böck and Widmer, _Maximum Filter Vibrato Suppression for Onset Detection_ (DAFx 2013)                                                                      | Share the allocation-free temporal flux primitive. Add a bounded frequency neighbourhood to offline analysis. Preserve the existing live features until real-time and accuracy tradeoffs warrant a separate change.                                                |
| Complex-domain novelty and phase deviation                               | These require phase prediction and additional FFT state; spectral motion still requires interpretation                                                     | Defer a live replacement. The measured tempo-ramp failure came from clock adaptation after feature extraction, so another onset feature would not directly correct its cause.                                                                                      |
| Autocorrelation, periodicity combs and tempo hypotheses                  | Existing ExoJS `dsp/tempogram.ts` provides a shared numerical implementation                                                                               | Reuse its candidate scoring with non-causal local windows offline. Keep alternative hypotheses and octave ambiguity explicit.                                                                                                                                      |
| Dynamic-programming beat paths                                           | Ellis, _Beat Tracking by Dynamic Programming_ (JNMR 2007)                                                                                                  | Use the complete novelty curve with a squared log-period transition penalty offline. Separate paths across unsupported gaps, preserving earlier sections. This is a new bounded implementation using the existing DSP, not a copy of a reference playback runtime. |
| Online phase-locked adaptation                                           | Existing live state, recent attack intervals and confirmed fast-window drift                                                                               | Correct the phase period only when both recent attack intervals and repeated fast tempo estimates agree and phase support has degraded.                                                                                                                            |
| Dynamic Bayesian networks, particle filters and learned beat activations | Maintained madmom reference code exposes both offline DBN and online approximations; ISMIR 2016 work combines learned activations with structured decoding | Defer mandatory learned models. They require a new state/model budget and independent calibration corpus. The present default remains deterministic, self-contained and optional through audio-fx.                                                                 |
| Accent-cycle model comparison                                            | Repeated energy patterns offer cycle evidence but do not determine notation                                                                                | Offline analysis compares bounded 3-, 4-, 5-, 6- and 7-pulse cycle models with an explicit complexity penalty and separation margin. Uncertain cycle or phase remains null; the notated denominator remains null.                                                  |

Primary sources and reference implementations:

- [Böck and Widmer, DAFx 2013](https://www.cp.jku.at/research/papers/Boeck_Widmer_DAFx_2013.pdf).
- [Ellis, 2007 author manuscript](https://www.ee.columbia.edu/~dpwe/pubs/Ellis07-beattrack.pdf).
- [madmom beat-tracking reference implementation](https://github.com/CPJKU/madmom/blob/main/madmom/features/beats.py).
- [ISMIR 2016 original proceedings](https://ismir2016.ismir.net/event/proceedings/index.html).
- [mir_eval beat evaluation conventions](https://mir-eval.readthedocs.io/latest/api/beat.html).

The maximum-filter principle follows spectral trajectories across frequency. The previous live comment described its same-band temporal maximum as “SuperFlux-lite”; that description was too broad. The shared primitive now names the temporal and frequency operations explicitly. The offline implementation uses mel bands and a short temporal history; it is not claimed to reproduce the original paper's complete front end or its published benchmark accuracy.

## Measured live correction and rejected alternatives

The confirmed fast-tempo path updated the displayed BPM while leaving the PLL's period unchanged until a much larger mismatch. On the controlled 120→150 BPM ramp this produced phase errors and duplicate beats even though tempo evidence was already moving.

An initial unconditional update fixed the ramp but badly damaged expressive jazz. A phase-confidence guard alone still degraded that recording. The selected correction also requires the last three attack intervals to agree within 5% of the proposed period. It uses the existing sixteen-onset ring and does not allocate another history or reset metrical ownership.

| Regression material                |   Baseline beat F1 |  Selected live correction | Meaning                                                                                                    |
| ---------------------------------- | -----------------: | ------------------------: | ---------------------------------------------------------------------------------------------------------- |
| 120→150 BPM controlled ramp        |             0.4906 |                    0.9630 | False positives decrease from 13 to 1; this improves the beat path, not the separate tempo-accuracy score. |
| Descend, reviewed recording        |             0.6169 |                    0.6169 | Doubled-tempo ambiguity remains.                                                                           |
| Vampires Piano, reviewed recording |             1.0000 |                    1.0000 | Existing behavior retained.                                                                                |
| Jazz, reviewed recording           |             0.9762 |                    0.9762 | Unconditional period replacement scored about 0.541 and was rejected.                                      |
| Offbeat distractors                |             0.6479 |                    0.6479 | Dense subdivision ambiguity remains; 24 false positives.                                                   |
| Seeded stationary noise            | No reference beats | 10 false beats, unchanged | This is an adverse control, not a successful beat interpretation.                                          |

Raw baseline, unconditional-update, phase-only and selected-guard reports must be preserved together. The ramp regression floor was strengthened to 0.90. No existing unfavorable bound was weakened.

## Offline analysis is a different task

The offline analyser sees future audio and must not be ranked against the causal detector as if the two had the same evidence. It does not report fabricated message-delivery latency. Stage timings include cooperative yielding; PCM decoding and device output are outside its scope.

The first offline candidate obtained full beat matching on the regular click, kit, ramp, soft-onset, swing, delayed and quiet controls. A path-reconstruction bug initially dropped the section before a long silence; preserving separate supported paths corrected the missing-beat control. The offbeat-distractor control still chooses the faster interpretation (F1 0.6667, 24 false positives). The silence, sustained-tone and seeded-noise controls emitted no offline beats.

The three reviewed recording results for the initial non-causal candidate were 0.9412 (Descend), 0.9861 (Vampires Piano) and 0.9880 (Jazz). These are a small development regression set. They do not prove broad style coverage, downbeat accuracy or calibrated confidence. Per-track maps, errors, false positives and annotation status are retained in the JSON report. Algorithm configuration and source identities accompany each map.

## Reproduction and limits

Run the named tests from the repository root:

```sh
MIR_REPORT_PATH=/tmp/live.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/beat-detector.mir.test.ts
MIR_MUSIC_REPORT_PATH=/tmp/music.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/beat-detector.music.test.ts
MIR_OFFLINE_REPORT_PATH=/tmp/offline.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/offline-beat-analysis.test.ts
```

`test/browser/beat-intelligence.audio.test.ts` additionally executes the production AudioWorklet in a native OfflineAudioContext at 44.1, 48 and 96 kHz. Its tempo-ramp attacks are derived independently by integrating a continuous tempo function. Onset messages preserve their epoch and separately name the recognition time. This verifies actual browser execution and recording-time estimates, not physical speaker latency, microphone input, subjective listening acceptance or hardware MIDI behavior.

The existing PitchDetector, MelodyReference and MelodyMatcher already use audio timestamps and duration-weighted observations. The new beat interfaces do not replace their evidence with render-frame counts. A future harmony feature or note-transcription system needs its own corpus and qualification; neither is implied by these beat-map APIs.
