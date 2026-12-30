import { nativeModules } from './nativeHelpers';
import { maskShaderComments } from './shaderComments';

type Language = 'glsl' | 'wgsl';
type Library = Readonly<Record<string, Readonly<Record<Language, string>>>>;

/** Expand local imports once per stage. No file, network or global registry lookup. */
export const resolveShaderIncludes = (language: Language, source: string): string =>
  source.includes('#include') ? expandShaderIncludes(language, source, nativeModules) : source;

/** @internal */
export const expandShaderIncludes = (language: Language, source: string, library: Library): string => {
  const emitted = new Set<string>();
  const active: string[] = [];
  const symbols = new Map<string, string>();
  const wgsl = language === 'wgsl';

  const expand = (text: string, path: string): string => {
    const masked = maskShaderComments(text, wgsl);
    const declarations = wgsl
      ? /(?:\b(?:fn|struct|const|alias|let|override|var)\s+|\bvar\s*<[^>]+>\s*)(exo_\w+)/g
      : /(?:\b(?!return\b|else\b)\w+\s+|#\s*define\s+)(exo_\w+)(?=[;=,([\s]|$)/g;

    // Only the macro name is a declaration. Its replacement can call or alias a helper.
    const symbolsSource = wgsl ? masked : masked.replaceAll(/^([ \t]*#[ \t]*define[ \t]+\w+)[^\r\n]*/gm, '$1');

    for (const match of symbolsSource.matchAll(declarations)) {
      const name = match[1]!;
      const previous = symbols.get(name);

      if (previous && previous !== path) {
        throw new Error(`Shader symbol ${name} conflicts in ${previous} and ${path}.`);
      }

      symbols.set(name, path);
    }

    let start = 0,
      output = '',
      conditional = 0;

    for (const match of masked.matchAll(/^[^\n\r]*#(?:include|\s*(?:if|endif))[^\r\n]*/gm)) {
      const line = match[0];

      if (/^\s*#\s*if/.test(line)) {
        conditional++;
        continue;
      }

      if (/^\s*#\s*endif/.test(line)) {
        conditional--;
        continue;
      }

      const directive = /^\s*(#include[ \t]+"(exo\/[A-Za-z]\w*)")\s*$/.exec(line);
      const key = directive?.[2];
      const location = (): string => `${path}:${masked.slice(0, match.index).split('\n').length}`;

      if (!key || conditional !== 0) {
        throw new Error(`${location()}: expected an unconditional #include "exo/name", got ${line.trim()}.`);
      }

      const moduleName = key.slice(4);

      if (!Object.hasOwn(library, moduleName)) {
        throw new Error(`${location()}: unknown shader include "${key}".`);
      }

      if (active.includes(key)) {
        throw new Error(`${location()}: circular shader include ${[...active, key].join(' -> ')}.`);
      }

      const index = match.index + line.indexOf('#');
      output += text.slice(start, index);
      start = index + directive[1]!.length;

      if (!emitted.has(key)) {
        active.push(key);
        output += expand(library[moduleName]![language], key);
        active.pop();
        emitted.add(key);
      }
    }

    return output + text.slice(start);
  };

  return expand(source, language);
};
