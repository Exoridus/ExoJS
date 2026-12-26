import { stripShaderSource } from '@codexo/exojs-build/shader-strip';

import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { nativeModules } from '#rendering/shader/nativeHelpers';
import { Shader } from '#rendering/shader/Shader';
import { expandShaderIncludes, resolveShaderIncludes } from '#rendering/shader/shaderIncludes';
import { UniformArray, UniformStruct } from '#rendering/uniforms/uniformDeclarations';
import { UniformType } from '#rendering/uniforms/UniformType';

describe.each(['glsl', 'wgsl'] as const)('%s native includes', language => {
  const include = '#include "exo/random"';
  test('orders shared dependencies once, omits unrelated functions and survives package stripping', () => {
    const source = ['#include "exo/noiseGradient"', include, '#include "exo/hash"', include].join('\n');
    const result = resolveShaderIncludes(language, source);
    expect(result).toBe(resolveShaderIncludes(language, source));
    expect(result).not.toMatch(/#include|exo_snapBoundary|exo_insideUv/);
    let offset = -1;

    for (const name of ['hash', 'random', 'lattice', 'noiseGradient']) {
      const declaration = new RegExp(`(?:fn|uint|float|vec2) exo_${name}\\(`, 'g');
      expect(result.match(declaration)).toHaveLength(1);
      expect(result.search(declaration)).toBeGreaterThan(offset);
      offset = result.search(declaration);
    }

    const stripped = Object.fromEntries(
      Object.entries(nativeModules).map(([name, module]) => [
        name,
        { ...module, [language]: stripShaderSource(module[language], language) },
      ]),
    );
    expect(stripShaderSource(expandShaderIncludes(language, stripShaderSource(source, language), stripped), language)).toBe(
      stripShaderSource(result, language),
    );
  });
  test('ignores comments and diagnoses missing, malformed, conditional and cyclic imports', () => {
    const raw = `// ${include}\n/* ${include} */`;
    expect(resolveShaderIncludes(language, raw)).toBe(raw);
    expect(() => resolveShaderIncludes(language, '\n#include "exo/missing"')).toThrow(/:2: unknown.*missing/);
    expect(() => resolveShaderIncludes(language, '#include "https://invalid"')).toThrow(/:1: expected/);
    expect(() => resolveShaderIncludes(language, `#if X\n${include}\n#endif`)).toThrow(/unconditional/);
    const hash = '#include "exo/hash"';
    expect(() =>
      expandShaderIncludes(language, include, { random: { glsl: hash, wgsl: hash }, hash: { glsl: include, wgsl: include } }),
    ).toThrow(/exo\/random -> exo\/hash -> exo\/random/);

    for (const declaration of language === 'glsl'
      ? ['uint exo_hash(uint x);', '#define exo_hash 0']
      : ['fn exo_hash() {}', 'var<private> exo_hash:u32;']) {
      expect(() => resolveShaderIncludes(language, `${declaration}\n${include}`)).toThrow(/exo_hash conflicts/);
    }
  });
});

test('GLSL macros can alias a helper without redeclaring it', () => {
  const glsl = '#include "exo/random"\n#define HASH exo_hash\nuint sampleHash(uint seed) { return HASH(seed); }';
  expect(resolveShaderIncludes('glsl', glsl)).toContain('#define HASH exo_hash');
});

test('each GLSL stage gets a copy, variants use immutable authored sources', () => {
  const source = '#version 300 es\n#include "exo/random"\nvoid main(){}';
  const glsl = { vertex: source, fragment: source };
  const field = { type: UniformType.Float as const, default: 1 };
  const shader = new Shader({ glsl, uniformBlockSchema: { field: { strength: field } }, autoUpgrade: false });
  glsl.vertex = 'changed';
  field.default = 5;
  expect(Object.isFrozen(shader.definition.uniformBlockSchema!.field.strength)).toBe(true);
  expect(shader.definition.glsl).toEqual({ vertex: source, fragment: source });
  const variant = new Shader({ ...shader.definition, wgsl: 'fn example() {}' });

  for (const stage of [variant.glsl!.vertex, variant.glsl!.fragment]) {
    expect(stage!.match(/float exo_random\(/g)).toHaveLength(1);
  }

  const first = new ShaderFilter({ shader });
  const second = new ShaderFilter({ shader });
  first.uniformBlocks.field.uniforms.strength.set(2);
  expect(second.uniformBlocks.field.uniforms.strength.value).toBe(1);
  expect(() => new ShaderFilter({ shader, uniformBlocks: { bad: {} } as never })).toThrow(/Unknown uniform block/);
  expect(
    () =>
      new Shader({ glsl: source, uniformSchema: { seed: UniformType.Uint }, uniformBlockSchema: { field: { strength: field } } as never }),
  ).toThrow(/not both/);
});

test('nested WGSL comments cannot hide directives or invent stages, imports or bindings', () => {
  const header = '/* outer /* nested */ @vertex\n#include "exo/missing"\n@group(1) @binding(2) var fake: texture_2d<f32>; */ enable f16;';
  const wgsl = `${header}\n#include "exo/random"\n@fragment fn fragmentMain() -> @location(0) vec4f { return vec4f(exo_random(uniforms.seed)); }`;

  for (const module of [wgsl, stripShaderSource(wgsl, 'wgsl')]) {
    const shader = new Shader({ wgsl: module, uniformSchema: { seed: UniformType.Uint } });
    const result = stripShaderSource(shader._resolveWgsl(1)!, 'wgsl');
    expect(result.startsWith('enable f16;')).toBe(true);
    expect(result.match(/@vertex/g)).toHaveLength(1);
    expect(result).toContain('fn exo_random');
    expect(shader.getDeclaredUniforms(1).wgsl).not.toHaveProperty('fake');
    expect(stripShaderSource(shader._resolveWgsl(2)!, 'wgsl')).not.toContain('@vertex');
  }
});

test('typed shader helpers coexist with generated blocks in either user group', () => {
  const shader = new Shader({
    glsl: '#version 300 es\n#include "exo/random"\nvoid main() { float n = exo_random(uniforms.seed); }',
    wgsl: '#include "exo/random"\nfn example() { let n = exo_random(uniforms.seed); }',
    uniformSchema: { seed: UniformType.Uint },
  });
  const typeName = shader.uniformLayout!.blocks[0]!.typeName;

  for (const group of [1, 2]) {
    expect(shader.getDeclaredUniforms(group)).toEqual({ glsl: { uniforms: typeName }, wgsl: { uniforms: typeName } });
    expect(shader._resolveWgsl(group)).toContain(`@group(${group}) @binding(0)`);
    expect(shader._resolveGlsl()!.fragment).toMatch(/^#version 300 es\nlayout\(std140\)/);
    expect(shader.detectUniformDrift(group)).toEqual({ onlyInGlsl: [], onlyInWgsl: [] });
  }
});

test('raw sources stay verbatim and reflection distinguishes arrays, groups and reversed attributes', () => {
  const fragment = 'uniform highp mat3 matrices[ 4 ], basis; uniform sampler2D uTexture, colorMap;';
  const wgsl = '@binding(1)@group(1)var colorMap:texture_2d<f32>; @group(2) @binding(2) var other: texture_depth_2d;';
  const shader = new Shader({ glsl: { fragment }, wgsl });
  expect(shader._resolveGlsl()!.fragment).toBe(fragment);
  expect(shader._resolveWgsl(2)).toBe(wgsl);
  expect(shader.getDeclaredUniforms(1)).toEqual({
    glsl: { matrices: 'mat3[4]', basis: 'mat3', uTexture: 'sampler2D', colorMap: 'sampler2D' },
    wgsl: { colorMap: 'texture_2d<f32>' },
  });
  expect(shader.getDeclaredUniforms().wgsl).toEqual({ other: 'texture_depth_2d' });
  expect(shader.detectUniformDrift(1)).toEqual({ onlyInGlsl: ['matrices', 'basis'], onlyInWgsl: [] });
});

test('dynamic declarations and initial block values fail at construction with a useful name', () => {
  const wgsl = '@fragment fn fragmentMain() -> @location(0) vec4f { return vec4f(); }';
  expect(() => new Shader({ wgsl, uniformBlockSchema: { field: { drift: 'typo' as never } } })).toThrow(/field.drift/);
  expect(() => new ShaderFilter({ wgsl, uniformBlocks: { camera: {} } as never })).toThrow(/uniformBlockSchema/);
  const shader = new Shader({ wgsl, uniformBlockSchema: { field: { drift: UniformType.Vec2 } } });
  expect(() => new ShaderFilter({ shader, uniformBlocks: { field: { drft: [1, 0] } as never } })).toThrow(/drft/);
  expect(() => new ShaderFilter({ shader, uniforms: { drift: [0, 1] } as never })).toThrow(/schema/);
  expect(() => new ShaderFilter({ shader, wgsl } as never)).toThrow(/inline definition/);
});

test('nested point defaults stay immutable through the definition and shared block layout', () => {
  const pos = { x: 1, y: 2 };
  const points = new UniformArray(new UniformStruct({ pos: UniformType.Vec2 }), 1);
  const shader = new Shader({ wgsl: 'test', uniformSchema: { points: { type: points, default: [{ pos }] } } });
  pos.x = 9;
  const snapshot = shader.definition.uniformSchema!.points.default[0].pos;
  expect(snapshot).toEqual([1, 2]);
  expect(Object.isFrozen(snapshot)).toBe(true);
  const defaults = shader.uniformLayout!.blocks[0]!.defaults!;
  expect(Object.isFrozen(defaults)).toBe(true);
  expect(Object.isFrozen(defaults.points)).toBe(true);
  const other = new ShaderFilter({ shader: new Shader(shader.definition) });
  expect(other.uniforms.points.at(0).pos).toMatchObject({ x: 1, y: 2 });
});
