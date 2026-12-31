import { describe, expect, test } from 'vitest';

import { createMorphGeometry, ParticleMorphSceneTransition } from '../../../src/vfx/transitions/ParticleMorphSceneTransition';

const corners = (geometry: ReturnType<typeof createMorphGeometry>, offset: number): string[] => {
  const data = geometry.vertexData as Float32Array;
  const rects: string[] = [];

  for (let quad = 0; quad < data.length / 20; quad++) {
    const base = quad * 20;
    rects.push([data[base + offset], data[base + offset + 1], data[base + 10 + offset], data[base + 10 + offset + 1]].join(','));
  }

  return rects;
};

describe('ParticleMorphSceneTransition', () => {
  test('consumes both captures in the same frame', () => {
    expect(new ParticleMorphSceneTransition().getRequirements()).toEqual({ outgoingFrame: 'snapshot', currentFrame: 'texture' });
  });

  test('pairs every cell with exactly one partner, deterministically per seed', () => {
    for (const count of [1, 2, 97, 4096]) {
      const geometry = createMorphGeometry(count, 16 / 9, 7);
      const sources = corners(geometry, 0);
      const destinations = corners(geometry, 2);

      expect([...destinations].sort()).toEqual([...sources].sort());
      expect(corners(createMorphGeometry(count, 16 / 9, 7), 2)).toEqual(destinations);

      if (count > 2) {
        expect(corners(createMorphGeometry(count, 16 / 9, 8), 2)).not.toEqual(destinations);
      }

      geometry.destroy();
    }
  });

  test('rejects invalid options', () => {
    expect(() => new ParticleMorphSceneTransition({ particleCount: 0 })).toThrow(RangeError);
    expect(() => new ParticleMorphSceneTransition({ particleCount: 65537 })).toThrow(RangeError);
    expect(() => new ParticleMorphSceneTransition({ arc: -1 })).toThrow(RangeError);
    expect(() => new ParticleMorphSceneTransition({ seed: 1.5 })).toThrow(RangeError);
    expect(() => new ParticleMorphSceneTransition({ duration: Number.NaN as never })).toThrow(RangeError);
  });
});
