import { spliceGlslPrologue } from '#rendering/uniforms/uniformSource';

import { spatialLightSourceGlsl, spatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialShader } from '#rendering/3d/SpatialShader';

import { composePbrLayers, transmissionBit } from './pbrLayers';
import fragment from '#rendering/3d/pbr/shaders/pbr.frag';
import gpuFragment from '#rendering/3d/pbr/shaders/pbr.wgsl';

interface SharedPbrShader {
  readonly shader: SpatialShader;
  references: number;
}

const shaders = new Map<number, SharedPbrShader>();

export const acquirePbrShader = (mask = 0): { readonly shader: SpatialShader; readonly release: () => void } => {
  let sharedShader = shaders.get(mask);

  if (sharedShader === undefined || sharedShader.shader.destroyed) {
    sharedShader = {
      shader: new SpatialShader({
        ...createPbrShaderSources(spatialShaderSources, mask),
        castShadow: true,
        weighted: true,
        label: 'spatial-pbr',
        attributes: [
          { location: 5, components: 4, defaultValue: [1, 0, 0, 0] },
          { location: 6, components: 2, defaultValue: [0, 0] },
        ],
      }),
      references: 0,
    };
    shaders.set(mask, sharedShader);
  }

  const resource = sharedShader;
  resource.references++;
  let released = false;

  return {
    shader: resource.shader,
    release: () => {
      if (released) {
        return;
      }

      released = true;

      if (--resource.references === 0) {
        if (shaders.get(mask) === resource) {
          shaders.delete(mask);
        }

        resource.shader.destroy();
      }
    },
  };
};

/** PBR augments the shared native vertex contract, including its deformation seam. */
export const createPbrShaderSources = (
  base: { readonly vertex: string; readonly gpu: string } = spatialShaderSources,
  mask = 0,
): { vertex: string; fragment: string; gpu: string } => {
  let vertex = replace(
    base.vertex,
    '// #exo-spatial-vertex-declarations',
    `// #exo-spatial-vertex-declarations
layout(location = 5) in vec4 a_tangent;
layout(location = 6) in vec2 a_uv1;
out vec4 v_tangent;
out vec2 v_uv1;`,
  );
  vertex = replace(vertex, '// #exo-spatial-vertex-deformation', 'vec4 spatialTangent = a_tangent;\n  // #exo-spatial-vertex-deformation');
  vertex = replace(
    vertex,
    /v_normal\s*=\s*worldNormal\s*;/,
    `v_normal = worldNormal;
  vec3 pbrTangent = mat3(r0.xyz, r1.xyz, r2.xyz) * spatialTangent.xyz;
  pbrTangent = normalizeSpatial(pbrTangent - worldNormal * dot(worldNormal, pbrTangent), vec3(1.0, 0.0, 0.0));
  v_tangent = vec4(pbrTangent, (flags & 3) == 0 ? spatialTangent.w * orientation : 0.0);
  v_uv1 = a_uv1;`,
  );
  vertex = replace(vertex, /v_uv\s*=\s*uvRect\.xy\s*\+\s*materialUv\s*\*\s*uvRect\.zw\s*;/, 'v_uv = a_uv;');

  const boundary = base.gpu.indexOf('// #exo-spatial-fragment-declarations');

  if (boundary === -1) {
    throw new Error('The native spatial shader is missing its fragment composition seam.');
  }

  let gpu = base.gpu.slice(0, boundary);
  gpu = replace(
    gpu,
    /struct\s+VertexInput\s*\{/,
    `struct VertexInput {
  @location(5) tangent: vec4<f32>,
  @location(6) uv1: vec2<f32>,`,
  );
  gpu = replace(
    gpu,
    /struct\s+VertexOutput\s*\{/,
    `struct VertexOutput {
  @location(6) uv1: vec2<f32>,
  @location(7) tangent: vec4<f32>,`,
  );
  gpu = replace(gpu, '// #exo-spatial-vertex-deformation', 'var spatialTangent = in.tangent;\n  // #exo-spatial-vertex-deformation');
  gpu = replace(
    gpu,
    /out\.normal\s*=\s*worldNormal\s*;/,
    `out.normal = worldNormal;
  var pbrTangent = mat3x3<f32>(inst.r0.xyz, inst.r1.xyz, inst.r2.xyz) * spatialTangent.xyz;
  pbrTangent = normalizeSpatial(pbrTangent - worldNormal * dot(worldNormal, pbrTangent), vec3<f32>(1.0, 0.0, 0.0));
  out.tangent = vec4<f32>(pbrTangent, select(0.0, spatialTangent.w * orientation, (flags & 3) == 0));
  out.uv1 = in.uv1;`,
  );
  gpu = replace(gpu, /out\.uv\s*=\s*inst\.uvRect\.xy\s*\+\s*materialUv\s*\*\s*inst\.uvRect\.zw\s*;/, 'out.uv = in.uv;');

  if ((mask & transmissionBit) !== 0) {
    vertex = replace(vertex, 'out vec2 v_uv1;', 'out vec2 v_uv1;\nflat out mat3 v_inverseBasis;');
    vertex = replace(
      vertex,
      'v_uv1 = a_uv1;',
      `v_uv1 = a_uv1;
    mat3 basis = mat3(r0.xyz, r1.xyz, r2.xyz);
    v_inverseBasis = abs(determinant(basis)) > 1e-20 ? inverse(basis) : mat3(1.0);`,
    );
    gpu = replace(
      gpu,
      '@location(7) tangent: vec4<f32>,',
      `@location(7) tangent: vec4<f32>,
    @location(8) @interpolate(flat) inverse0: vec3<f32>,
    @location(9) @interpolate(flat) inverse1: vec3<f32>,
    @location(10) @interpolate(flat) inverse2: vec3<f32>,`,
    );
    gpu = replace(
      gpu,
      'out.uv1 = in.uv1;',
      `out.uv1 = in.uv1;
    let a = inst.r0.xyz; let b = inst.r1.xyz; let c = inst.r2.xyz;
    let det = dot(a,cross(b,c));
    var inv = mat3x3<f32>(1,0,0,0,1,0,0,0,1);
    if(abs(det)>1e-20) { inv = transpose(mat3x3<f32>(cross(b,c),cross(c,a),cross(a,b))) * (1.0/det); }
    out.inverse0 = inv[0]; out.inverse1 = inv[1]; out.inverse2 = inv[2];`,
    );
  }

  return {
    vertex,
    fragment: spliceGlslPrologue(composePbrLayers(fragment, mask, false), spatialLightSourceGlsl),
    gpu: `${gpu}\n${composePbrLayers(gpuFragment, mask, true)}`,
  };
};

const replace = (source: string, marker: string | RegExp, replacement: string): string => {
  if (typeof marker === 'string' ? !source.includes(marker) : !marker.test(source)) {
    throw new Error(`The native spatial shader is missing its PBR composition seam: ${String(marker)}`);
  }

  return source.replace(marker, replacement);
};
