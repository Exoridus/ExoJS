import { Color } from '#core/Color';
import { Texture } from '#rendering/texture/Texture';

describe('Texture.fromColor', () => {
  test('creates a square texture of the given size', () => {
    const texture = Texture.fromColor('#ff0000', 4);

    expect(texture.width).toBe(4);
    expect(texture.height).toBe(4);
    expect(texture.source).toBeInstanceOf(HTMLCanvasElement);
  });

  test('defaults to a 1×1 texture', () => {
    const texture = Texture.fromColor('#00ff00');

    expect(texture.width).toBe(1);
    expect(texture.height).toBe(1);
  });

  test('accepts a Color instance', () => {
    const texture = Texture.fromColor(Color.red, 2);

    expect(texture.width).toBe(2);
  });

  test('returns a fresh instance per call', () => {
    expect(Texture.fromColor('#fff')).not.toBe(Texture.fromColor('#fff'));
  });
});

describe('Texture.missing', () => {
  test('is an 8×8 canvas-backed texture', () => {
    expect(Texture.missing.width).toBe(8);
    expect(Texture.missing.height).toBe(8);
    expect(Texture.missing.source).toBeInstanceOf(HTMLCanvasElement);
  });

  test('returns the same instance on every access', () => {
    expect(Texture.missing).toBe(Texture.missing);
  });
});

describe('Texture.black / Texture.white (regression)', () => {
  test('stay 10×10 lazy singletons', () => {
    expect(Texture.black).toBe(Texture.black);
    expect(Texture.black.width).toBe(10);
    expect(Texture.white.width).toBe(10);
  });
});

describe('built-in textures are process-wide and outlive consumer teardown', () => {
  test.each(['empty', 'black', 'white', 'missing'] as const)('Texture.%s ignores destroy()', name => {
    const texture = Texture[name];
    const listener = vi.fn();
    texture.addDestroyListener(listener);

    texture.destroy();

    expect(texture.destroyed).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(Texture[name]).toBe(texture);
    expect(texture.width).toBeGreaterThanOrEqual(name === 'empty' ? 0 : 1);
  });

  test('textures created from the same producers keep normal ownership', () => {
    const texture = Texture.fromColor('#fff', 10);

    texture.destroy();

    expect(texture.destroyed).toBe(true);
  });
});
