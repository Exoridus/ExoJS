import { describe, expect, test } from 'vitest';

import { PbrEnvironment } from '#rendering/3d/pbr/PbrEnvironment';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';

const options = { irradianceSize: 4, specularSize: 8, brdfSize: 8, sampleCount: 128 };
const constant = () => ({ width: 2, height: 1, data: new Float32Array([0.25, 0.5, 2, 0.25, 0.5, 2]) });

describe('reusable PBR environment convolution', () => {
  test('preserves constant HDR radiance in every roughness level and normalizes diffuse irradiance by pi', () => {
    const environment = new PbrEnvironment(constant(), options);

    try {
      const diffuse = environment.irradianceTexture.buffer;

      for (let offset = 0; offset < diffuse.length; offset += 4) {
        expect(diffuse[offset]).toBeCloseTo(0.25 * Math.PI, 5);
        expect(diffuse[offset + 1]).toBeCloseTo(0.5 * Math.PI, 5);
        expect(diffuse[offset + 2]).toBeCloseTo(2 * Math.PI, 5);
      }

      const specular = environment.specularTexture.buffer;

      for (let level = 0; level < environment.specularLevels; level++) {
        const height = environment.specularSize >> level;
        const row = 2 * (environment.specularSize - height);

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < height * 2; x++) {
            const offset = ((y + row) * environment.specularSize * 2 + x) * 4;
            expect(Array.from(specular.subarray(offset, offset + 4))).toEqual([0.25, 0.5, 2, 1]);
          }
        }
      }
    } finally {
      environment.destroy();
    }
  });

  test('broadens a directional feature as roughness increases and is deterministic', () => {
    const data = new Float32Array(16 * 8 * 3);
    data.set([8, 4, 2], (4 * 16 + 8) * 3);
    const source = { width: 16, height: 8, data };
    const first = new PbrEnvironment(source, options);
    const second = new PbrEnvironment(source, options);

    try {
      expect(first.specularTexture.buffer).toEqual(second.specularTexture.buffer);
      const pixels = first.specularTexture.buffer;
      let sharpest = 0;

      for (let offset = 0; offset < 16 * 8 * 4; offset += 4) {
        sharpest = Math.max(sharpest, pixels[offset]!);
      }

      const roughOffset = 2 * (8 - 1) * 16 * 4;
      expect(sharpest).toBeGreaterThan(1);
      expect(pixels[roughOffset]).toBeGreaterThan(0);
      expect(pixels[roughOffset]).toBeLessThan(sharpest / 4);
    } finally {
      first.destroy();
      second.destroy();
    }
  });

  test('shares the BRDF lookup and updates borrowers without rebuilding environment pixels', () => {
    const first = new PbrEnvironment(constant(), options);
    const second = new PbrEnvironment(constant(), options);
    const material = new PbrMaterial3D({ environment: second });

    try {
      expect(first.brdfTexture).toBe(second.brdfTexture);
      const textureVersion = second.specularTexture.version;
      const materialVersion = material.version;
      second.intensity = 2;
      second.rotation = Math.PI / 2;
      expect(second.specularTexture.version).toBe(textureVersion);
      expect(material.version).toBeGreaterThan(materialVersion);
      expect(material.textureBindings.textures[5]).toBe(second.irradianceTexture);
      expect(material.textureBindings.textures[6]).toBe(second.specularTexture);
      first.destroy();
      expect(second.brdfTexture.destroyed).toBe(false);
      second.destroy();
      expect(second.brdfTexture.destroyed).toBe(true);
      expect(() => material.textureBindings).toThrow('destroyed environment');
      material.environment = null;
      expect(() => material.textureBindings).not.toThrow();
    } finally {
      material.destroy();
      first.destroy();
      second.destroy();
    }
  });

  test('rejects invalid source and convolution settings before allocating native resources', () => {
    expect(() => new PbrEnvironment({ width: 1, height: 1, data: new Float32Array([1, -1, 1]) }, options)).toThrow('nonnegative');
    expect(() => new PbrEnvironment({ width: 2, height: 1, data: new Float32Array([1, 1, 1]) }, options)).toThrow('matching');
    expect(() => new PbrEnvironment(constant(), { ...options, specularSize: 7 })).toThrow('power of two');
    expect(() => new PbrEnvironment(constant(), { ...options, intensity: NaN })).toThrow('finite');
    expect(() => new PbrEnvironment(constant(), { ...options, sampleCount: 0 })).toThrow('sampleCount');
  });

  test('releases every map and notifies other borrowers when one destruction observer throws', () => {
    const environment = new PbrEnvironment(constant(), options);
    environment.onDestroy.add(() => {
      throw new Error('environment observer failed');
    });
    const material = new PbrMaterial3D({ environment });
    const version = material.version;

    try {
      expect(() => environment.destroy()).toThrow('environment observer failed');
      expect(material.version).toBeGreaterThan(version);
      expect(environment.irradianceTexture.destroyed).toBe(true);
      expect(environment.specularTexture.destroyed).toBe(true);
      expect(environment.brdfTexture.destroyed).toBe(true);
      expect(() => environment.destroy()).not.toThrow();
    } finally {
      material.destroy();
      environment.destroy();
    }
  });
});
