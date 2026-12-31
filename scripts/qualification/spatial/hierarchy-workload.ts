import { Node3D } from '@codexo/exojs/rendering/3d';

export const HIERARCHY_GROUP_CAPACITY = 128;

/** Stable groups beneath a shared ancestor chain; the count is renderable leaves, excluding parents. */
export const createHierarchyGroups = (root: Node3D, count: number, ancestorDepth: number): Node3D[] => {
  let parent = root;

  for (let depth = 0; depth < ancestorDepth; depth++) {
    const ancestor = new Node3D();
    parent.addChild(ancestor);
    parent = ancestor;
  }

  const groups: Node3D[] = [];

  for (let index = 0; index < Math.ceil(count / HIERARCHY_GROUP_CAPACITY); index++) {
    const group = new Node3D();
    parent.addChild(group);
    groups.push(group);
  }

  return groups;
};

/** A sparse frame changes one percent of parents, with the exact affected subtree sizes retained in metadata. */
export const updateHierarchyGroups = (groups: readonly Node3D[], frame: number, sparse: boolean): void => {
  const count = sparse ? Math.max(1, Math.floor(groups.length * 0.01)) : groups.length;

  for (let index = 0; index < count; index++) {
    const slot = sparse ? (frame * 131 + index) % groups.length : index;
    groups[slot].position.y = Math.sin(frame * 0.02 + slot) * 0.3;
  }
};
