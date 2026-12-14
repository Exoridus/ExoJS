import { describe, expect, it } from 'vitest';

import { PointLight3D } from '#PointLight3D';
import { SpatialEnvironment } from '#SpatialEnvironment';

describe('spatial environment color admission', () => {
  it('accepts finite HDR light colors and observes live point-light changes', () => {
    const environment = new SpatialEnvironment();
    const light = new PointLight3D({ color: [3, 0.5, 0] });
    environment.pointLights.push(light);
    expect(() => environment.validate()).not.toThrow();
    light.color[1] = NaN;
    expect(() => environment.validate()).toThrow(RangeError);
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
