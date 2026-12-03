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
      const packed = cache.get(sources, 0, 2, 1)!;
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
      const first = cache.get(sources, 0, 3, 1)!;
      sources[1]!.mesh.position.x = 7;
      expect(cache.get(sources, 0, 3, 2)).toBe(first);
      sources[1]!.mesh.geometry!.invalidate();
      const second = cache.get(sources, 0, 3, 3)!;
      expect(second).not.toBe(first);
      expect(first.destroyed).toBe(true);
      const reordered = [sources[0]!, sources[2]!, sources[1]!];
      const third = cache.get(reordered, 0, 3, 4)!;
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

  test('retains all 171 small runs across warm transform-only frames', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = Array.from({ length: 342 }, (_, index) => source(3, index));

    try {
      const packed = Array.from({ length: 171 }, (_, index) => cache.get(sources, index * 2, index * 2 + 2, 1));

      expect(packed.every(mesh => mesh !== null && !mesh.destroyed)).toBe(true);

      for (let frame = 2; frame <= 4; frame++) {
        for (let index = 0; index < packed.length; index++) {
          sources[index * 2]!.mesh.position.x = frame;
          expect(cache.get(sources, index * 2, index * 2 + 2, frame)).toBe(packed[index]);
        }
      }
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });

  test('declines the tail of an over-cap working set without evicting current-frame packs', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = Array.from({ length: 600 }, (_, index) => source(3, index));

    try {
      const packed = Array.from({ length: 300 }, (_, index) => cache.get(sources, index * 2, index * 2 + 2, 1));

      expect(packed.slice(0, 256).every(mesh => mesh !== null && !mesh.destroyed)).toBe(true);
      expect(packed.slice(256)).toEqual(Array<Mesh | null>(44).fill(null));

      for (let frame = 2; frame <= 4; frame++) {
        for (let index = 0; index < packed.length; index++) {
          expect(cache.get(sources, index * 2, index * 2 + 2, frame)).toBe(packed[index]);
        }
      }

      sources[0]!.mesh.geometry!.destroy();
      expect(packed[0]!.destroyed).toBe(true);
      expect(cache.get(sources, 512, 514, 4)).not.toBeNull();
      expect(cache.get(sources, 514, 516, 4)).toBeNull();
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });

  test('preserves the original million-vertex ceiling independently of the entry cap', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = Array.from({ length: 130 }, (_, index) => source(8192, index));

    try {
      const packed = Array.from({ length: 64 }, (_, index) => cache.get(sources, index * 2, index * 2 + 2, 1));

      expect(cache.get(sources, 128, 130, 1)).toBeNull();
      expect(packed.every(mesh => mesh !== null && !mesh.destroyed)).toBe(true);

      for (let index = 0; index < packed.length; index++) {
        expect(cache.get(sources, index * 2, index * 2 + 2, 2)).toBe(packed[index]);
      }

      expect(cache.get(sources, 128, 130, 2)).toBeNull();
      sources[0]!.mesh.geometry!.destroy();
      expect(cache.get(sources, 128, 130, 2)).not.toBeNull();
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });

  test('declines changed membership for a current-frame key and replaces it in a later frame', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = [source(3, 0), source(3, 1), source(3, 2)];

    try {
      const first = cache.get(sources, 0, 2, 1);
      const changed = [sources[0]!, sources[2]!];

      expect(cache.get(changed, 0, 2, 1)).toBeNull();
      expect(first!.destroyed).toBe(false);
      expect(cache.get(sources, 0, 2, 1)).toBe(first);
      const replacement = cache.get(changed, 0, 2, 2);
      expect(replacement).not.toBeNull();
      expect(replacement).not.toBe(first);
      expect(first!.destroyed).toBe(true);
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });

  test('expires only idle packs and can admit again after clearing the protected set', () => {
    const cache = new AutomaticMeshBatchCache();
    const sources = Array.from({ length: 6 }, (_, index) => source(3, index));

    try {
      const idle = cache.get(sources, 0, 2, 1);
      const active = cache.get(sources, 2, 4, 1);
      expect(cache.get(sources, 2, 4, 122)).toBe(active);
      expect(cache.get(sources, 4, 6, 122)).not.toBeNull();
      expect(idle!.destroyed).toBe(true);
      expect(active!.destroyed).toBe(false);
      cache.clear();
      expect(active!.destroyed).toBe(true);
      expect(cache.get(sources, 0, 2, 122)).not.toBeNull();
    } finally {
      cache.clear();

      for (const entry of sources) {
        entry.mesh.geometry!.destroy();
        entry.mesh.destroy();
      }
    }
  });
});
