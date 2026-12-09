import { Color, Rectangle, ShaderFilter, TextureFormat } from '@codexo/exojs';
import { LightmapLighting } from '@codexo/exojs/lighting';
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
};
