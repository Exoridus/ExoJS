import { filterUniformGroup } from '#rendering/uniforms/uniformLayout';

import { createSurfaceCaptureShader } from '../../packages/exojs-spatial/src/lighting/createSurfaceCaptureShader';
import { createScreenSpaceLightingShader } from '../../packages/exojs-spatial/src/lighting/screenSpaceLightingShaders';
import compositeFragment from '../../packages/exojs-spatial/src/lighting/shaders/compose.frag';
import compositeVertex from '../../packages/exojs-spatial/src/lighting/shaders/compose.vert';
import compositeWgsl from '../../packages/exojs-spatial/src/lighting/shaders/compose.wgsl';
import { createPbrShaderSources } from '../../packages/exojs-spatial/src/pbr/pbrShaderSources';
import { SpatialShader } from '../../packages/exojs-spatial/src/SpatialShader';

interface SpatialLightingShaderSource {
  readonly glsl: { readonly vertex: string; readonly fragment: string };
  readonly wgsl: string;
}

const captureSources = (material: SpatialShader | null = null): SpatialLightingShaderSource => {
  const shader = createSurfaceCaptureShader(material ?? undefined);

  try {
    return { glsl: { vertex: shader.vertexSource, fragment: shader.fragmentSource }, wgsl: shader.gpuSource };
  } finally {
    shader.destroy();
    material?.destroy();
  }
};

const gatherSources = (bitmask: boolean): SpatialLightingShaderSource => {
  const shader = createScreenSpaceLightingShader(bitmask);
  const glsl = shader._resolveGlsl(true);
  const wgsl = shader._resolveWgsl(filterUniformGroup);

  if (glsl?.vertex === null || glsl === null || wgsl === null) {
    throw new Error('Spatial lighting must supply complete sources for both native shader languages.');
  }

  return { glsl: { vertex: glsl.vertex, fragment: glsl.fragment }, wgsl };
};

/** Exact native assembly, including shared material helpers and generated filter uniforms. */
export const spatialLightingShaderSources = {
  captureSurface: captureSources(),
  capturePbrSurface: captureSources(new SpatialShader(createPbrShaderSources())),
  rayMarch: gatherSources(false),
  visibilityBitmask: gatherSources(true),
  compose: { glsl: { vertex: compositeVertex, fragment: compositeFragment }, wgsl: compositeWgsl },
} as const satisfies Readonly<Record<string, SpatialLightingShaderSource>>;
