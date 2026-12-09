import { Color, Rectangle, ShaderFilter, Sprite, Texture, TextureFormat } from '@codexo/exojs';
import { type Lighting, LightmapLighting, NormalMap, PolygonOccluder, RadianceLighting } from '@codexo/exojs/lighting';
import { GpuField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';

import type { LightmapBackend } from '../../../packages/exojs-lighting/src/backends/LightmapBackend';
import { FieldEmission } from '../../../packages/exojs-lighting/src/FieldEmission';
import fragment from '../fixtures/density-seed.frag';
import wgsl from '../fixtures/density-seed.wgsl';
import { type ContactBackend, createContactHost } from './_lightmapContact';

const domain = { x: 64, y: 64, width: 64, height: 64 };
const texels = 64;

/**
 * The documented gather evaluated on the CPU: `samples` golden-angle taps over a
 * disc of `radius`, weight `(1 - r^2/R^2)^2`, each tap bilinear over texel
 * centres with zero outside the field, minus `threshold` and clamped at zero.
 */
const referenceGather = (
  worldX: number,
  worldY: number,
  texel: (column: number, row: number) => number,
  radius: number,
  samples: number,
  threshold: number,
): number => {
  const at = (column: number, row: number): number => (column < 0 || row < 0 || column >= texels || row >= texels ? 0 : texel(column, row));

  const sample = (x: number, y: number): number => {
    const px = ((x - domain.x) / domain.width) * texels - 0.5;
    const py = ((y - domain.y) / domain.height) * texels - 0.5;
    const column = Math.floor(px);
    const row = Math.floor(py);
    const fx = px - column;
    const fy = py - row;
    const top = at(column, row) * (1 - fx) + at(column + 1, row) * fx;
    const bottom = at(column, row + 1) * (1 - fx) + at(column + 1, row + 1) * fx;

    return Math.max(0, top * (1 - fy) + bottom * fy - threshold);
  };

  let total = 0;
  let weights = 0;

  for (let index = 0; index < samples; index++) {
    const reach = (index + 0.5) / samples;
    const angle = index * 2.39996323;
    const weight = (1 - reach) ** 2;
    const distance = Math.sqrt(reach) * radius;

    total += weight * sample(worldX + Math.cos(angle) * distance, worldY + Math.sin(angle) * distance);
    weights += weight;
  }

  return total / weights;
};

/**
 * The radiance a uniform unit emission over the whole domain should converge to at a
 * receiver: the mean over directions of the chord each ray cuts through the domain, per
 * emission radius. Independent of the cascade layout.
 */
const referenceRadiance = (x: number, y: number, radius: number): number => {
  const directions = 4096;
  let total = 0;

  for (let index = 0; index < directions; index++) {
    const angle = ((index + 0.5) / directions) * 2 * Math.PI;
    let enter = 0;
    let leave = Infinity;

    for (const [origin, direction, low, high] of [
      [x, Math.cos(angle), domain.x, domain.x + domain.width],
      [y, Math.sin(angle), domain.y, domain.y + domain.height],
    ] as const) {
      const near = (low - origin) / direction;
      const far = (high - origin) / direction;

      enter = Math.max(enter, Math.min(near, far));
      leave = Math.min(leave, Math.max(near, far));
    }

    total += Math.max(0, leave - enter);
  }

  return total / directions / radius;
};

/** Native GLSL and WGSL gathers compared with the CPU evaluation of the same bounded kernel. */
export const testFieldEmission = (kind: ContactBackend): void => {
  test('emits from a live field within its radius and nothing beyond it', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({ width: texels, height: texels, bounds: domain, channels: ['density', 'unused', 'unused', 'one'] });
    const color = [1, 0.5, 0.25] as const;
    const radius = 16;
    const samples = 24;
    const threshold = 0.5;
    const emission = new FieldEmission(field, { color, intensity: 0.5, threshold, radius, samples, channel: 0 });
    const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1, fieldEmission: emission });
    const control = new Float32Array([1.5, 0, 0, 0]);
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: control } });
    const texture = (lighting.backend as LightmapBackend).lightTexture;

    const publish = (): void => {
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();
    };

    const read = async (x: number, y: number): Promise<number[]> => {
      expect(await host.render(lighting)).not.toBeNull();
      const hdr = texture.format === TextureFormat.Rgba16F;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: hdr ? 'float32' : 'uint8' });

      return Array.from(result.data.slice(0, 3), item => item / (hdr ? 1 : 255));
    };

    const expectLight = (actual: number[], value: number): void => {
      for (let channel = 0; channel < 3; channel++) {
        expect(actual[channel]).toBeCloseTo(color[channel]! * 0.5 * value, 2);
      }
    };

    try {
      expectLight(await read(96, 96), 0);
      publish();

      // A disc wholly inside the uniform patch sees exactly (value - threshold).
      expectLight(await read(96, 96), 1);

      // Pixel centre 7.5 units right of the patch: only the inner taps reach it.
      const uniform = (): number => control[0]!;
      const near = referenceGather(135.5, 96.5, uniform, radius, samples, threshold);
      expect(near).toBeGreaterThan(0.01);
      expectLight(await read(135, 96), near);

      // Farther than the radius plus the half-texel bilinear edge: no tap reaches emission.
      expectLight(await read(145, 96), 0);
      expectLight(await read(96, 145), 0);

      // Value ramps along top-left Y; a near-top receiver separates the two storage orientations.
      control[0] = 0.5;
      control[1] = 2;
      publish();
      const ramp = (_column: number, row: number): number => 0.5 + (2 * (row + 0.5)) / texels;
      const top = referenceGather(96.5, 72.5, ramp, radius, samples, threshold);
      const flipped = referenceGather(96.5, 72.5, (column, row) => ramp(column, texels - 1 - row), radius, samples, threshold);
      expect(Math.abs(top - flipped)).toBeGreaterThan(0.5);
      expectLight(await read(96, 72), top);
    } finally {
      lighting.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test('emits into radiance cascades that propagate it and stop it at an occluder', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({ width: texels, height: texels, bounds: domain, channels: ['density', 'unused', 'unused', 'one'] });
    const color = [1, 0.5, 0.25] as const;
    const radius = 32;
    const emission = new FieldEmission(field, { color, intensity: 0.5, threshold: 0.5, radius, samples: 32, channel: 0 });
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: new Float32Array([1.5, 0, 0, 0]) } });

    const create = (wall: boolean): Lighting => {
      const lighting = new RadianceLighting(host.app, {
        ambient: Color.black,
        lightResolution: 1,
        probeSpacing: 2,
        bounce: 0,
        fieldEmission: emission,
      });

      if (wall) {
        lighting.occludeFrom(
          new PolygonOccluder([
            { x: 40, y: -64 },
            { x: 44, y: -64 },
            { x: 44, y: 320 },
            { x: 40, y: 320 },
          ]),
        );
      }

      return lighting;
    };

    const read = async (lighting: Lighting, x: number, y: number): Promise<number[]> => {
      expect(await host.render(lighting as LightmapLighting)).not.toBeNull();
      const texture = (lighting.backend as LightmapBackend).lightTexture;
      const result = await host.context.readPixels(texture, { region: new Rectangle(x, y, 1, 1), dataType: 'float32' });

      return Array.from(result.data.slice(0, 3));
    };

    const open = create(false);
    const walled = create(true);

    try {
      const dark = await read(open, 96, 96);
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();

      const centre = await read(open, 96, 96);
      const beside = await read(open, 160, 96);
      const leftOpen = await read(open, 24, 96);
      const leftWalled = await read(walled, 24, 96);
      const rightWalled = await read(walled, 160, 96);
      expect(dark).toEqual([0, 0, 0]);

      for (const [actual, x] of [
        [centre, 96.5],
        [beside, 160.5],
        [leftOpen, 24.5],
      ] as const) {
        const expected = referenceRadiance(x, 96.5, radius);

        for (let channel = 0; channel < 3; channel++) {
          expect(Math.abs(actual[channel]! / (color[channel]! * 0.5 * expected) - 1)).toBeLessThan(0.08);
        }
      }

      // The wall between the field and the left receiver blocks every walk; the right side is unchanged.
      for (let channel = 0; channel < 3; channel++) {
        expect(leftWalled[channel]).toBeLessThan(leftOpen[channel]! * 0.01);
        expect(rightWalled[channel]).toBeCloseTo(beside[channel]!, 3);
      }
    } finally {
      open.destroy();
      walled.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });

  test('binds radiance emission beside normal-shaded gathers and a separate bounce history', async () => {
    const host = await createContactHost(kind);
    const field = new GpuField({ width: texels, height: texels, bounds: domain, channels: ['density', 'unused', 'unused', 'one'] });
    const emission = new FieldEmission(field, { color: 1, intensity: 0.5, threshold: 0.5, radius: 32, samples: 32, channel: 0 });
    const fill = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { uDensity: new Float32Array([1.5, 0, 0, 0]) } });
    const flat = Texture.fromColor(new Color(128, 128, 255), 1, { colorSpace: 'none' });
    const albedo = Texture.fromColor(Color.white, 1);
    const surface = new Sprite(albedo);

    const create = (normals: boolean, bounce: number): Lighting => {
      const lighting = new RadianceLighting(host.app, {
        ambient: Color.black,
        lightResolution: 1,
        probeSpacing: 2,
        bounce,
        fieldEmission: emission,
      });

      if (normals) {
        lighting.normalsFrom(surface, new NormalMap(flat));
      }

      return lighting;
    };

    const variants = [create(false, 0), create(true, 0), create(false, 0.5), create(true, 0.5)];

    const read = async (lighting: Lighting): Promise<number> => {
      expect(await host.render(lighting as LightmapLighting)).not.toBeNull();
      const texture = (lighting.backend as LightmapBackend).lightTexture;
      const result = await host.context.readPixels(texture, { region: new Rectangle(96, 96, 1, 1), dataType: 'float32' });

      return result.data[0]!;
    };

    try {
      surface.width = 256;
      surface.height = 256;
      field.prepare(host.context.backend);
      fill.apply(host.context.backend, field.texture, field.writeTexture);
      field.swap();

      const values: number[] = [];

      for (const lighting of variants) {
        // The second frame reads the first one's history, which is where a bounce binds it.
        await read(lighting);
        values.push(await read(lighting));
      }

      expect(variants.map(lighting => lighting.activeSurfaceCount)).toEqual([0, 1, 0, 1]);
      const expected = 0.5 * referenceRadiance(96.5, 96.5, 32);

      for (const value of values) {
        expect(Math.abs(value / expected - 1)).toBeLessThan(0.08);
      }
    } finally {
      for (const lighting of variants) {
        lighting.destroy();
      }

      surface.destroy();
      albedo.destroy();
      flat.destroy();
      fill.destroy();
      field.destroy();
      host.destroy();
    }
  });
};
