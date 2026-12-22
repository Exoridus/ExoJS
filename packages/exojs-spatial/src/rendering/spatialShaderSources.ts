import { colorShaderSourcesGlsl, colorShaderSourcesWgsl, spliceGlslPrologue } from '@codexo/exojs/renderer-sdk';

import fragment from './shaders/spatial.frag';
import vertex from './shaders/spatial.vert';
import gpu from './shaders/spatial.wgsl';

/** Complete native shader sources. Copies are strings; customize before constructing an immutable SpatialShader. */
export const spatialShaderSources = Object.freeze({
  vertex,
  fragment: spliceGlslPrologue(fragment, colorShaderSourcesGlsl),
  gpu: `${colorShaderSourcesWgsl}\n${gpu}`,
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
