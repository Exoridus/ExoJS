import { colorShaderSourcesGlsl, colorShaderSourcesWgsl } from '#rendering/colorShaderSources';
import { spliceGlslPrologue } from '#rendering/uniforms/uniformSource';

import lights from '#rendering/3d/rendering/lightAssignment/shaders/spatialLights.frag';
import gpuLights from '#rendering/3d/rendering/lightAssignment/shaders/spatialLights.wgsl';
import fragment from '#rendering/3d/rendering/shaders/spatial.frag';
import vertex from '#rendering/3d/rendering/shaders/spatial.vert';
import gpu from '#rendering/3d/rendering/shaders/spatial.wgsl';

/** @internal Clustered point-light lookup shared by the built-in GLSL fragment shaders. */
export const spatialLightSourceGlsl = lights;

// Emit the fixed native table once. ES sampler indexing and WGSL resource
// bindings must both be constant expressions, including in custom variants.
const table = (entry: (slot: number) => string): string => Array.from({ length: 12 }, (_, i) => entry(i)).join('\n');
const branch = (slot: number): string => (slot === 11 ? 'default' : `case ${slot}`);
const gpuTable = table(
  i => `@group(2) @binding(${i}) var tex${i}: texture_2d<f32>;
@group(2) @binding(${i + 12}) var sampler${i}: sampler;`,
);
const gpuSource = gpu.replace('// #exo-spatial-table', gpuTable).replace(
  '// #exo-spatial-samples',
  table(i => `${branch(i)}: { return textureSampleGrad(tex${i}, sampler${i}, uv, ddx, ddy); }`),
);
const glSource = fragment.replace(
  '// #exo-spatial-samples',
  table(i => `${branch(i)}: return texture(u_textures[${i}], uv);`),
);

/** Complete native shader sources. Copies are strings; customize before constructing an immutable SpatialShader. */
export const spatialShaderSources = Object.freeze({
  vertex,
  fragment: spliceGlslPrologue(glSource, `${lights}\n${colorShaderSourcesGlsl}`),
  // Keep the editable colour contract, but outside the vertex prefix that
  // PBR reuses when replacing the fragment stage.
  gpu: `${gpuLights}\n${gpuSource}\n${colorShaderSourcesWgsl}`,
});

/**
 * Sources using the custom-material entry-point contract. All passes share the declared
 * scene/instance bindings. A custom shader that changes positions must make the same
 * change in its shadow entry; CPU bounds must conservatively contain that displacement.
 * Large instance populations may store records relative to their parent: keep the `localRecords` step that
 * composes them, or omit those names entirely to always receive world-space records.
 */
export const createSpatialShaderSources = (): { vertex: string; fragment: string; gpu: string } => ({
  vertex: spatialShaderSources.vertex,
  fragment: spatialShaderSources.fragment,
  gpu: spatialShaderSources.gpu,
});
