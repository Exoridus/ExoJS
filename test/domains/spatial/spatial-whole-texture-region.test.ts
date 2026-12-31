import { Texture, TextureRegion } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { Material3D } from '#rendering/3d/Material3D';
import { Sprite3D } from '#rendering/3d/Sprite3D';

describe('native whole-texture region integration', () => {
  test('a pending native whole-texture region remains valid before its dimensions arrive', () => {
    const texture = new Texture();
    const region = new TextureRegion(texture);
    let material: Material3D | undefined;

    try {
      expect(() => {
        material = new Material3D({ texture: region });
      }).not.toThrow();
      expect(material?.region?.u1).toBe(1);
      texture.setSize(16, 16);
      texture.setSize(64, 32);
      expect(material?.region?.width).toBe(64);
      expect(material?.region?.height).toBe(32);
      expect(material?.region?.u1).toBe(1);
      expect(material?.region?.v1).toBe(1);
    } finally {
      material?.destroy();
      texture.destroy();
    }
  });

  test('material and sprite whole regions follow repeated source resizes without becoming atlas frames', () => {
    const texture = new Texture();
    texture.setSize(16, 16);
    const region = new TextureRegion(texture);
    const material = new Material3D({ texture: region });
    const sprite = new Sprite3D(region);

    try {
      texture.setSize(32, 32);
      texture.setSize(64, 48);

      for (const refreshed of [material.region, sprite.region]) {
        expect(refreshed?.width).toBe(64);
        expect(refreshed?.height).toBe(48);
        expect(refreshed?.u1).toBe(1);
        expect(refreshed?.v1).toBe(1);
      }
    } finally {
      sprite.destroy();
      material.destroy();
      texture.destroy();
    }
  });
});
