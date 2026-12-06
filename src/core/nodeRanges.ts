import type { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';

/** Internal range mount contract; actual rows remain native children of the surrounding parent. @internal */
export interface NativeRangeMount {
  readonly anchor: RenderNode;
  readonly nodes: readonly RenderNode[];
  reposition(): void;
  releaseDestroyed(node: RenderNode): void;
}

const ranges = new WeakMap<RenderNode, NativeRangeMount>();
const owners = new WeakMap<RenderNode, NativeRangeMount>();
const moving = new Map<RenderNode, number>();

/** @internal */
export const registerNodeRange = (node: RenderNode, mount: NativeRangeMount): void => {
  ranges.set(node, mount);
};

/** @internal */
export const unregisterNodeRange = (node: RenderNode): void => {
  ranges.delete(node);
};

/** @internal */
export const nodeRangeChildren = (node: RenderNode): readonly RenderNode[] | null => ranges.get(node)?.nodes ?? null;
/** @internal */
export const isNodeRange = (node: RenderNode): boolean => ranges.has(node);
/** @internal */
export const rangeOwner = (node: RenderNode): NativeRangeMount | undefined => owners.get(node);

/** Includes logical range ownership, even while the whole range is detached. @internal */
export const hasStructuralAncestor = (node: RenderNode, candidate: RenderNode): boolean => {
  for (let current: RenderNode | null = node; current !== null; current = current.parent) {
    if (current === candidate) {
      return true;
    }

    // Mounted range anchors and their rows share the actual native parent.
    // Logical ownership adds ancestors without requiring a second tree walk.
    for (let owner = owners.get(current); owner !== undefined; owner = owners.get(owner.anchor)) {
      if (owner.anchor === candidate) {
        return true;
      }
    }
  }

  return false;
};

/** @internal */
export const claimRangeNode = (node: RenderNode, owner: NativeRangeMount): void => {
  owners.set(node, owner);
};

/** @internal */
export const releaseRangeNode = (node: RenderNode, owner: NativeRangeMount): void => {
  if (owners.get(node) === owner) {
    owners.delete(node);
  }
};

/** Internal moves are the only operation allowed to rearrange claimed rows. @internal */
export const moveRangeNode = <T>(node: RenderNode, move: () => T): T => {
  const previous = moving.get(node) ?? 0;
  moving.set(node, previous + 1);

  try {
    return move();
  } finally {
    if (previous === 0) {
      moving.delete(node);
    } else {
      moving.set(node, previous);
    }
  }
};

/** Individual row ownership cannot be stolen through ordinary Container operations. @internal */
export const assertRangeNodeMove = (node: RenderNode): void => {
  const owner = owners.get(node);

  if (!moving.has(node) && owner !== undefined) {
    if (node.destroyed) {
      owner.releaseDestroyed(node);
    } else {
      throw new TypeError('This node belongs to a native structural range. Move or remove the range instead of an individual row.');
    }
  }
};

/** Follow a same-parent anchor reorder without detaching focused rows. @internal */
export const repositionNodeRange = (node: RenderNode): void => {
  ranges.get(node)?.reposition();
};

/** First slot after a mounted range, including nested ranges. @internal */
export const afterRangeIndex = (node: RenderNode, parent: Container): number => {
  const rows = ranges.get(node)?.nodes;
  const last = rows?.at(-1);

  return last === undefined ? parent._getChildIndex(node) + 1 : afterRangeIndex(last, parent);
};

/** Validate bulk removals as complete range units before changing the child list. @internal */
export const assertRangeRemoval = (nodes: readonly RenderNode[]): void => {
  const selected = new Set(nodes);

  for (const node of nodes) {
    let owner = owners.get(node);

    if (owner === undefined || moving.has(node) || node.destroyed) {
      continue;
    }

    let included = false;

    while (owner !== undefined) {
      if (selected.has(owner.anchor)) {
        included = true;
        break;
      }

      owner = owners.get(owner.anchor);
    }

    if (!included) {
      assertRangeNodeMove(node);
    }
  }
};
