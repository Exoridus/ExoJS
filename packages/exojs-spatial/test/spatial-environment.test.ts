import { describe, expect, it } from 'vitest';

import { PointLight3D } from '#PointLight3D';
import { spatialLightAssignmentCapacity } from '#rendering/lightAssignment/SpatialLightAssignment';
import { SpatialEnvironment } from '#SpatialEnvironment';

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

  it('admits eight point lights publicly and more only through the internal limit', () => {
    const environment = new SpatialEnvironment();
    const light = new PointLight3D();

    for (let index = 0; index < 9; index++) {
      environment.pointLights.push(light);
    }

    expect(() => environment.validate()).toThrow('at most eight point lights');
    environment._pointLightLimit = spatialLightAssignmentCapacity;
    expect(() => environment.validate()).not.toThrow();
    environment.pointLights.length = spatialLightAssignmentCapacity + 1;
    environment.pointLights.fill(light);
    expect(() => environment.validate()).toThrow(RangeError);
    environment._pointLightLimit = spatialLightAssignmentCapacity + 1;
    expect(() => environment.validate()).toThrow('Invalid internal spatial point-light limit.');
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
