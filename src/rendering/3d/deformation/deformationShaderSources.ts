import { spatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import type { SpatialShader } from '#rendering/3d/SpatialShader';

import glslDeclarations from '#rendering/3d/deformation/shaders/deformationDeclarations.vert';
import wgslDeclarations from '#rendering/3d/deformation/shaders/deformationDeclarations.wgsl';
import glslDeformation from '#rendering/3d/deformation/shaders/deformationVertex.vert';
import wgslDeformation from '#rendering/3d/deformation/shaders/deformationVertex.wgsl';

const declarationMarker = '// #exo-spatial-vertex-declarations';
const deformationMarker = '// #exo-spatial-vertex-deformation';

/** Compose deformation into the existing native vertex and shadow entries; fragment shading is retained. */
export const createDeformationShaderSources = (
  shader: SpatialShader | null,
  split = false,
  atlas = false,
): { vertex: string; fragment: string; gpu: string } => {
  const vertex = shader?.vertexSource ?? spatialShaderSources.vertex;
  const gpu = shader?.gpuSource ?? spatialShaderSources.gpu;

  for (const source of [vertex, gpu]) {
    if (!source.includes(declarationMarker) || !source.includes(deformationMarker)) {
      throw new Error('Deformed meshes require a SpatialShader preserving the native vertex composition seams.');
    }
  }

  const glslTangent = /vec4\s+spatialTangent\s*=/.test(vertex) ? '' : 'vec4 spatialTangent = vec4(1.0, 0.0, 0.0, 0.0);';
  const wgslTangent = /var\s+spatialTangent\s*=/.test(gpu) ? '' : 'var spatialTangent = vec4<f32>(1.0, 0.0, 0.0, 0.0);';

  // The shared layout stays byte-for-byte compatible with nine-slot materials.
  // A full fragment table uses independent vertex textureLoad bindings, without samplers.
  const glBindings = split
    ? glslDeclarations
        .replaceAll('u_textures', 'u_deformation')
        .replace('[12]', '[3]')
        .replaceAll('[9]', '[0]')
        .replaceAll('[10]', '[1]')
        .replaceAll('[11]', '[2]')
    : glslDeclarations;
  const gpuBindings = split
    ? `@group(2) @binding(24) var skinData: texture_2d<f32>;
@group(2) @binding(25) var morphData: texture_2d<f32>;
@group(2) @binding(26) var poseData: texture_2d<f32>;
${wgslDeclarations.replaceAll('tex9', 'skinData').replaceAll('tex10', 'morphData').replaceAll('tex11', 'poseData')}`
    : wgslDeclarations;

  const glRow = atlas ? 'int(fetchInstTexel(int(a_instanceIndex), 5).y) >> 6' : '0';
  const gpuRow = atlas ? 'u32(instances[orderIndices[in.instanceIndex]].materialMeta.y) >> 6u' : '0u';

  return {
    vertex: vertex
      .replace(declarationMarker, glBindings)
      .replace(deformationMarker, `${glslTangent}\nint deformationRow = ${glRow};\n${glslDeformation}`),
    fragment: shader?.fragmentSource ?? spatialShaderSources.fragment,
    gpu: gpu
      .replace(declarationMarker, gpuBindings)
      .replace(deformationMarker, `${wgslTangent}\nlet deformationRow = ${gpuRow};\n${wgslDeformation}`),
  };
};
