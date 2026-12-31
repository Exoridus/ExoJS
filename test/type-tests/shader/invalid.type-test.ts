import { Shader, ShaderFilter, UniformArray, UniformType } from '@codexo/exojs/rendering';
import { createWebGl2ShaderProgram } from '@codexo/exojs/rendering/sdk';

import { custom, filter } from './consumer';
import grain from './grain.shader';
import structured from './structured.shader';

// @ts-expect-error unknown key
new ShaderFilter({ shader: grain, uniforms: { seed: 42, typo: 2 } });
// @ts-expect-error wrong seed type
new ShaderFilter({ shader: grain, uniforms: { seed: '42' } });
// @ts-expect-error setter
filter.uniforms.seed.set('42');
// @ts-expect-error accessor
filter.uniforms.other.set(1);
// @ts-expect-error named block
new ShaderFilter({ shader: structured, uniformBlocks: { missing: {} } });
// @ts-expect-error wrong struct element
new ShaderFilter({ shader: structured, uniformBlocks: { field: { points: [{ pos: [0, 1, 2] }] } } });
// @ts-expect-error typed vector setter
custom.uniformBlocks.field.uniforms.points.at(0).pos.set(1);
// @ts-expect-error wrong field
custom.uniformBlocks.field.uniforms.points.at(0).unknown.set(1);
// @ts-expect-error incompatible array stride
new UniformArray(UniformType.Float, 2);
// @ts-expect-error matrix element
custom.uniformBlocks.camera.uniforms.basis.set(['1']);
// @ts-expect-error block values on implicit schema
new ShaderFilter({ shader: grain, uniformBlocks: { camera: {} } });
// @ts-expect-error a vector cannot default a scalar
new Shader({ glsl: 'example', uniformSchema: { seed: { type: UniformType.Uint, default: [0, 1] } } });
// @ts-expect-error mixed blocks and fields
new Shader({ glsl: 'example', uniformSchema: { seed: UniformType.Uint, camera: structured.uniformBlockSchema.camera } });
// @ts-expect-error inline typo
new ShaderFilter({ glsl: 'example', uniformSchema: { seed: UniformType.Uint }, uniforms: { typo: 42 } });
// @ts-expect-error wrong inline type
new ShaderFilter({ glsl: 'example', uniformSchema: { seed: UniformType.Uint }, uniforms: { seed: '42' } });
// @ts-expect-error invalid block default
new Shader({ wgsl: 'test', uniformBlockSchema: { field: { weight: { type: UniformType.Float, default: [1, 2] } } } });
// @ts-expect-error mixed schemas
new ShaderFilter({ wgsl: 'test', uniformSchema: { seed: UniformType.Uint }, uniformBlockSchema: { field: { drift: UniformType.Vec2 } } });
// @ts-expect-error inline block unknown name
new ShaderFilter({ wgsl: 'test', uniformBlockSchema: { field: { drift: UniformType.Vec2 } }, uniformBlocks: { field: { drft: [1, 2] } } });
// @ts-expect-error names and types retained
custom.uniformBlocks.field.uniforms.intensity.set('42');

// @ts-expect-error a shared shader already owns the source
new ShaderFilter({ shader: grain, glsl: 'example' });
// @ts-expect-error the schema belongs to the shader
new ShaderFilter({ shader: grain, uniformSchema: grain.uniformSchema });
// @ts-expect-error nested defaults must match the struct member type
new Shader({ wgsl: 'test', uniformSchema: { field: { type: structured.uniformBlockSchema.field.points, default: [{ weight: 'bad' }] } } });

// @ts-expect-error a schema owns the typed setters
filter.setUniforms({ seed: 1 });

const base = new Shader({ wgsl: 'test', uniformSchema: { seed: UniformType.Float } });
const variant = new Shader({ ...base.definition, wgsl: 'variant' });
// @ts-expect-error a definition retains its exact keys even without field options
new ShaderFilter({ shader: variant, uniforms: { typo: 1 } });

declare const gl: WebGL2RenderingContext;
// @ts-expect-error the renderer SDK cannot share different sources under an arbitrary cache key
createWebGl2ShaderProgram(gl, 'custom', {});
