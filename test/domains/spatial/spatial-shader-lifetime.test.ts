import { describe, expect, test } from 'vitest';

import { Material3D } from '#rendering/3d/Material3D';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialShader } from '#rendering/3d/SpatialShader';

describe('shared spatial shader lifetime', () => {
  test('materials borrow immutable sources and release only their own subscriptions', () => {
    const shader = new SpatialShader(createSpatialShaderSources());
    const first = new Material3D({ shader });
    const second = new Material3D({ shader });

    try {
      expect(Object.isFrozen(shader)).toBe(true);
      expect(shader.onDestroy.count).toBe(2);
      first.destroy();
      expect(shader.destroyed).toBe(false);
      expect(shader.onDestroy.count).toBe(1);
      const version = second.version;
      shader.destroy();
      shader.destroy();
      expect(shader.destroyed).toBe(true);
      expect(shader.onDestroy.count).toBe(0);
      expect(second.version).toBe(version + 1);
      expect(second.shader).toBe(shader);
      second.shader = null;
      expect(second.shader).toBeNull();
    } finally {
      first.destroy();
      second.destroy();
      shader.destroy();
    }
  });

  test('shader replacement unsubscribes and failed admission leaves the previous binding intact', () => {
    const first = new SpatialShader(createSpatialShaderSources());
    const second = new SpatialShader(createSpatialShaderSources());
    const dead = new SpatialShader(createSpatialShaderSources());
    dead.destroy();
    const surface = new Material3D({ shader: first });

    try {
      surface.shader = second;
      expect(first.onDestroy.count).toBe(0);
      expect(second.onDestroy.count).toBe(1);
      const version = surface.version;
      surface.shader = second;
      first.destroy();
      expect(surface.version).toBe(version);
      expect(() => {
        surface.shader = dead;
      }).toThrow('live SpatialShader');
      expect(() => {
        surface.shader = {} as SpatialShader;
      }).toThrow('must be a SpatialShader');
      expect(surface.shader).toBe(second);
      expect(surface.version).toBe(version);
      expect(second.onDestroy.count).toBe(1);
      expect(() => new Material3D({ shader: dead })).toThrow('live SpatialShader');
      expect(() => new Material3D({ shader: second, opacity: Infinity })).toThrow();
      expect(second.onDestroy.count).toBe(1);
    } finally {
      surface.destroy();
      first.destroy();
      second.destroy();
    }
  });

  test('one throwing observer cannot prevent other owners from releasing their cached resources', () => {
    const shader = new SpatialShader(createSpatialShaderSources());
    const observed: string[] = [];
    shader.onDestroy.add(() => {
      observed.push('first');

      throw new Error('observer failed');
    });
    const surface = new Material3D({ shader });
    surface.onChanged.add(() => observed.push('material'));
    shader.onDestroy.add(() => observed.push('last'));

    try {
      expect(() => shader.destroy()).toThrow('observer failed');
      expect(observed).toEqual(['first', 'material', 'last']);
      expect(shader.destroyed).toBe(true);
      expect(shader.onDestroy.count).toBe(0);
      expect(() => shader.destroy()).not.toThrow();
    } finally {
      surface.destroy();
      shader.destroy();
    }
  });
});
