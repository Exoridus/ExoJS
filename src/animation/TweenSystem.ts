import type { Seconds } from '#core/units';

import { Tween } from './Tween';
import { TweenSequencer } from './TweenSequencer';
import { TweenState } from './types';

/** Any object that can be driven each frame by a delta in seconds. */
export interface Ticker {
  update(deltaSeconds: number): void;
  /** Cancel whatever this ticker is driving. Called by {@link TweenSystem.clear}. */
  stop?(): void;
}

/**
 * Owns and advances a collection of {@link Tween} instances, driving them
 * once per frame from {@link Application.update}. A tween enters the update
 * list when {@link Tween.start} is called and leaves it again on completion or
 * {@link Tween.stop}, so the system only ever holds tweens that are running
 * or paused - regardless of whether it was created here or handed over via
 * {@link TweenSystem.add}.
 *
 * Custom updatables (such as {@link TweenSequencer}) can be registered via
 * {@link TweenSystem.addTicker} so they share the same frame tick.
 *
 * Update iteration follows registration order so callbacks may freely add or remove
 * tweens during the same frame without corrupting the loop. Completed and
 * stopped tweens are evicted automatically.
 * @stable
 */
export class TweenSystem {
  private _tweens = new Map<Tween, number>();
  private _tickers = new Map<Ticker, number>();
  private _registration = 0;
  private _destroyed = false;

  /**
   * Create a new Tween bound to this system and return it. Call
   * `.to(...).start()` on the result to begin animating.
   *
   * The tween is only entered into the update list by {@link Tween.start} - a
   * tween that is configured but never started is not retained here, so it
   * cannot keep its target alive for the lifetime of the application.
   */
  public create<T extends object>(target: T): Tween<T> {
    const tween = new Tween(target);
    tween._attachSystem(this);

    return tween;
  }

  /**
   * Chain `tweens` in sequence: each tween starts automatically when the
   * previous one completes. Returns the first tween; call `.start()` on it
   * to kick off the whole sequence.
   *
   * All tweens are bound to this system, but only enter the update list when
   * they are actually started - the first through your own `.start()` call,
   * every later one through the chain. A sequence that is composed and never
   * started therefore leaves nothing behind here.
   *
   * @example
   * ```ts
   * const move = app.tweens.create(sprite).to({ x: 400 }, 0.5);
   * const fade = app.tweens.create(sprite.tint).to({ a: 0 }, 0.3);
   * app.tweens.sequence([move, fade]).start();
   * ```
   */
  public sequence(tweens: readonly Tween[]): Tween {
    const [first] = tweens;

    if (first === undefined) {
      throw new Error('[ExoJS] TweenSystem.sequence() requires at least one tween.');
    }

    for (let i = 0; i < tweens.length - 1; i++) {
      const current = tweens[i];
      const next = tweens[i + 1];

      if (current !== undefined && next !== undefined) {
        current.chain(next);
      }
    }

    // Bind only - `Tween.start` does the registering, and every link after the
    // first is started by `_complete()` on its predecessor. Pre-registering
    // them here would be redundant and would pin an unstarted sequence (and
    // its targets) in the application-wide system for good.
    for (const tween of tweens) {
      tween._attachSystem(this);
    }

    return first;
  }

  /**
   * Create a new {@link TweenSequencer} bound to this system and return it.
   * The sequencer registers itself automatically when {@link TweenSequencer.start}
   * is called, so no manual wiring is needed.
   *
   * @example
   * ```ts
   * app.tweens.createSequencer()
   *   .then(fadeIn)
   *   .wait(0.5)
   *   .then([moveLeft, scaleUp])
   *   .onComplete(() => console.log('done'))
   *   .start();
   * ```
   */
  public createSequencer(): TweenSequencer {
    return new TweenSequencer(this);
  }

  /**
   * Take ownership of a stand-alone Tween (created via `new Tween(target)`, or
   * previously bound to a different system) so it participates in this update
   * loop: from here on, {@link Tween.start} enters it and completion or
   * {@link Tween.stop} evicts it again. The previous system immediately stops
   * retaining and advancing the transferred tween.
   *
   * Binding and entering are two separate steps. A tween that is already
   * running or paused is live - nothing will call `start()` on it again to
   * enter it - so it goes into the update list right away. An idle, completed
   * or stopped tween is bound only: retaining it would pin it, and through it
   * its target, in this system for the lifetime of the application while the
   * update loop has nothing to do with it.
   */
  public add(tween: Tween): this {
    tween._attachSystem(this);

    if (this._destroyed) {
      tween.stop();

      return this;
    }

    const isLive = tween.state === TweenState.Active || tween.state === TweenState.Paused;

    if (isLive && !this._tweens.has(tween)) {
      this._tweens.set(tween, ++this._registration);
    }

    return this;
  }

  /** Remove a tween from the system. Called automatically on stop/complete. */
  public remove(tween: Tween): this {
    this._tweens.delete(tween);

    return this;
  }

  /**
   * Register a custom updatable so it is driven each frame alongside tweens.
   * Idempotent - registering the same ticker twice is a no-op.
   *
   * Used internally by {@link TweenSequencer}.
   */
  public addTicker(ticker: Ticker): this {
    this._registerTicker(ticker);

    return this;
  }

  /** @internal A sequence must not start its children after its owner has ended. */
  public _registerTicker(ticker: Ticker): boolean {
    if (this._destroyed) {
      return false;
    }

    if (!this._tickers.has(ticker)) {
      this._tickers.set(ticker, ++this._registration);
    }

    return true;
  }

  /**
   * Remove a previously registered ticker. Called automatically by
   * {@link TweenSequencer} when it completes or is stopped.
   */
  public removeTicker(ticker: Ticker): this {
    this._tickers.delete(ticker);

    return this;
  }

  /**
   * Advance all active tweens by the frame `delta` (read as seconds), then
   * advance all registered tickers. The {@link SystemMethods.preFrame} phase,
   * at {@link SystemOrder.CoreTweens}. Each phase skips removed entries and defers
   * new registrations until its next pass.
   */
  public preFrame(delta: Seconds): void {
    if (this._destroyed) {
      return;
    }

    this._advance(this._tweens, delta);
    this._advance(this._tickers, delta);
  }

  private _advance(entries: Map<Ticker, number>, delta: number): void {
    // Deletions are visible to live Map iterators. Appends (including a
    // remove/re-add) follow the cutoff, even across a nested frame.
    if (entries.size === 0) {
      return;
    }

    const cutoff = this._registration;

    // Avoid allocating an iterator pair per live tween.
    entries.forEach((registration, entry) => {
      if (registration <= cutoff) {
        entry.update(delta);
      }
    });
  }

  /**
   * Remove all tweens and tickers immediately. No callbacks fire.
   * Each tracked tween is {@link Tween.stop}ped first, and so is every ticker
   * that can be stopped, so their state reflects the eviction instead of
   * staying `Active`/`Paused` on something the system no longer drives - a
   * `Stopped` tween's own system binding survives, so a later
   * {@link Tween.start} re-enters it as usual.
   */
  public clear(): this {
    // Detach before stop callbacks can register new work. Clear the old
    // maps too so an enclosing frame cannot resume its walk after teardown.
    const tweens = this._tweens;
    const tickers = this._tickers;
    this._tweens = new Map();
    this._tickers = new Map();
    let failure: { error: unknown } | undefined;

    for (const entries of [tweens, tickers]) {
      for (const entry of entries.keys()) {
        try {
          entry.stop?.();
        } catch (error) {
          failure ??= { error };
        }
      }

      entries.clear();
    }

    if (failure !== undefined) {
      throw failure.error;
    }

    return this;
  }

  /** Tear down the system. Clears tweens and tickers and makes subsequent updates no-ops. */
  public destroy(): void {
    this._destroyed = true;
    this.clear();
  }
}
