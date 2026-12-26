// Comment/whitespace stripping for shader sources, kept free of any Node import
// so a browser test lane can compile the exact text a production build ships.
//
// WebGl2Shader text is shipped verbatim inside the bundle: neither Terser nor
// esbuild descends into a string literal, so every explanatory comment in a
// shader is payload every consumer downloads.
//
// The stripping is deliberately non-destructive - it never renames an
// identifier, reorders a statement or joins two lines. What it removes cannot
// change program meaning:
//
//  - `//` line comments and block comments (the latter replaced by a space, so
//    `a/*x*/b` cannot become the single token `ab`),
//  - leading/trailing whitespace and runs of interior whitespace,
//  - a space beside punctuation, unless both neighbours are operator characters
//    (`a - -b` must not become the decrement `a--b`, nor `> =` become `>=`),
//  - lines left empty by the above.
//
// Preprocessor lines keep their interior spaces: `#define F (x)` and
// `#define F(x)` are different macros.
//
// Line structure survives one-for-one for every line that has content, which
// is what keeps GLSL's preprocessor directives (`#version`, `#define`,
// `#ifdef`) valid - each must own its line, and `#version` must be the first
// of them.

/**
 * `//`-prefixed directives an engine expands at compile time rather than
 * comments, kept verbatim by {@link stripShaderSource}.
 */
const EXO_DIRECTIVE = /^\/\/\s*#exo-/;

const SEPARATOR = /[,;(){}[\]]/;
const OPERATOR = /[=+\-*/<>!&|?:%^~.]/;

const tightenLine = (line: string): string => {
  if (line.startsWith('#') || line.startsWith('//')) {
    return line;
  }

  let out = '';

  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') {
      const previous = out.at(-1) ?? '';
      const next = line[i + 1] ?? '';

      if (SEPARATOR.test(previous) || SEPARATOR.test(next) || OPERATOR.test(previous) !== OPERATOR.test(next)) {
        continue;
      }
    }

    out += line[i];
  }

  return out;
};

/** File extensions {@link createShaderPlugin} loads as shader source text. */
export const SHADER_EXTENSIONS: readonly string[] = ['.vert', '.frag', '.wgsl'];

/** Whether a path carries one of {@link SHADER_EXTENSIONS}. */
export const isShaderId = (id: string): boolean => SHADER_EXTENSIONS.some(extension => id.endsWith(extension));

/**
 * Removes comments and layout whitespace from GLSL or WGSL source.
 *
 * The transform is semantics-preserving: no identifier is renamed, no
 * expression rewritten, no statement reordered, and every line that still has
 * content keeps its own line. Source built at runtime rather than imported
 * from a file can be put through this to ship on the same terms as
 * `createShaderPlugin({ minify: true })` output.
 *
 * `// #exo-` directive lines are preserved - they are instructions to a shader
 * composer, not commentary.
 *
 * WGSL allows nested block comments. GLSL closes on the first terminator.
 */
export const stripShaderSource = (source: string, language: 'glsl' | 'wgsl' = 'glsl'): string => {
  const out: string[] = [];
  let depth = 0;

  for (const rawLine of source.split('\n')) {
    let line = '';

    for (let i = 0; i < rawLine.length; i++) {
      if (depth > 0) {
        if (language === 'wgsl' && rawLine[i] === '/' && rawLine[i + 1] === '*') {
          depth++;
          i++;
          continue;
        }

        if (rawLine[i] === '*' && rawLine[i + 1] === '/') {
          depth--;
          // A comment separated two tokens; a space has to keep them apart.
          line += ' ';
          i++;
        }

        continue;
      }

      if (rawLine[i] === '/' && rawLine[i + 1] === '/') {
        if (EXO_DIRECTIVE.test(rawLine.slice(i))) {
          line += rawLine.slice(i);
        }

        break;
      }

      if (rawLine[i] === '/' && rawLine[i + 1] === '*') {
        depth++;
        i++;
        continue;
      }

      line += rawLine[i];
    }

    const collapsed = tightenLine(line.replaceAll(/[ \t]+/g, ' ').trim());

    if (collapsed !== '') {
      out.push(collapsed);
    }
  }

  return out.join('\n');
};
