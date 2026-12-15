/** One native operation keeps its cancellation registration until its binary response is consumed. */
export const nativeRequest = async <T>(
  endpoint: string,
  route: string,
  fetcher: typeof globalThis.fetch,
  init: RequestInit,
  consume: (response: Response) => Promise<T>,
  cancellation = false,
): Promise<T> => {
  init.signal?.throwIfAborted();
  const requestId = cancellation ? globalThis.crypto.randomUUID() : null;
  const headers = new Headers(init.headers);

  if (requestId !== null) {
    headers.set('X-Exo-Request-Id', requestId);
  }
  let dispatched = false;
  const cancel = (): void => {
    if (!dispatched || requestId === null) {
      return;
    }

    // Cancellation bypasses the saturated data queue and has an independent bounded lifetime.
    // It is advisory until the host receives it; a committed atomic write cannot be undone.
    const lifetime = new AbortController();
    const timer = setTimeout(() => lifetime.abort(), 2000);
    void Promise.resolve()
      .then(() =>
        fetcher(`${endpoint}/__exo/cancel`, {
          method: 'POST',
          headers: { 'X-Exo-Request-Id': requestId, 'Content-Type': 'application/json' },
          body: '{}',
          signal: lifetime.signal,
          keepalive: true,
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
        }),
      )
      .then(response => response.body?.cancel())
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  };
  if (cancellation) {
    init.signal?.addEventListener('abort', cancel, { once: true });
  }

  try {
    init.signal?.throwIfAborted();
    dispatched = true;
    const response = await fetcher(`${endpoint}${route}`, {
      ...init,
      headers,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });

    try {
      return await consume(response);
    } catch (error) {
      if (!response.bodyUsed) {
        await response.body?.cancel().catch(() => undefined);
      }

      throw error;
    }
  } finally {
    init.signal?.removeEventListener('abort', cancel);
  }
};
