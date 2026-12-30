/**
 * Structural parity between the GLSL and WGSL halves of every stock shader pair.
 *
 * The engine keeps two hand-written sources per effect rather than generating
 * one from the other, so nothing but a test stops the two from drifting apart.
 * Pixel parity catches drift only where a browser with both backends runs the
 * effect and the difference is visible; this reads the sources themselves and
 * compares what they DECLARE - uniform names and their order, texture and
 * sampler slots, the varying the fragment stage receives, and the entry points
 * the pipeline binds.
 *
 * Deliberately structural, not semantic: it does not check that the two shaders
 * compute the same thing (that is what the browser parity fixtures are for). It
 * checks that they agree on the interface the renderer binds against, which is
 * where silent drift produces a wrong-looking or outright broken second backend.
 */
import { bloomThresholdShader } from '#rendering/filters/BloomFilter';
import { blurShader } from '#rendering/filters/BlurFilter';
import { colorMatrixShader } from '#rendering/filters/ColorMatrixFilter';
import { crtShader } from '#rendering/filters/CrtFilter';
import { displacementShader } from '#rendering/filters/DisplacementFilter';
import { dropShadowShader } from '#rendering/filters/DropShadowFilter';
import { lut3dShaderSource, lutRgb1dShaderSource } from '#rendering/filters/LutFilter';
import type { AnyShader } from '#rendering/shader/Shader';
import { filterUniformGroup } from '#rendering/uniforms/uniformLayout';

// ---------------------------------------------------------------------------
// The pairs under test
// ---------------------------------------------------------------------------

const pairs: ReadonlyArray<{ readonly name: string; readonly source: AnyShader; readonly fragment: string }> = [
  { name: 'BlurFilter', source: blurShader, fragment: 'blur.frag' },
  { name: 'BloomFilter', source: bloomThresholdShader, fragment: 'bloom-threshold.frag' },
  { name: 'ColorMatrixFilter', source: colorMatrixShader, fragment: 'color-matrix.frag' },
  { name: 'CrtFilter', source: crtShader, fragment: 'crt.frag' },
  { name: "LutFilter 'rgb1d'", source: lutRgb1dShaderSource, fragment: 'lut-rgb1d.frag' },
  { name: "LutFilter '3d'", source: lut3dShaderSource, fragment: 'lut-3d.frag' },
  { name: 'DropShadowFilter', source: dropShadowShader, fragment: 'drop-shadow.frag' },
  { name: 'DisplacementFilter', source: displacementShader, fragment: 'displacement.frag' },
];

/**
 * Uniforms both languages receive automatically, bound by the filter rather
 * than by the author, and therefore excluded from the user-uniform comparison.
 */
const autoBoundNames = new Set(['uTexture', 'uSampler', 'uResolution', 'uOrientation']);

/** GLSL sampler types, which become texture bindings rather than UBO members. */
const glslSamplerTypes = new Set(['sampler2D', 'sampler2DArray', 'sampler3D', 'samplerCube']);

/** GLSL type ↔ WGSL type, for the pairs the filter uniform packer supports. */
const wgslTypeForGlsl: Readonly<Record<string, string>> = {
  float: 'f32',
  int: 'i32',
  uint: 'u32',
  vec2: 'vec2<f32>',
  vec3: 'vec3<f32>',
  vec4: 'vec4<f32>',
  ivec2: 'vec2<i32>',
  ivec3: 'vec3<i32>',
  ivec4: 'vec4<i32>',
  mat2: 'mat2x2<f32>',
  mat3: 'mat3x3<f32>',
  mat4: 'mat4x4<f32>',
  sampler2D: 'texture_2d<f32>',
};

// ---------------------------------------------------------------------------
// Source readers - regex-level, no grammar. Enough for the declarations the
// filter contract pins down, and nothing beyond them.
// ---------------------------------------------------------------------------

interface Declaration {
  readonly name: string;
  readonly type: string;
}

const stripComments = (source: string): string => source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/\/\/[^\n]*/g, '');

const matchAll = (source: string, pattern: RegExp): RegExpExecArray[] => {
  const regex = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const results: RegExpExecArray[] = [];
  let match: RegExpExecArray | null = regex.exec(source);

  while (match !== null) {
    results.push(match);
    match = regex.exec(source);
  }

  return results;
};

/** `uniform <type> <name>;` in declaration order. */
const glslUniforms = (source: string): Declaration[] =>
  matchAll(stripComments(source), /\buniform\s+(?:lowp\s+|mediump\s+|highp\s+)?(\w+)\s+(\w+)\s*;/).map(m => ({ type: m[1]!, name: m[2]! }));

/** `in <type> <name>;` / `out <type> <name>;` at file scope, in order. */
const glslStageVariables = (source: string, direction: 'in' | 'out'): Declaration[] =>
  matchAll(stripComments(source), new RegExp(`^\\s*${direction}\\s+(\\w+)\\s+(\\w+)\\s*;`, 'm')).map(m => ({ type: m[1]!, name: m[2]! }));

interface WgslBinding extends Declaration {
  readonly group: number;
  readonly binding: number;
}

/** `@group(g) @binding(b) var[<...>] name: type;`, sorted by group then binding. */
const wgslBindings = (source: string): WgslBinding[] =>
  matchAll(stripComments(source), /@group\(\s*(\d+)\s*\)\s*@binding\(\s*(\d+)\s*\)\s*var(?:<[^>]*>)?\s+(\w+)\s*:\s*([^;]+);/)
    .map(m => ({ group: Number(m[1]), binding: Number(m[2]), name: m[3]!, type: m[4]!.trim() }))
    .sort((a, b) => a.group - b.group || a.binding - b.binding);

/** Members of `struct <name> { ... }`, in declaration order. */
const wgslStructMembers = (source: string, structName: string): Declaration[] => {
  const body = new RegExp(`struct\\s+${structName}\\s*\\{([^}]*)\\}`).exec(stripComments(source));

  if (body === null) {
    return [];
  }

  return matchAll(body[1]!, /(\w+)\s*:\s*(array<[^,]+,\s*\d+>|[^,;]+)[,;]/).map(m => ({ name: m[1]!, type: m[2]!.trim() }));
};

interface WgslEntryPoint {
  readonly name: string;
  readonly parameters: ReadonlyArray<Declaration & { readonly location: number }>;
}

/** The `@vertex` / `@fragment` entry point and its `@location(n)` parameters. */
const wgslEntryPoint = (source: string, stage: 'vertex' | 'fragment'): WgslEntryPoint | null => {
  // The parameter list itself contains `)` (every `@location(n)`), so it runs
  // to the LAST `)` before the return arrow or the body.
  const match = new RegExp(`@${stage}\\s+fn\\s+(\\w+)\\s*\\(([\\s\\S]*?)\\)\\s*(?:->|\\{)`).exec(stripComments(source));

  if (match === null) {
    return null;
  }

  return {
    name: match[1]!,
    parameters: matchAll(match[2]!, /@location\(\s*(\d+)\s*\)\s*(\w+)\s*:\s*([\w<>]+)/).map(m => ({
      location: Number(m[1]),
      name: m[2]!,
      type: m[3]!,
    })),
  };
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.each(pairs)('$name shader pair', ({ source }) => {
  test('ships both languages', () => {
    // A stock filter that carried only one language would crash on the other
    // backend under `backend: 'auto'` - the whole reason the pair exists.
    expect(source.glsl).not.toBeNull();
    expect(source.wgsl).not.toBeNull();
  });

  test('binds the same entry points the pipeline asks for', () => {
    expect(wgslEntryPoint(source._resolveWgsl(1)!, 'vertex')?.name).toBe('vertexMain');
    expect(wgslEntryPoint(source._resolveWgsl(1)!, 'fragment')?.name).toBe('fragmentMain');
  });

  test('declares the same fullscreen-quad attributes on both sides', () => {
    const glslAttributes = glslStageVariables(source._resolveGlsl(true)!.vertex ?? '', 'in');
    const wgslAttributes = wgslEntryPoint(source._resolveWgsl(1)!, 'vertex')!.parameters;

    expect(glslAttributes.map(a => a.name)).toEqual(['aPosition', 'aUv']);
    expect(wgslAttributes.map(a => a.name)).toEqual(['aPosition', 'aUv']);
    // The vertex buffer layout is hard-coded: slot 0 is position, slot 1 is UV.
    expect(wgslAttributes.map(a => a.location)).toEqual([0, 1]);
    expect(wgslAttributes.map(a => wgslTypeForGlsl[glslAttributes[wgslAttributes.indexOf(a)]!.type])).toEqual(
      wgslAttributes.map(a => a.type),
    );
  });

  test('passes the same varying into the fragment stage', () => {
    const glslVarying = glslStageVariables(source.glsl!.fragment, 'in').find(v => v.name === 'vUv');
    const wgslVarying = wgslEntryPoint(source._resolveWgsl(1)!, 'fragment')!.parameters.find(p => p.name === 'vUv');

    expect(glslVarying).toBeDefined();
    expect(wgslVarying).toBeDefined();
    expect(wgslVarying!.location).toBe(0);
    expect(wgslTypeForGlsl[glslVarying!.type]).toBe(wgslVarying!.type);
  });

  test('takes the filter input through the same auto-bound slots', () => {
    const glslInput = glslUniforms(source.glsl!.fragment).find(u => u.name === 'uTexture');
    const autoBindings = wgslBindings(source._resolveWgsl(1)!).filter(b => b.group === 0);

    expect(glslInput?.type).toBe('sampler2D');
    // group 0 is the filter's own: resolution at 0, input texture at 1, its
    // sampler at 2. A source may leave out the entries it does not read.
    expect(autoBindings.find(b => b.name === 'uTexture')).toMatchObject({ binding: 1, type: 'texture_2d<f32>' });
    expect(autoBindings.find(b => b.name === 'uSampler')).toMatchObject({ binding: 2, type: 'sampler' });
    expect(autoBindings.every(b => autoBoundNames.has(b.name))).toBe(true);

    // The v-axis orientation follows at 3. A pair declares it on both sides or
    // on neither: a source that turns a directional offset the right way up on
    // one backend only is exactly the drift this file exists to catch.
    const wgslOrientation = autoBindings.find(b => b.name === 'uOrientation');
    const glslOrientation = glslUniforms(source.glsl!.fragment).find(u => u.name === 'uOrientation');

    expect(wgslOrientation === undefined).toBe(glslOrientation === undefined);

    if (wgslOrientation !== undefined) {
      expect(wgslOrientation).toMatchObject({ binding: 3, type: 'f32' });
      expect(glslOrientation!.type).toBe('float');
    }
  });

  test('generated filter blocks match the schema, native types and actual member reads', () => {
    const glsl = source._resolveGlsl(true)!.fragment;
    const wgsl = source._resolveWgsl(filterUniformGroup)!;
    const blocks = source.uniformLayout!.blocks;
    expect(blocks).toHaveLength(1);
    expect(source.detectUniformDrift(filterUniformGroup)).toEqual({ onlyInGlsl: [], onlyInWgsl: [] });

    for (const [binding, block] of blocks.entries()) {
      const { instance, typeName, members } = block;
      const body = glsl.split(`layout(std140) uniform ${typeName} {`)[1]?.split(`} ${instance};`)[0];
      expect(body, `missing std140 block ${typeName} ${instance}`).toBeDefined();
      const native = matchAll(body!, /highp (\w+) (\w+)(?:\[(\d+)\])?;/).map(([, type, name, length]) => ({
        name,
        type: length === undefined ? wgslTypeForGlsl[type!] : `array<${wgslTypeForGlsl[type!]}, ${length}>`,
      }));
      const expected = members.map(({ name, node }) => ({
        name,
        type:
          node.kind === 'leaf'
            ? node.type
            : node.kind === 'array' && node.element.kind === 'leaf'
              ? `array<${node.element.type}, ${node.length}>`
              : 'unexpected aggregate',
      }));
      expect(native, `GLSL ${typeName} layout`).toEqual(expected);
      expect(wgslStructMembers(wgsl, typeName), `WGSL ${typeName} layout`).toEqual(expected);
      expect(wgslBindings(wgsl).filter(b => b.group === filterUniformGroup && b.binding === binding)).toEqual([
        { group: filterUniformGroup, binding, name: instance, type: typeName },
      ]);

      for (const [language, code] of Object.entries({ glsl, wgsl })) {
        const reads = matchAll(stripComments(code), new RegExp(`\\b${instance}\\s*\\.\\s*(\\w+)`)).map(m => m[1]);
        expect(new Set(reads), `${language} reads of ${instance}`).toEqual(new Set(members.map(m => m.name)));
      }
    }
  });

  test('user textures and samplers follow blocks in contiguous fragment-visible pairs', () => {
    const glslTextures = glslUniforms(source.glsl!.fragment).filter(u => !autoBoundNames.has(u.name) && glslSamplerTypes.has(u.type));
    const wgsl = source._resolveWgsl(filterUniformGroup)!;
    const start = source.uniformLayout!.blocks.length;
    const bindings = wgslBindings(wgsl);
    expect(new Set(bindings.map(b => `${b.group}/${b.binding}`)).size).toBe(bindings.length);
    expect(bindings.every(b => b.group === 0 || b.group === filterUniformGroup)).toBe(true);
    expect(bindings.filter(b => b.group === filterUniformGroup && b.binding >= start)).toEqual(
      glslTextures.flatMap(({ name, type }, i) => [
        { group: filterUniformGroup, binding: start + i * 2, name, type: wgslTypeForGlsl[type] },
        { group: filterUniformGroup, binding: start + i * 2 + 1, name: `${name}Sampler`, type: 'sampler' },
      ]),
    );

    for (const { name } of glslTextures) {
      expect(stripComments(source.glsl!.fragment)).toMatch(new RegExp(`texture\\w*\\(\\s*${name}\\s*,`));
      expect(stripComments(wgsl)).toMatch(new RegExp(`textureSample\\w*\\(\\s*${name}\\s*,\\s*${name}Sampler\\s*,`));
    }
  });
});

// ---------------------------------------------------------------------------
// Coverage of the catalog itself
// ---------------------------------------------------------------------------

/**
 * File names only. These globs are deliberately not eager: the completeness
 * check compares names against the catalog above and never reads a source, so
 * the shader files stay out of this module's graph and out of reach of the
 * stub/real shader plugin wiring.
 */
const basenames = (modules: Readonly<Record<string, unknown>>): readonly string[] =>
  Object.keys(modules)
    .map(path => path.slice(path.lastIndexOf('/') + 1))
    .sort((a, b) => a.localeCompare(b));

const fragmentFiles = basenames(import.meta.glob('/src/rendering/filters/shaders/*.frag'));
const vertexFiles = basenames(import.meta.glob('/src/rendering/filters/shaders/*.vert'));
const wgslFiles = basenames(import.meta.glob('/src/rendering/filters/shaders/*.wgsl'));

const withoutExtension = (file: string): string => file.slice(0, file.lastIndexOf('.'));

const sorted = (names: readonly string[]): readonly string[] => [...names].sort((a, b) => a.localeCompare(b));

describe('the filter shader catalog', () => {
  test('covers every fragment stage the engine ships', () => {
    // A new stock filter drops its `.frag` next to the existing ones. Deriving
    // the expectation from the directory rather than from the list above is
    // what stops that filter from shipping with an unchecked WGSL half: the
    // list has to grow with the directory, or this fails.
    expect(sorted(pairs.map(pair => pair.fragment))).toEqual(fragmentFiles);
  });

  test('pairs every GLSL stage with a WGSL source of the same name', () => {
    // The shared fullscreen-quad vertex stage has no `.frag` and therefore no
    // catalog entry, but it is half of a pair like any other file here.
    expect(sorted([...fragmentFiles, ...vertexFiles].map(withoutExtension))).toEqual(wgslFiles.map(withoutExtension));
  });
});
