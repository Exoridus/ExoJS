/**
 * Builds the core package: `exo.esm.js`, `exo.debug.esm.js`, and the
 * preserveModules `dist/esm` tree with declarations for all public entries.
 * Rolldown bundles the JavaScript. TypeScript emits declarations from the same
 * source tree.
 * `EXOJS_ENV=development` selects the dev build (`pnpm build:dev`); `--watch`
 * runs Rolldown's watch mode instead of a single build (`pnpm build:watch`)
 * and skips declarations - they are not part of the inner dev loop this mode
 * serves, and `pnpm typecheck` already covers type correctness.
 *
 * The v0.20 distribution is ESM-only: the four prebuilt IIFE global bundles
 * (`exo.iife.js`/`exo.full.iife.js` and their minified twins) were removed with
 * v0.20. A script-tag consumer uses a module script with an import map against
 * `dist/esm` (see the migration guide).
 */
import { cpSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative as relativePath, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { codecovRollupPlugin } from '@codecov/rollup-plugin';
import { createShaderPlugin, createWorkerPlugin, createWorkletPlugin } from '@codexo/exojs-build';
import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { runTypeScriptCompiler } from '@codexo/exojs-config/typescript/compiler';
import { build as buildWorker, type BuildOptions, context as workerContext } from 'esbuild';
import { type OutputOptions, type Plugin, type PreRenderedChunk, rolldown, type RolldownOptions, watch } from 'rolldown';

import { relativeDeclarationSpecifier, rewriteModuleSpecifiers } from './lib/module-specifiers.ts';
import { copyNativeBasisNotices, verifyNativeBasisArtifacts, verifyNativeBasisBuildImports } from './lib/native-basis-artifacts.ts';
import { runtimeEntries } from './lib/runtime-entries.ts';
import { coreSourceRoots, writeSourceStamp } from './source-hash.ts';

const rootDir = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');
const watchMode = process.argv.includes('--watch');
// `--dev` (used by `build:dev`/`build:watch`) selects the dev build without
// relying on a cross-platform env-var-setting mechanism. `EXOJS_ENV` is
// still honored as a fallback for anything that invokes this script directly
// with the env var set (matching the previous `rollup -c` convention).
const buildMode = process.argv.includes('--dev') || process.env.EXOJS_ENV === 'development' ? 'development' : 'production';
const defines = createBuildDefinesFromRepo({ mode: buildMode, packageDir: rootDir });

// Activates the package-private `@codexo/exojs-source` condition in package.json#imports
// so `#*` resolves to ./src/*.ts at build time. preserveModules then rewrites the
// resolved paths to relative specifiers in the emitted ESM tree. The trailing
// standard conditions keep normal dependency resolution intact.
const sourceConditions = ['@codexo/exojs-source', 'browser', 'module', 'import', 'default'];

// The preserveModules tree emits `sources` one directory level too high
// (`../../../../src/...` escapes the repo), so consumers (e.g. Vite serving the
// site) warn about missing source files on every module. Re-anchor every
// `src/...` source to its real location relative to its map file.
const ESCAPED_SOURCE = /^(?:\.\.[\\/])+(src[\\/].*)$/;

const sourcemapPathTransform = (relativeSourcePath: string, sourcemapPath: string): string => {
  const match = ESCAPED_SOURCE.exec(relativeSourcePath);

  if (!match) {
    return relativeSourcePath;
  }

  return relativePath(dirname(sourcemapPath), resolvePath(rootDir, match[1])).replaceAll('\\', '/');
};

// Rolldown derives a preserveModules chunk name by dropping the module path's
// final extension, so `color-matrix.frag` and `color-matrix.wgsl` both want
// `color-matrix.js` and the second is disambiguated to `color-matrix2.js`.
// Rollup (the previous bundler) keeps the full basename, which is what the
// shipped `dist/esm` tree has always contained. Rebuilding the path from
// `facadeModuleId` restores that for the shader files; every other module
// keeps the default `[name]`.
const SHADER_EXTENSION = /\.(?:vert|frag|wgsl)$/;

const preservedModuleNaming = (info: PreRenderedChunk): string => {
  const id = info.facadeModuleId;

  if (id && SHADER_EXTENSION.test(id)) {
    return `${relativePath(resolvePath(rootDir, 'src'), id).replaceAll('\\', '/')}.js`;
  }

  return '[name].js';
};

// Codecov Bundle Analysis: uploads per-bundle module stats when a token is
// present (CI passes CODECOV_TOKEN via secrets: inherit). A plain local
// `pnpm build` has no token and stays fully offline.
const codecovBundlePlugin = (bundleName: string): Plugin[] =>
  // `codecovRollupPlugin` returns a Rollup plugin array. Rolldown accepts them
  // at runtime, but the two `Plugin` types are nominally distinct, so the shape
  // has to be restated rather than narrowed.
  process.env.CODECOV_TOKEN
    ? (codecovRollupPlugin({
        enableBundleAnalysis: true,
        bundleName,
        uploadToken: process.env.CODECOV_TOKEN,
        telemetry: false,
      }) as unknown as Plugin[])
    : [];

// WebGl2Shader text (`.vert`/`.frag`/`.wgsl`) ships verbatim inside the bundle -
// minification never descends into a string literal - so the outputs that
// minify get the comment-stripped variant and the readable ones keep the
// source as authored.
const shaderAndWorkletPlugins = (minify: boolean): Plugin[] => [
  createShaderPlugin({ minify }),
  createWorkletPlugin({ minify }),
  createWorkerPlugin({ minify }),
];

// No `pure_funcs`-equivalent config needed here: once `__DEV__` is replaced by
// `false`, Rolldown's own dead-code elimination already removes calls to the
// now-empty `assert`/`assertDefined` bodies together with their (provably
// pure) argument expressions, in every output including the unminified
// `modules` tree - unlike the previous Rollup+terser pipeline, which only did
// this for the minified single-file bundles and left live callsites in the
// unminified tree.

const shared = {
  cwd: rootDir,
  transform: { define: defines },
  resolve: { conditionNames: sourceConditions, mainFields: ['browser', 'module', 'main'] },
};

const basisWorkerUrls = (): Plugin => ({
  name: 'basis-worker-url',
  transform(code, id) {
    if (!/\/BasisKtx2Runtime\.(?:ts|js)$/.test(id.replaceAll('\\', '/'))) {
      return null;
    }

    return {
      // `import.meta.url` is correct for every v0.20 ESM consumer, including
      // module scripts; the former script-tag variant that derived the URL
      // from `document.currentScript` left with the IIFE bundles.
      code: code.replace(
        "import basisWorkerUrl from './basis/native/ktx2Native.worker.ts?worker&url';",
        "const basisWorkerUrl = new URL('basis/ktx2.worker.js', import.meta.url).href;",
      ),
      map: {
        version: 3,
        sources: [id],
        sourcesContent: [code],
        names: [],
        mappings: `AAAA${';AACA'.repeat(code.split('\n').length - 1)}`,
      },
    };
  },
});

// Keep the glTF module worker self-contained, including for direct ESM consumers.
const meshoptWorker: BuildOptions = {
  entryPoints: [resolvePath(rootDir, 'src/importers/gltf/meshopt/meshopt.worker.ts')],
  outfile: resolvePath(rootDir, 'dist/esm/importers/gltf/meshopt/meshopt.worker.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  conditions: ['@codexo/exojs-source'],
  define: { __DEV__: 'false' },
};

const emitBasisRuntime = async (): Promise<void> => {
  const source = resolvePath(rootDir, 'src/assets/factories/basis/native');
  const targets = ['dist/basis', 'dist/esm/assets/factories/basis'];
  const worker = await buildWorker({
    entryPoints: [resolvePath(source, 'ktx2Native.worker.ts')],
    outfile: resolvePath(rootDir, targets[0], 'ktx2.worker.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    metafile: true,
    conditions: ['@codexo/exojs-source'],
    define: { __DEV__: 'false' },
  });
  verifyNativeBasisBuildImports(worker.metafile.outputs);

  for (const target of targets) {
    const destination = resolvePath(rootDir, target);
    mkdirSync(destination, { recursive: true });
    copyNativeBasisNotices(source, destination, resolvePath(rootDir, 'LICENSE'));

    if (target !== targets[0]) {
      cpSync(resolvePath(rootDir, targets[0], 'ktx2.worker.js'), resolvePath(destination, 'ktx2.worker.js'));
    }

    verifyNativeBasisArtifacts(destination);
  }
};

const bundled = (minify: boolean): RolldownOptions => ({
  ...shared,
  input: 'src/index.ts',
  plugins: [basisWorkerUrls(), ...shaderAndWorkletPlugins(minify), ...codecovBundlePlugin('exo-esm')],
  output: { file: 'dist/exo.esm.js', format: 'es', sourcemap: true, minify },
});

const debugBundled = (minify: boolean): RolldownOptions => ({
  ...shared,
  input: 'src/debug/index.ts',
  // All `#` imports are core dependencies - mark them external so the debug
  // bundle contains only debug code and imports from @codexo/exojs at
  // runtime. (Intra-debug imports are same-directory `./` and stay bundled.)
  external: (id: string) => id.startsWith('#'),
  plugins: shaderAndWorkletPlugins(minify),
  output: {
    file: 'dist/exo.debug.esm.js',
    format: 'es',
    sourcemap: true,
    minify,
    paths: (id: string) => {
      if (!id.startsWith('#')) {
        return id;
      }

      const domain = id.slice(1).split('/')[0];

      return domain === 'core' ? '@codexo/exojs' : `@codexo/exojs/${domain}`;
    },
  },
});

const modules = (): RolldownOptions => ({
  ...shared,
  input: runtimeEntries.map(entry => entry.source),
  resolve: { conditionNames: sourceConditions, mainFields: ['module', 'browser', 'main'] },
  plugins: [
    basisWorkerUrls(),
    createShaderPlugin({ minify: true }),
    createWorkletPlugin({ minify: false }),
    createWorkerPlugin({ minify: true }),
    ...codecovBundlePlugin('exo-esm-modules'),
  ],
  output: {
    dir: 'dist/esm',
    format: 'es',
    sourcemap: true,
    preserveModules: true,
    preserveModulesRoot: 'src',
    entryFileNames: preservedModuleNaming,
    chunkFileNames: preservedModuleNaming,
    sourcemapPathTransform,
    // Rolldown's own default is 'dce-only', not off - left implicit here it
    // would silently remove the (verified side-effect-free) assert/
    // assertDefined callsites from this tree too. Explicit `false` to match
    // this tree's actual intent: intentionally unoptimized, so consumers do
    // their own tree-shaking against predictable, unmodified-beyond-
    // transpilation source.
    minify: false,
  },
});

const runJob = async (options: RolldownOptions): Promise<void> => {
  const bundle = await rolldown(options);
  await bundle.write(options.output as OutputOptions);
  await bundle.close();
};

const emitDeclarations = (): void => {
  const { status } = runTypeScriptCompiler(
    [
      '-p',
      'tsconfig.json',
      '--emitDeclarationOnly',
      '--rootDir',
      'src',
      '--declarationDir',
      'dist/esm',
      '--inlineSources',
      '--incremental',
      'false',
    ],
    { cwd: rootDir },
  );

  if (status !== 0) {
    throw new Error(`declaration emit failed (tsc exit ${status})`);
  }

  // NodeNext needs explicit extensions on relative imports. The package's
  // private #* map already points at the matching declaration in this tree.
  const declarations = new Set(globSync('dist/esm/**/*.d.ts', { cwd: rootDir }).map(path => resolvePath(rootDir, path)));

  for (const file of declarations) {
    const source = readFileSync(file, 'utf8');
    const rewritten = rewriteModuleSpecifiers(file, source, specifier => {
      if (specifier.startsWith('#') && !declarations.has(resolvePath(rootDir, 'dist/esm', `${specifier.slice(1)}.d.ts`))) {
        throw new Error(`${file}: cannot resolve "${specifier}" to a shipped declaration`);
      }

      return relativeDeclarationSpecifier(file, specifier, declarations);
    });

    if (source !== rewritten) {
      writeFileSync(file, rewritten);
    }
  }
};

if (watchMode) {
  await emitBasisRuntime();
  await (await workerContext(meshoptWorker)).watch();
  const jobs = [bundled(false), debugBundled(false), modules()];
  const watcher = watch(jobs as never);
  watcher.on('event', event => {
    if (event.code === 'BUNDLE_END') {
      void event.result.close();
    }

    if (event.code === 'ERROR') {
      console.error(event.error);
    }

    if (event.code === 'END') {
      console.log('rebuilt');
    }
  });
} else {
  const jobs = [bundled(true), debugBundled(true), modules()];

  for (const job of jobs) {
    await runJob(job);
  }

  emitDeclarations();
  await emitBasisRuntime();
  await buildWorker(meshoptWorker);
  writeSourceStamp(coreSourceRoots(rootDir), resolvePath(rootDir, 'dist'));
}
