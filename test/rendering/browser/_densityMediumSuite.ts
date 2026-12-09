import { Color, Rectangle, ShaderFilter, TextureFormat } from '@codexo/exojs';
import { LightmapLighting, LineLight, PointLight, SunLight } from '@codexo/exojs/lighting';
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

  test('adds single scattering from lit density against an independent homogeneous-slab reference', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({
      width: 64,
      height: 64,
      bounds: { x: 64, y: 64, width: 64, height: 128 },
      channels: ['density', 'unused', 'unused', 'one'],
    });
    const extinction = [0.01, 0.02, 0.04];
    const albedo = [0.5, 0.7, 0.9];
    const depth = 16;
    const medium = new DensityMedium(field, {
      extinction: [0.01, 0.02, 0.04],
      samples: 32,
      scattering: [0.5, 0.7, 0.9],
      scatteringDepth: depth,
    });
    const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1, densityMedium: medium });
    const point = lighting.add(new PointLight({ color: Color.white, radius: 300, softness: 0 }).setPosition(32.5, 96.5));
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: new Float32Array([1, 0, 0, 0]) } });
    const texture = (lighting.backend as LightmapBackend).lightTexture;

    const read = async (x: number, y: number) => {
      expect(await host.render(lighting)).not.toBeNull();
      const hdr = texture.format === TextureFormat.Rgba16F;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: hdr ? 'float32' : 'uint8' });

      return Array.from(result.data.slice(0, 3), item => item / (hdr ? 1 : 255));
    };

    // Unit density everywhere in the slab: direct light times (1 + column scattering).
    const scattered = (channel: number) => albedo[channel]! * (1 - Math.exp(-extinction[channel]! * depth));

    try {
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();

      // Receiver centre (96.5, 96.5): 64 units from the light, 32.5 of them inside the slab.
      const inside = await read(96, 96);
      // Receiver centre (160.5, 96.5) lies beyond the slab: transmission only, no local density.
      const beyond = await read(160, 96);
      const insideFalloff = (1 - 64 / 300) ** 2;
      const beyondFalloff = (1 - 128 / 300) ** 2;

      for (let channel = 0; channel < 3; channel++) {
        const sigma = extinction[channel]!;
        expect(inside[channel]).toBeCloseTo(insideFalloff * Math.exp(-32.5 * sigma) * (1 + scattered(channel)), 2);
        expect(beyond[channel]).toBeCloseTo(beyondFalloff * Math.exp(-64 * sigma), 2);
      }

      medium.scattering = 0;
      const unscattered = await read(96, 96);

      for (let channel = 0; channel < 3; channel++) {
        expect(unscattered[channel]).toBeCloseTo(insideFalloff * Math.exp(-32.5 * extinction[channel]!), 2);
      }

      // A sun travelling along +x reaches (96.5, 96.5) across 32.5 units of the slab.
      medium.scattering = albedo as [number, number, number];
      lighting.remove(point);
      lighting.add(new SunLight({ color: Color.white, intensity: 0.5 }));
      const sun = await read(96, 96);

      for (let channel = 0; channel < 3; channel++) {
        expect(sun[channel]).toBeCloseTo(0.5 * Math.exp(-32.5 * extinction[channel]!) * (1 + scattered(channel)), 2);
      }
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test('integrates line-light rays from the nearest point on the segment', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({
      width: 64,
      height: 64,
      bounds: { x: 64, y: 64, width: 64, height: 128 },
      channels: ['density', 'unused', 'unused', 'one'],
    });
    const medium = new DensityMedium(field, { extinction: [0.01, 0.02, 0.04], samples: 32 });
    const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1, densityMedium: medium });
    // A vertical tube from y = 40.5 to y = 152.5 left of the medium.
    lighting.add(new LineLight({ color: Color.white, length: 112, radius: 300, softness: 0 }).setPosition(32.5, 96.5).setRotation(90));
    const control = new Float32Array([1, 0, 0, 0]);
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: control } });
    const texture = (lighting.backend as LightmapBackend).lightTexture;

    const read = async (x: number, y: number) => {
      expect(await host.render(lighting)).not.toBeNull();
      const hdr = texture.format === TextureFormat.Rgba16F;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: hdr ? 'float32' : 'uint8' });

      return Array.from(result.data.slice(0, 3), item => item / (hdr ? 1 : 255));
    };

    try {
      const clear = await read(160, 140);
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();
      const dense = await read(160, 140);

      // The nearest segment point shares the receiver's row, so the ray crosses exactly 64
      // units; a ray from the tube center would cross about 67.6 and fail the blue channel.
      for (let channel = 0; channel < 3; channel++) {
        expect(clear[channel]).toBeGreaterThan(0.05);
        expect(dense[channel]! / clear[channel]!).toBeCloseTo(Math.exp(-64 * [0.01, 0.02, 0.04][channel]!), 2);
      }
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test('integrates sun rays toward the light across the clipped domain', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({
      width: 64,
      height: 64,
      bounds: { x: 64, y: 64, width: 64, height: 128 },
      channels: ['density', 'unused', 'unused', 'one'],
    });
    const medium = new DensityMedium(field, { extinction: [0.01, 0.02, 0.04], samples: 32 });
    const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1, densityMedium: medium });
    // Rotation 0 travels along +x, so every receiver looks back toward -x.
    lighting.add(new SunLight({ color: Color.white, intensity: 0.5 }));
    const control = new Float32Array([1, 0, 0, 0]);
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: control } });
    const texture = (lighting.backend as LightmapBackend).lightTexture;

    const read = async (x: number, y: number) => {
      expect(await host.render(lighting)).not.toBeNull();
      const hdr = texture.format === TextureFormat.Rgba16F;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: hdr ? 'float32' : 'uint8' });

      return Array.from(result.data.slice(0, 3), item => item / (hdr ? 1 : 255));
    };

    try {
      const clearBehind = await read(160, 96);
      const clearInside = await read(96.5, 96);
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();
      const behind = await read(160, 96);
      const inside = await read(96.5, 96);
      const upstream = await read(32, 96);

      for (let channel = 0; channel < 3; channel++) {
        const extinction = [0.01, 0.02, 0.04][channel]!;
        expect(clearBehind[channel]).toBeGreaterThan(0.2);
        expect(behind[channel]! / clearBehind[channel]!).toBeCloseTo(Math.exp(-64 * extinction), 2);
        expect(inside[channel]! / clearInside[channel]!).toBeCloseTo(Math.exp(-32.5 * extinction), 2);
        expect(upstream[channel]).toBeCloseTo(clearBehind[channel]!, 2);
      }
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });
};
