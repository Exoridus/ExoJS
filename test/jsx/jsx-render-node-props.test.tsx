/** @jsxImportSource @codexo/exojs */
import { Observable } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { Container, PixelSnapMode, Sprite } from '@codexo/exojs/rendering';

describe('JSX render-node properties', () => {
  test('static clipping, culling and caching props reach the node like their setters', () => {
    const cullArea = new Rectangle(0, 0, 64, 32);
    const clipShape = new Rectangle(4, 4, 16, 16);
    const node = (
      <Container clip clipShape={clipShape} cullArea={cullArea} preserveDrawOrder cacheAsTexture cacheResolution={2} />
    ) as Container;

    expect(node.clip).toBe(true);
    expect(node.clipShape).toBe(clipShape);
    expect(node.cullArea).toBe(cullArea);
    expect(node.preserveDrawOrder).toBe(true);
    expect(node.cacheAsTexture).toBe(true);
    expect(node.cacheResolution).toBe(2);
    node.destroy();
  });

  test('a static drawable pixelSnapMode matches its reactive binding', () => {
    const mode = new Observable(PixelSnapMode.Position);
    const fixed = (<Sprite pixelSnapMode={PixelSnapMode.Geometry} />) as Sprite;
    const bound = (<Sprite pixelSnapMode={mode} />) as Sprite;

    expect(fixed.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(bound.pixelSnapMode).toBe(PixelSnapMode.Position);
    mode.value = PixelSnapMode.None;
    expect(bound.pixelSnapMode).toBe(PixelSnapMode.None);
    fixed.destroy();
    bound.destroy();
  });

  test('a bound clip flag follows its observable', () => {
    const clipped = new Observable(false);
    const node = (<Container clip={clipped} />) as Container;

    expect(node.clip).toBe(false);
    clipped.value = true;
    expect(node.clip).toBe(true);
    node.destroy();
  });
});
