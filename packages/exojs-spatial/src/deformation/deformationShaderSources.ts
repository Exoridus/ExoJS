import { spatialShaderSources } from '#rendering/spatialShaderSources';
import type { SpatialShader } from '#SpatialShader';

import glslDeclarations from './shaders/deformationDeclarations.vert';
import wgslDeclarations from './shaders/deformationDeclarations.wgsl';
import glslDeformation from './shaders/deformationVertex.vert';
import wgslDeformation from './shaders/deformationVertex.wgsl';

const declarationMarker = '// #exo-spatial-vertex-declarations';
const deformationMarker = '// #exo-spatial-vertex-deformation';

/** Compose deformation into the existing native vertex and shadow entries; fragment shading is retained. */
export const createDeformationShaderSources = (shader: SpatialShader | null): { vertex: string; fragment: string; gpu: string } => {
  const vertex = shader?.vertexSource ?? spatialShaderSources.vertex;
  const gpu = shader?.gpuSource ?? spatialShaderSources.gpu;

  for (const source of [vertex, gpu]) {
    if (!source.includes(declarationMarker) || !source.includes(deformationMarker)) {
      throw new Error('Deformed meshes require a SpatialShader preserving the native vertex composition seams.');
    }
  }

  const glslTangent = /vec4\s+spatialTangent\s*=/.test(vertex) ? '' : 'vec4 spatialTangent = vec4(1.0, 0.0, 0.0, 0.0);';
  const wgslTangent = /var\s+spatialTangent\s*=/.test(gpu) ? '' : 'var spatialTangent = vec4<f32>(1.0, 0.0, 0.0, 0.0);';

  return {
    vertex: vertex.replace(declarationMarker, glslDeclarations).replace(deformationMarker, `${glslTangent}\n${glslDeformation}`),
    fragment: shader?.fragmentSource ?? spatialShaderSources.fragment,
    gpu: gpu.replace(declarationMarker, wgslDeclarations).replace(deformationMarker, `${wgslTangent}\n${wgslDeformation}`),
  };
};
