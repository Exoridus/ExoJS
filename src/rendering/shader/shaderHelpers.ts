import { withGlslUniformDeclarations, withWgslUniformDeclarations } from '#rendering/uniforms/uniformSource';

/**
 * One native function in both languages. Declare its dependencies explicitly.
 * Keep names unique across a stage and use explicit GLSL precision qualifiers.
 * @advanced
 */
export interface ShaderHelper {
  readonly name: string;
  readonly glsl: string;
  readonly wgsl: string;
  readonly dependencies?: readonly ShaderHelper[];
}

const withoutComments = (source: string): string => source.replaceAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');

/**
 * Compose one GLSL ES 3.00 stage or WGSL module before constructing a Shader
 * or SpatialShader. Only the requested functions and their dependencies are
 * inserted, once each, in dependency-first order. No source rewriting or
 * implicit imports. Collision checks cover ordinary declarations, not macros
 * expanded by a preprocessor. Native compilation remains authoritative.
 * @advanced
 */
export const withShaderHelpers = (language: 'glsl' | 'wgsl', source: string, ...helpers: readonly ShaderHelper[]): string => {
  if (helpers.length === 0) {
    return source;
  }

  const resolved = new Map<string, ShaderHelper>();
  const visiting = new Set<ShaderHelper>();

  const visit = (helper: ShaderHelper): void => {
    if (visiting.has(helper)) {
      throw new Error(`Circular shader helper dependency at ${helper.name}.`);
    }

    if (resolved.get(helper.name) === helper) {
      return;
    }

    if (!/^[a-zA-Z_]\w*$/.test(helper.name)) {
      throw new Error(`Invalid shader helper name "${helper.name}".`);
    }

    visiting.add(helper);

    if (helper.dependencies) {
      for (const dependency of helper.dependencies) {
        visit(dependency);
      }
    }

    visiting.delete(helper);

    if (resolved.has(helper.name)) {
      throw new Error(`Conflicting shader helpers named ${helper.name}.`);
    }

    const signature = language === 'wgsl' ? /\bfn\s+(\w+)\s*\(/ : /\b\w+\s+(\w+)\s*\(/;

    if (signature.exec(withoutComments(helper[language]))?.[1] !== helper.name) {
      throw new Error(`Expected ${language} function ${helper.name} in shader helper.`);
    }

    resolved.set(helper.name, helper);
  };

  for (const helper of helpers) {
    visit(helper);
  }

  const code = withoutComments(source);
  const declarations =
    language === 'wgsl'
      ? /\b(?:fn|struct|const|override|alias|let|var)\b(?:\s*<[^>]+>\s*|\s+)(\w+)/g
      : /\b(?!return\b|else\b)\w+\s+(\w+)\s*(?=[(;=,[{])|#\s*define\s+(\w+)/g;

  for (const match of code.matchAll(declarations)) {
    const name = match[1] ?? match[2]!;

    if (resolved.has(name)) {
      throw new Error(`${language} source already declares shader helper ${name}.`);
    }
  }

  const prelude = Array.from(resolved.values(), helper => helper[language]).join('\n');

  return language === 'glsl' ? withGlslUniformDeclarations(source, prelude) : withWgslUniformDeclarations(source, prelude);
};
