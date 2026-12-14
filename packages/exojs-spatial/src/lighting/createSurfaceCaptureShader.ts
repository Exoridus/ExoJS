import { spliceGlslPrologue } from '@codexo/exojs/renderer-sdk';

import { createSpatialShaderSources } from '#rendering/spatialShaderSources';
import { SpatialShader } from '#SpatialShader';

import fragment from './shaders/captureSurface.frag';
import gpu from './shaders/captureSurface.wgsl';

/** Reuses the native vertex and material shading contract, including billboards and reflected transforms. */
export const createSurfaceCaptureShader = (sources = createSpatialShaderSources()): SpatialShader => {
  const entry = /\bvoid\s+main\s*\(\s*\)\s*\{/;

  if (!entry.test(sources.fragment)) {
    throw new Error('The native spatial fragment entry is unavailable for surface capture.');
  }

  return new SpatialShader({
    vertex: sources.vertex,
    fragment: `${spliceGlslPrologue(sources.fragment.replace(entry, 'void shadeNativeColor() {'), 'precision highp sampler2D;')}\n${fragment}\nvoid main() { captureSpatialSurface(); }\n`,
    gpu: `${sources.gpu}\n${gpu}`,
    label: 'spatial-illumination-surface',
  });
};
