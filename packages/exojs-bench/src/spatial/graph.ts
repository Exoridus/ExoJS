import { baseY, gridId, groupDepth, groupSize, layout, materialCount, objectX, objectZ, type Population, type Workload } from './workload';

interface NodeOperations<Node> {
  group(parent: Node): Node;
  mesh(parent: Node, material: number): Node;
  appearance(node: Node, material: number, alternateGeometry: boolean): void;
  move(node: Node, x: number, y: number, z: number): void;
  attach(node: Node, parent: Node): void;
  destroy(node: Node): void;
  show(node: Node, visible: boolean): void;
}

export const createGraph = <Node>(workload: Workload, root: Node, operations: NodeOperations<Node>): Omit<Population, 'moveCamera'> => {
  const grid = layout(workload);
  const groups: Array<{ first: Node; last: Node }> = [];
  const depth = groupDepth(workload.scenario);

  const groupCount = depth > 0 ? Math.ceil(workload.count / groupSize) : 0;

  for (let index = 0; index < groupCount; index++) {
    const first = operations.group(root);
    let last = first;

    for (let level = 1; level < depth; level++) {
      last = operations.group(last);
    }

    groups.push({ first, last });
  }

  const alternate = workload.scenario === 'graph-reattach' ? operations.group(root) : root;

  if (alternate !== root) {
    operations.move(alternate, 0.24, 0, 0);
  }

  const parentOf = (id: number): Node => groups[Math.floor(id / groupSize)]?.last ?? root;
  const materials = materialCount(workload.scenario);
  const nodes = Array.from({ length: workload.count }, (_, id) => {
    const node = operations.mesh(parentOf(id), id % materials);
    operations.move(node, objectX(workload, id, grid), baseY(gridId(workload.scenario, id), grid), objectZ(workload.scenario, id));

    return node;
  });

  return {
    move: (id, x, y) => operations.move(nodes[id]!, x, y, 0),
    commit: () => undefined,
    moveGroup: (id, x) => operations.move(groups[id]!.first, x, 0, 0),
    reattach: (id, useAlternate) => operations.attach(nodes[id]!, useAlternate ? alternate : parentOf(id)),
    replace: id => {
      operations.destroy(nodes[id]!);
      nodes[id] = operations.mesh(parentOf(id), id % materials);
    },
    show: (id, visible) => operations.show(nodes[id]!, visible),
    appearance: (id, material, alternateGeometry) => operations.appearance(nodes[id]!, material, alternateGeometry),
  };
};

export const instanceOperations = (): Pick<Population, 'moveGroup' | 'reattach' | 'replace' | 'show' | 'appearance'> => {
  const unsupported = (): never => {
    throw new Error('Node operation requested on an instance population.');
  };

  return { moveGroup: unsupported, reattach: unsupported, replace: unsupported, show: unsupported, appearance: unsupported };
};
