import { bindingGeneration, isBindingCommit, isPropertyBound, syncProperty } from '#core/bindProperty';
import { Observable } from '#core/Observable';
import type { SceneNode } from '#core/SceneNode';

interface ControlRevision {
  assignments: number;
  requests: number;
}

const revisions = new WeakMap<object, Map<PropertyKey, ControlRevision>>();

const controlRevision = (target: object, key: PropertyKey): ControlRevision => {
  let properties = revisions.get(target);

  if (properties === undefined) {
    properties = new Map();
    revisions.set(target, properties);
  }

  let revision = properties.get(key);

  if (revision === undefined) {
    revision = { assignments: 0, requests: 0 };
    properties.set(key, revision);
  }

  return revision;
};

/** Record every explicit assignment, including an intentional assignment of the current value. @internal */
export const recordControlAssignment = (target: object, key: PropertyKey): void => {
  if (isBindingCommit(target, key)) {
    return;
  }

  controlRevision(target, key).assignments++;
};

/**
 * One synchronous input operation. The property binding owns acceptance; a
 * local control accepts by default unless its handler explicitly assigns it.
 * Callbacks apply silently so the single change announcement uses the value
 * captured before handlers could synchronously read the bound property.
 * @internal
 */
export const requestControlInput = <T>(
  target: SceneNode,
  key: PropertyKey,
  proposed: T,
  read: () => T,
  apply: (value: T) => void,
  input: (value: T) => void,
  change: (value: T) => void,
): void => {
  Observable.batch(() => {
    syncProperty(target, key);

    if (target.destroyed) {
      return;
    }

    const previous = read();
    const generation = bindingGeneration(target, key);
    const revision = controlRevision(target, key);
    const request = ++revision.requests;
    const currentOwner = (): boolean => !target.destroyed && bindingGeneration(target, key) === generation && revision.requests === request;
    const bound = isPropertyBound(target, key);
    const assigned = revision.assignments;

    input(proposed);

    if (!currentOwner()) {
      return;
    }

    if (bound) {
      syncProperty(target, key);
    } else {
      if (revision.assignments !== assigned) {
        return;
      }

      apply(proposed);
    }

    if (currentOwner()) {
      const current = read();

      if (!Object.is(previous, current)) {
        change(current);
      }
    }
  });
};
