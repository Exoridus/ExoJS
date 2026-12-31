import { describe, expect, test } from 'vitest';

import {
  createPbrBrdfLookup,
  defaultPbrBrdfSamples,
  defaultPbrBrdfSize,
  evaluatePbrBrdf,
  integratePbrBrdf,
  pbrSpecularAlbedo,
  type PbrVector,
  samplePbrBrdfLookup,
  srgbToLinear,
} from '#rendering/3d/pbr/pbrMath';

describe('metallic-roughness numerical reference', () => {
  test('matches the glTF color example without applying an RGB transfer to alpha', () => {
    expect(srgbToLinear(64 / 255) * 0.2).toBeCloseTo(0.0102539, 6);
    expect(srgbToLinear(124 / 255)).toBeCloseTo(0.201556, 5);
    expect(srgbToLinear(231 / 255) * 0.7).toBeCloseTo(0.559372, 5);
    expect(srgbToLinear(0.04045)).toBeCloseTo(0.0031308, 7);
  });

  test('satisfies reciprocity, rejects the lower hemisphere and stays finite at smooth and grazing limits', () => {
    const normal: PbrVector = [0, 0, 1];
    const light: PbrVector = [0.6, 0, 0.8];
    const view: PbrVector = [0, 0.8, 0.6];

    for (const roughness of [0, 0.001, 0.045, 0.5, 1]) {
      for (const metallic of [0, 0.5, 1]) {
        const forward = evaluatePbrBrdf([0.8, 0.3, 0.1], metallic, roughness, normal, view, light);
        const reverse = evaluatePbrBrdf([0.8, 0.3, 0.1], metallic, roughness, normal, light, view);

        for (let component = 0; component < 3; component++) {
          expect(forward[component]).toBeCloseTo(reverse[component]!, 12);
          expect(Number.isFinite(forward[component])).toBe(true);
          expect(forward[component]).toBeGreaterThanOrEqual(0);
        }

        const grazing = evaluatePbrBrdf([1, 1, 1], metallic, roughness, normal, [1, 0, 1e-8], [-1, 0, 1e-8]);
        expect(grazing.every(Number.isFinite)).toBe(true);
        expect(evaluatePbrBrdf([1, 1, 1], metallic, roughness, normal, view, [0, 0, -1])).toEqual([0, 0, 0]);
      }
    }
  });

  test('does not create reflected energy under hemisphere quadrature', () => {
    const rings = 128;
    const slices = 128;
    const sampleWeight = Math.PI / (rings * slices);
    const normal: PbrVector = [0, 0, 1];

    for (const roughness of [0.25, 0.5, 1]) {
      for (const metallic of [0, 0.5, 1]) {
        for (const nv of [0.3, 0.7, 1]) {
          const view: PbrVector = [Math.sqrt(1 - nv * nv), 0, nv];
          let energy = 0;

          for (let ring = 0; ring < rings; ring++) {
            const radius = Math.sqrt((ring + 0.5) / rings);
            const height = Math.sqrt(1 - radius * radius);

            for (let slice = 0; slice < slices; slice++) {
              const angle = (2 * Math.PI * (slice + 0.5)) / slices;
              const light: PbrVector = [radius * Math.cos(angle), radius * Math.sin(angle), height];
              energy += evaluatePbrBrdf([1, 1, 1], metallic, roughness, normal, view, light)[0] * sampleWeight;
            }
          }

          expect(energy, `roughness=${roughness}, metallic=${metallic}, NdotV=${nv}`).toBeLessThanOrEqual(1.015);
          expect(energy).toBeGreaterThan(0.2);
        }
      }
    }
  });

  test('the split-sum lookup converges to unit reflectance for a smooth white conductor', () => {
    for (const nv of [0.1, 0.5, 1]) {
      const coefficients = integratePbrBrdf(nv, 0, 4096);
      expect(coefficients[0] + coefficients[1]).toBeCloseTo(1, 2);
      expect(coefficients.every(value => Number.isFinite(value) && value >= 0)).toBe(true);
    }

    const rough = integratePbrBrdf(1, 1, 4096);
    expect(rough[0] + rough[1]).toBeGreaterThan(0.3);
    expect(rough[0] + rough[1]).toBeLessThan(0.32);
  });

  test('the lookup reproduces the integrated albedo and its own missing-energy average', () => {
    for (const roughness of [0.045, 0.3, 0.7, 1]) {
      let missing = 0;
      const steps = 4096;

      for (let index = 0; index < steps; index++) {
        const nv = (index + 0.5) / steps;
        missing += (2 * nv * (1 - pbrSpecularAlbedo(nv, roughness))) / steps;
      }

      for (const nv of [0.1, 0.5, 1]) {
        const [scale, bias] = integratePbrBrdf(nv, roughness, 4096);
        // Bilinear interpolation between 64 x 64 texel centers, clamped at the table edges.
        expect(Math.abs(pbrSpecularAlbedo(nv, roughness) - scale - bias)).toBeLessThanOrEqual(0.03);
      }

      const lookup = createPbrBrdfLookup(defaultPbrBrdfSize, defaultPbrBrdfSamples);
      expect(samplePbrBrdfLookup(lookup, defaultPbrBrdfSize, 0.5, roughness)[2]).toBeCloseTo(missing, 3);
    }
  });

  test('a white conductor neither loses nor gains energy at any roughness or angle', () => {
    for (const roughness of [0.045, 0.1, 0.2, 0.3, 0.5, 0.7, 1]) {
      for (const nv of [0.05, 0.1, 0.2, 0.4, 0.7, 1]) {
        const [scale, bias] = integratePbrBrdf(nv, roughness, 8192);
        // The lobe integrates to (1 - E(nv)) by construction of the lookup's third channel.
        const total = scale + bias + (1 - pbrSpecularAlbedo(nv, roughness));
        expect(Math.abs(total - 1), `roughness=${roughness}, NdotV=${nv}`).toBeLessThanOrEqual(0.02);
      }
    }
  });

  test('multiple scattering restores the energy of a rough white conductor', () => {
    const rings = 128;
    const slices = 128;
    const normal: PbrVector = [0, 0, 1];

    for (const roughness of [0.5, 0.75, 1]) {
      for (const nv of [0.3, 0.7, 1]) {
        const view: PbrVector = [Math.sqrt(1 - nv * nv), 0, nv];
        let energy = 0;

        for (let ring = 0; ring < rings; ring++) {
          const radius = Math.sqrt((ring + 0.5) / rings);
          const height = Math.sqrt(1 - radius * radius);

          for (let slice = 0; slice < slices; slice++) {
            const angle = (2 * Math.PI * (slice + 0.5)) / slices;
            const light: PbrVector = [radius * Math.cos(angle), radius * Math.sin(angle), height];
            energy += (evaluatePbrBrdf([1, 1, 1], 1, roughness, normal, view, light)[0] * Math.PI) / (rings * slices);
          }
        }

        expect(energy, `roughness=${roughness}, NdotV=${nv}`).toBeGreaterThanOrEqual(0.96);
        expect(energy).toBeLessThanOrEqual(1.015);
      }
    }
  });
});
