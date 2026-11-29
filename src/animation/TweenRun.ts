import type { Cancelable, Completion, CompletionOutcome } from '#core/Completion';

import type { Tween } from './Tween';

/** The execution returned by one call to {@link Tween.start}. */
export class TweenRun implements Completion, Cancelable {
  private _outcome: CompletionOutcome | undefined;
  private _done: Promise<CompletionOutcome> | undefined;
  private _resolve: ((outcome: CompletionOutcome) => void) | undefined;

  /** @internal */
  public constructor(private _tween: Tween | null) {}

  public get outcome(): CompletionOutcome | undefined {
    return this._outcome;
  }

  /** Resolves with the outcome. Reading it creates the promise without advancing the tween. */
  public get done(): Promise<CompletionOutcome> {
    return (this._done ??=
      this._outcome === undefined
        ? new Promise(resolve => {
            this._resolve = resolve;
          })
        : Promise.resolve(this._outcome));
  }

  /** Stop this execution. A replacement execution is unaffected. */
  public cancel(): void {
    this._tween?.stop();
  }

  /** @internal */
  public _settle(outcome: CompletionOutcome): void {
    this._outcome = outcome;
    this._tween = null;
    const resolve = this._resolve;

    this._resolve = undefined;
    resolve?.(outcome);
  }
}
