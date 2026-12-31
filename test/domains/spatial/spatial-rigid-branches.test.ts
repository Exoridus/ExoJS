import { describe, expect, it } from 'vitest';

import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';

const geometry = createBox3D(1, 1, 1);
const otherGeometry = createBox3D(2, 1, 1);
const material = new Material3D();
/** One material per mesh keeps a shared batch while every record stays attributable by color. */
const palette = Array.from({ length: 80 }, (_, index) => new Material3D({ color: (index + 1) * 0x030000 }));

const populate = (groups = 6, members = 12) => {
  const root = new Node3D();
  const nodes: Node3D[] = [];
  const meshes: Mesh3D[] = [];

  for (let group = 0; group < groups; group++) {
    const parent = new Node3D();
    parent.setPosition(group * 3, 0, 0);
    root.addChild(parent);
    nodes.push(parent);

    for (let member = 0; member < members; member++) {
      const mesh = new Mesh3D(geometry, palette[meshes.length]);
      mesh.setPosition(member * 0.37, member % 3, -member).setRotationEuler(member * 0.3);
      // Every fourth mesh hangs below its predecessor, so branches have different depths.
      (member % 4 === 3 ? meshes.at(-1)! : parent).addChild(mesh);
      meshes.push(mesh);
      nodes.push(mesh);
    }
  }

  return { root, nodes, meshes };
};

const records = (prepared: SpatialPreparation): number[][] => {
  const rows: number[][] = [];

  for (const layer of prepared.layers) {
    for (let slot = 0; slot < layer.count; slot++) {
      if (layer.isActive(slot)) {
        rows.push(Array.from(layer._records.subarray(slot * 24, slot * 24 + 16)));
      }
    }
  }

  return rows.sort((a, b) => a[12]! - b[12]!);
};

const expectSameRecords = (actual: number[][], expected: number[][]): void => {
  expect(actual).toHaveLength(expected.length);

  for (let row = 0; row < actual.length; row++) {
    for (let column = 0; column < 16; column++) {
      expect(actual[row]![column]).toBeCloseTo(expected[row]![column]!, 4);
    }
  }
};

describe('rigid branches', () => {
  it('stops visiting unchanged descendants once a group keeps moving', () => {
    const { root, nodes, meshes } = populate(4, 8);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const visits: number[] = [];

    for (let frame = 1; frame <= 4; frame++) {
      for (let group = 0; group < 4; group++) {
        nodes[group * 9]!.setPosition(frame, group, 0).setRotationEuler(frame * 0.2);
      }

      prepared.prepare();
      visits.push(prepared.metrics.nodesVisited);
    }

    expect(visits).toEqual([37, 5, 5, 5]);
    const row = records(prepared);
    const expected = meshes
      .map(mesh => mesh.getWorldMatrix().elements)
      .map(e => [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14].map(i => Math.fround(e[i]!)));
    expect(row).toHaveLength(expected.length);
    // Direct children repeat the ordinary product exactly.
    const flat = new Set(row.map(values => [values[3], values[7], values[11]].join()));

    for (const [index, mesh] of meshes.entries()) {
      if (mesh.parent === nodes[Math.floor(index / 8) * 9]) {
        const { elements } = mesh.getWorldMatrix();
        expect(flat.has([elements[12]!, elements[13]!, elements[14]!].map(value => Math.fround(value)).join())).toBe(true);
      }
    }

    prepared.release();
  });

  it('matches a scene without retained branches through mixed random edits', () => {
    let seed = 7;

    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

      return seed / 2 ** 32;
    };

    const actual = populate();
    const reference = populate();
    const prepared = SpatialPreparation.acquire(actual.root);
    let rigidFrames = 0;

    const both = (edit: (scene: ReturnType<typeof populate>) => void): void => {
      edit(actual);
      edit(reference);
    };

    for (let frame = 0; frame < 400; frame++) {
      const phase = random();

      // Runs of pure group motion alternate with edits inside the branches.
      for (let group = 0; group < 6; group++) {
        if (frame % 20 < 12 || random() < 0.3) {
          const [x, y, yaw] = [random() * 9, random() * 9, random() * 6];
          both(({ nodes }) => nodes[group * 13]!.setPosition(x, y, group).setRotationEuler(yaw));
        }
      }

      if (frame % 20 >= 9 || random() < 0.1) {
        const group = Math.floor(random() * 6) * 13;
        const pick = random() < 0.3 ? group : Math.floor(random() * actual.nodes.length);
        const target = Math.floor(random() * 6) * 13;
        const value = random() * 5;

        both(({ nodes, root }) => {
          const node = nodes[pick]!;

          if (phase < 0.4) {
            node.setPosition(value, -value, 1);
          } else if (phase < 0.55) {
            node.visible = !node.visible;
          } else if (phase < 0.7 && node instanceof Mesh3D) {
            node.geometry = node.geometry === geometry ? otherGeometry : geometry;
          } else if (phase < 0.85 && node instanceof Mesh3D) {
            node.removeFromParent();
            nodes[target]!.addChild(node);
          } else if (phase < 0.95 && node instanceof Mesh3D) {
            const parent = node.parent;
            node.removeFromParent();
            (parent ?? root).addChild(node);
          } else {
            root.setPosition(value, 0, 0);
          }
        });
      }

      prepared.prepare();
      rigidFrames += prepared.metrics.nodesVisited > 0 && prepared.metrics.nodesVisited <= 7 ? 1 : 0;
      const fresh = SpatialPreparation.acquire(reference.root);
      fresh.prepare();
      expectSameRecords(records(prepared), records(fresh));
      fresh.release();
    }

    expect(rigidFrames).toBeGreaterThan(50);
    prepared.release();
  });

  it('collects a branch again after it was hidden', () => {
    const { root, nodes, meshes } = populate(1, 4);
    const outside = new Mesh3D(geometry, palette[60]);
    root.addChild(outside);
    const prepared = SpatialPreparation.acquire(root);
    const group = nodes[0]!;

    const moveTo = (x: number): void => {
      group.setPosition(x, 0, 0);
      prepared.prepare();
    };

    [1, 2, 3].forEach(moveTo);
    group.visible = false;
    prepared.prepare();
    // Occupies a slot that the hidden meshes released.
    root.addChild(new Mesh3D(geometry, palette[61]));
    prepared.prepare();
    group.visible = true;
    prepared.prepare();
    [7, 8, 9].forEach(moveTo);
    const rows = records(prepared);
    expect(rows).toHaveLength(6);
    // Colors ascend with creation order: the four group meshes first, then the two outside ones.
    expect(rows[0]![3]).toBe(9);
    expect(rows.slice(4).map(row => row[3])).toEqual([0, 0]);
    meshes[0]!.removeFromParent();
    prepared.prepare();
    moveTo(10);
    expect(records(prepared)).toHaveLength(5);
    prepared.release();
  });

  it('collects branches of any depth', () => {
    const root = new Node3D();
    const group = new Node3D();
    root.addChild(group);
    let parent = group;

    for (let depth = 0; depth < 12000; depth++) {
      const child = new Node3D().setPosition(depth % 2, 0, 0);
      parent.addChild(child);
      parent = child;
    }

    parent.addChild(new Mesh3D(geometry, material));
    const prepared = SpatialPreparation.acquire(root);

    for (let x = 0; x < 4; x++) {
      group.setPosition(x, 0, 0);
      prepared.prepare();
    }

    expect(records(prepared)[0]![3]).toBe(6003);
    expect(prepared.metrics.nodesVisited).toBeLessThan(5);
    prepared.release();
  });

  it('keeps visiting branches that contain populations or custom matrices', () => {
    class Wobbling extends Mesh3D {
      public override getRenderMatrix(out: Parameters<Mesh3D['getRenderMatrix']>[0]): ReturnType<Mesh3D['getRenderMatrix']> {
        return super.getRenderMatrix(out);
      }
    }

    for (const create of [() => new Wobbling(geometry, material), () => new InstancedMesh3D(geometry, material)]) {
      const root = new Node3D();
      const group = new Node3D();
      group.addChild(new Mesh3D(geometry, material), create());
      root.addChild(group);
      const prepared = SpatialPreparation.acquire(root);

      for (let frame = 0; frame < 5; frame++) {
        group.setPosition(frame, 0, 0);
        prepared.prepare();
        expect(prepared.metrics.nodesVisited).toBe(4);
      }

      prepared.release();
    }
  });

  it('reports overflow like an ordinary visit and recovers', () => {
    const { root, nodes } = populate(1, 4);
    const prepared = SpatialPreparation.acquire(root);

    for (let frame = 0; frame < 3; frame++) {
      nodes[0]!.setPosition(frame, 0, 0);
      prepared.prepare();
    }

    nodes[0]!.setPosition(1e39, 0, 0);
    expect(() => prepared.prepare()).toThrow(RangeError);
    nodes[0]!.setPosition(5, 0, 0);
    prepared.prepare();
    expect(records(prepared).some(row => row[3] === 5)).toBe(true);
    prepared.release();
  });
});
