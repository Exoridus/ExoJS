import type { AudioBus } from './AudioBus';
import type { BaseVoice } from './BaseVoice';
import type { Voice } from './Playable';

/** Additional lifetime options for explicitly prepared playback. */
export interface PlaybackPreparationOptions {
  /** Cancels preparation. Once start() succeeds, the voice owns its normal playback lifetime. */
  signal?: AbortSignal;
}

/**
 * A real, silent playback graph whose source has not started. Await ready,
 * then start the same voice; cancellation releases its owned effect instances.
 * Source loading and browser audio unlock must happen before preparation.
 */
export class PreparedPlayback<V extends Voice = Voice> {
  public readonly voice: V;
  public readonly ready: Promise<void>;
  private readonly _runtime: BaseVoice;
  private readonly _signal: AbortSignal | undefined;
  private _state: 'preparing' | 'ready' | 'started' | 'cancelled' = 'preparing';
  private _reject!: (reason: unknown) => void;
  private readonly _onAbort = (): void => {
    this.cancel(this._signal?.reason);
  };
  private readonly _onEnd = (): void => {
    this.cancel();
  };

  /** @internal Created by AudioSystem.prepare after constructing its silent graph. */
  public constructor(voice: V, runtime: BaseVoice, options: PlaybackPreparationOptions = {}) {
    this.voice = voice;
    this._runtime = runtime;
    this._signal = options.signal;
    this.ready = new Promise<void>((resolve, reject) => {
      this._reject = reject;
      void Promise.resolve()
        .then(async () => {
          if (this._state === 'preparing') {
            await Promise.all([voice.effectsReady, ...this._buses().map(bus => bus.effectsReady)]);
          }
        })
        .then(
          () => {
            if (this._state === 'preparing' && !voice.ended) {
              this._state = 'ready';
              resolve();
            }
          },
          (error: unknown) => {
            try {
              this.cancel(error);
            } catch {
              // ready already exposes the preparation failure; cleanup attempts all
              // owned releases even when an effect's destroy implementation throws.
            }
          },
        );
    });
    void this.ready.catch(() => undefined);
    voice.onEnd.add(this._onEnd);
    this._signal?.addEventListener('abort', this._onAbort, { once: true });

    if (this._signal?.aborted || voice.ended) {
      this.cancel(this._signal?.reason);
    }
  }

  /**
   * Start this exact prepared graph. Throws while pending or after cancellation.
   * New pending inserts require awaiting voice.effectsReady before starting.
   * A missed Sound startAt follows its late policy on this call.
   */
  public start(): V {
    if (this._state === 'started') {
      return this.voice;
    }

    if (
      this._state !== 'ready' ||
      this.voice.ended ||
      !this._runtime._effectsInstalled ||
      this._buses().some(bus => !bus._effectsInstalled)
    ) {
      throw new Error('Prepared playback is not ready or has been cancelled.');
    }

    this._state = 'started';
    this._detach();

    try {
      this._runtime._startPrepared();
    } catch (error) {
      this._state = 'cancelled';

      try {
        this._runtime._cancelImmediately();
      } catch {
        // Report the native start failure after releasing the entire graph.
      }

      throw error;
    }

    return this.voice;
  }

  /** Cancel a not-yet-started graph. Does nothing after start; stop the returned voice then. */
  public cancel(reason: unknown = new DOMException('Prepared playback was cancelled.', 'AbortError')): void {
    if (this._state === 'started' || this._state === 'cancelled') {
      return;
    }

    this._state = 'cancelled';
    this._detach();
    this._reject(reason);
    this._runtime._cancelImmediately();
  }

  /** Release an unused preparation. */
  public destroy(): void {
    this.cancel();
  }

  private _buses(): AudioBus[] {
    const buses: AudioBus[] = [];
    let bus: AudioBus | null = this.voice.bus;

    while (bus !== null) {
      if (buses.includes(bus)) {
        throw new Error('Prepared playback requires acyclic bus routing.');
      }

      buses.push(bus);
      bus = bus.parent;
    }

    return buses;
  }

  private _detach(): void {
    this._signal?.removeEventListener('abort', this._onAbort);
    this.voice.onEnd.remove(this._onEnd);
  }
}
