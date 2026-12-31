import { spliceGlslPrologue } from '#rendering/uniforms/uniformSource';

import { spatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialShader, type SpatialShaderOptions } from '#rendering/3d/SpatialShader';

import pbrCapture from '#rendering/3d/lighting/shaders/capturePbrSurface.wgsl';
import fragment from '#rendering/3d/lighting/shaders/captureSurface.frag';
import gpu from '#rendering/3d/lighting/shaders/captureSurface.wgsl';

/** Reuses the native vertex and material shading contract, including billboards and reflected transforms. */
export const createSurfaceCaptureShader = (
  source: SpatialShader | Readonly<Pick<SpatialShaderOptions, 'vertex' | 'fragment' | 'gpu'>> = spatialShaderSources,
): SpatialShader => {
  const material = source instanceof SpatialShader;
  const sources = material ? { vertex: source.vertexSource, fragment: source.fragmentSource, gpu: source.gpuSource } : source;
  const attributes = material ? source.attributes : [];
  const entry = /\bvoid\s+main\s*\(\s*\)\s*\{/;

  if (sources.fragment.includes('#ifdef EXO_SPATIAL_CAPTURE_PBR')) {
    return new SpatialShader({
      vertex: sources.vertex,
      fragment: spliceGlslPrologue(sources.fragment, '#define EXO_SPATIAL_CAPTURE_PBR 1'),
      gpu: `${sources.gpu}\n${pbrCapture}`,
      attributes,
      label: 'spatial-illumination-pbr-surface',
    });
  }

  if (!entry.test(sources.fragment)) {
    throw new Error('The native spatial fragment entry is unavailable for surface capture.');
  }

  if (material && sources.fragment !== spatialShaderSources.fragment) {
    throw new TypeError('Spatial illumination requires a compatible material surface contract.');
  }

  // Surface capture draws only opaque and cutout geometry. Unused render modes
  // can make ANGLE D3D11 reject the specialized multiple-output pixel shader.
  const opaque = sources.fragment
    .replace(/\buniform\s+int\s+u_renderMode\s*;/, 'const int u_renderMode = 0;')
    .replace(entry, 'void shadeNativeColor() {');

  return new SpatialShader({
    vertex: sources.vertex,
    fragment: `${spliceGlslPrologue(opaque, 'precision highp sampler2D;')}\n${fragment}\nvoid main() { captureSpatialSurface(); }\n`,
    gpu: `${sources.gpu}\n${gpu}`,
    attributes,
    label: 'spatial-illumination-surface',
  });
};
