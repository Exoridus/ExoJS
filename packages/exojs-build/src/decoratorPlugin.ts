import { transformSync } from 'esbuild';

/** A standard-decorator syntax transform compatible with Vite and Rollup. */
export interface DecoratorPlugin {
  readonly name: string;
  readonly enforce: 'pre';
  transform(code: string, id: string): { readonly code: string; readonly map: string } | null;
}

/**
 * Lowers standard TypeScript decorators for runtimes that cannot execute
 * decorator syntax. This keeps modern decorator contexts and auto-accessor
 * initialization; it never enables legacy experimentalDecorators or metadata.
 * JSX is preserved for the application's ordinary automatic JSX transform.
 */
export const createDecoratorPlugin = (): DecoratorPlugin => ({
  name: 'exojs-standard-decorators',
  enforce: 'pre',
  transform(code, id) {
    const [file, query] = id.split('?', 2);

    if (
      file === undefined ||
      !/\.(?:[cm]?ts|tsx)$/.test(file) ||
      (query !== undefined && /(?:^|&)(?:raw|url|worker|worklet)(?:=|&|$)/.test(query)) ||
      !/(?:^|[\s;{}])@(?:[\w$]|\()/m.test(code)
    ) {
      return null;
    }

    const result = transformSync(code, {
      loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
      sourcefile: file,
      sourcemap: 'external',
      sourcesContent: true,
      target: 'esnext',
      supported: { decorators: false },
      jsx: 'preserve',
      tsconfigRaw: { compilerOptions: { experimentalDecorators: false, useDefineForClassFields: true } },
    });

    return { code: result.code, map: result.map };
  },
});
