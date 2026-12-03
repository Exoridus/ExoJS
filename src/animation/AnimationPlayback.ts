import type { Cancelable, Completion, CompletionOutcome } from '#core/Completion';

/**
 * One run of a state, from {@link AnimationController.play} or an automatic
 * transition. A finite run completes after the update that crosses its end
 * applies and finalizes the controller pose, before system timeline notifications.
 * Interruption before the endpoint, explicit cancellation or destruction before
 * finalization cancels it. Source binding, sampling and pose-finalizer exceptions
 * settle still-pending runs as failed and remain synchronous errors.
 *
 * Failure does not destroy the persistent controller or change its existing
 * retry and queued-event behavior. Its owner decides whether to continue,
 * restart or release it. Timeline listener exceptions do not fail playback.
 * An explicitly nested evaluation may deliver notifications while its enclosing
 * finalizer still owns the pending outcome; an exception escaping that finalizer
 * fails the run.
 * Wait for a run in a sequence with `yield* context.waitFor(playback)`.
 */
export class AnimationPlayback implements Completion, Cancelable {
  private _outcome: CompletionOutcome | undefined;
  private _done: Promise<CompletionOutcome> | undefined;
  private _resolve: ((outcome: CompletionOutcome) => void) | undefined;

  /** @internal */
  public constructor(
    public readonly state: string,
    private _cancel: (() => void) | null,
  ) {}

  public get outcome(): CompletionOutcome | undefined {
    return this._outcome;
  }

  /** Resolves with the outcome, including failure; it does not reject. */
  public get done(): Promise<CompletionOutcome> {
    return (this._done ??=
      this._outcome === undefined
        ? new Promise(resolve => {
            this._resolve = resolve;
          })
        : Promise.resolve(this._outcome));
  }

  /** Stop this run; if still current, an upper layer fades out or the base returns to its initial state. */
  public cancel(): void {
    this._cancel?.();
  }

  /** @internal */
  public _settle(outcome: CompletionOutcome): void {
    if (this._outcome !== undefined) {
      return;
    }

    this._outcome = outcome;
    this._cancel = null;
    const resolve = this._resolve;

    this._resolve = undefined;
    resolve?.(outcome);
  }
}
