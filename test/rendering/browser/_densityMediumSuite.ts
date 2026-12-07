import { Color, Rectangle, ShaderFilter, TextureFormat } from '@codexo/exojs';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting';
import { GpuField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';

import type { LightmapBackend } from '../../../packages/exojs-lighting/src/backends/LightmapBackend';
import { DensityMedium } from '../../../packages/exojs-lighting/src/DensityMedium';
import fragment from '../fixtures/density-seed.frag';
import wgsl from '../fixtures/density-seed.wgsl';
import { type ContactBackend, createContactHost } from './_lightmapContact';

/** Actual native shader outputs compared with closed-form uniform/linear optical depth. */
export const testDensityMedium = (kind: ContactBackend): void => {
  test('integrates live density with analytic slab transmission and correct texture orientation', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({
      width: 64,
      height: 64,
      bounds: { x: 64, y: 64, width: 64, height: 128 },
      channels: ['density', 'unused', 'unused', 'one'],
    });
    const medium = new DensityMedium(field, { extinction: [0.01, 0.02, 0.04], samples: 32 });
    const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1, densityMedium: medium });
    lighting.add(new PointLight({ color: Color.white, radius: 300, softness: 0 }).setPosition(32.5, 96.5));
    const control = new Float32Array([1, 0, 0, 0]);
    const fill = new ShaderFilter({
      glsl: { fragment },
      wgsl,
      uniforms: { uDensity: control },
    });

    const publish = () => {
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();
    };

    const texture = (lighting.backend as LightmapBackend).lightTexture;

    const read = async (x: number, y: number) => {
      expect(await host.render(lighting)).not.toBeNull();
      const hdr = texture.format === TextureFormat.Rgba16F;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: hdr ? 'float32' : 'uint8' });

      return Array.from(result.data.slice(0, 3), item => item / (hdr ? 1 : 255));
    };

    try {
      publish();
      // The horizontal ray crosses exactly 64 world units of density 1.
      const expected = [0.01, 0.02, 0.04].map(extinction => Math.exp(-64 * extinction));
      const attenuation = (1 - 128 / 300) ** 2;
      const first = await read(160, 96);

      for (let channel = 0; channel < 3; channel++) {
        expect(first[channel]).toBeCloseTo(expected[channel]! * attenuation, 2);
      }

      const noMedium = await read(48, 96);
      expect(noMedium[0]).toBeCloseTo((1 - 16 / 300) ** 2, 2);
      // Publish into the other surface; lighting must not retain the old binding.
      control[0] = 2;
      publish();
      const second = await read(160, 96);

      for (let channel = 0; channel < 3; channel++) {
        expect(second[channel]).toBeCloseTo(expected[channel]! ** 2 * attenuation, 2);
      }

      // Density ramps along top-left Y. The horizontal ray samples one known
      // density regardless of texture storage orientation: 0.5 + 2*(32.5/128).
      control[0] = 0.5;
      control[1] = 2;
      publish();
      const ramp = await read(160, 96);
      const exactDensity = 0.5 + (2 * 32.5) / 128;

      for (let channel = 0; channel < 3; channel++) {
        expect(ramp[channel]).toBeCloseTo(expected[channel]! ** exactDensity * attenuation, 2);
      }

      // Explicit reset invalidates published history and clears the borrowed field.
      field.reset();
      const reset = await read(160, 96);

      for (const channel of reset) {
        expect(channel).toBeCloseTo(attenuation, 2);
      }
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });
};
