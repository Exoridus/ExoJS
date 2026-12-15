import { Size } from '#math/Size';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { View } from '#rendering/View';

describe('RenderTexture dev assertions', () => {
  test('throws when width is zero', () => {
    expect(() => new RenderTexture(0, 100)).toThrow('[ExoJS]');
  });

  test('throws when height is zero', () => {
    expect(() => new RenderTexture(100, 0)).toThrow('[ExoJS]');
  });

  test('throws when either dimension is negative', () => {
    expect(() => new RenderTexture(-1, 100)).toThrow('[ExoJS]');
    expect(() => new RenderTexture(100, -1)).toThrow('[ExoJS]');
  });

  test('does not throw for positive dimensions', () => {
    expect(() => new RenderTexture(1, 1)).not.toThrow();
    expect(() => new RenderTexture(512, 512)).not.toThrow();
  });

  test('setSize throws when width is zero', () => {
    const rt = new RenderTexture(64, 64);
    expect(() => rt.setSize(0, 64)).toThrow('[ExoJS]');
  });

  test('setSize throws when height is zero', () => {
    const rt = new RenderTexture(64, 64);
    expect(() => rt.setSize(64, 0)).toThrow('[ExoJS]');
  });

  test('setSize does not throw for positive dimensions', () => {
    const rt = new RenderTexture(64, 64);
    expect(() => rt.setSize(128, 128)).not.toThrow();
  });
});

describe('RenderTexture default view', () => {
  test('inherited resize and size setters invalidate color/depth storage and update the owned default view', () => {
    const target = new RenderTexture(64, 64, { depth: true });
    let version = target.textureVersion;

    const check = (width: number, height: number) => {
      expect(target.textureVersion).toBe(version + 1);
      version = target.textureVersion;
      expect([target.width, target.height]).toEqual([width, height]);
      expect([target.depthTexture?.width, target.depthTexture?.height]).toEqual([width, height]);
      expect([target.view.size.width, target.view.size.height]).toEqual([width, height]);
      expect([target.view.center.x, target.view.center.y]).toEqual([width / 2, height / 2]);
    };

    target.resize(32, 48);
    check(32, 48);
    target.width = 24;
    check(24, 48);
    target.height = 12;
    check(24, 12);
    target.size = new Size(12, 24);
    check(12, 24);
    target.resize(12, 24);
    expect(target.textureVersion).toBe(version);
    target.destroy();
  });

  test('resizing storage preserves the caller-owned view', () => {
    const target = new RenderTexture(16, 16);
    const external = new View(2, 3, 4, 5);
    target.view = external;
    target.resize(32, 48);
    expect(target.view).toBe(external);
    expect([external.center.x, external.center.y, external.size.width, external.size.height]).toEqual([2, 3, 4, 5]);
    target.destroy();
    expect(external.destroyed).toBe(false);
    external.destroy();
  });

  test('a new texture is viewed from its own centre', () => {
    const rt = new RenderTexture(64, 32);

    expect([rt.view.center.x, rt.view.center.y]).toEqual([32, 16]);
  });

  test('setSize recentres the default view on the new size', () => {
    // Extent alone is not enough: a view left on the old centre renders a
    // region offset by half the size difference, so everything drawn into the
    // resized target lands shifted and its far edge falls outside.
    const rt = new RenderTexture(38, 38);

    rt.setSize(60, 60);

    expect([rt.view.center.x, rt.view.center.y]).toEqual([30, 30]);
    expect([rt.view.size.width, rt.view.size.height]).toEqual([60, 60]);
  });

  test('shrinking recentres too', () => {
    const rt = new RenderTexture(60, 60);

    rt.setSize(38, 38);

    expect([rt.view.center.x, rt.view.center.y]).toEqual([19, 19]);
  });
});
