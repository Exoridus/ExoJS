import { describe, expect, test } from 'vitest';

import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';

describe('spatial mesh replacement recovery', () => {
  test('a throwing owned-material disposal observer preserves a live replacement and its change subscription', () => {
    const geometry = createQuad3D();
    const mesh = new Mesh3D(geometry);
    const owned = mesh.material;
    const replacement = new Material3D();
    owned.onDestroy.add(() => {
      throw new Error('owned material disposal observer');
    });

    try {
      expect(() => {
        mesh.material = replacement;
      }).toThrow('owned material disposal observer');
      expect(owned.destroyed).toBe(true);
      expect(mesh.material).toBe(replacement);
      const version = mesh.renderRevision;
      replacement.opacity = 0.5;
      expect(mesh.renderRevision).toBeGreaterThan(version);
      mesh.destroy();
      expect(replacement.destroyed).toBe(false);
    } finally {
      mesh.destroy();
      replacement.destroy();
      geometry.destroy();
    }
  });
});
