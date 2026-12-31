import { describe, expect, it } from 'vitest';

import { PointLight3D } from '#lighting/3d/PointLight3D';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { spatialLightAssignmentCapacity } from '#lighting/3d/SpatialLightAssignment';

describe('spatial environment color admission', () => {
  it('validates explicit directional shadow depth independently of its lateral extent', () => {
    const environment = new SpatialEnvironment();
    expect([environment.sun.shadowNear, environment.sun.shadowFar, environment.sun.shadowDistance]).toEqual([1, 68, 28]);
    environment.sun.shadowDistance = 150;
    environment.sun.shadowFar = 300;
    expect(() => environment.validate()).not.toThrow();
    environment.sun.shadowNear = 300;
    expect(() => environment.validate()).toThrow(RangeError);
    environment.sun.shadowNear = 1;
    environment.sun.shadowFar = Infinity;
    expect(() => environment.validate()).toThrow(RangeError);
    environment.sun.shadowFar = 300;
    environment.sun.shadowDistance = -1;
    expect(() => environment.validate()).toThrow(RangeError);
  });
  it('accepts finite HDR light colors and observes live point-light changes', () => {
    const environment = new SpatialEnvironment();
    const light = new PointLight3D({ color: [3, 0.5, 0] });
    environment.pointLights.push(light);
    expect(() => environment.validate()).not.toThrow();
    light.color[1] = NaN;
    expect(() => environment.validate()).toThrow(RangeError);
  });

  it.each(['ambientIntensity', 'sunIntensity'] as const)('rejects unrepresentable %s', property => {
    const environment = new SpatialEnvironment();
    environment[property] = 1e100;
    expect(() => environment.validate()).toThrow(RangeError);
  });

  it.each([{ intensity: 1e100 }, { radius: 1e100 }, { position: { x: 0, y: -1e100, z: 0 } }])(
    'rejects values outside float32 in assignment-only point lights: %j',
    options => {
      const environment = new SpatialEnvironment();
      environment.pointLights.push(...Array.from({ length: 8 }, () => new PointLight3D()), new PointLight3D(options));
      expect(() => environment.validate()).toThrow(RangeError);
    },
  );

  it('validates the shared public capacity independently of the strategy', () => {
    const environment = new SpatialEnvironment();
    const light = new PointLight3D();

    for (let index = 0; index < 9; index++) {
      environment.pointLights.push(light);
    }

    expect(environment.maxPointLights).toBe(256);
    expect(() => {
      environment.maxPointLights = 8;
    }).toThrow('more than 8');
    expect(() => environment.validate()).not.toThrow();
    environment.pointLights.length = 257;
    environment.pointLights.fill(light);
    expect(() => environment.validate()).toThrow(RangeError);
    environment.maxPointLights = spatialLightAssignmentCapacity;
    expect(() => environment.validate()).not.toThrow();
    environment.pointLights.length = spatialLightAssignmentCapacity + 1;
    environment.pointLights.fill(light);
    expect(() => environment.validate()).toThrow(RangeError);
    expect(() => {
      environment.maxPointLights = spatialLightAssignmentCapacity + 1;
    }).toThrow(RangeError);
    expect(() => {
      environment.lightingMode = 'invalid' as never;
    }).toThrow(RangeError);
    expect(environment.lightingMode).toBe('auto');
  });

  it('rejects malformed, sparse, negative and unrepresentable RGB before GPU submission', () => {
    const invalid: unknown[] = [[1, 1], [1, 1, 1, 1], new Array(3), [1, -0.1, 1], [1, Infinity, 1], [1, 1e100, 1]];

    for (const color of invalid) {
      const environment = new SpatialEnvironment();
      environment.sunColor = color as [number, number, number];
      expect(() => environment.validate()).toThrow(RangeError);
      environment.sunColor = [1, 1, 1];
      environment.pointLights.push(new PointLight3D({ color: color as [number, number, number] }));
      expect(() => environment.validate()).toThrow(RangeError);
    }
  });
});
