import { Color } from '#core/Color';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTexture } from '#rendering/texture/RenderTexture';

import { automaticGraphicsSuite } from './_automaticGraphicsSuite';
import { createWebGl2TestBackend } from './_backendSetup';

describe('WebGL2 automatic Graphics packing', () => {
  automaticGraphicsSuite(createWebGl2TestBackend);

  test('connected strokes with fractional alpha preserve batching and byte-alpha GPU selection', async () => {
    const size = 128;
    const backend = await createWebGl2TestBackend(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const path = new GraphicsPath().moveTo(-10, 10).lineTo(0, -10).lineTo(10, 10);
    const positions = [16, 48, 80, 112];

    try {
      backend.setRenderTarget(target);

      for (const opacity of [0.5, 128 / 255]) {
        graphics.clear();
        graphics.lineColor = new Color(31, 117, 185, opacity);
        graphics.lineWidth = 2;
        graphics.strokeOptions = { widthSpace: 'screen', alignment: 'center', cap: 'butt', join: 'miter' };

        for (const [index, x] of positions.entries()) {
          graphics.drawShape(path);
          graphics.getChildAt(index).setPosition(x, 64);
        }

        backend.resetStats();
        backend.clear(Color.transparent);
        graphics.render(backend);
        backend.flush();
        expect(backend.stats.drawCalls, `four identical connected paths at alpha ${opacity}`).toBe(1);

        for (let index = 0; index < positions.length; index++) {
          const child = graphics.getChildAt(index);
          // Non-byte alpha must retain the existing CPU batch; byte alpha can
          // use the private GPU width word without requiring scalar tint draws.
          expect(child._renderColors !== null).toBe(opacity === 128 / 255);
        }

        const pixels = await backend.readPixels(target, 0, 0, size, size);
        const expectedAlpha = Math.round(opacity * 255);
        let maximumAlpha = 0;

        for (let index = 3; index < pixels.length; index += 4) {
          maximumAlpha = Math.max(maximumAlpha, pixels[index]!);
        }

        expect(maximumAlpha, 'joined path interiors must not compound their opacity').toBe(expectedAlpha);

        for (const x of positions) {
          const interior = (54 * size + x) * 4;
          expect(pixels[interior + 3], `intact miter interior at x ${x}`).toBe(expectedAlpha);
          expect(pixels[interior + 2]!).toBeGreaterThan(pixels[interior]!);
          expect(pixels[(74 * size + x) * 4 + 3], `empty space between the legs at x ${x}`).toBe(0);
        }
      }
    } finally {
      graphics.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
    }
  });
});
