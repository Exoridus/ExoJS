/** @internal Finish all musical resource releases before propagating the first failure. */
export class TimelineCleanup {
  private _failure: { readonly error: unknown } | null = null;

  public release(dispose: () => void): void {
    try {
      dispose();
    } catch (error) {
      this._failure ??= { error };
    }
  }

  public finish(): void {
    if (this._failure) {
      throw this._failure.error;
    }
  }
}
