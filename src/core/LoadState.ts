/**
 * Load lifecycle of a seamless asset handle. Directly constructed assets are
 * `'ready'`; a catalog leaf awaiting adoption is `'idle'`.
 */
export type LoadStateValue = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * Load-lifecycle tracker composed into seamless asset handles (Texture; later
 * Sound). Owns the handle's {@link LoadStateValue} and the lazily materialized
 * promise backing the handle's `.loaded` getter.
 *
 * The promise is only created when {@link loaded} is accessed, so a handle
 * whose consumers never await it can fail without triggering
 * `unhandledrejection`. {@link begin} drops the cached promise so every load
 * cycle materializes a fresh one - a once-rejected promise would otherwise
 * stay rejected after a successful retry.
 * @internal - driven by the Loader's seamless pipeline via the type adapters.
 */
export class LoadState<Owner> {
  private _value: LoadStateValue = 'ready';
  private _error: Error | null = null;
  private _promise: Promise<Owner> | null = null;
  private _resolve: ((owner: Owner) => void) | null = null;
  private _reject: ((error: Error) => void) | null = null;
  private _readyPromise: Promise<Owner> | null = null;
  private _resolveReady: ((owner: Owner) => void) | null = null;

  public get value(): LoadStateValue {
    return this._value;
  }

  /** The error the last load cycle failed with, or `null` outside `'failed'`. */
  public get error(): Error | null {
    return this._error;
  }

  /** Whether a consumer has obtained the promise for an unsettled load cycle. */
  public get hasPendingPromise(): boolean {
    return this._resolve !== null;
  }

  /** Lazily materialize the promise backing the owner's `.loaded` getter. */
  public loaded(owner: Owner): Promise<Owner> {
    if (this._promise === null) {
      if (this._value === 'ready') {
        this._promise = Promise.resolve(owner);
      } else if (this._value === 'failed') {
        this._promise = Promise.reject(this._error ?? new Error('Asset failed to load.'));
      } else {
        this._promise = new Promise<Owner>((resolve, reject) => {
          this._resolve = resolve;
          this._reject = reject;
        });
      }
    }

    return this._promise;
  }

  /** Wait for the next successful load, keeping internal consumers armed across failed attempts. */
  public whenReady(owner: Owner): Promise<Owner> {
    if (this._value === 'ready') {
      return Promise.resolve(owner);
    }

    return (this._readyPromise ??= new Promise<Owner>(resolve => {
      this._resolveReady = resolve;
    }));
  }

  /**
   * Enter `'loading'`. From a settled state (`'ready'` fresh placeholder,
   * `'failed'` retry) the cached promise is dropped so a fresh cycle
   * re-materializes. From `'idle'` (a catalog leaf entering the loader on
   * adoption) any pending promise is PRESERVED, so an awaiter taken before
   * adoption still resolves on the eventual settle.
   */
  public begin(): void {
    if (this._value === 'ready' || this._value === 'failed') {
      this._promise = null;
      this._resolve = null;
      this._reject = null;
    }

    this._value = 'loading';
    this._error = null;
  }

  /**
   * Enter `'idle'` - a catalog leaf/ref that exists but has not been adopted by
   * a loader, as opposed to `'ready'` (a manually
   * constructed, immediately usable resource). {@link loaded} on an idle handle
   * stays pending; {@link begin} on adoption preserves that pending promise.
   */
  public markIdle(): void {
    this._value = 'idle';
    this._error = null;
    this._promise = null;
    this._resolve = null;
    this._reject = null;
  }

  /**
   * Enter `'ready'`; resolves a promise materialized while `'loading'`. When
   * settling directly from `'failed'` (no pending resolvers, but a cached
   * rejected promise may exist), drop that promise so the next `.loaded` access
   * re-materializes a resolved one instead of returning the stale rejection.
   */
  public settle(owner: Owner): void {
    if (this._value === 'failed') {
      this._promise = null;
    }

    this._value = 'ready';
    this._error = null;
    this._resolve?.(owner);
    this._resolveReady?.(owner);
    this._readyPromise = null;
    this._resolveReady = null;
    this._resolve = null;
    this._reject = null;
  }

  /**
   * Enter `'failed'`; rejects a promise materialized while `'loading'`. A
   * repeated failure (failed → failed) drops the cached rejected promise so
   * the next `loaded` access re-materializes with the fresh error.
   */
  public fail(error: Error): void {
    if (this._reject === null) {
      this._promise = null;
    }

    this._value = 'failed';
    this._error = error;
    this._reject?.(error);
    this._resolve = null;
    this._reject = null;
  }
}
