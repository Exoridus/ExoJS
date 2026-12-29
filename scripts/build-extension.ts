/**
 * Builds one official extension package: the `dist/esm` preserveModules tree
 * (with declarations). Invoked from inside the package directory (matching
 * the previous `rollup -c` convention): `tsx ../../scripts/build-extension.ts`.
 *
 * Bundling runs on Rolldown, reading the package-local `rolldown.config.ts`
 * for its `createExtensionBuildOptions(...)` job; declarations are a separate
 * `tsc --emitDeclarationOnly` pass against the package's `tsconfig.build.json`
 * (which overrides `paths` to point at Core's *built* declarations rather
 * than its source - see that file's comment).
 *
 * `--dev` selects the dev build (`build:dev`), without relying on a
 * cross-platform env-var-setting mechanism.
 */
import { existsSync, globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runTypeScriptCompiler } from '@codexo/exojs-config/typescript/compiler';
import { type OutputOptions, rolldown, type RolldownOptions } from 'rolldown';

import { relativeDeclarationSpecifier, rewriteModuleSpecifiers } from './lib/module-specifiers.ts';
import { writeSourceStamp } from './source-hash.ts';

const cwd = process.cwd();
process.env.EXOJS_ENV = process.argv.includes('--dev') ? 'development' : 'production';

rmSync(resolvePath(cwd, 'dist'), { recursive: true, force: true });

const { default: options }: { default: RolldownOptions } = await import(pathToFileURL(resolvePath(cwd, 'rolldown.config.ts')).href);

const bundle = await rolldown(options);
await bundle.write(options.output as OutputOptions);
await bundle.close();

const buildTsconfig = resolvePath(cwd, 'tsconfig.build.json');

if (existsSync(buildTsconfig)) {
  const { status } = runTypeScriptCompiler(
    [
      '-p',
      'tsconfig.build.json',
      '--emitDeclarationOnly',
      '--outDir',
      'dist/esm',
      '--declarationDir',
      'dist/esm',
      '--inlineSources',
      '--incremental',
      'false',
    ],
    { cwd },
  );

  if (status !== 0) {
    throw new Error(`declaration emit failed (tsc exit ${status})`);
  }

  const declarations = new Set(globSync('dist/esm/**/*.d.ts', { cwd }).map(path => resolvePath(cwd, path)));

  for (const file of declarations) {
    const source = readFileSync(file, 'utf8');
    const rewritten = rewriteModuleSpecifiers(file, source, specifier => relativeDeclarationSpecifier(file, specifier, declarations));

    if (source !== rewritten) {
      writeFileSync(file, rewritten);
    }
  }
}

writeSourceStamp(resolvePath(cwd, 'src'), resolvePath(cwd, 'dist'));
