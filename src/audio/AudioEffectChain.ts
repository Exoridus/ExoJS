import { logger } from '#core/Logger';

import type { AudioEffect, AudioEffectDefinition } from './AudioEffect';

interface Entry {
  readonly effect: AudioEffect;
  readonly owned: boolean;
  error: Error | null;
}

interface Waiter {
  resolve(): void;
  reject(error: Error): void;
}

/** Ordered insert ownership and readiness, shared by voices and buses. @internal */
export class AudioEffectChain {
  // Sharing runtime nodes mixes inputs and lets one chain disconnect the other.
  private static readonly _attached = new WeakSet<AudioEffect>();

  private readonly _entries: Entry[] = [];
  private readonly _effects: AudioEffect[] = [];
  private readonly _waiters = new Set<Waiter>();
  private _destroyed = false;
  private _installed = false;
  private _wiringError: Error | null = null;

  public constructor(
    private readonly _rebuild: () => boolean,
    private readonly _onError: (effect: AudioEffect, error: Error) => void,
  ) {}

  public static reserve(effect: AudioEffect): void {
    if (effect.destroyed) {
      throw new Error('Cannot attach a destroyed AudioEffect.');
    }

    if (AudioEffectChain._attached.has(effect)) {
      throw new Error('AudioEffect is already attached to a voice or bus. Use a definition for independent playback.');
    }

    AudioEffectChain._attached.add(effect);
  }

  public static release(effect: AudioEffect): void {
    AudioEffectChain._attached.delete(effect);
  }

  public get effects(): readonly AudioEffect[] {
    return this._effects;
  }

  public isActive(effect: AudioEffect): boolean {
    return effect._isInitialized && this._entries.some(entry => entry.effect === effect && entry.error === null);
  }

  public get installed(): boolean {
    return (
      !this._destroyed &&
      this._installed &&
      this._wiringError === null &&
      this._entries.every(entry => entry.error === null && entry.effect._isInitialized)
    );
  }

  public get ready(): Promise<void> {
    const promise = new Promise<void>((resolve, reject) => {
      this._waiters.add({ resolve, reject });
      this._settle();
    });
    // Readiness is also observable through onEffectError; an ignored promise
    // must not introduce a global unhandled rejection during normal playback.
    void promise.catch(() => undefined);

    return promise;
  }

  public add(effect: AudioEffect, owned = false): void {
    if (this._destroyed) {
      throw new DOMException('The audio chain has ended.', 'AbortError');
    }

    AudioEffectChain.reserve(effect);
    const entry: Entry = { effect, owned, error: null };
    this._entries.push(entry);
    this._effects.push(effect);

    try {
      this.refresh();
    } catch (error) {
      // Attachment did not take ownership. The caller rolls back a runtime it
      // created; direct instances remain borrowed even when wiring fails.
      this._entries.splice(this._entries.indexOf(entry), 1);
      this._effects.splice(this._effects.indexOf(effect), 1);
      AudioEffectChain.release(effect);

      try {
        this.refresh();
      } catch {
        // Report the original installation failure after restoring what we can.
      }

      throw error;
    }

    void effect.ready.then(
      () => {
        if (this._destroyed || !this._entries.includes(entry)) {
          return;
        }

        if (effect.destroyed) {
          this._fail(entry, new DOMException('The attached audio effect was destroyed.', 'AbortError'));

          return;
        }

        try {
          this.refresh();
        } catch (error) {
          this._fail(entry, error);
        }
      },
      (error: unknown) => this._fail(entry, error),
    );
  }

  public instantiate(definitions: readonly AudioEffectDefinition[]): void {
    try {
      for (const definition of definitions) {
        const effect = definition.instantiate();

        try {
          this.add(effect, true);
        } catch (error) {
          // A malformed definition may return a runtime borrowed elsewhere.
          // Never destroy that other owner's state while rolling back.
          if (!AudioEffectChain._attached.has(effect)) {
            effect.destroy();
          }

          throw error;
        }
      }
    } catch (error) {
      this.destroy();

      throw error;
    }
  }

  public remove(effect: AudioEffect): void {
    const index = this._effects.indexOf(effect);

    if (index === -1) {
      return;
    }

    const [entry] = this._entries.splice(index, 1);
    this._effects.splice(index, 1);
    AudioEffectChain.release(effect);

    try {
      this.refresh();
    } finally {
      if (entry?.owned) {
        effect.destroy();
      }
    }
  }

  public refresh(): void {
    if (this._destroyed) {
      return;
    }

    this._installed = false;
    this._wiringError = null;

    try {
      const connected = this._rebuild();
      // Record readiness at installation time. An effect can settle before
      // our promise callback runs; a successful earlier bypass is not proof
      // that its now-ready nodes have been inserted into the graph.
      this._installed = connected && this._entries.every(entry => entry.error === null && entry.effect._isInitialized);
    } catch (error) {
      this._wiringError = error instanceof Error ? error : new Error(String(error));

      throw error;
    } finally {
      this._settle();
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const entries = this._entries.splice(0);
    this._effects.length = 0;
    this._settle();
    let failure: Error | undefined;

    for (const entry of entries) {
      AudioEffectChain.release(entry.effect);

      if (entry.owned) {
        try {
          entry.effect.destroy();
        } catch (error) {
          failure ??= error instanceof Error ? error : new Error(String(error));
        }
      }
    }

    if (failure !== undefined) {
      throw failure;
    }
  }

  private _fail(entry: Entry, error: unknown): void {
    if (this._destroyed || !this._entries.includes(entry) || entry.error !== null) {
      return;
    }

    entry.error = error instanceof Error ? error : new Error(String(error));

    try {
      this.refresh();
    } catch {
      // The wiring failure is retained for every readiness waiter.
    }

    logger.error(`${entry.effect.constructor.name}: audio insert setup failed; the insert is bypassed.`, {
      source: 'AudioEffect',
      error: entry.error,
    });

    try {
      this._onError(entry.effect, entry.error);
    } catch (listenerError) {
      logger.error('An audio effect error listener threw.', {
        source: 'AudioEffect',
        ...(listenerError instanceof Error && { error: listenerError }),
      });
    }
  }

  private _settle(): void {
    const failed = this._entries.find(entry => entry.error !== null || entry.effect.destroyed);
    const error = this._destroyed
      ? new DOMException('The audio chain ended before installation completed.', 'AbortError')
      : (this._wiringError ??
        failed?.error ??
        (failed === undefined ? null : new DOMException('An attached effect was destroyed.', 'AbortError')));

    if (error === null && !this.installed) {
      return;
    }

    for (const waiter of this._waiters) {
      if (error !== null) {
        waiter.reject(error);
      } else {
        waiter.resolve();
      }
    }

    this._waiters.clear();
  }
}
