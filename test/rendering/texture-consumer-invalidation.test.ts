import { textureSeamlessAdapter } from '#assets/seamless';
import { Container } from '#rendering/Container';
import { Mesh } from '#rendering/mesh/Mesh';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import { WidgetBackground } from '#ui/WidgetBackground';

const canvas = (): HTMLCanvasElement => {
  const source = document.createElement('canvas');

  source.width = 64;
  source.height = 32;

  return source;
};

const mesh = (texture: Texture): Mesh =>
  new Mesh({
    vertices: new Float32Array([0, 0, 64, 0, 64, 32, 0, 32]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    texture,
  });

const atlasRegion = (texture: Texture): TextureRegion => new TextureRegion(texture, { x: 16, y: 8, width: 16, height: 8 });

const uiImage = (texture: Texture): Container => {
  const owner = new Container();

  new WidgetBackground(owner, 0).apply({ kind: 'sprite', texture, fit: 'stretch' }, 64, 32);

  return owner;
};

describe('ready texture changes invalidate retained consumers', () => {
  test.each([
    ['nine-slice atlas region', (texture: Texture) => new NineSliceSprite(atlasRegion(texture), { slices: 2, width: 64, height: 32 })],
    ['repeating texture', (texture: Texture) => new RepeatingSprite(texture, { width: 64, height: 32 })],
    ['repeating atlas region', (texture: Texture) => new RepeatingSprite(atlasRegion(texture), { width: 64, height: 32 })],
    ['mesh', mesh],
    ['native UI image', uiImage],
  ] as const)('%s invalidates its retained and cacheAsTexture ancestors', (_name, create) => {
    const texture = new Texture(canvas());
    const node = create(texture);
    const retained = new RetainedContainer().addChild(node);
    const cached = new Container().addChild(retained);

    cached.cacheAsTexture = true;
    cached._renderPlanStoreCacheTexture(new RenderTexture(64, 32), 0, 0, 64, 32, 1);

    try {
      const before = node._contentRevision;
      const retainedBefore = retained._contentRevision;

      texture.updateSource();

      expect(node._contentRevision).toBe(before);
      expect(retained._contentRevision).toBe(retainedBefore);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(false);
      cached._renderPlanStoreCacheTexture(cached._renderPlanGetCacheTexture()!, 0, 0, 64, 32, 1);

      texture.setSource(canvas());

      expect.soft(node._contentRevision).toBeGreaterThan(before);
      expect.soft(retained._contentRevision).toBeGreaterThan(retainedBefore);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(false);

      cached._renderPlanStoreCacheTexture(cached._renderPlanGetCacheTexture()!, 0, 0, 64, 32, 1);
      const beforeFailure = node._contentRevision;
      textureSeamlessAdapter.begin(texture);
      textureSeamlessAdapter.fail(texture, new Error('Texture load failed.'));

      expect(texture.loadState).toBe('failed');
      expect(node._contentRevision).toBeGreaterThan(beforeFailure);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(false);

      cached._renderPlanStoreCacheTexture(cached._renderPlanGetCacheTexture()!, 0, 0, 64, 32, 1);
      const beforeRetirement = node._contentRevision;
      texture._retireAssetPayload(new DOMException('Asset loader was destroyed.', 'AbortError'));

      expect(texture.loadState).toBe('failed');
      expect(node._contentRevision).toBeGreaterThan(beforeRetirement);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(false);
    } finally {
      cached.destroy();
      expect(texture.destroyed).toBe(false);
      texture.destroy();
    }
  });

  test.each([
    ['nine-slice', (texture: Texture) => new NineSliceSprite(texture, { slices: 2 })],
    ['repeating sprite', (texture: Texture) => new RepeatingSprite(texture)],
    ['mesh', mesh],
  ] as const)('destroying a %s stops its texture notifications without destroying the texture', (_name, create) => {
    const texture = new Texture(canvas());
    const node = create(texture);
    const invalidate = vi.spyOn(node, 'invalidateCache');
    const pixels = vi.spyOn(node, '_invalidateTexturePixels');

    try {
      texture.updateSource();
      expect(pixels).toHaveBeenCalledTimes(1);
      texture.setSource(canvas());
      expect(invalidate).toHaveBeenCalledTimes(1);
      node.destroy();
      const before = invalidate.mock.calls.length;
      const pixelsBefore = pixels.mock.calls.length;

      texture.updateSource();
      texture.setSource(canvas());

      expect(invalidate).toHaveBeenCalledTimes(before);
      expect(pixels).toHaveBeenCalledTimes(pixelsBefore);
      expect(texture.destroyed).toBe(false);
    } finally {
      node.destroy();
      texture.destroy();
    }
  });

  test('mesh texture reassignment removes old update and deferred readiness subscriptions', async () => {
    const pending = textureSeamlessAdapter.createPlaceholder();
    const previous = new Texture(canvas());
    const current = new Texture(canvas());
    const node = mesh(pending);

    try {
      node.texture = previous;
      node.texture = current;
      node.texture = current;
      const invalidate = vi.spyOn(node, 'invalidateCache');
      const pixels = vi.spyOn(node, '_invalidateTexturePixels');
      const before = node._contentRevision;

      textureSeamlessAdapter.fill(pending, current);
      previous.updateSource();
      previous.setSource(canvas());
      await Promise.resolve();

      expect(node._contentRevision).toBe(before);
      expect(invalidate).not.toHaveBeenCalled();
      expect(pixels).not.toHaveBeenCalled();

      current.updateSource();

      expect(pixels).toHaveBeenCalledTimes(1);
      expect(invalidate).not.toHaveBeenCalled();
      current.setSource(canvas());
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(node.texture).toBe(current);
    } finally {
      node.destroy();
      pending.destroy();
      previous.destroy();
      current.destroy();
    }
  });
});
