import { Color } from '@codexo/exojs';
import { type Lighting, type LightmapLighting, NormalMap, PointLight, PolygonOccluder, RadianceLighting } from '@codexo/exojs/lighting/2d';
import { Rectangle } from '@codexo/exojs/math';
import { ShaderFilter, Sprite, Texture } from '@codexo/exojs/rendering';
import { GpuField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';

import type { LightmapBackend } from '../../../packages/exojs-lighting/src/backends/LightmapBackend';
import { DensityMedium } from '../../../packages/exojs-lighting/src/DensityMedium';
import { FieldEmission } from '../../../packages/exojs-lighting/src/FieldEmission';
import fragment from '../fixtures/density-seed.frag';
import wgsl from '../fixtures/density-seed.wgsl';
import { type ContactBackend, createContactHost } from './_lightmapContact';

const size = 128;
const texels = 64;
const bounds = { x: 0, y: 0, width: size, height: size };
const extinction = [0.01, 0.02, 0.03] as const;

/**
 * The radiance a uniform unit emission over the whole field gives a receiver through a homogeneous
 * medium of extinction `sigma`: per direction, the integral of exp(-sigma s) along the chord to the
 * field edge, (1 - exp(-sigma c)) / sigma, averaged over directions, per emission radius.
 */
const referenceEmission = (x: number, y: number, radius: number, sigma: number): number => {
  const directions = 4096;
  let total = 0;

  for (let index = 0; index < directions; index++) {
    const angle = ((index + 0.5) / directions) * 2 * Math.PI;
    let leave = Infinity;

    for (const [origin, direction] of [
      [x, Math.cos(angle)],
      [y, Math.sin(angle)],
    ] as const) {
      leave = Math.min(leave, Math.max((0 - origin) / direction, (size - origin) / direction));
    }

    total += sigma > 0 ? (1 - Math.exp(-sigma * leave)) / sigma : leave;
  }

  return total / directions / radius;
};

/** Radiance cascades through a density medium, against closed forms of the documented model. */
export const testRadianceMedium = (kind: ContactBackend): void => {
  const setup = async () => {
    const host = await createContactHost(kind, size);
    const field = new GpuField({ width: texels, height: texels, bounds, channels: ['density', 'unused', 'unused', 'one'] });
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: new Float32Array([1, 0, 0, 0]) } });
    const medium = new DensityMedium(field, { extinction, samples: 64 });

    field.prepare(host.context.backend);
    fill.apply(host.context.backend, field.texture, field.writeTexture);
    field.swap();

    const read = async (lighting: Lighting, x: number, y: number): Promise<number[]> => {
      expect(await host.render(lighting as LightmapLighting)).not.toBeNull();
      const texture = (lighting.backend as LightmapBackend).lightTexture;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: 'float32' });

      return Array.from(result.data.slice(0, 3));
    };

    return { host, field, fill, medium, read };
  };

  const options = { ambient: Color.black, lightResolution: 1, probeSpacing: 2, bounce: 0 } as const;

  test('attenuates a point light by exp(-sigma d) and lets an occluder end the ray', async () => {
    const { host, field, fill, medium, read } = await setup();
    const clear = new RadianceLighting(host.app, options);
    const foggy = new RadianceLighting(host.app, { ...options, densityMedium: medium });
    const walled = new RadianceLighting(host.app, { ...options, densityMedium: medium });
    const behind = new RadianceLighting(host.app, options);

    for (const lighting of [clear, foggy, walled, behind]) {
      lighting.add(new PointLight({ radius: 100, intensity: 1 })).setPosition(40, 64);
    }

    const wall = (): PolygonOccluder =>
      new PolygonOccluder([
        { x: 62, y: -64 },
        { x: 66, y: -64 },
        { x: 66, y: 320 },
        { x: 62, y: 320 },
      ]);

    walled.occludeFrom(wall());
    behind.occludeFrom(wall());

    try {
      const open = await read(clear, 88, 64);
      const fog = await read(foggy, 88, 64);
      const near = [await read(clear, 60, 64), await read(foggy, 60, 64)] as const;
      const far = [await read(clear, 112, 64), await read(foggy, 112, 64)] as const;
      const blocked = await read(walled, 88, 64);
      const blockedClear = await read(behind, 88, 64);

      // The receiver is 48 units from the light, all of it inside the medium.
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(fog[channel]! / open[channel]! / Math.exp(-extinction[channel]! * 48) - 1)).toBeLessThan(0.1);
        expect(Math.abs(near[1][channel]! / near[0][channel]! / Math.exp(-extinction[channel]! * 20) - 1)).toBeLessThan(0.1);
        expect(Math.abs(far[1][channel]! / far[0][channel]! / Math.exp(-extinction[channel]! * 72) - 1)).toBeLessThan(0.15);
        expect(blocked[channel]!).toBeLessThan(blockedClear[channel]! * 0.01 + 1e-4);
        expect(blocked[channel]!).toBeLessThan(fog[channel]! * 0.05);
      }

      expect(blockedClear[0]!).toBeLessThan(open[0]! * 0.05);
    } finally {
      for (const lighting of [clear, foggy, walled, behind]) {
        lighting.destroy();
      }

      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test('adds the single-scattering glow of the lit column and nothing without albedo', async () => {
    const { host, field, fill, medium, read } = await setup();
    const lighting = new RadianceLighting(host.app, { ...options, densityMedium: medium });
    const albedo = [0.5, 0.25, 0.1] as const;
    const depth = 24;

    lighting.add(new PointLight({ radius: 100, intensity: 1 })).setPosition(40, 64);

    try {
      const plain = await read(lighting, 88, 64);

      medium.scattering = albedo;
      medium.scatteringDepth = depth;
      const glowing = await read(lighting, 88, 64);

      // Radiance gains albedo * (1 - exp(-sigma * depth)) of the light that reached the receiver.
      for (let channel = 0; channel < 3; channel++) {
        const expected = 1 + albedo[channel]! * (1 - Math.exp(-extinction[channel]! * depth));

        expect(Math.abs(glowing[channel]! / plain[channel]! / expected - 1)).toBeLessThan(0.02);
      }
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test('integrates field emission along a ray as E/sigma (1 - exp(-sigma d))', async () => {
    const { host, field, fill, read } = await setup();
    const radius = 32;
    const sigma = 0.02;
    const emission = new FieldEmission(field, { color: 1, intensity: 0.5, radius, samples: 32, channel: 0 });
    const medium = new DensityMedium(field, { extinction: sigma, samples: 64 });
    const lighting = new RadianceLighting(host.app, { ...options, fieldEmission: emission, densityMedium: medium });

    try {
      const value = await read(lighting, 64, 64);
      const expected = 0.5 * referenceEmission(64.5, 64.5, radius, sigma);

      for (const channel of value) {
        expect(Math.abs(channel / expected - 1)).toBeLessThan(0.1);
      }

      // The attenuated value sits clearly below the unattenuated one.
      expect(value[0]! / (0.5 * referenceEmission(64.5, 64.5, radius, 0))).toBeLessThan(0.85);
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test.for([
    { normals: false, bounce: 0 },
    { normals: true, bounce: 0.5 },
  ])('binds the medium with normals $normals and bounce $bounce', async ({ normals, bounce }) => {
    const { host, field, fill, read } = await setup();
    const sigma = 0.02;
    const emission = new FieldEmission(field, { color: 1, intensity: 0.5, radius: 32, samples: 32, channel: 0 });
    const medium = new DensityMedium(field, { extinction: sigma, samples: 64 });
    const flat = Texture.fromColor(new Color(128, 128, 255), 1, { colorSpace: 'none' });
    const albedo = Texture.fromColor(Color.white, 1);
    const surface = new Sprite(albedo);
    const lighting = new RadianceLighting(host.app, { ...options, bounce, fieldEmission: emission, densityMedium: medium });

    if (normals) {
      lighting.normalsFrom(surface, new NormalMap(flat));
    }

    try {
      surface.width = size;
      surface.height = size;

      let value = await read(lighting, 64, 64);

      if (bounce > 0) {
        value = await read(lighting, 64, 64);
      }

      expect(lighting.activeSurfaceCount).toBe(normals ? 1 : 0);
      expect(Math.abs(value[0]! / (0.5 * referenceEmission(64.5, 64.5, 32, sigma)) - 1)).toBeLessThan(0.1);
    } finally {
      lighting.destroy();
      surface.destroy();
      albedo.destroy();
      flat.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });
};
