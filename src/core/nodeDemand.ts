import { untrack, withNativePreparation } from './reactivity';
import type { SceneNode } from './SceneNode';
import { requireSynchronousHook } from './syncHooks';
import type { Synchronous } from './types';

/** Native preparation order. A pending binding is not a visual mutation. @internal */
export const enum DemandPhase {
  Binding = 0,
  Layout = 1,
  Paint = 2,
}

interface PendingNode {
  readonly work: [Set<() => Synchronous>, Set<() => Synchronous>, Set<() => Synchronous>];
  readonly children: Map<SceneNode, number>;
  readonly childCounts: [number, number, number];
  mask: number;
}

const pending = new WeakMap<SceneNode, PendingNode>();
const layoutRoots = new WeakSet<SceneNode>();
const processing = new Set<SceneNode>();
const traversing = new Set<SceneNode>();
/** @internal */
export const maxPreparationRounds = 100;
/** Revision of executed native work that can invalidate a reentrant scene-graph read. @internal */
export let nativePreparationRevision = 0;
const pendingWork: [number, number, number] = [0, 0, 0];
const noWork: ReadonlyArray<() => Synchronous> = [];
// Shared ancestor stack; each (possibly reentrant) preparation owns the slice above its base.
const ancestorStack: SceneNode[] = [];

const stateOf = (node: SceneNode): PendingNode => {
  let state = pending.get(node);

  if (state === undefined) {
    state = { work: [new Set(), new Set(), new Set()], children: new Map(), childCounts: [0, 0, 0], mask: 0 };
    pending.set(node, state);
  }

  return state;
};

const refresh = (node: SceneNode): void => {
  const state = pending.get(node);

  if (state === undefined) {
    return;
  }

  let mask = 0;

  for (let phase = 0; phase < state.work.length; phase++) {
    if (state.work[phase]!.size > 0 || state.childCounts[phase]! > 0) {
      mask |= 1 << phase;
    }
  }

  if (mask === state.mask) {
    return;
  }

  state.mask = mask;
  const parent = node.parent;

  if (parent !== null) {
    updateChildMask(parent, node, mask);
  }
};

// Count each child's phase once, so changing one branch never rescans its siblings.
const updateChildMask = (parent: SceneNode, child: SceneNode, mask: number): void => {
  const state = mask === 0 ? pending.get(parent) : stateOf(parent);
  const previous = state?.children.get(child) ?? 0;

  if (state === undefined || mask === previous) {
    return;
  }

  if (mask === 0) {
    state.children.delete(child);
  } else {
    state.children.set(child, mask);
  }

  for (let phase = 0; phase < state.childCounts.length; phase++) {
    const bit = 1 << phase;
    state.childCounts[phase]! += Number((mask & bit) !== 0) - Number((previous & bit) !== 0);
  }

  refresh(parent);
};

/** Queue one stable callback once until demanded; writes never advance visual revisions here. @internal */
export const queueNodeDemand = (node: SceneNode, phase: DemandPhase, work: () => Synchronous): void => {
  if (!node.destroyed) {
    const tasks = stateOf(node).work[phase];

    if (!tasks.has(work)) {
      tasks.add(work);
      pendingWork[phase]++;
      refresh(node);
    }
  }
};

/** Remove cancelled or already synchronously consumed work. @internal */
export const cancelNodeDemand = (node: SceneNode, phase: DemandPhase, work: () => Synchronous): void => {
  if (pending.get(node)?.work[phase].delete(work)) {
    pendingWork[phase]--;
    refresh(node);
  }
};

/** Layout containers may require sibling measurements when a descendant is demanded. @internal */
export const registerLayoutRoot = (node: SceneNode): void => {
  layoutRoots.add(node);
};

/** Transfer the pending branch index after a native parent change. @internal */
export const reparentNodeDemand = (node: SceneNode, previous: SceneNode | null): void => {
  if (previous !== null) {
    updateChildMask(previous, node, 0);
  }

  const parent = node.parent;

  if (parent !== null && (pending.get(node)?.mask ?? 0) !== 0) {
    updateChildMask(parent, node, pending.get(node)!.mask);
  }
};

/** Drop queued callbacks before native destruction releases resources. @internal */
export const releaseNodeDemand = (node: SceneNode): void => {
  const state = pending.get(node);

  if (state !== undefined) {
    for (let phase = 0; phase < state.work.length; phase++) {
      pendingWork[phase]! -= state.work[phase]!.size;
      state.work[phase]!.clear();
    }

    state.children.clear();
    state.childCounts.fill(0);
    refresh(node);
    pending.delete(node);
  }

  layoutRoots.delete(node);
};

const runPhase = (node: SceneNode, phase: DemandPhase, descend = true): number => {
  const state = pending.get(node);

  if (node.destroyed || state === undefined || (state.mask & (1 << phase)) === 0 || processing.has(node) || traversing.has(node)) {
    return 0;
  }

  let executed = 0;
  traversing.add(node);

  try {
    // A requeued descendant belongs to the next round, not this traversal.
    if (descend && phase === DemandPhase.Layout && state.children.size > 0) {
      for (const child of [...state.children.keys()]) {
        if (child.parent === node) {
          executed += runPhase(child, phase);
        }
      }
    }

    const work = state.work[phase];
    const initial = work.size === 0 ? noWork : [...work];

    for (const task of initial) {
      if (node.destroyed) {
        break;
      }

      if (!work.delete(task)) {
        continue;
      }

      pendingWork[phase]--;
      executed++;
      nativePreparationRevision++;
      refresh(node);
      processing.add(node);

      try {
        const result = phase === DemandPhase.Binding ? untrack(task) : withNativePreparation(task);

        if (result !== undefined) {
          requireSynchronousHook(
            result,
            'Native node preparation',
            'Prepare asynchronous resources before requesting native layout or rendering.',
          );
        }
      } catch (error) {
        queueNodeDemand(node, phase, task);

        throw error;
      } finally {
        processing.delete(node);
      }
    }

    if (descend && phase !== DemandPhase.Layout && state.children.size > 0) {
      for (const child of [...state.children.keys()]) {
        if (child.parent === node) {
          executed += runPhase(child, phase);
        }
      }
    }
  } finally {
    traversing.delete(node);
  }

  return executed;
};

const settleGeometry = (node: SceneNode): void => {
  let rounds = 0;

  while (((pending.get(node)?.mask ?? 0) & 3) !== 0) {
    if (++rounds > maxPreparationRounds) {
      throw new Error('[ExoJS] Native layout or binding preparation did not stabilize after 100 rounds.');
    }

    const executed = runPhase(node, DemandPhase.Binding) + runPhase(node, DemandPhase.Layout);

    if (executed === 0) {
      return;
    }
  }
};

const prepareNode = (node: SceneNode, paint: boolean, root: SceneNode): void => {
  let geometryRoot = node;

  // The root's mask indexes its whole tree, so only a pending binding here needs the ancestor pass.
  if (((pending.get(root)?.mask ?? 0) & 1) !== 0) {
    const base = ancestorStack.length;

    try {
      for (let ancestor = node.parent; ancestor !== null; ancestor = ancestor.parent) {
        ancestorStack.push(ancestor);
      }

      for (let index = ancestorStack.length - 1; index >= base; index--) {
        runPhase(ancestorStack[index]!, DemandPhase.Binding, false);
      }
    } finally {
      ancestorStack.length = base;
    }
  }

  for (let ancestor = node.parent; ancestor !== null; ancestor = ancestor.parent) {
    // Natural child extents must settle before re-entering an ancestor's layout.
    if (layoutRoots.has(ancestor) && !processing.has(ancestor) && !traversing.has(ancestor)) {
      geometryRoot = ancestor;
    }
  }

  settleGeometry(geometryRoot);

  if (paint) {
    let rounds = 0;

    while ((pending.get(node)?.mask ?? 0) !== 0) {
      if (++rounds > maxPreparationRounds) {
        throw new Error('[ExoJS] Native paint preparation did not stabilize after 100 rounds.');
      }

      settleGeometry(geometryRoot);

      if (runPhase(node, DemandPhase.Paint) === 0) {
        break;
      }
    }
  }
};

/**
 * Synchronize a requested native subtree and its layout environment. No scan
 * of registered application bindings is performed. Geometry never paints.
 * Returns `true` only when no binding or layout work is pending anywhere in the
 * node's tree, so ancestor reads in the same synchronous step need no sync.
 * @internal
 */
export const synchronizeNode = (node: SceneNode, paint = false): boolean => {
  const geometryPending = pendingWork[DemandPhase.Binding] > 0 || pendingWork[DemandPhase.Layout] > 0;
  const paintPending = paint && pendingWork[DemandPhase.Paint] > 0 && ((pending.get(node)?.mask ?? 0) & (1 << DemandPhase.Paint)) !== 0;

  if (!geometryPending && !paintPending) {
    return true;
  }

  if (processing.has(node) || node.destroyed) {
    return false;
  }

  let root = node;

  for (let ancestor = node.parent; ancestor !== null; ancestor = ancestor.parent) {
    root = ancestor;
  }

  // The global counters span every application; pending work in another tree must not cost this one.
  const geometryQuiet = ((pending.get(root)?.mask ?? 0) & 3) === 0;

  if (paintPending || !geometryQuiet) {
    prepareNode(node, paint, root);

    return false;
  }

  return true;
};

const prepareStructure = (node: SceneNode): boolean => {
  if (processing.has(node) || node.destroyed) {
    return false;
  }

  let rounds = 0;
  let changed = false;

  while (((pending.get(node)?.mask ?? 0) & 1) !== 0) {
    if (++rounds > maxPreparationRounds) {
      throw new Error('[ExoJS] Native structure preparation did not stabilize after 100 rounds.');
    }

    if (runPhase(node, DemandPhase.Binding) === 0) {
      break;
    }

    changed = true;
  }

  return changed;
};

/** Child-list reads require structural bindings but need not measure or paint. @internal */
export const synchronizeNodeStructure = (node: SceneNode): boolean =>
  pendingWork[DemandPhase.Binding] > 0 && ((pending.get(node)?.mask ?? 0) & 1) !== 0 && prepareStructure(node);
