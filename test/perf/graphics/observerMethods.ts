export const allocationObserverDisabledReason = 'disabled during sampled allocation to preserve existing attribution';

interface MethodPatch {
  readonly target: object;
  readonly name: string;
  readonly replacement: unknown;
}

/** Read data methods without evaluating an accessor supplied by another observer. */
export const readObserverMethod = (target: object, name: string): unknown => {
  let owner: object | null = target;

  while (owner !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);

    if (descriptor !== undefined) {
      return 'value' in descriptor ? descriptor.value : undefined;
    }

    owner = Object.getPrototypeOf(owner) as object | null;
  }

  return undefined;
};

/** Installation allocates once; wrapped calls need no descriptor or call-log objects. */
export const installObserverMethods = (patches: readonly MethodPatch[]): (() => void) | null => {
  const descriptors = patches.map(patch => Object.getOwnPropertyDescriptor(patch.target, patch.name));
  let installed = 0;
  let restored = false;

  const restore = (): void => {
    if (restored) {
      return;
    }

    restored = true;
    let failure: unknown;

    for (let index = installed - 1; index >= 0; index--) {
      const patch = patches[index]!;

      try {
        // A later observer owns its replacement. Do not remove or overwrite it.
        if (Object.getOwnPropertyDescriptor(patch.target, patch.name)?.value !== patch.replacement) {
          continue;
        }

        const descriptor = descriptors[index];

        if (descriptor === undefined) {
          if (!Reflect.deleteProperty(patch.target, patch.name)) {
            throw new Error('Cannot remove an installed Graphics observer.');
          }
        } else {
          Object.defineProperty(patch.target, patch.name, descriptor);
        }
      } catch (error) {
        failure ??= error;
      }
    }

    if (failure !== undefined) {
      throw new Error('Graphics observer restoration failed.', { cause: failure });
    }
  };

  try {
    for (let index = 0; index < patches.length; index++) {
      const patch = patches[index]!;
      const descriptor = descriptors[index];
      Object.defineProperty(
        patch.target,
        patch.name,
        descriptor === undefined
          ? { value: patch.replacement, configurable: true, writable: true, enumerable: false }
          : { ...descriptor, value: patch.replacement },
      );
      installed++;
    }
  } catch {
    restore();

    return null;
  }

  return restore;
};

export const nullableCounterDelta = (current: number | null, previous: number | null): number | null =>
  current === null || previous === null ? null : current - previous;
