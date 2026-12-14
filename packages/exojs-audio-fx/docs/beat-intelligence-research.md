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

The integrated full test gate subsequently caught a regression in the existing 40 ms jitter control: three coincidentally regular intervals permitted a phase-period reset contrary to the observed ACF drift direction. At 6.816 seconds the selected tempo rose from 118.4 to 121.1 BPM while the replacement PLL period lengthened from 461 to 496 ms. The correction now requires agreement between the observed tempo direction and the proposed period direction, in addition to the phase and attack-evidence gates. The original jitter assertion remains unchanged. All 190 tests across the nineteen existing worklet suites, musical-time contracts, synthetic MIR and recorded-music suites pass with that correction; the ramp and three reviewed recording scores above remain unchanged. The frozen external holdout below remains a record of the earlier candidate; any subsequent revision is reported separately.

## Offline analysis is a different task

The offline analyser sees future audio and must not be ranked against the causal detector as if the two had the same evidence. It does not report fabricated message-delivery latency. Stage timings include cooperative yielding; PCM decoding and device output are outside its scope.

The first offline candidate obtained full beat matching on the regular click, kit, ramp, soft-onset, swing, delayed and quiet controls. A path-reconstruction bug initially dropped the section before a long silence; preserving separate supported paths corrected the missing-beat control. The offbeat-distractor control still chooses the faster interpretation (F1 0.6667, 24 false positives). The silence, sustained-tone and seeded-noise controls emitted no offline beats.

The three reviewed recording results for the initial non-causal candidate were 0.9412 (Descend), 0.9861 (Vampires Piano) and 0.9880 (Jazz). These are a small development regression set. They do not prove broad style coverage, downbeat accuracy or calibrated confidence. Per-track maps, errors, false positives and annotation status are retained in the JSON report. Algorithm configuration and source identities accompany each map.

## Source, licence and annotation matrix

| Material                                                      | Identity and licence                                                                                                                                           | Annotation provenance                                                    | Evaluation role                                                                                         |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Twelve existing deterministic synthetic controls              | `test/fixtures/beat-fixtures.ts`, repository MIT licence; fixed seeds and sample rate                                                                          | Authored pulse positions, independent of detector output                 | Development regressions, including negative and adverse controls.                                       |
| Three analytic browser ramps and offline accent/rate controls | `test/browser/beat-intelligence.audio.test.ts` and `test/offline-beat-controls.test.ts`, repository MIT licence                                                | Continuous tempo integral and explicit PCM attack positions              | Independent numerical controls. They do not represent real-music style coverage.                        |
| Three reviewed existing recording excerpts                    | Descend (Not Jam), Vampire's Piano (TAD), 2 (jazz) (HoliznaCC0), CC0; exact source/excerpt hashes in `test/fixtures/music/manifest.json`                       | Independent librosa proposals and recorded auditory click-overlay review | Development regression accuracy. These tracks were inspected while rejecting harmful live changes.      |
| Ten remaining existing CC0 recordings                         | Per-artist attribution and hashes in the same manifest                                                                                                         | Unreviewed proposals; `quality: null`                                    | Structural execution and lifecycle coverage only.                                                       |
| Three new Candombe excerpts                                   | Rocamora and Jure, dataset V1, [doi:10.60895/redata/AY9CGZ](https://doi.org/10.60895/redata/AY9CGZ), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Expert beat and downbeat annotations supplied by the dataset authors     | Untouched external holdout, preselected before execution with acoustic algorithms frozen at `26fff5ac`. |

The Candombe recordings accompany Nunes, Rocamora, Jure and Biscainho, _Beat and Downbeat Tracking Based on Rhythmic Patterns Applied to the Uruguayan Candombe Drumming_, ISMIR 2015, pages 264–270. The [author dataset page](https://www.eumus.edu.uy/candombe/datasets/ISMIR2015/) describes the expert annotation process. The 2024 repository publication provides the specific CC BY 4.0 licence used here. Credit belongs to the dataset authors and the participating tambor performers, named in its README.

`scripts/qualification/musical-audio/candombe-subset.json` pins the first Ansina1 take (1995), first Lobo take (1992), and shortest listed 2014 take, using seconds 30 through 60 of each. Selection did not inspect detector output. It includes publisher MD5 values, original SHA-256 values, decoded PCM hashes, the exact conversion command and reference decoder version. No recording is committed to this change; the optional preparation command downloads only these three individual files. It checks every input identity and keeps source audio in the supplied working directory.

## Untouched external holdout: adverse results

| Candombe excerpt                 | Baseline live F1 | Candidate live F1 | Offline default F1 | Offline radius-zero ablation F1 |
| -------------------------------- | ---------------: | ----------------: | -----------------: | ------------------------------: |
| `csic.1995_ansina1_01`, 30–60 s  |           0.0000 |            0.0000 |             0.0000 |                          0.0000 |
| `proyecto.1992_lobo_01`, 30–60 s |           0.0157 |            0.0157 |             0.5512 |                          0.5512 |
| `zavala.muniz.2014_46`, 30–60 s  |           0.1844 |            0.1844 |             0.3485 |                          0.3182 |

These are strong failures of generic syncopated-ensemble beat understanding. The live correction preserves the existing behavior on all three excerpts. Tempo agreement alone conceals the phase failure: the first excerpt has a largely plausible tempo while no emitted beat matches the expert pulse within 70 ms. The offline Ansina path follows a repeated transient roughly 80–120 ms after many annotated pulses. The Lobo path recovers substantial correct sections but also follows another phase. Moving the tolerance window or shifting the reference to make those paths look correct would conceal the error; neither is done.

No offline downbeats are emitted on these three excerpts, so downbeat recall is zero. Unknown meter is preferable to asserting an unsupported bar phase, but it does not count as successful downbeat detection. The live downbeat streams also score zero F1. No algorithm parameter was retuned after observing these tracks. An application requiring authoritative rhythm-game judgments must use authored or reviewed/corrected maps for such material.

After the integration regression correction, a separate `a636e61e` run preserves all twelve per-track quality records exactly, including the adverse values above. All six serialized offline maps are byte-identical to the previous run. `candombe-evaluation-direction-guard.json` retains its own source bundle hash, message traces and raw process timings. This is post-fix requalification; it does not replace the frozen-candidate observations or establish a new untouched dataset.

The frequency-neighbour maximum has a separate practical benefit on an authored eight-second harmonic vibrato control (220 Hz fundamental, ±18 Hz, 5.8 Hz modulation). Radius zero generates 24 false offline beats; the default radius one generates none. Both report two novelty onset events. This is a narrow verified result, not a claim that the full SuperFlux benchmark has been reproduced.

Explicit accent controls at 120 BPM produce correct cycle selections for 3, 4, 5, 6 and 7 pulses. All inferred downbeats match the authored phase within the stated tolerance. Seven-pulse coverage remains partial: only 5 of 10 annotated downbeats are emitted, with uncertain beginning and ending segments. The notated denominator remains null throughout. All 24 pulse attacks match at each of 44.1, 48 and 96 kHz in the rate controls.

## Processing measurements and their domain

The external runner separately records production `process()` execution in Node/V8 with lexical AudioWorklet globals. It warms a processor using the same compiled constructor before each measured trial, then measures three fresh 30-second trials per excerpt with 128-sample inputs. The timing collector does not clone or deliver messages in measured trials. Raw per-quantum durations and message/event logs are retained. The VM-global proxy overhead is deliberately excluded from this host measurement.

In the first frozen holdout run, candidate per-track median costs were 0.00092–0.00140 ms, p95 costs 0.142–0.199 ms, and worst observed calls 2.834–10.254 ms. The 48 kHz / 128-frame quantum spans about 2.667 ms. Some measured host outliers exceed that span. Native browser execution, message transport, OS scheduling, physical output and real-time deadline attainment are separate matters; this report makes no no-dropout or hardware-latency claim. Small baseline/candidate timing differences on this shared host are not presented as an optimization victory.

A repeated preparation/reproduction run retained the same beat F1 and byte-identical serialized offline maps for all six holdout/configuration pairs. Its worst host calls increased to 42.409 ms for the baseline and 16.069 ms for the candidate. Both runs are preserved, including these unfavorable outliers; the repeat must not be reduced to the fastest trial. Tempo scoring in the final runner excludes positions before the first and after the last expert beat, matching the existing recorded-corpus convention.

Default offline analysis of the three 30-second excerpts took approximately 1.09–1.43 seconds in that run, including cooperative yields. Feature, tempo, beat and meter stages are measured separately in the raw report. The optional high-resolution/long-window path now splits ACF computation into batches of at most about 750,000 correlation products, reusing the same numerical primitives and scorer. This provides cancellation opportunities inside costly windows without introducing DSP work on the live audio thread or changing the selected hypotheses.

The post-fix run also retains larger shared-host outliers: 113.90 ms on the baseline and 26.34 ms on the candidate. Candidate p95 values were 0.151–0.166 ms in that run. These distributions include host scheduling and garbage collection; they neither establish an optimization advantage nor certify that native render deadlines are met. The separately executed Chromium AudioWorklet lane passes all thirteen cases after the correction.

## Reproduction and limits

Run the named tests from the repository root:

```sh
MIR_REPORT_PATH=/tmp/live.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/beat-detector.mir.test.ts
MIR_MUSIC_REPORT_PATH=/tmp/music.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/beat-detector.music.test.ts
MIR_OFFLINE_REPORT_PATH=/tmp/offline.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/offline-beat-analysis.test.ts
MIR_OFFLINE_CONTROLS_PATH=/tmp/controls.json pnpm exec vitest run --project=exojs-audio-fx packages/exojs-audio-fx/test/offline-beat-controls.test.ts
node --import tsx scripts/qualification/musical-audio/beat-evaluation.ts --prepare --ablation
```

External preparation requires network access and FFmpeg; subsequent runs can use the verified local files without downloading. The JSON manifest is the attribution and source identity record. The default script output is `.workspace/beat-evidence/candombe-evaluation.json`. Keep it alongside the baseline/development reports; the optional external run is not silently folded into ordinary unit tests or skipped as if it were a passing required gate.

For a fresh clone, the runner defaults to the published production baseline `647838f4ade3628ca14c1d5e41c55bd73b2aed2b` and the checked-out `HEAD`. The historical `efc7491f` baseline has byte-identical Worklet and DSP trees and an identical `BeatDetector.ts` blob. Historical development commits in the retained reports identify the original measurements; they are not required Git objects for reproduction. The offline implementation from `26fff5ac` was incorporated at local integration commit `42fb9b3b`, and the final live direction guard from `a636e61e` at `415aaf2a`. New runs record their own source bundle hashes and must not overwrite those frozen results.

`test/browser/beat-intelligence.audio.test.ts` additionally executes the production AudioWorklet in a native OfflineAudioContext at 44.1, 48 and 96 kHz. Its tempo-ramp attacks are derived independently by integrating a continuous tempo function. Onset messages preserve their epoch and separately name the recognition time. This verifies actual browser execution and recording-time estimates, not physical speaker latency, microphone input, subjective listening acceptance or hardware MIDI behavior.

The existing PitchDetector, MelodyReference and MelodyMatcher already use audio timestamps and duration-weighted observations. The new beat interfaces do not replace their evidence with render-frame counts. A future harmony feature or note-transcription system needs its own corpus and qualification; neither is implied by these beat-map APIs.
