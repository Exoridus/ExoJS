import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test } from 'vitest';

import { createPbrShaderSources } from '#rendering/3d/pbr/pbrShaderSources';
import { spatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';

describe('PBR native shader composition', () => {
  test('preserves the deformation seam and tangent locals for raw and shipped minified bases', () => {
    for (const base of [
      spatialShaderSources,
      { vertex: stripShaderSource(spatialShaderSources.vertex), gpu: stripShaderSource(spatialShaderSources.gpu) },
    ]) {
      const sources = createPbrShaderSources(base);
      expect(sources.vertex.indexOf('vec4 spatialTangent = a_tangent')).toBeLessThan(
        sources.vertex.indexOf('// #exo-spatial-vertex-deformation'),
      );
      expect(sources.gpu.indexOf('var spatialTangent = in.tangent')).toBeLessThan(
        sources.gpu.indexOf('// #exo-spatial-vertex-deformation'),
      );
      expect(sources.fragment).toContain('pbrDirect');
      expect(sources.gpu).toContain('pbrDirect');
      expect(base.gpu).toContain('srgbToLinear');
      expect(sources.gpu).not.toContain('srgbToLinear');
      expect(sources.gpu).not.toContain('associateSampledColor');
      expect(sources.vertex).toContain('v_uv1 = a_uv1');
      expect(sources.gpu).toContain('out.uv1 = in.uv1');
    }
  });
});
