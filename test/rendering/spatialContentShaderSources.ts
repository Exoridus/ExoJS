import { stripShaderSource } from '@codexo/exojs-build/shader-strip';

import { createDeformationShaderSources } from '../../packages/exojs-spatial/src/deformation/deformationShaderSources';
import { transmissionBit } from '../../packages/exojs-spatial/src/pbr/pbrLayers';
import { createPbrShaderSources } from '../../packages/exojs-spatial/src/pbr/pbrShaderSources';
import { spatialShaderSources } from '../../packages/exojs-spatial/src/rendering/spatialShaderSources';
import { SpatialShader, type SpatialShaderOptions } from '../../packages/exojs-spatial/src/SpatialShader';

type SpatialSources = Pick<SpatialShaderOptions, 'vertex' | 'fragment' | 'gpu'>;

interface SpatialContentShaderSource {
  readonly name: string;
  readonly glsl: { readonly vertex: string; readonly fragment: string };
  readonly wgsl: string;
}

/** Both deformation chunks as assembled for the native material's vertex and shadow entries. */
export const spatialDeformationShaderSources = createDeformationShaderSources(null);

const stripped = (source: SpatialSources): SpatialSources => ({
  vertex: stripShaderSource(source.vertex),
  fragment: stripShaderSource(source.fragment),
  gpu: stripShaderSource(source.gpu, 'wgsl'),
});

const deformed = (sources: SpatialSources, split = false): SpatialSources => {
  const shader = new SpatialShader(sources);

  try {
    return createDeformationShaderSources(shader, split);
  } finally {
    shader.destroy();
  }
};

/**
 * Production composers, shared by GLSL linking, Dawn compilation and Naga validation.
 * The stripped-input variants also exercise composition after build-time whitespace
 * stripping, including PBR's tangent declaration before deformation is inserted.
 * Each compiler suite additionally validates the final stripped compositions.
 */
export const spatialContentShaderSources: readonly SpatialContentShaderSource[] = [false, true].flatMap(minified => {
  const base = minified ? stripped(spatialShaderSources) : spatialShaderSources;
  const pbr = createPbrShaderSources(base);
  const layers = createPbrShaderSources(base, 31);
  // Seven maps, with transmission and thickness occupying unused base and metalness slots.
  const optical = createPbrShaderSources(base, transmissionBit | 127 | (1 << 8) | (2 << 12));
  const variants = [
    { name: 'spatial-pbr-volume', sources: optical },
    { name: 'spatial-pbr-volume-deformation', sources: deformed(minified ? stripped(optical) : optical, true) },
    { name: 'spatial-pbr-layers', sources: layers },
    { name: 'spatial-pbr-layers-deformation', sources: deformed(minified ? stripped(layers) : layers, true) },
    { name: 'spatial-pbr', sources: pbr },
    { name: 'spatial-deformation', sources: minified ? deformed(base) : spatialDeformationShaderSources },
    { name: 'spatial-pbr-deformation', sources: deformed(minified ? stripped(pbr) : pbr) },
  ];

  return variants.map(({ name, sources }) => ({
    name: `${name}${minified ? '-stripped-input' : ''}`,
    glsl: { vertex: sources.vertex, fragment: sources.fragment },
    wgsl: sources.gpu,
  }));
});
