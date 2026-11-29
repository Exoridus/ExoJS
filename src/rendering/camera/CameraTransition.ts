import type { Cancelable, Completion, CompletionOutcome } from '#core/Completion';

/** A cut or transition returned by {@link CameraController.setRig}. */
export class CameraTransition implements Completion, Cancelable {
  private _outcome: CompletionOutcome | undefined;
  private _done: Promise<CompletionOutcome> | undefined;
  private _resolve: ((outcome: CompletionOutcome) => void) | undefined;

  /** @internal */
  public constructor(private _cancel: ((transition: CameraTransition) => void) | undefined) {}

  public get outcome(): CompletionOutcome | undefined {
    return this._outcome;
  }

  /** Lazily resolves with the terminal outcome. It never rejects. */
  public get done(): Promise<CompletionOutcome> {
    return (this._done ??=
      this._outcome === undefined
        ? new Promise(resolve => {
            this._resolve = resolve;
          })
        : Promise.resolve(this._outcome));
  }

  /** Abandon this request. A replacement transition is unaffected. */
  public cancel(): void {
    this._cancel?.(this);
  }

  /** @internal */
  public _settle(outcome: CompletionOutcome): void {
    this._outcome = outcome;
    this._cancel = undefined;
    const resolve = this._resolve;

    this._resolve = undefined;
    resolve?.(outcome);
  }
}
