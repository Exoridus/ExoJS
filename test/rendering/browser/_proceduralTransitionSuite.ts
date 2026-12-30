import { Color } from '@codexo/exojs';
import { RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import fragment from '../../../packages/exojs-vfx/src/shaders/vfx-transition.frag';
import wgsl from '../../../packages/exojs-vfx/src/shaders/vfx-transition.wgsl';
import { type ContactBackend, createContactHost } from './_lightmapContact';

/** Pixel probes of actual native shaders, in addition to the session lifecycle tests. */
export const testProceduralTransitions = (kind: ContactBackend): void => {
  test('renders exact endpoints, monotonic reveal and bounded native transition profiles', async () => {
    const host = await createContactHost(kind, 64);
    const backend = host.context.backend;
    const source = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const target = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const control = new Float32Array([0, 0, 8, 42]);
    const filter = new ShaderFilter({
      glsl: { fragment },
      wgsl,
      autoUpgrade: false,
      uniforms: {
        uControl: control,
        uViewport: new Float32Array([64, 64, 0, 0]),
        uCover: new Float32Array([0, 0, 0, 1]),
        uEdge: new Float32Array([0, 0, 0, 1]),
      },
    });

    const render = async (presence: number) => {
      control[1] = presence;
      filter.apply(backend, source, target);
      backend.flush();

      return backend.readPixels(target, 0, 0, 64, 64, 'float32');
    };

    const mean = (pixels: Float32Array) => pixels.reduce((sum, value, index) => sum + (index % 4 === 0 ? value : 0), 0) / 4096;

    try {
      backend.setRenderTarget(source);
      backend.clear(Color.white);
      backend.setRenderTarget(null);

      for (let style = 0; style < 4; style++) {
        control[0] = style;
        const covered = await render(0);
        const revealed = await render(1);
        expect(mean(covered)).toBe(0);
        expect(mean(revealed)).toBe(1);
        expect(covered.every((value, index) => value === (index % 4 === 3 ? 1 : 0))).toBe(true);
        const early = await render(0.25);
        const late = await render(0.75);
        expect(mean(early)).toBeGreaterThan(0);
        expect(mean(late)).toBeGreaterThan(mean(early));
        expect(mean(late)).toBeLessThan(1);
        expect(late.every(value => Number.isFinite(value) && value >= 0 && value <= 1)).toBe(true);

        for (let pixel = 0; pixel < 4096; pixel++) {
          expect(late[pixel * 4]).toBeGreaterThanOrEqual(early[pixel * 4]! - 0.001);
        }

        if (style === 1) {
          // Pixel dissolve is constant within a logical 8x8 cell, regardless of
          // native texture orientation; boundaries remain aligned to screen UV.
          const block = late[(16 * 64 + 16) * 4];

          for (let y = 16; y < 24; y++) {
            for (let x = 16; x < 24; x++) {
              expect(late[(y * 64 + x) * 4]).toBe(block);
            }
          }
        }
      }
    } finally {
      filter.destroy();
      source.destroy();
      target.destroy();
      host.destroy();
    }
  });
};
