import { Texture } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { Sprite3D } from '#rendering/3d/Sprite3D';

describe('shared spatial preparation texture ownership', () => {
  test('removing a member releases its obsolete texture without moving live instance or sampler slots', () => {
    const root = new Node3D();
    const a = new Texture();
    const b = new Texture();
    const material = new Material3D();
    const first = new Sprite3D(a, { material });
    const second = new Sprite3D(b, { material });
    root.addChild(first, second);
    const prepared = SpatialPreparation.acquire(root);

    try {
      prepared.prepare();
      expect(prepared.layers).toHaveLength(1);
      const layer = prepared.layers[0]!;
      expect(layer.getTexSlot(0)).toBe(0);
      expect(layer.getTexSlot(1)).toBe(1);
      material.opacity = 0.5;
      prepared.prepare();
      first.destroy();
      a.destroy();
      prepared.prepare();
      expect(prepared.layers[0]).toBe(layer);
      expect(layer.isActive(0)).toBe(false);
      expect(layer.isActive(1)).toBe(true);
      expect(layer.getTexSlot(1)).toBe(1);
      expect(layer.textureBindings.textures).not.toContain(a);
      expect(layer.textureBindings.textures.every(texture => !texture.destroyed)).toBe(true);
      expect(layer.textureBindings.textures[1]).toBe(b);
    } finally {
      prepared.release();
      root.destroy();
      material.destroy();
      a.destroy();
      b.destroy();
    }
  });

  test('texture replacements reuse a vacant sampler slot without fragmenting a stable scene group', () => {
    const root = new Node3D();
    const textures = Array.from({ length: 28 }, () => new Texture());
    const material = new Material3D();
    const changing = new Sprite3D(textures[0]!, { material });
    const stable = new Sprite3D(textures[1]!, { material });
    root.addChild(changing, stable);
    const prepared = SpatialPreparation.acquire(root);

    try {
      prepared.prepare();
      const layer = prepared.layers[0]!;

      for (let index = 2; index < textures.length; index++) {
        const previous = changing.sampleTexture;
        changing.texture = textures[index]!;
        previous.destroy();
        prepared.prepare();
        expect(prepared.layers).toHaveLength(1);
        expect(prepared.layers[0]).toBe(layer);
        expect(layer.getTexSlot(0)).toBe(0);
        expect(layer.getTexSlot(1)).toBe(1);
        expect(layer.textureBindings.textures).toEqual([textures[index], textures[1]]);
      }
    } finally {
      prepared.release();
      root.destroy();
      material.destroy();

      for (const texture of textures) {
        texture.destroy();
      }
    }
  });

  test('a texture shared by several members remains retained until its final reference leaves', () => {
    const root = new Node3D();
    const shared = new Texture();
    const replacement = new Texture();
    const first = new Sprite3D(shared);
    const second = new Sprite3D(shared);
    root.addChild(first, second);
    const prepared = SpatialPreparation.acquire(root);

    try {
      prepared.prepare();
      const layer = prepared.layers[0]!;
      expect(layer.textureBindings.textures).toEqual([shared]);
      first.texture = replacement;
      prepared.prepare();
      expect(layer.textureBindings.textures).toContain(shared);
      expect(layer.textureBindings.textures).toContain(replacement);
      second.destroy();
      shared.destroy();
      prepared.prepare();
      expect(layer.textureBindings.textures).not.toContain(shared);
      expect(layer.textureBindings.textures).toContain(replacement);
    } finally {
      prepared.release();
      root.destroy();
      shared.destroy();
      replacement.destroy();
    }
  });
});
