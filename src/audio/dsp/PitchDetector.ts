import { InlineWorker } from '#core/InlineWorker';
import { Signal } from '#core/Signal';
import { getAudioContext, isAudioContextReady, onAudioContextReady } from '#audio/audioContext';

import { type PitchEstimatorOptions, type PitchObservation, resolvePitchOptions } from './processors/PitchEstimator';
import { PcmCapture, type PcmCaptureBlock, type PcmCaptureSource } from './PcmCapture';
import { ReadyGate } from './ReadyGate';
import workerSource from './workers/pitch.worker.ts?worker';

export interface PitchDetectorOptions extends PitchEstimatorOptions {
  readonly source?: PcmCaptureSource;
  /** A delayed result expires this many graph seconds after the window end (default 0.1). */
  readonly maxAgeSeconds?: number;
}

type WorkerReply =
  | { type: 'ready' }
  | { type: 'result'; generation: number; samples: Float32Array<ArrayBuffer>; epoch: number; observations: PitchObservation[] };

/** Monophonic analysis of channel zero from a borrowed graph source, using bounded PCM capture and a dedicated DSP worker. */
export class PitchDetector {
  public readonly onObservation = new Signal<[PitchObservation]>();
  public readonly onError = new Signal<[Error]>();
  private readonly _ready = new ReadyGate('PitchDetector was destroyed before becoming ready.');
  private readonly _options: PitchEstimatorOptions;
  private readonly _maxAge: number;
  private _source: PcmCaptureSource;
  private _context: AudioContext | null = null;
  private _capture: PcmCapture | null = null;
  private _worker: InlineWorker | null = null;
  private _buffer: Float32Array<ArrayBuffer> | null = null;
  private _latest: PitchObservation | null = null;
  private _ended = false;
  private _generation = 0;
  private _expectedFrame: number | null = null;

  public constructor(options: PitchDetectorOptions = {}) {
    const { source, maxAgeSeconds = 0.1, ...estimatorOptions } = options;

    if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) {
      throw new RangeError('maxAgeSeconds must be positive and finite.');
    }

    this._maxAge = maxAgeSeconds;
    this._options = estimatorOptions;
    this._source = source ?? null;

    if (isAudioContextReady()) {
      void this._load(getAudioContext());
    } else {
      onAudioContextReady.add(this._onContextReady);
    }
  }

  /** Resolves once the capture worklet and pitch worker are listening. */
  public get ready(): Promise<void> {
    return this._ready.promise;
  }

  public get source(): PcmCaptureSource {
    return this._source;
  }

  public set source(value: PcmCaptureSource) {
    if (this._ended || this._source === value) {
      return;
    }

    if (this._capture) {
      this._capture.source = value;
    }

    this._source = value;
    this._invalidate();
  }

  /** Latest fresh observation, or null during warmup, a gap, suspension, expiry or disposal. */
  public get latest(): PitchObservation | null {
    if (!this._latest || !this._fresh(this._latest.endAudioTime)) {
      return null;
    }

    return this._latest;
  }

  /** Discard buffered evidence after a seek or another same-source discontinuity. */
  public reset(): void {
    if (!this._ended) {
      this._invalidate();
      this._capture?.reset();
    }
  }

  public destroy(): void {
    this._ended = true;
    this._ready.abort();
    this._dispose();
    this.onObservation.destroy();
    this.onError.destroy();
  }

  private readonly _onContextReady = (context: AudioContext): void => {
    onAudioContextReady.remove(this._onContextReady);

    // A listener earlier in this same ready dispatch can already have destroyed us.
    if (!this._ended) {
      void this._load(context);
    }
  };

  private readonly _onState = (): void => {
    this.reset();
  };

  private async _load(context: AudioContext): Promise<void> {
    try {
      this._context = context;
      const options = resolvePitchOptions(context.sampleRate, this._options);
      // At least 10 ms for the transfer/return round trip. Short hops share one bounded delivery.
      const blockFrames = Math.max(256, options.hopSize, Math.ceil(context.sampleRate * 0.01));
      this._buffer = new Float32Array(blockFrames);
      const capture = new PcmCapture({ source: this._source, channels: 1, blockFrames, poolSize: 3 });
      this._capture = capture;
      context.addEventListener?.('statechange', this._onState);
      capture.onData.add(this._onData);
      capture.onError.add(this._fail);
      await capture.ready;

      if (this._ended) {
        return;
      }

      const worker = new InlineWorker(workerSource, { name: 'exojs-pitch' });
      this._worker = worker;
      worker.worker.onerror = (event): void => this._fail(new Error(event.message || 'Pitch analysis worker failed.'));
      worker.worker.onmessageerror = (): void => this._fail(new Error('Pitch analysis worker message could not be decoded.'));
      worker.worker.onmessage = (event: MessageEvent<WorkerReply>): void => this._receive(event.data);
      worker.postMessage({ type: 'init', sampleRate: context.sampleRate, options });
    } catch (error) {
      this._fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private _receive(reply: WorkerReply): void {
    if (this._ended) {
      return;
    }

    if (reply.type === 'ready') {
      try {
        this._capture!.start();
        this._ready.resolve();
      } catch (error) {
        this._fail(error instanceof Error ? error : new Error(String(error)));
      }

      return;
    }

    this._buffer = reply.samples;

    if (reply.generation !== this._generation) {
      return;
    }

    for (const observation of reply.observations) {
      if (this._fresh(observation.endAudioTime)) {
        this._latest = observation;
        this.onObservation.dispatch(observation);

        // A subscriber may reset, change sources or destroy the detector between windows.
        if (this._ended || reply.generation !== this._generation) {
          return;
        }
      }
    }

    // Invalid PCM can end a segment inside a block, before a fresh window is available.
    if (this._latest?.epoch !== reply.epoch) {
      this._latest = null;
    }
  }

  private _invalidate(): void {
    this._generation++;
    this._expectedFrame = null;
    this._latest = null;
  }

  private _fresh(endTime: number): boolean {
    return this._context?.state === 'running' && this._context.currentTime - endTime <= this._maxAge;
  }

  private readonly _onData = (block: PcmCaptureBlock): void => {
    const samples = this._buffer;

    if (!samples || !this._fresh((block.startFrame + block.frames) / block.sampleRate)) {
      if (this._expectedFrame !== null) {
        this._invalidate();
      }

      return;
    }

    if (this._expectedFrame !== null && (block.discontinuity || block.startFrame !== this._expectedFrame)) {
      this._invalidate();
    }

    this._expectedFrame = block.startFrame + block.frames;
    samples.set(block.channels[0]!);
    this._buffer = null;

    try {
      this._worker!.postMessage({ type: 'samples', generation: this._generation, startFrame: block.startFrame, samples }, [samples.buffer]);
    } catch (error) {
      this._fail(error instanceof Error ? error : new Error(String(error)));
    }
  };

  private readonly _fail = (error: Error): void => {
    if (!this._ended) {
      this._ended = true;
      this._ready.fail(error);
      this._dispose();
      this.onError.dispatch(error);
    }
  };

  private _dispose(): void {
    onAudioContextReady.remove(this._onContextReady);
    this._context?.removeEventListener?.('statechange', this._onState);
    this._context = null;
    this._capture?.destroy();
    this._capture = null;

    if (this._worker) {
      this._worker.worker.onmessage = null;
      this._worker.worker.onerror = null;
      this._worker.worker.onmessageerror = null;
      this._worker.destroy();
      this._worker = null;
    }

    this._source = null;
    this._buffer = null;
    this._latest = null;
  }
}
