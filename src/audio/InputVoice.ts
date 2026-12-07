import type { Seconds } from '#core/units';

import type { AudioBus } from './AudioBus';
import { decodeAudioData } from './audioContext';
import { AudioInput } from './AudioInput';
import { AudioUnsupportedError } from './AudioUnsupportedError';
import { BaseVoice, type BaseVoiceInit } from './BaseVoice';
import type { PlayOptions } from './Playable';
import { Sound } from './Sound';

/** Live input supports inserts, routing and spatial controls, but no seek, loop or rate transport. */
export type InputPlayOptions = Omit<
  PlayOptions,
  'time' | 'loop' | 'playbackRate' | 'detune' | '_prepare' | '_startHeld' | '_effectDefinitions'
>;

/** Construction parameters for {@link InputVoice}. */
export interface InputVoiceInit extends BaseVoiceInit {
  sourceNode: MediaStreamAudioSourceNode;
  stream: MediaStream;
  /** The borrowed input descriptor, retained for source lifecycle observation. */
  input?: AudioInput;
}

/** Encoded recording options; the browser selects the actual container/codec. */
export interface InputRecordingOptions {
  /** Maximum retained encoded bytes; default 32 MiB. Browser encoder/decode working memory is separate. */
  maxBytes?: number;
  /** Cancel this recording independently of the input voice and device. */
  signal?: AbortSignal;
  /** Browser MediaRecorder MIME preference. Unsupported requests reject. */
  mimeType?: string;
  /** Requested encoder bitrate; not a hard memory bound or PCM format. */
  audioBitsPerSecond?: number;
}

/**
 * Live control handle for an {@link AudioInput} (microphone / WebRTC stream),
 * created via {@link AudioSystem.open}. Unlike a {@link Playable} voice it is
 * **analysis-only by default** - its output is not routed to a bus, so it never
 * causes feedback. Tap it for visualisation/beat-detection (`new AudioAnalyser({
 * source: inputVoice })`), opt into monitoring with {@link InputVoice.routeTo},
 * or capture it with {@link InputVoice.record}.
 *
 * A live stream cannot be seeked, paused, looped, or rate-shifted, so it only
 * mixes in {@link Spatializable} (via {@link BaseVoice}) on top of the base
 * Voice surface (volume / fade / stop / effects / output tap / bus).
 */
export class InputVoice extends BaseVoice {
  /** Borrowed source. Stopping this voice never stops its tracks. */
  public readonly input: AudioInput;
  private readonly _ownsInputWrapper: boolean;
  private readonly _sourceNode: MediaStreamAudioSourceNode;
  private readonly _stream: MediaStream;
  private _monitoring = false;
  private _monitorTail: AudioNode | null = null;
  private _monitorTarget: AudioNode | null = null;
  private _cancelMonitorSetup: (() => void) | null = null;

  public constructor(init: InputVoiceInit) {
    // Analysis-only: do not connect to the bus until routeTo() is called.
    super({ ...init, autoConnect: false });
    this._sourceNode = init.sourceNode;
    this._stream = init.stream;
    this._ownsInputWrapper = init.input === undefined;
    this.input = init.input ?? new AudioInput(init.stream);
    this._sourceNode.connect(this._output);
  }

  /**
   * Make the live input audible by routing it to a bus (monitoring). Use
   * sparingly - routing a microphone to the speakers risks feedback.
   */
  public routeTo(bus: AudioBus | null): this {
    if (this._ended) {
      return this;
    }

    this._monitoring = bus !== null;

    if (bus !== null) {
      this._bus = bus;
    }

    this._connectOutput();

    return this;
  }

  /** Whether monitoring was explicitly enabled. Passing null to routeTo disables it. */
  public get monitoring(): boolean {
    return this._monitoring && !this._ended;
  }

  public override get bus(): AudioBus {
    return this._bus;
  }

  /** Changing the selected bus preserves the explicit monitoring state. */
  public override set bus(value: AudioBus) {
    if (this._bus === value) {
      return;
    }

    this._bus = value;

    if (!this._ended) {
      this._connectOutput();
    }
  }

  /**
   * Record `duration` of the live input and resolve with a playable
   * {@link Sound}. Uses `MediaRecorder` under the hood, then decodes the
   * captured blob into an `AudioBuffer`.
   *
   * The resolved {@link Sound} is owned by the caller and must be `destroy()`ed
   * like any other. Recording is independent of this voice's lifecycle: it
   * keeps running if the voice is stopped, and rejects if the recorder or the
   * decode fails.
   */
  public async record(duration: Seconds, options: InputRecordingOptions = {}): Promise<Sound> {
    const { signal, maxBytes = 32 * 1024 * 1024 } = options;

    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new RangeError('InputVoice.record maxBytes must be a positive safe integer.');
    }

    if (!Number.isFinite(duration) || duration < 0 || duration * 1000 > 2147483647) {
      throw new RangeError('InputVoice.record duration must be finite, nonnegative seconds within the browser timer range.');
    }

    signal?.throwIfAborted();

    if (typeof MediaRecorder === 'undefined') {
      throw new AudioUnsupportedError('MediaRecorder');
    }

    const recorderOptions: MediaRecorderOptions = {};

    if (options.mimeType !== undefined) {
      recorderOptions.mimeType = options.mimeType;
    }

    if (options.audioBitsPerSecond !== undefined) {
      recorderOptions.audioBitsPerSecond = options.audioBitsPerSecond;
    }

    // Borrow the audio tracks in a stable stream view. An external WebRTC
    // stream can also contain video, which this audio operation must not record.
    const recorder = new MediaRecorder(new MediaStream(this._stream.getAudioTracks()), recorderOptions);
    const chunks: Blob[] = [];

    return new Promise<Sound>((resolve, reject) => {
      let settled = false;
      let bytes = 0;
      let decoding = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const clearTimer = (): void => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      const cleanup = (): void => {
        clearTimer();
        recorder.removeEventListener('dataavailable', onData);
        recorder.removeEventListener('stop', onStop);
        recorder.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
        chunks.length = 0;
      };

      const fail = (error: unknown): void => {
        if (settled) {
          return;
        }

        settled = true;
        cleanup();
        reject(error instanceof Error || error instanceof DOMException ? error : new Error(String(error)));
      };

      const onData = (event: BlobEvent): void => {
        if (!settled && event.data.size > 0) {
          if (bytes + event.data.size > maxBytes) {
            fail(new RangeError('InputVoice.record exceeded its encoded byte budget.'));

            if (recorder.state !== 'inactive') {
              try {
                recorder.stop();
              } catch {
                // Failure already settled the operation and owns no tracks.
              }
            }

            return;
          }

          bytes += event.data.size;
          chunks.push(event.data);
        }
      };

      const onStop = (): void => {
        if (settled || decoding) {
          return;
        }

        decoding = true;
        clearTimer();

        void (async (): Promise<void> => {
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            chunks.length = 0;
            const buffer = await decodeAudioData(await blob.arrayBuffer());

            if (!settled) {
              settled = true;
              cleanup();
              resolve(new Sound(buffer));
            }
          } catch (error) {
            fail(error);
          }
        })();
      };

      const onError = (): void => {
        fail(new Error('Recording failed.'));
      };

      const onAbort = (): void => {
        fail(signal?.reason ?? new DOMException('Recording was cancelled.', 'AbortError'));

        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // The promise is already rejected and this recorder owns no tracks.
          }
        }
      };

      recorder.addEventListener('dataavailable', onData);
      recorder.addEventListener('stop', onStop);
      recorder.addEventListener('error', onError);
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        recorder.start(250);

        if (!settled && !decoding) {
          timer = setTimeout(() => {
            try {
              if (recorder.state !== 'inactive') {
                recorder.stop();
              }
            } catch (error) {
              fail(error);
            }
          }, duration * 1000);
        }
      } catch (error) {
        fail(error);
      }
    });
  }

  /** Effect-chain rebuilds must preserve analysis-only input ownership. */
  protected override _connectTail(tail: AudioNode): void {
    this._disconnectMonitor();

    if (!this._monitoring || this._ended) {
      return;
    }

    const target = this._bus.getInputNode();

    if (target !== null) {
      tail.connect(target);
      this._monitorTail = tail;
      this._monitorTarget = target;

      return;
    }

    // A locked bus is not permission to bypass its routing to the speakers.
    this._cancelMonitorSetup = this._bus.onceSetup(() => {
      this._cancelMonitorSetup = null;
      this._connectOutput();
    });
  }

  private _disconnectMonitor(): void {
    this._cancelMonitorSetup?.();
    this._cancelMonitorSetup = null;

    if (this._monitorTail !== null && this._monitorTarget !== null) {
      try {
        this._monitorTail.disconnect(this._monitorTarget);
      } catch {
        // An effect-chain rebuild may already have removed this one route.
      }
    }

    this._monitorTail = null;
    this._monitorTarget = null;
  }

  protected override _routeThroughPanner(panner: PannerNode): void {
    this._sourceNode.disconnect();
    this._sourceNode.connect(panner);
    panner.connect(this._output);
  }

  protected override _routeDirect(): void {
    this._sourceNode.disconnect();
    this._sourceNode.connect(this._output);
  }

  protected override _teardownSource(): void {
    if (this._ownsInputWrapper) {
      this.input.destroy();
    }

    this._disconnectMonitor();
    this._sourceNode.disconnect();
  }
}
