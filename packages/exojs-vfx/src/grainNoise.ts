import { spliceGlslPrologue } from '@codexo/exojs/renderer-sdk';
import { Shader } from '@codexo/exojs/rendering';

import hashGlsl from '#shaders/chunks/grain-hash.frag';
import hashWgsl from '#shaders/chunks/grain-hash.wgsl';
import noiseGlsl from '#shaders/chunks/grain-noise.frag';
import noiseWgsl from '#shaders/chunks/grain-noise.wgsl';

// These two effects use the same floating-point grain. The transition's
// hash adds a per-frame phase before fract and must stay separate.
export const createGrainShader = (fragment: string, wgsl: string): Shader =>
  new Shader({
    glsl: spliceGlslPrologue(fragment, `${hashGlsl}\n${noiseGlsl}`),
    wgsl: [hashWgsl, noiseWgsl, wgsl].join('\n'),
  });
