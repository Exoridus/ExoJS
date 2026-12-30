/** Stop one factory's wait without cancelling a dependency still claimed by another Loader owner. */
export const awaitMusicalDependency = <T>(pending: PromiseLike<T>, signal?: AbortSignal): Promise<T> => {
  if (signal === undefined) {
    return Promise.resolve(pending);
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => signal.removeEventListener('abort', onAbort);

    const onAbort = (): void => {
      cleanup();
      const reason: unknown = signal.reason;
      reject(
        reason instanceof Error || reason instanceof DOMException
          ? reason
          : new DOMException('Musical asset loading was cancelled.', 'AbortError'),
      );
    };

    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      value => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error instanceof Error ? error : new Error('Musical dependency loading failed.', { cause: error }));
      },
    );

    if (signal.aborted) {
      onAbort();
    }
  });
};
