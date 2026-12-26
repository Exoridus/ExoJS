import { createFilterShader, type Shader, type ShaderHelper, withShaderHelpers } from '@codexo/exojs';

import hashGlsl from '#shaders/chunks/grain-hash.frag';
import hashWgsl from '#shaders/chunks/grain-hash.wgsl';
import noiseGlsl from '#shaders/chunks/grain-noise.frag';
import noiseWgsl from '#shaders/chunks/grain-noise.wgsl';

// These two effects use the same floating-point grain. The transition's
// hash adds a per-frame phase before fract and must stay separate.
const hash: ShaderHelper = { name: 'ejs_grainHash', glsl: hashGlsl, wgsl: hashWgsl };
const noise: ShaderHelper = { name: 'ejs_grainNoise', glsl: noiseGlsl, wgsl: noiseWgsl, dependencies: [hash] };

export const createGrainShader = (fragment: string, wgsl: string): Shader =>
  createFilterShader({
    glsl: { fragment: withShaderHelpers('glsl', fragment, noise) },
    wgsl: withShaderHelpers('wgsl', wgsl, noise),
  });
