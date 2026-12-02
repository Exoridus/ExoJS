import type { Pointer } from './Pointer';

interface Registration {
  readonly end: (pointer: Pointer) => void;
  active: boolean;
}

// Pointer identity scopes ownership to its application, including reused IDs.
const registrations = new WeakMap<Pointer, Set<Registration>>();

/** Observe ordered terminal phases without exposing a second public input stream. @internal */
export const registerPointerDragTermination = (pointer: Pointer, end: (pointer: Pointer) => void): (() => void) => {
  let owned = registrations.get(pointer);

  if (owned === undefined) {
    owned = new Set();
    registrations.set(pointer, owned);
  }

  const registration: Registration = { end, active: true };

  owned.add(registration);

  return () => {
    if (!registration.active) {
      return;
    }

    registration.active = false;
    owned.delete(registration);

    if (owned.size === 0 && registrations.get(pointer) === owned) {
      registrations.delete(pointer);
    }
  };
};

/**
 * End only this phase's registrations; reentrant presses own a new set.
 * An earlier capture-release failure stays primary after every widget cleanup.
 * @internal
 */
export const endPointerDrags = (pointer: Pointer, initialFailure?: { error: unknown }): void => {
  const owned = registrations.get(pointer);

  if (owned === undefined) {
    if (initialFailure !== undefined) {
      throw initialFailure.error;
    }

    return;
  }

  registrations.delete(pointer);
  let failed = initialFailure !== undefined;
  let failure = initialFailure?.error;

  for (const registration of owned) {
    if (!registration.active) {
      continue;
    }

    registration.active = false;

    try {
      registration.end(pointer);
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
  }

  owned.clear();

  if (failed) {
    throw failure;
  }
};

/** End every pointer's drags and return the first cleanup failure, if any. @internal */
export const endAllPointerDrags = (pointers: Iterable<Pointer>): { error: unknown } | undefined => {
  let failure: { error: unknown } | undefined;

  for (const pointer of pointers) {
    try {
      endPointerDrags(pointer);
    } catch (error) {
      failure ??= { error };
    }
  }

  return failure;
};
