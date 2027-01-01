import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import type { AudioInput } from '#audio/AudioInput';
import { InputVoice } from '#audio/InputVoice';
import type { Voice } from '#audio/Playable';
import { Sound } from '#audio/Sound';
import type { Seconds } from '#core/units';

import { AudioRecordingError } from './AudioRecordingError';
import { PcmCapture, type PcmCaptureBlock } from './PcmCapture';
import { ReadyGate } from './ReadyGate';

/** Select a voice to record one playback or a bus to capture its mix. */
export type AudioRecordingSource = Voice | AudioBus;
/** Tracks a recording from loading through capture. Distinguish cancellation from failure before using a completed recording. */
export type AudioRecordingState = 'loading' | 'recording' | 'completed' | 'cancelled' | 'failed';

/** Fixed-window graph recording. The input, its effects and its routing remain caller-owned. */
export interface AudioRecordingOptions {
  /** Positive graph seconds to retain, rounded up to a whole sample. No effect-tail drain is added. */
  duration: Seconds;
  /** Voice tap: after inserts (default), or the existing pre-insert output. A bus always uses its output. */
  stage?: 'processed' | 'output';
  /** Discrete channel planes. Missing channels contain zero. Defaults to mono, matching PcmCapture. */
  channels?: 1 | 2;
  /** Maximum retained Float32 PCM bytes. Defaults to 32 MiB, plus a fixed capture pool of at most 64 KiB. */
  maxBytes?: number;
  /** Wall-clock deadline including initialization. Defaults to duration + 5 seconds. */
  timeout?: Seconds;
  /** Cancel this operation without stopping its source, tracks, effects or playback. */
  signal?: AbortSignal;
}

const blockFrames = 2048;
const poolSize = 4;
const maxTimerSeconds = 2147483647 / 1000;

/**
 * Record a bounded, contiguous window from an existing graph into a normal
 * caller-owned Sound. A voice's processed stage includes its panning, volume,
 * occlusion and inserts, before its bus and sends. Monitoring is independent.
 *
 * `ready` waits for the installed effects and capture node, then queues capture
 * on a running context. The first delivered block defines sample onset; this
 * is not a sample-scheduled start. No microphone is acquired or source started.
 *
 * The duration cuts the output window, including any tail already inside it.
 * Keep the graph alive for the whole window. Early source loss, graph gaps,
 * buffer-pool overflow and interruption reject instead of returning partial
 * audio. Use cancel or destroy to abort; neither produces a partial Sound.
 */
export class AudioRecording {
  public readonly result: Promise<Sound>;

  private readonly _ready = new ReadyGate('AudioRecording was cancelled before capture started.');
  private readonly _source: AudioRecordingSource;
  private readonly _context: AudioContext;
  private readonly _channels: 1 | 2;
  private readonly _frames: number;
  private readonly _stage: 'processed' | 'output';
  private readonly _signal: AbortSignal | undefined;
  private readonly _input: AudioInput | null;
  private readonly _tracks: MediaStreamTrack[];
  private _state: AudioRecordingState = 'loading';
  private _capture: PcmCapture | null = null;
  private _buffer: AudioBuffer | null = null;
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _written = 0;
  private _epoch = 0;
  private _expectedFrame = -1;
  private _sequence = 0;
  private _resolveResult: ((sound: Sound) => void) | null = null;
  private _rejectResult: ((error: Error) => void) | null = null;

  public constructor(source: AudioRecordingSource, options: AudioRecordingOptions) {
    const { duration, channels = 1, maxBytes = 32 * 1024 * 1024, stage = 'processed', signal } = options;
    const timeout = options.timeout ?? Math.min(duration + 5, maxTimerSeconds);

    if (!Number.isFinite(duration) || duration <= 0 || duration > maxTimerSeconds) {
      throw new RangeError('AudioRecording duration must be positive, finite seconds within the browser timer range.');
    }

    if (channels !== 1 && channels !== 2) {
      throw new RangeError('AudioRecording channels must be 1 or 2.');
    }

    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new RangeError('AudioRecording maxBytes must be a positive safe integer.');
    }

    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > maxTimerSeconds) {
      throw new RangeError('AudioRecording timeout must be positive, finite seconds within the browser timer range.');
    }

    if (stage !== 'processed' && stage !== 'output') {
      throw new RangeError('AudioRecording stage must be processed or output.');
    }

    const context = getAudioContext();
    const frames = Math.ceil(duration * context.sampleRate);

    if (!Number.isSafeInteger(frames) || frames * channels * Float32Array.BYTES_PER_ELEMENT > maxBytes) {
      throw new RangeError('AudioRecording exceeds its retained PCM byte budget.');
    }

    this._source = source;
    this._context = context;
    this._frames = frames;
    this._channels = channels;
    this._stage = stage;
    this._signal = signal;
    this._input = source instanceof InputVoice ? source.input : null;
    this._tracks = this._input?.stream.getAudioTracks() ?? [];
    this.result = new Promise<Sound>((resolve, reject) => {
      this._resolveResult = resolve;
      this._rejectResult = reject;
    });
    // Awaiting ready alone must not leave the sibling result rejection unhandled.
    void this.result.catch(() => undefined);

    if (source instanceof AudioBus) {
      source.onDestroy.add(this._onSourceEnd);
    } else {
      source.onEnd.add(this._onSourceEnd);
    }

    this._input?.onStateChange.add(this._onInputState);
    this._input?.stream.addEventListener('addtrack', this._onTracksChanged);
    this._input?.stream.addEventListener('removetrack', this._onTracksChanged);

    for (const track of this._tracks) {
      track.addEventListener('ended', this._onSourceEnd);
    }

    context.addEventListener?.('statechange', this._onContextState);
    signal?.addEventListener('abort', this._onAbort, { once: true });

    if (signal?.aborted) {
      this._onAbort();
    } else if (this._checkSource()) {
      this._timer = setTimeout(() => {
        if (this._checkSource()) {
          this._fail(new AudioRecordingError('timeout', this._written));
        }
      }, timeout * 1000);
      void this._start();
    }
  }

  /** Resolves after graph readiness and capture.start; sample onset follows on the audio thread. */
  public get ready(): Promise<void> {
    return this._ready.promise;
  }

  public get state(): AudioRecordingState {
    return this._state;
  }

  /** Abort without returning partial PCM. Repeated cancellation and cancellation after completion are inert. */
  public cancel(reason: Error = new DOMException('Audio recording was cancelled.', 'AbortError')): void {
    this._fail(reason, 'cancelled');
  }

  /** Cancel pending work. A successfully returned Sound remains the caller's. */
  public destroy(): void {
    this.cancel();
  }

  private async _start(): Promise<void> {
    try {
      await Promise.race([this._source.effectsReady, this.result]);

      if (this._state !== 'loading' || !this._checkSource()) {
        return;
      }

      if (this._context.state !== 'running') {
        this._fail(new AudioRecordingError('context-interrupted', this._written));

        return;
      }

      let source: AudioNode | null;

      if (this._source instanceof AudioBus) {
        source = this._source.getOutputNode();
      } else {
        source = this._stage === 'processed' ? this._source.processedOutput : this._source.output;
      }

      if (source === null) {
        this._onSourceEnd();

        return;
      }

      const capture = new PcmCapture({ source, channels: this._channels, blockFrames, poolSize });
      this._capture = capture;
      capture.onData.add(this._onData);
      capture.onError.add(this._onCaptureError);
      await capture.ready;

      // Loading the capture module can outlive an insert edit. Re-read the
      // current graph, then verify it synchronously in the start continuation.
      while (this._state === 'loading') {
        const effects = [...this._source.effects];
        await Promise.race([this._source.effectsReady, this.result]);

        if (this._state !== 'loading' || !this._checkSource()) {
          return;
        }

        const current = this._source.effects;
        const installed = !('_effectsInstalled' in this._source) || this._source._effectsInstalled;

        if (
          installed &&
          effects.length === current.length &&
          effects.every((effect, index) => effect === current[index] && effect._isInitialized)
        ) {
          break;
        }
      }

      if (this._state !== 'loading') {
        return;
      }

      if (this._context.state !== 'running') {
        this._fail(new AudioRecordingError('context-interrupted', this._written));

        return;
      }

      this._buffer = this._context.createBuffer(this._channels, this._frames, this._context.sampleRate);

      if (!capture.start()) {
        throw new Error('AudioRecording could not start PCM capture.');
      }

      this._epoch = capture.epoch;
      this._state = 'recording';
      this._ready.resolve();
    } catch (error) {
      this._fail(error instanceof Error || error instanceof DOMException ? error : new Error(String(error)));
    }
  }

  private readonly _onData = (block: PcmCaptureBlock): void => {
    if (this._state !== 'recording' || !this._checkSource()) {
      return;
    }

    if (
      block.epoch !== this._epoch ||
      block.sequence !== this._sequence ||
      block.droppedFrames !== 0 ||
      (this._expectedFrame >= 0 && (block.discontinuity || block.startFrame !== this._expectedFrame))
    ) {
      this._fail(new AudioRecordingError('discontinuity', this._written, block.droppedFrames));

      return;
    }

    const count = Math.min(block.frames, this._frames - this._written);
    const buffer = this._buffer!;

    for (let channel = 0; channel < this._channels; ++channel) {
      buffer.getChannelData(channel).set(block.channels[channel]!.subarray(0, count), this._written);
    }

    this._written += count;
    this._expectedFrame = block.startFrame + block.frames;
    ++this._sequence;

    if (this._written === this._frames) {
      const sound = new Sound(buffer);
      this._state = 'completed';
      this._dispose();
      this._resolveResult?.(sound);
      this._resolveResult = null;
      this._rejectResult = null;
    }
  };

  private _checkSource(): boolean {
    if (this._state !== 'loading' && this._state !== 'recording') {
      return false;
    }

    const ended = this._source instanceof AudioBus ? this._source.destroyed : this._source.ended;

    if (ended || this._input?.destroyed || this._input?.state === 'ended' || this._tracks.some(track => track.readyState !== 'live')) {
      this._onSourceEnd();

      return false;
    }

    return true;
  }

  private readonly _onSourceEnd = (): void => {
    this._fail(new AudioRecordingError('source-ended', this._written));
  };

  private readonly _onInputState = (): void => {
    this._checkSource();
  };

  private readonly _onTracksChanged = (event: MediaStreamTrackEvent): void => {
    if (event.track.kind === 'audio') {
      this._onSourceEnd();
    }
  };

  private readonly _onContextState = (): void => {
    if (this._context.state === 'closed' || (this._state === 'recording' && this._context.state !== 'running')) {
      this._fail(new AudioRecordingError('context-interrupted', this._written));
    }
  };

  private readonly _onAbort = (): void => {
    const reason: unknown = this._signal?.reason;
    this.cancel(
      reason instanceof Error || reason instanceof DOMException ? reason : new DOMException('Audio recording was cancelled.', 'AbortError'),
    );
  };

  private readonly _onCaptureError = (error: Error): void => {
    this._fail(error);
  };

  private _fail(error: Error, state: 'failed' | 'cancelled' = 'failed'): void {
    if (this._state !== 'loading' && this._state !== 'recording') {
      return;
    }

    this._state = state;
    this._dispose();
    this._ready.fail(error);
    this._rejectResult?.(error);
    this._resolveResult = null;
    this._rejectResult = null;
  }

  private _dispose(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }

    if (this._source instanceof AudioBus) {
      this._source.onDestroy.remove(this._onSourceEnd);
    } else {
      this._source.onEnd.remove(this._onSourceEnd);
    }

    this._input?.onStateChange.remove(this._onInputState);
    this._input?.stream.removeEventListener('addtrack', this._onTracksChanged);
    this._input?.stream.removeEventListener('removetrack', this._onTracksChanged);

    for (const track of this._tracks) {
      track.removeEventListener('ended', this._onSourceEnd);
    }

    this._context.removeEventListener?.('statechange', this._onContextState);
    this._signal?.removeEventListener('abort', this._onAbort);
    this._capture?.destroy();
    this._capture = null;
    this._buffer = null;
  }
}
