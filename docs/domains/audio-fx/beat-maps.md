# Beat maps and estimated musical time

`BeatDetector` estimates rhythmic pulses on the shared AudioContext clock. An authored musical transport is authoritative; a detected pulse remains a hypothesis, even when its status is `locked`. `BeatMap` stores recording-relative observations and optional manual corrections without owning PCM, an audio graph, a transport or a separate cache.

## Live observations and prediction ownership

`onOnset` reports adaptive novelty crossings independently of beat acquisition. Its `audioTime` is the interpolated threshold crossing in the analysis stream; `detectedAtAudioTime` names the last processed sample at recognition. These are not acoustic output timestamps or sample-exact note onsets. The live onset picker uses a bounded rhythm-dependent refractory interval, so it is not a full note-transcription interface.

`beatPhase`, `secondsSinceLastBeat` and `pulse` interpolate between state messages using AudioContext time. They stop exposing a grid after its support expires. `subdivisionPhase(n)` counts subdivisions of the detected pulse, which need not be a quarter note. Applications can sample this continuous phase during rendering without restarting an effect every frame.

`detector.quantize(audioTime, subdivision)` rounds forward on a supported estimated grid. Pass `'bar'` only when an anchored meter is required; unknown meter returns null. A returned `BeatPrediction` carries `origin: 'estimated'`, epoch, revision, validity deadline, status and heuristic confidence. `detector.isPredictionCurrent(prediction)` checks those ownership fields against the detector before an application commits a scheduled action. A prediction beyond the validity deadline is conditional on renewed evidence, and a newer revision supersedes retained times. This utility does not create timers or schedule playback.

Source replacement, explicit pause, EOF, seek notification and reset discard pending evidence through the existing epoch protocol. Delayed onset messages from an earlier epoch are discarded, just like delayed beats. The caller still reports discontinuities of a source that changes position without changing identity.

The fast-tempo path only corrects a drifting phase period when both a repeated tempogram estimate and three recent attack intervals support it and current phase support has degraded. The existing stable-tempo interpretation remains independent. This prevents a reported tempo ramp from leaving the phase clock at its old period while avoiding the destructive reseeding observed on expressive jazz. A tempo estimate does not establish a downbeat or a notated denominator.

All live `confidence` fields are heuristic scores. Tempo-candidate scores are relative periodicity scores and need not lie within [0, 1]. Neither a high score nor `locked` is a calibrated probability of correctness.

## Serializable recording metadata

`BeatMap.fromJSON(data)` validates format `exojs.beat-map`, version 1. `toJSON()` returns an immutable data-only snapshot. An analyzed map has `origin: 'analysed'` and identifies its algorithm, version and configuration. Manual maps use `authored`; partially corrected analysis uses `corrected`. An authored beat map still describes positions in a recording and does not become an exact authored musical sequence.

The source identity includes an immutable ID, sample rate, PCM frame count and channel count. Use a content hash or another versioned identity; reusing a URL after its bytes change cannot provide automatic cache invalidation. Analysis configuration is canonicalized for deterministic `analysisKey` lookup. The native Loader or application asset ownership retains the map; `BeatMap` does not cache recordings itself.

Onsets and beats contain recording-relative seconds and uncalibrated scores. Each beat also distinguishes detected, interpolated and authored positions. Downbeat flags are explicit. Tempo segments retain alternative hypotheses. Meter segments allow a null cycle and null phase, and automatic acoustic analysis leaves the notated denominator null. `phaseAt(time)` interpolates only between measured beat positions; it returns null outside measured support. `beatAt`, `nextBeatAt` and `nextDownbeatAt` perform binary search without allocating derived events.

The JSON representation does not embed arbitrary executable callbacks, AudioContext state or PCM. Serialization validates bounded arrays, finite scores, ordered times, meter ranges and supported configuration values. Loading a beat map does not start audio or recompute analysis.

## Non-causal offline analysis

`OfflineBeatAnalyser` accepts decoded planar `Float32Array` channels and an immutable `sourceId`. It borrows those channels until its promise settles; keep the samples unchanged during that interval. It does not decode a file or allocate another AudioContext. An application can pass channel views from an existing `AudioBuffer`, or run the same class in its own worker when transferring PCM is appropriate.

```ts
const analyser = new OfflineBeatAnalyser();
const cancellation = new AbortController();
const map = await analyser.analyze(
  {
    channels: [decodedAudioBuffer.getChannelData(0)],
    sampleRate: decodedAudioBuffer.sampleRate,
    sourceId: 'sha256:immutable-recording-identity',
  },
  {
    signal: cancellation.signal,
    onProgress: ({ stage, completed, total }) => {
      updateAnalysisProgress(stage, completed, total);
    },
  },
);

// Store this JSON through the application's normal asset workflow.
const serialized = JSON.stringify(map);
```

The stages are feature extraction, local tempo estimation, beat tracking and accent-cycle estimation. Each yields to the event loop in bounded work batches, checks cancellation, and reports stage-relative progress. One analyser processes one recording at a time; a concurrent call rejects with `InvalidStateError`. Cancellation discards partial results, clears active ownership and allows another analysis. There is no persistent worker, global queue or private resource cache. Duration, frame count, frame rate, channel count and algorithm parameters have explicit bounds before expensive processing.

The default algorithm uses 2048-sample centred Hann windows, 256-sample hops, 48 logarithmic mel bands and a one-band frequency-neighbour maximum over three prior feature frames. Centred windows and future tempo evidence make it non-causal. The resulting onset timestamp describes the novelty peak, not the first nonzero PCM sample; a sharp attack can be reported slightly before its sample onset because its centred window already contains future samples. Local eight-second autocorrelation windows retain up to five tempo hypotheses. Dynamic programming links evidence with a log-period transition penalty; unsupported silent gaps terminate a path instead of discarding earlier sections. Accent evidence examines candidate pulse cycles independently and leaves uncertain cycle, phase and denominator values null.

`frequencyMaxRadius: 0` selects the shared temporal-flux primitive without a frequency neighbourhood. This option supports reproducible algorithm comparisons. The live detector retains its existing zero-radius features; enabling the offline analysis does not change ordinary live processing.

`cacheKey(source)` and a returned map's `analysisKey` identify the same source, algorithm version and canonical configuration. A cache miss requires analysis only when those inputs change. `lastMetrics` reports wall-clock stage durations, including cooperative yielding, and an estimate of maximum live typed-array workspace. That estimate excludes the caller's PCM, result objects, garbage-collection overhead and browser decoder memory. Measure decoding separately. These values are not real-time AudioWorklet execution costs or acoustic latency.

Automatic downbeats identify a supported accent-cycle phase. They do not prove a notated time signature, distinguish every compound-meter interpretation, or transcribe arbitrary music. Authored annotations and manual corrections remain useful for rhythm-game charts and exact soundtrack synchronization.
