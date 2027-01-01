import { fft } from '#audio/dsp/processors/fft';
import { buildMelFilterbank, computeMelBands } from '#audio/dsp/processors/mel';
import { spectralFlux } from '#audio/dsp/processors/spectralFlux';
import {
  acfExtendedMinLag,
  computeAcfInto,
  computeTempoCandidates,
  isOctaveRelated,
  type TempoCandidateResult,
  tempoCandidatesFromAcf,
} from '#audio/dsp/processors/tempogram';

import {
  BeatMap,
  type BeatMapBeat,
  type BeatMapEvent,
  type BeatMapMeterSegment,
  type BeatMapSource,
  type BeatMapTempoSegment,
} from './BeatMap';

/** Supplies sample channels and their sample rate for offline analysis. Use a source id to associate the result with the recording. */
export interface BeatAnalysisInput {
  /** Caller-owned planar PCM. Keep the samples immutable until analysis finishes. */
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  /** Immutable content identity used with the algorithm and configuration for caching. */
  readonly sourceId: string;
}

/** Sets the spectral resolution, tempo search range and analysis windows used to extract beats from recorded audio. */
export interface OfflineBeatAnalyserOptions {
  readonly fftSize?: number;
  readonly hopSize?: number;
  readonly melBands?: number;
  /** Frequency-neighbour maximum used to suppress spectral motion. Zero is plain temporal flux. Default 1. */
  readonly frequencyMaxRadius?: number;
  readonly minBpm?: number;
  readonly maxBpm?: number;
  /** Non-causal local tempo window in seconds. Default 8. */
  readonly tempoWindow?: number;
  /** Distance between tempo hypotheses in seconds. Default 1. */
  readonly tempoStride?: number;
  /** Log-period transition penalty in the dynamic-programming tracker. Default 40. */
  readonly tightness?: number;
  /** Resource limit checked before allocating analysis storage. Default 1800 seconds. */
  readonly maxDuration?: number;
  /** Candidate accent cycles, never notated time signatures. Default [3, 4, 5, 6, 7]. */
  readonly meterCycles?: readonly number[];
}

/** Reports completed work and the total for the current stage. Reset a stage progress indicator when the stage changes. */
export interface BeatAnalysisProgress {
  readonly stage: 'features' | 'tempo' | 'beats' | 'meter';
  readonly completed: number;
  readonly total: number;
}

/** Provides cancellation and progress callbacks for one analysis run. */
export interface BeatAnalysisRequest {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: BeatAnalysisProgress) => void;
}

/** Breaks offline analysis time into milliseconds spent extracting features, estimating tempo, tracking beats and estimating meter. */
export interface BeatAnalysisMetrics {
  readonly featureMilliseconds: number;
  readonly tempoMilliseconds: number;
  readonly trackingMilliseconds: number;
  readonly meterMilliseconds: number;
  readonly totalMilliseconds: number;
  /** Estimated maximum live typed-array workspace; excludes caller PCM, returned objects, and garbage-collection/runtime overhead. */
  readonly workingArrayBytes: number;
  readonly frames: number;
}

interface Features {
  readonly novelty: Float32Array;
  readonly power: Float32Array;
  readonly low: Float32Array;
  readonly onsets: BeatMapEvent[];
  readonly bytes: number;
}

interface TempoFrame {
  readonly frame: number;
  readonly selected: TempoCandidateResult | null;
  readonly alternatives: readonly TempoCandidateResult[];
}

const bounded = (value: number, low: number, high: number, name: string, integral = false): number => {
  if (!Number.isFinite(value) || value < low || value > high || (integral && !Number.isInteger(value))) {
    throw new RangeError(`${name} must be ${integral ? 'an integer ' : ''}in [${low}, ${high}].`);
  }

  return value;
};

const clampScore = (value: number): number => Math.max(0, Math.min(1, value));

const cancelled = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Music analysis was cancelled.', 'AbortError');
  }
};

const yieldAnalysis = async (
  request: BeatAnalysisRequest,
  stage: BeatAnalysisProgress['stage'],
  completed: number,
  total: number,
  reportProgress = true,
): Promise<void> => {
  cancelled(request.signal);

  if (reportProgress) {
    request.onProgress?.({ stage, completed, total });
  }

  await new Promise<void>(resolve => {
    setTimeout(resolve, 0);
  });
  cancelled(request.signal);
};

/**
 * Optional non-causal analysis over decoded PCM. Uses bounded cooperative
 * slices and can run unchanged inside an application worker. It never decodes
 * audio, requests a device, creates an AudioContext, or retains sample buffers.
 */
export class OfflineBeatAnalyser {
  public static readonly algorithm = 'exojs-flux-dp';
  public static readonly version = '1.0.0';
  public readonly options: Required<OfflineBeatAnalyserOptions>;
  public lastMetrics: BeatAnalysisMetrics | null = null;
  private _active = false;

  public constructor(options: OfflineBeatAnalyserOptions = {}) {
    const fftSize = bounded(options.fftSize ?? 2048, 256, 8192, 'FFT size', true);

    if ((fftSize & (fftSize - 1)) !== 0) {
      throw new RangeError('FFT size must be a power of two.');
    }

    const minBpm = bounded(options.minBpm ?? 50, 20, 600, 'Minimum tempo');
    const maxBpm = bounded(options.maxBpm ?? 240, 20, 600, 'Maximum tempo');
    const cycles = options.meterCycles ?? [3, 4, 5, 6, 7];

    if (maxBpm <= minBpm || cycles.length > 8 || new Set(cycles).size !== cycles.length) {
      throw new RangeError('Tempo bounds must increase and meter cycles must be unique (at most eight).');
    }

    this.options = Object.freeze({
      fftSize,
      hopSize: bounded(options.hopSize ?? 256, 64, fftSize, 'Hop size', true),
      melBands: bounded(options.melBands ?? 48, 12, 144, 'Mel band count', true),
      frequencyMaxRadius: bounded(options.frequencyMaxRadius ?? 1, 0, 3, 'Frequency maximum radius', true),
      minBpm,
      maxBpm,
      tempoWindow: bounded(options.tempoWindow ?? 8, 2, 30, 'Tempo window'),
      tempoStride: bounded(options.tempoStride ?? 1, 0.25, 4, 'Tempo stride'),
      tightness: bounded(options.tightness ?? 40, 1, 200, 'Tracking tightness'),
      maxDuration: bounded(options.maxDuration ?? 1800, 1, 14_400, 'Duration limit'),
      meterCycles: Object.freeze(cycles.map(cycle => bounded(cycle, 2, 12, 'Meter cycle', true))),
    });
  }

  /** Stable key for the existing Loader/cache; no private cache or PCM copy is created. */
  public cacheKey(source: BeatMapSource): string {
    const configuration = Object.fromEntries(
      Object.keys(this.options)
        .sort()
        .map(key => [key, this.options[key as keyof typeof this.options]]),
    );

    return JSON.stringify([
      { id: source.id, sampleRate: source.sampleRate, frames: source.frames, channels: source.channels },
      { algorithm: OfflineBeatAnalyser.algorithm, version: OfflineBeatAnalyser.version, configuration },
    ]);
  }

  public async analyze(input: BeatAnalysisInput, request: BeatAnalysisRequest = {}): Promise<BeatMap> {
    if (this._active) {
      throw new DOMException('This analyser is already processing a recording.', 'InvalidStateError');
    }

    cancelled(request.signal);
    const rate = bounded(input.sampleRate, 8000, 192_000, 'Sample rate');
    const frames = input.channels[0]?.length ?? 0;

    if (
      typeof input.sourceId !== 'string' ||
      !input.sourceId ||
      input.sourceId.length > 4096 ||
      input.channels.length === 0 ||
      input.channels.length > 32 ||
      input.channels.some(channel => !(channel instanceof Float32Array) || channel.length !== frames)
    ) {
      throw new TypeError('Analysis requires an immutable source identity and equal-length planar Float32 PCM channels.');
    }

    if (frames / rate > this.options.maxDuration) {
      throw new RangeError('The recording exceeds the configured analysis duration limit.');
    }

    if (Math.ceil(frames / this.options.hopSize) > 2_000_000 || rate / this.options.hopSize > 750) {
      throw new RangeError('Analysis exceeds its frame-storage or frame-rate bound; use a larger hop size.');
    }

    this._active = true;
    this.lastMetrics = null;
    const started = performance.now();

    try {
      const features = await this._features(input, request);
      const featuresDone = performance.now();
      const tempos = await this._tempos(features, rate, request);
      const temposDone = performance.now();
      const beats = await this._track(features, tempos, rate, frames / rate, request);
      const beatsDone = performance.now();
      const meterSegments = await this._meter(features, beats, rate, request);
      const meterDone = performance.now();
      const tempoSegments: BeatMapTempoSegment[] = [];

      for (const tempo of tempos) {
        if (tempo.selected && tempo.selected.score >= 0.1) {
          tempoSegments.push({
            time: (tempo.frame * this.options.hopSize) / rate,
            bpm: tempo.selected.bpm,
            score: clampScore(tempo.selected.score),
            alternatives: tempo.alternatives.map(candidate => ({ bpm: candidate.bpm, score: clampScore(candidate.score) })),
          });
        }
      }

      const map = new BeatMap({
        format: 'exojs.beat-map',
        version: 1,
        origin: 'analysed',
        source: { id: input.sourceId, sampleRate: rate, frames, channels: input.channels.length },
        analysis: { algorithm: OfflineBeatAnalyser.algorithm, version: OfflineBeatAnalyser.version, configuration: this.options },
        onsets: features.onsets,
        beats,
        tempoSegments,
        meterSegments,
      });
      cancelled(request.signal);
      this.lastMetrics = Object.freeze({
        featureMilliseconds: featuresDone - started,
        tempoMilliseconds: temposDone - featuresDone,
        trackingMilliseconds: beatsDone - temposDone,
        meterMilliseconds: meterDone - beatsDone,
        totalMilliseconds: performance.now() - started,
        workingArrayBytes: Math.max(
          features.bytes,
          features.novelty.length * 24,
          features.novelty.length * 12 + beats.length * 8,
          features.novelty.length * 12 + Math.ceil((60 * rate) / (this.options.minBpm * this.options.hopSize)) * 4,
        ),
        frames: features.novelty.length,
      });

      return map;
    } finally {
      this._active = false;
    }
  }

  private async _features(input: BeatAnalysisInput, request: BeatAnalysisRequest): Promise<Features> {
    const { fftSize: size, hopSize: hop, melBands, frequencyMaxRadius } = this.options;
    const rate = input.sampleRate;
    const frames = input.channels[0]!.length;
    const count = Math.ceil(frames / hop);
    const novelty = new Float32Array(count);
    const power = new Float32Array(count);
    const low = new Float32Array(count);
    const real = new Float32Array(size);
    const imaginary = new Float32Array(size);
    const magnitude = new Float32Array(size / 2);
    const mel = new Float32Array(melBands);
    const bands = buildMelFilterbank(melBands, 40, Math.min(12_000, rate / 2), size, rate);
    const history = Array.from({ length: 3 }, () => new Float32Array(melBands));
    const bandFlux = new Float64Array(3);
    const batchSize = Math.max(1, Math.min(64, Math.floor(131_072 / (size * input.channels.length))));

    for (let frame = 0; frame < count; frame++) {
      if (frame % batchSize === 0) {
        await yieldAnalysis(request, 'features', frame, count);
      }

      let sum = 0;
      magnitude.fill(0);

      // Combine channel spectra rather than signed PCM: a phase-inverted
      // stereo pair contains rhythmic evidence even when its mono sum is zero.
      for (const channel of input.channels) {
        for (let offset = 0; offset < size; offset++) {
          const index = frame * hop + offset - size / 2;
          const value = index >= 0 && index < frames ? channel[index]! : 0;

          if (!Number.isFinite(value)) {
            throw new RangeError('Decoded PCM contains non-finite samples.');
          }

          real[offset] = value;
          sum += value * value;
        }

        fft(real, imaginary);

        for (let bin = 0; bin < magnitude.length; bin++) {
          magnitude[bin] = magnitude[bin]! + Math.hypot(real[bin]!, imaginary[bin]!) / input.channels.length;
        }
      }

      power[frame] = sum / (size * input.channels.length);
      computeMelBands(magnitude, bands, mel);
      novelty[frame] = spectralFlux(mel, history, frequencyMaxRadius, bandFlux);
      low[frame] = bandFlux[0]!;
      history[frame % history.length]!.set(mel);
    }

    const width = Math.max(1, Math.round(rate / hop / 2));
    const prefix = new Float64Array(count + 1);
    let squares = 0;
    let maximum = 0;

    for (let frame = 0; frame < count; frame++) {
      if (frame % 4096 === 0) {
        await yieldAnalysis(request, 'features', frame, count, false);
      }

      prefix[frame + 1] = prefix[frame]! + novelty[frame]!;
    }

    for (let frame = 0; frame < count; frame++) {
      if (frame % 4096 === 0) {
        await yieldAnalysis(request, 'features', frame, count, false);
      }

      const first = Math.max(0, frame - width);
      const end = Math.min(count, frame + width + 1);
      const value = Math.max(0, novelty[frame]! - (prefix[end]! - prefix[first]!) / (end - first));
      novelty[frame] = value;
      maximum = Math.max(maximum, value);
      squares += value * value;
    }

    const scale = count > 0 ? Math.sqrt(squares / count) : 0;
    const onsets: BeatMapEvent[] = [];
    const separation = Math.max(1, Math.round((0.06 * rate) / hop));
    let last = -separation;

    for (let frame = 0; frame < count; frame++) {
      if (frame % 4096 === 0) {
        await yieldAnalysis(request, 'features', frame, count, false);
      }

      const value = novelty[frame]!;
      novelty[frame] = scale > 1e-8 ? value / scale : 0;

      if (
        value > maximum * 0.08 &&
        value > scale * 0.5 &&
        value > 1e-6 &&
        frame - last >= separation &&
        (frame === 0 || value > novelty[frame - 1]! * scale) &&
        (frame === count - 1 || value >= novelty[frame + 1]!)
      ) {
        onsets.push({ time: (frame * hop) / rate, score: clampScore(value / maximum) });
        last = frame;
      }
    }

    await yieldAnalysis(request, 'features', count, count);

    return {
      novelty,
      power,
      low,
      onsets,
      bytes:
        novelty.byteLength +
        power.byteLength +
        low.byteLength +
        prefix.byteLength +
        (size * 2.5 + melBands * 4) * 4 +
        bandFlux.byteLength +
        bands.reduce((total, band) => total + band.weights.byteLength, 0),
    };
  }

  private async _tempos(features: Features, rate: number, request: BeatAnalysisRequest): Promise<TempoFrame[]> {
    const { hopSize: hop, minBpm, maxBpm, tempoWindow, tempoStride } = this.options;
    const stride = Math.max(1, Math.round((tempoStride * rate) / hop));
    const half = Math.round((tempoWindow * rate) / hop / 2);
    const minLag = Math.max(1, Math.round((60 * rate) / (maxBpm * hop)));
    const maxLag = Math.round((60 * rate) / (minBpm * hop));
    const result: TempoFrame[] = [];
    let previous: TempoCandidateResult | null = null;

    for (let frame = 0; frame < features.novelty.length; frame += stride) {
      await yieldAnalysis(request, 'tempo', frame, features.novelty.length);
      const window = features.novelty.subarray(Math.max(0, frame - half), Math.min(features.novelty.length, frame + half));
      const alternatives = await this._tempoCandidates(window, minLag, maxLag, rate, request);
      let selected = alternatives[0] ?? null;

      if (selected && previous) {
        const continuation = alternatives.find(candidate => Math.abs(candidate.bpm / previous!.bpm - 1) < 0.1);

        if (continuation && isOctaveRelated(selected.bpm, previous.bpm) && continuation.score >= selected.score * 0.65) {
          selected = continuation;
        }
      }

      result.push({ frame, selected, alternatives });
      previous = selected;
    }

    await yieldAnalysis(request, 'tempo', features.novelty.length, features.novelty.length);

    return result;
  }

  private async _tempoCandidates(
    window: Float32Array,
    minLag: number,
    maxLag: number,
    rate: number,
    request: BeatAnalysisRequest,
  ): Promise<TempoCandidateResult[]> {
    const { hopSize, minBpm, maxBpm } = this.options;
    const options = { minBpm, maxBpm, topK: 5 };
    const first = acfExtendedMinLag(minLag);
    const batch = Math.max(1, Math.floor(750_000 / Math.max(1, window.length)));

    if (maxLag - first + 1 <= batch) {
      return computeTempoCandidates(window, minLag, maxLag, hopSize, rate, options);
    }

    const acf = new Float32Array(maxLag - first + 1);

    for (let lag = first; lag <= maxLag; lag += batch) {
      const end = Math.min(maxLag + 1, lag + batch);
      computeAcfInto(window, window.length, lag, end - 1, acf.subarray(lag - first, end - first));
      await yieldAnalysis(request, 'tempo', 0, 0, false);
    }

    return tempoCandidatesFromAcf(acf, first, hopSize, rate, options);
  }

  private async _track(
    features: Features,
    tempos: readonly TempoFrame[],
    rate: number,
    duration: number,
    request: BeatAnalysisRequest,
  ): Promise<BeatMapBeat[]> {
    const values = features.novelty;
    const scores = new Float64Array(values.length);
    const links = new Int32Array(values.length).fill(-1);
    const { hopSize: hop, tightness } = this.options;
    let tempoIndex = 0;
    let terminal = -1;
    let maximum = 0;
    let lastSupported = -1;
    const terminals: number[] = [];

    for (let frame = 0; frame < values.length; frame++) {
      if (frame % 128 === 0) {
        await yieldAnalysis(request, 'beats', frame, values.length);
      }

      while (tempoIndex + 1 < tempos.length && tempos[tempoIndex + 1]!.frame <= frame) {
        tempoIndex++;
      }

      const tempo = tempos[tempoIndex]?.selected;

      if (!tempo || tempo.score < 0.1 || features.power[frame]! < 1e-12) {
        continue;
      }

      const period = (60 * rate) / (tempo.bpm * hop);

      if (lastSupported >= 0 && frame - lastSupported > period * 2 && terminal >= 0) {
        terminals.push(terminal);
        terminal = -1;
        maximum = 0;
      }

      lastSupported = frame;
      const shortest = Math.max(1, Math.floor(period * 0.5));
      const longest = Math.min(frame, Math.ceil(period * 2));
      let best = 0;
      let link = -1;

      for (let distance = shortest; distance <= longest; distance++) {
        const candidate = scores[frame - distance]! - tightness * Math.log(distance / period) ** 2;

        if (candidate > best) {
          best = candidate;
          link = frame - distance;
        }
      }

      scores[frame] = values[frame]! + best;
      links[frame] = link;

      if (values[frame]! > 0.5 && scores[frame]! > maximum) {
        maximum = scores[frame]!;
        terminal = frame;
      }
    }

    if (terminal >= 0) {
      terminals.push(terminal);
    }

    const frames: number[] = [];

    for (const end of terminals) {
      const segment: number[] = [];

      for (let frame = end; frame >= 0; frame = links[frame]!) {
        segment.push(frame);

        if (segment.length % 2048 === 0) {
          await yieldAnalysis(request, 'beats', frame, values.length, false);
        }
      }

      segment.reverse();

      for (const frame of segment) {
        frames.push(frame);
      }
    }

    const result: BeatMapBeat[] = [];

    for (const frame of frames) {
      const time = (frame * hop) / rate;
      const strength = clampScore(values[frame]! / 5);

      if (time < duration) {
        result.push({ time, score: strength, origin: strength > 0.1 ? 'detected' : 'interpolated' });
      }
    }

    await yieldAnalysis(request, 'beats', values.length, values.length);

    return result.length > 1 ? result : [];
  }

  private async _meter(
    features: Features,
    beats: BeatMapBeat[],
    rate: number,
    request: BeatAnalysisRequest,
  ): Promise<BeatMapMeterSegment[]> {
    const segments: BeatMapMeterSegment[] = [];
    const values = new Float64Array(beats.length);

    for (let i = 0; i < beats.length; i++) {
      const frame = Math.min(features.power.length - 1, Math.round((beats[i]!.time * rate) / this.options.hopSize));
      values[i] = Math.log1p(features.power[frame]! * 1e6);
    }

    let lastCycle: number | null | undefined;
    let lastAnchor: number | null | undefined;

    for (let start = 0; start < beats.length; start += 8) {
      await yieldAnalysis(request, 'meter', start, beats.length);
      const first = Math.max(0, start - 24);
      const end = Math.min(beats.length, start + 40);
      const count = end - first;
      let sum = 0;
      let squares = 0;

      for (let i = first; i < end; i++) {
        sum += values[i]!;
        squares += values[i]! ** 2;
      }

      const variance = squares - (sum * sum) / Math.max(1, count);
      let bestScore = 0;
      let secondScore = 0;
      let cyclePulses: number | null = null;
      let offset: number | null = null;

      if (variance > 0.01 * squares) {
        for (const cycle of this.options.meterCycles) {
          if (count < cycle * 4) {
            continue;
          }

          const sums = new Float64Array(cycle);
          const counts = new Uint16Array(cycle);

          for (let i = first; i < end; i++) {
            sums[i % cycle] = sums[i % cycle]! + values[i]!;
            counts[i % cycle] = counts[i % cycle]! + 1;
          }

          let error = squares;
          let largest = -Infinity;
          let runnerUp = -Infinity;
          let anchor = -1;

          for (let phase = 0; phase < cycle; phase++) {
            error -= sums[phase]! ** 2 / counts[phase]!;
            const mean = sums[phase]! / counts[phase]!;

            if (mean > largest) {
              runnerUp = largest;
              largest = mean;
              anchor = phase;
            } else {
              runnerUp = Math.max(runnerUp, mean);
            }
          }

          const evidence = Math.max(0, 1 - error / variance - ((cycle - 1) * Math.log(count)) / count);

          if (evidence > bestScore) {
            secondScore = bestScore;
            bestScore = evidence;
            cyclePulses = cycle;
            offset = largest - runnerUp > Math.sqrt(variance / count) * 0.5 ? anchor : null;
          } else {
            secondScore = Math.max(secondScore, evidence);
          }
        }
      }

      if (bestScore < 0.45 || bestScore - secondScore < 0.15) {
        cyclePulses = null;
        offset = null;
      }

      if (lastCycle !== cyclePulses || lastAnchor !== offset) {
        segments.push({
          time: beats[start]!.time,
          score: bestScore,
          cyclePulses,
          phasePulses: cyclePulses && offset !== null ? (start - offset + cyclePulses) % cyclePulses : null,
          denominator: null,
        });
        lastCycle = cyclePulses;
        lastAnchor = offset;
      }

      if (cyclePulses && offset !== null) {
        for (let i = start; i < Math.min(start + 8, beats.length); i++) {
          if (i % cyclePulses === offset) {
            beats[i] = { ...beats[i]!, downbeat: true };
          }
        }
      }
    }

    await yieldAnalysis(request, 'meter', beats.length, beats.length);

    return segments;
  }
}
