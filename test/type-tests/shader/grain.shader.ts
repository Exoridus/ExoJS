import { Shader, UniformType } from '@codexo/exojs/rendering';

import fragment from './grain.frag';
import wgsl from './grain.wgsl';

export default new Shader({
  glsl: fragment,
  wgsl,
  uniformSchema: { seed: UniformType.Uint, amount: { type: UniformType.Float, default: 0.25 } },
});
