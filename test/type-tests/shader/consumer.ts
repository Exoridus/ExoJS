import { Shader, ShaderFilter, UniformType } from '@codexo/exojs/rendering';

import grain from './grain.shader';
import structured from './structured.shader';

export const filter = new ShaderFilter({ shader: grain, uniforms: { seed: 42 } });
export const other = new ShaderFilter({ shader: grain });
filter.uniforms.seed.set(43);
export const custom = new ShaderFilter({
  shader: structured,
  uniformBlocks: {
    camera: { basis: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    field: { drift: [0, 1], points: [{ pos: [0.5, 0.5], weight: 1 }] },
  },
});
custom.uniformBlocks.field.uniforms.points.at(1).pos.set(0.1, 0.2);

const direct = new ShaderFilter({ glsl: 'example', uniformSchema: { seed: UniformType.Uint }, uniforms: { seed: 1 } });
direct.uniforms.seed.set(42);
const named = new ShaderFilter({
  wgsl: 'example',
  uniformBlockSchema: structured.uniformBlockSchema,
  uniformBlocks: { field: { drift: [0, 1] } },
});
named.uniformBlocks.field.uniforms.drift.set(0, 1);
const again = new ShaderFilter({ shader: structured, uniformBlocks: { field: { intensity: 0.7 } } });
again.uniformBlocks.field.uniforms.intensity.set(0.8);
export const inline = new ShaderFilter({
  wgsl: 'test',
  uniformBlockSchema: { field: { drift: UniformType.Vec2, intensity: { type: UniformType.Float, default: 0.5 } } },
});
inline.uniformBlocks.field.uniforms.intensity.set(0.9);

const variant = new Shader({ ...grain.definition, wgsl: grain.wgsl! });
new ShaderFilter({ shader: variant }).uniforms.seed.set(7);
const amount: 0.25 = grain.uniformSchema.amount.default;
void amount;

const positions = new Shader({
  wgsl: 'test',
  uniformSchema: {
    points: { type: structured.uniformBlockSchema.field.points, default: [{ pos: { x: 1, y: 2 } }] },
  },
});
const pair: readonly [number, number] = positions.definition.uniformSchema!.points.default[0].pos;
void pair;

const fromBlocks = new Shader({ ...structured.definition, wgsl: 'variant' });
new ShaderFilter({ shader: fromBlocks }).uniformBlocks.field.uniforms.drift.set(1, 2);
const raw = new Shader({ wgsl: 'raw' });
new ShaderFilter({ shader: new Shader(raw.definition) }).setUniform('amount', 1);
