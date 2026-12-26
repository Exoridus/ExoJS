import { createFilterShader } from '#rendering/filters/ShaderFilter';
import {
  shaderHash,
  shaderInsideUv,
  shaderLattice,
  shaderNoiseGradient,
  shaderRandom,
  shaderSnapBoundary,
} from '#rendering/shader/nativeHelpers';
import { Shader } from '#rendering/shader/Shader';
import { type ShaderHelper, withShaderHelpers } from '#rendering/shader/shaderHelpers';
import { UniformType } from '#rendering/uniforms/UniformType';

describe.each(['glsl', 'wgsl'] as const)('%s native helper composition', language => {
  const source =
    language === 'wgsl'
      ? '/* header */ enable f16; diagnostic(off, derivative_uniformity); fn example() { let n = ejs_random(5u); }'
      : '/* header */ #version 300 es\n#extension GL_EXT_clip_cull_distance : enable\nvoid main() { float n = ejs_random(5u); }';

  test('keeps directives first, orders transitive dependencies once and omits unrelated functions', () => {
    const compose = (): string => withShaderHelpers(language, source, shaderNoiseGradient, shaderRandom, shaderLattice, shaderHash);
    const code = compose();
    expect(compose()).toBe(code);
    let offset = code.indexOf(language === 'wgsl' ? 'diagnostic' : '#extension');
    expect(offset).toBeGreaterThan(0);

    for (const helper of [shaderHash, shaderRandom, shaderLattice, shaderNoiseGradient]) {
      const first = code.indexOf(helper[language]);
      expect(first).toBeGreaterThan(offset);
      expect(first).toBe(code.lastIndexOf(helper[language]));
      offset = first;
    }

    expect(code).not.toContain(shaderInsideUv.name);
    expect(code).not.toContain(shaderSnapBoundary.name);
    expect(withShaderHelpers(language, source)).toBe(source);
  });

  test('rejects collisions and bad definitions with the conflicting symbol', () => {
    const declaration = shaderHash[language];
    expect(() => withShaderHelpers(language, source, shaderHash, { ...shaderHash })).toThrow(/Conflicting.*ejs_hash/);
    expect(() => withShaderHelpers(language, declaration, shaderRandom)).toThrow(/already declares.*ejs_hash/);
    expect(() => withShaderHelpers(language, source, { ...shaderHash, name: 'wrong' })).toThrow(/function wrong/);
    expect(() => withShaderHelpers(language, source, { ...shaderHash, name: 'bad-name' })).toThrow(/bad-name/);
    expect(withShaderHelpers(language, `/* ${declaration} */\n${source}`, shaderHash)).toContain(declaration);
    const dependencies: ShaderHelper[] = [];
    const cyclic = { ...shaderHash, dependencies };
    dependencies.push(cyclic);
    expect(() => withShaderHelpers(language, source, cyclic)).toThrow(/Circular.*ejs_hash/);
  });
});

test('rejects direct GLSL macro and WGSL global collisions', () => {
  expect(() => withShaderHelpers('glsl', '#define ejs_hash 0', shaderHash)).toThrow(/already declares.*ejs_hash/);
  expect(() => withShaderHelpers('wgsl', 'var<private> ejs_hash: u32;', shaderHash)).toThrow(/already declares.*ejs_hash/);
});

test('typed shader helpers coexist with generated blocks in either user group', () => {
  const shader = new Shader({
    glsl: { fragment: withShaderHelpers('glsl', '#version 300 es\nvoid main() { float n = ejs_random(uniforms.seed); }', shaderRandom) },
    wgsl: withShaderHelpers('wgsl', 'fn example() { let n = ejs_random(uniforms.seed); }', shaderRandom),
    uniforms: { seed: UniformType.Uint },
  });
  const typeName = shader.uniformSchema!.blocks[0]!.typeName;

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
  expect(shader._resolveWgsl(1)).toBe(wgsl);
  expect(shader.getDeclaredUniforms(1)).toEqual({
    glsl: { matrices: 'mat3[4]', basis: 'mat3', uTexture: 'sampler2D', colorMap: 'sampler2D' },
    wgsl: { colorMap: 'texture_2d<f32>' },
  });
  expect(shader.getDeclaredUniforms().wgsl).toEqual({ other: 'texture_depth_2d' });
  expect(shader.detectUniformDrift(1)).toEqual({ onlyInGlsl: ['matrices', 'basis'], onlyInWgsl: [] });
});

test('WGSL directives precede default vertices, generated uniforms and helper functions', () => {
  const shader = createFilterShader({
    uniforms: { seed: UniformType.Uint },
    wgsl: withShaderHelpers(
      'wgsl',
      'enable f16; @fragment fn fragmentMain() -> @location(0) vec4f { return vec4f(ejs_random(uniforms.seed)); }',
      shaderRandom,
    ),
  });
  const result = shader._resolveWgsl(1)!;
  expect(result.startsWith('enable f16;')).toBe(true);
  expect(result).toContain('@vertex');
  expect(result).toContain('fn ejs_random');
});
