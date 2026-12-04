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
  private _wake: (() => void) | null = null;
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
        .then(() => this._waitForInstallation(resolve))
        .catch((error: unknown) => {
          try {
            this.cancel(error);
          } catch {
            // The preparation failure takes precedence over cleanup errors.
          }
        });
    });
    void this.ready.catch(() => undefined);
    runtime._wakePreparation = () => this._wake?.();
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

    if (this._state !== 'ready' || this.voice.ended || !this._installed()) {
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

  private async _waitForInstallation(resolve: () => void): Promise<void> {
    while (this._state === 'preparing') {
      const route = this.voice.bus;
      const changed = new Promise<void>(wake => {
        this._wake = wake;
      });

      try {
        await Promise.race([Promise.all([this.voice.effectsReady, ...this._buses().map(bus => bus.effectsReady)]), changed]);
      } catch (error) {
        if (route === this.voice.bus) {
          throw error;
        }
      } finally {
        this._wake = null;
      }

      if (this._state === 'preparing' && !this.voice.ended && route === this.voice.bus && this._installed()) {
        this._state = 'ready';
        this._runtime._wakePreparation = null;
        resolve();
      }
    }
  }

  private _installed(): boolean {
    return this._runtime._effectsInstalled && this._buses().every(bus => bus._effectsInstalled);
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
    this._runtime._wakePreparation = null;
    this._wake?.();
    this._wake = null;
    this._signal?.removeEventListener('abort', this._onAbort);
    this.voice.onEnd.remove(this._onEnd);
  }
}
