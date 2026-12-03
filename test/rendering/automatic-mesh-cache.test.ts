import { Geometry } from '#rendering/geometry/Geometry';
import { AutomaticMeshBatchCache, packAutomaticMeshNodeIndices } from '#rendering/mesh/automaticMeshBatch';
import { Mesh } from '#rendering/mesh/Mesh';
import type { DrawCommand } from '#rendering/plan/renderCommand';

class OwnedMesh extends Mesh {
  public override get _autoBatchGeometry(): boolean {
    return true;
  }
}

const source = (count: number, nodeIndex: number) => {
  const vertices = new Float32Array(count * 2);
  vertices[vertices.length - 2] = count;
  const geometry = new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    vertexData: vertices,
    indices: new Uint16Array([0, 1, count - 1]),
    stride: 8,
  });
  const mesh = new OwnedMesh({ geometry });

  return { mesh, command: { nodeIndex } as DrawCommand };
};

describe('automatic mesh geometry cache', () => {
  test('keeps Uint16 primitive restart out of packed indices at the 65536-vertex boundary', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = [source(32768, 11), source(32768, 5)];

    try {
      const packed = cache.get(sources, 0, 2, 1);
      expect(packed.indexFormat).toBe('uint32');
      expect([...packed.indices!]).toEqual([0, 1, 32767, 32768, 32769, 65535]);
      const slots = new Uint32Array(65536);
      expect(packAutomaticMeshNodeIndices(sources, 0, 2, slots)).toBe(11);
      expect(slots[32767]).toBe(11);
      expect(slots[32768]).toBe(5);
      expect(slots[65535]).toBe(5);
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });

  test('reuses unchanged storage and replaces it on membership, ordering or geometry mutation', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = [source(3, 0), source(3, 1), source(3, 2)];

    try {
      const first = cache.get(sources, 0, 3, 1);
      sources[1]!.mesh.position.x = 7;
      expect(cache.get(sources, 0, 3, 2)).toBe(first);
      sources[1]!.mesh.geometry!.invalidate();
      const second = cache.get(sources, 0, 3, 3);
      expect(second).not.toBe(first);
      expect(first.destroyed).toBe(true);
      const reordered = [sources[0]!, sources[2]!, sources[1]!];
      const third = cache.get(reordered, 0, 3, 4);
      expect(third).not.toBe(second);
      expect(second.destroyed).toBe(true);
      sources[2]!.mesh.geometry!.destroy();
      expect(third.destroyed).toBe(true);
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });
});
