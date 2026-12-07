import type { Coroutine } from './CoroutineSystem';

type SettlementObserver = (coroutine: Coroutine<unknown, unknown>) => void;

// Scene ownership needs synchronous release without creating a completion promise.
const observers = new WeakMap<Coroutine<unknown, unknown>, Set<SettlementObserver>>();

/** Observe settlement, or notify immediately when already settled. @internal */
export const observeCoroutineSettlement = (coroutine: Coroutine<unknown, unknown>, observer: SettlementObserver): void => {
  if (coroutine.settled) {
    observer(coroutine);

    return;
  }

  let registered = observers.get(coroutine);

  if (registered === undefined) {
    registered = new Set();
    observers.set(coroutine, registered);
  }

  registered.add(observer);
};

/** Release every observer before reporting the first notification failure. @internal */
export const notifyCoroutineSettlement = (coroutine: Coroutine<unknown, unknown>): void => {
  const registered = observers.get(coroutine);

  if (registered === undefined) {
    return;
  }

  // Forget before callbacks so reentrant settlement cannot deliver them twice.
  observers.delete(coroutine);

  let failed = false;
  let failure: unknown;

  for (const observer of registered) {
    try {
      observer(coroutine);
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
  }

  if (failed) {
    throw failure;
  }
};
