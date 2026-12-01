import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';

const canvas = (width = 64, height = 32): HTMLCanvasElement => {
  const source = document.createElement('canvas');

  source.width = width;
  source.height = height;

  return source;
};

describe('static texture changes on an existing Sprite', () => {
  test.each([
    ['setSource', (texture: Texture) => texture.setSource(canvas())],
    ['updateSource', (texture: Texture) => texture.updateSource()],
  ] as const)('same-size %s invalidates the sprite and its cached ancestors', (_method, update) => {
    const texture = new Texture(canvas());
    const sprite = new Sprite(texture);
    const retained = new RetainedContainer().addChild(sprite);
    const cached = new Container().addChild(retained);

    cached.cacheAsTexture = true;
    cached._renderPlanStoreCacheTexture(new RenderTexture(64, 32), 0, 0, 64, 32, 1);

    try {
      expect(texture.ready).toBe(true);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(true);
      const spriteRevision = sprite._contentRevision;
      const retainedRevision = retained._contentRevision;

      update(texture);

      expect.soft(sprite._contentRevision).toBeGreaterThan(spriteRevision);
      expect.soft(retained._contentRevision).toBeGreaterThan(retainedRevision);
      expect.soft(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(false);
      expect(sprite.texture).toBe(texture);
      expect([sprite.textureFrame.width, sprite.textureFrame.height, sprite.width, sprite.height]).toEqual([64, 32, 64, 32]);
    } finally {
      cached.destroy();
      texture.destroy();
    }
  });

  test('a source resize refreshes UVs without changing an explicit frame or display size', () => {
    const texture = new Texture(canvas());
    const sprite = new Sprite(texture);
    const frame = new Rectangle(16, 8, 16, 8);

    sprite.setTextureFrame(frame).setScale(2);

    try {
      expect([...sprite.texCoords]).toEqual([0x3fff3fff, 0x3fff7fff, 0x7fff7fff, 0x7fff3fff]);

      texture.setSource(canvas(128, 64));

      expect([...sprite.texCoords]).toEqual([0x1fff1fff, 0x1fff3fff, 0x3fff3fff, 0x3fff1fff]);
      expect([sprite.textureFrame.x, sprite.textureFrame.y, sprite.textureFrame.width, sprite.textureFrame.height]).toEqual([16, 8, 16, 8]);
      expect([sprite.width, sprite.height, sprite.scale.x, sprite.scale.y]).toEqual([32, 16, 2, 2]);
      expect([...sprite.vertices]).toEqual([0, 0, 32, 0, 32, 16, 0, 16]);
    } finally {
      frame.destroy();
      sprite.destroy();
      texture.destroy();
    }
  });

  test('an old texture no longer invalidates a reassigned sprite', () => {
    const previous = new Texture(canvas());
    const current = new Texture(canvas());
    const sprite = new Sprite(previous);

    sprite.setTexture(current);

    try {
      const before = sprite._contentRevision;

      previous.updateSource();

      expect(sprite._contentRevision).toBe(before);
    } finally {
      sprite.destroy();
      previous.destroy();
      current.destroy();
    }
  });
});
