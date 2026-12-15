import type { AssetResidency, ClaimParticipation } from './AssetResidency';
import type { LoadBatch } from './LoadBatch';
import type { LoaderScope } from './LoaderScope';
import { LoadingQueue } from './LoadingQueue';
import { isAbortError } from './SharedAbort';

export interface AssetQueueItem {
  readonly alias: string;
  readonly key: string;
  readonly src: string;
  readonly participation: ClaimParticipation | undefined;
  readonly start: () => PromiseLike<unknown>;
}

/** A progress-aware queue over claims already acquired through the native scope. @internal */
export const createAssetLoadingQueue = <T>(
  residency: AssetResidency,
  batch: LoadBatch,
  claimer: LoaderScope,
  items: readonly AssetQueueItem[],
  participations: readonly ClaimParticipation[],
  buildResult: (results: Map<string, unknown>) => T,
  foreground: boolean,
): LoadingQueue<T> => {
  const results = new Map<string, unknown>();
  let notifyFn: ((success: boolean) => void) | null = null;
  let cancellation: DOMException | undefined;
  let rejectCancelled!: (reason: DOMException) => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    rejectCancelled = reject;
  });

  const itemPromises = items.map(({ alias, key, src, participation, start }) => {
    if (foreground) {
      claimer._batch.start(key, src);
      batch.start(key, src);
    }

    const failItem = (error: unknown): never => {
      if (participation !== undefined) {
        residency._settleParticipation(participation);
      }

      notifyFn?.(false);

      if (foreground) {
        let failure: Error | undefined;

        if (!isAbortError(error)) {
          failure = error instanceof Error ? error : new Error(String(error));
        }

        claimer._batch.settle(key, false, failure);
        batch.settle(key, false, failure);
      }

      throw error;
    };

    return Promise.race([start(), cancelled]).then(value => {
      if (cancellation !== undefined) {
        return failItem(cancellation);
      }

      if (participation !== undefined) {
        residency._settleParticipation(participation);
      }

      results.set(alias, value);
      notifyFn?.(true);

      if (foreground) {
        claimer._batch.settle(key, true);
        batch.settle(key, true);
      }
    }, failItem);
  });

  const promise = Promise.all(itemPromises).then(
    () => buildResult(results),
    (error: unknown) => {
      // Owners may discard background queues and then release their scope. The queue still rejects for callers awaiting it.
      if (isAbortError(error)) {
        void promise.catch(() => undefined);
      }

      throw error;
    },
  );

  const queue = new LoadingQueue<T>(promise, items.length, () => {
    cancellation = new DOMException('This operation was aborted', 'AbortError');

    try {
      for (const participation of participations) {
        residency._cancelParticipation(participation);
      }
    } finally {
      if (items.length > 0) {
        rejectCancelled(cancellation);
      }
    }
  });
  notifyFn = queue._notifyItem.bind(queue);

  return queue;
};
