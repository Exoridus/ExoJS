/**
 * Installed-package declaration and language-service benchmark.
 * Run after building/installing tarballs, without other benchmarks in parallel:
 * node --expose-gc scripts/qualification/exopack-types.ts --consumer /tmp/consumer --out results.json
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { AssetDiscovery, DiscoveredAsset, ResolvedAssetsConfig } from '@codexo/exojs-build';
import ts from 'typescript';

type BuildApi = typeof import('@codexo/exojs-build');

interface CompletionMeasurement {
  coldMs: number;
  warmMs: number;
  coldEntries: number;
  warmEntries: number;
  generatedPaths: number;
  heapBytesAfterCold: number;
  heapBytesAfterWarm: number;
  heapDeltaAfterCold: number;
  heapDeltaAfterWarm: number;
}

interface Measurement {
  count: number;
  declarationBytes: number;
  generationMs: number;
  unchangedRegenerationMs: number;
  unchangedTimestamp: boolean;
  oneEntryChangeRegenerationMs: number;
  compilationMs: number;
  compilationHeapBytes: number;
  compilationHeapDelta: number;
  declarationFiles: number;
  installedEngineDeclarationFiles: number;
  completions: CompletionMeasurement;
  peakRssKiB: number;
}

const collect = (): void => {
  const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;

  assert(gc, 'Run the benchmark with --expose-gc.');
  gc();
};

const keyOf = (index: number): string =>
  `textures/region-${Math.floor(index / 1000)
    .toString()
    .padStart(3, '0')}/asset-${index.toString().padStart(6, '0')}.png`;

const discoveryOf = (count: number, config: ResolvedAssetsConfig): AssetDiscovery => {
  const root = config.roots[0];

  assert(root);

  const assets: DiscoveredAsset[] = Array.from({ length: count }, (_value, index) => {
    const key = keyOf(index);

    return {
      key,
      file: join(root.root, key),
      root,
      relativePath: key,
      sourceBytes: 1024,
      type: 'texture',
      format: 'png',
      processor: 'copy',
      options: {},
      compression: 'none',
      dependencies: [],
      group: 'base',
    };
  });

  return { assets, groups: [{ name: 'base', optional: false, assets: assets.map(asset => asset.key), dependencies: [] }] };
};

const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  types: [],
  strict: true,
  skipLibCheck: false,
  noEmit: true,
  allowArbitraryExtensions: true,
};

const compile = (
  files: string[],
  consumer: string,
): Pick<
  Measurement,
  'compilationMs' | 'compilationHeapBytes' | 'compilationHeapDelta' | 'declarationFiles' | 'installedEngineDeclarationFiles'
> => {
  collect();

  const before = process.memoryUsage().heapUsed;
  const started = performance.now();
  const program = ts.createProgram(files, compilerOptions);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const compilationMs = performance.now() - started;

  assert.equal(
    diagnostics.length,
    0,
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => consumer,
      getCanonicalFileName: path => path,
      getNewLine: () => '\n',
    }),
  );

  const declarations = program.getSourceFiles().filter(file => file.isDeclarationFile);
  const engine = declarations.filter(file => file.fileName.replaceAll('\\', '/').includes('/@codexo/exojs/'));
  const installed = realpathSync(join(consumer, 'node_modules/@codexo/exojs')) + sep;

  assert(engine.length > 0, 'No installed engine declaration was resolved.');

  for (const file of engine) {
    assert(realpathSync(file.fileName).startsWith(installed), `Workspace source leaked into the consumer: ${file.fileName}`);
  }

  assert(
    program
      .getSourceFiles()
      .filter(file => !file.isDeclarationFile)
      .every(file => files.includes(file.fileName)),
    'Compilation includes an unexpected source file.',
  );
  collect();

  const heap = process.memoryUsage().heapUsed;

  return {
    compilationMs,
    compilationHeapBytes: heap,
    compilationHeapDelta: heap - before,
    declarationFiles: declarations.length,
    installedEngineDeclarationFiles: engine.length,
  };
};

const measureCompletions = (files: string[], probe: string, consumer: string, count: number): CompletionMeasurement => {
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => files,
    getScriptVersion: () => '0',
    getScriptSnapshot: path => {
      const source = ts.sys.readFile(path);

      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
    getCurrentDirectory: () => consumer,
    getCompilationSettings: () => compilerOptions,
    getDefaultLibFileName: options => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    realpath: ts.sys.realpath,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };
  const service = ts.createLanguageService(host);
  const source = readFileSync(probe, 'utf8');
  const position = source.indexOf('load("') + 'load("'.length;
  const preferences: ts.UserPreferences = {
    includeCompletionsForModuleExports: false,
    includeCompletionsWithInsertText: false,
    includePackageJsonAutoImports: 'off',
  };

  collect();

  const before = process.memoryUsage().heapUsed;

  const once = (): { ms: number; entries: number; generatedPaths: number; heap: number } => {
    const started = performance.now();
    const completion = service.getCompletionsAtPosition(probe, position, preferences);
    const ms = performance.now() - started;

    assert(completion, 'The installed Loader did not offer string path completion.');

    const generatedPaths = completion.entries.filter(entry => entry.name.startsWith('textures/region-')).length;

    assert.equal(generatedPaths, count, `Expected completion for all ${count} generated paths.`);
    collect();

    return { ms, entries: completion.entries.length, generatedPaths, heap: process.memoryUsage().heapUsed };
  };

  const cold = once();

  collect();

  const warm = once();
  const result = {
    coldMs: cold.ms,
    warmMs: warm.ms,
    coldEntries: cold.entries,
    warmEntries: warm.entries,
    generatedPaths: cold.generatedPaths,
    heapBytesAfterCold: cold.heap,
    heapBytesAfterWarm: warm.heap,
    heapDeltaAfterCold: cold.heap - before,
    heapDeltaAfterWarm: warm.heap - before,
  };

  service.dispose();

  return result;
};

const installedBuild = async (consumer: string): Promise<BuildApi> => {
  const require = createRequire(join(consumer, 'package.json'));
  const path = realpathSync(require.resolve('@codexo/exojs-build'));
  const installed = realpathSync(join(consumer, 'node_modules')) + sep;

  assert(path.startsWith(installed), 'The build API must come from an installed tarball inside the consumer.');
  assert(realpathSync(join(consumer, 'node_modules/@codexo/exojs')).startsWith(installed), 'The engine must not be a workspace symlink.');

  return (await import(pathToFileURL(path).href)) as BuildApi;
};

const measure = async (consumer: string, count: number): Promise<Measurement> => {
  const build = await installedBuild(consumer);
  const directory = mkdtempSync(join(consumer, 'exopack-types-'));

  try {
    mkdirSync(join(directory, 'assets'));

    const config = build.resolveAssetConfig(
      { assets: { root: './assets', types: { out: './assets.d.ts', strict: true, declarations: false } } },
      directory,
    );
    const discovery = discoveryOf(count, config);
    const definitions = join(directory, 'assets.d.ts');
    const consumerSource = join(directory, 'consumer.ts');
    const probe = join(directory, 'completion.ts');
    const started = performance.now();
    const generated = build.generateProjectAssetDefinitions(config, discovery);
    const generationMs = performance.now() - started;
    const timestamp = statSync(definitions).mtimeMs;
    const unchangedStarted = performance.now();
    const unchanged = build.generateProjectAssetDefinitions(config, discovery);
    const unchangedRegenerationMs = performance.now() - unchangedStarted;

    assert.equal(unchanged.changed.length, 0);
    assert.equal(statSync(definitions).mtimeMs, timestamp);
    writeFileSync(
      consumerSource,
      [
        "import type { Application } from '@codexo/exojs'; import type { LoadingQueue, LoaderScope } from '@codexo/exojs/assets'; import type { Texture } from '@codexo/exojs/rendering';",
        'declare const app: Application;',
        'declare const scope: LoaderScope;',
        'declare const dynamic: string;',
        'declare const dynamicArray: string[];',
        'declare const dynamicTemplate: `textures/${string}.png`;',
        'type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;',
        'type Expect<T extends true> = T;',
        `declare const known: ${JSON.stringify(keyOf(0))} | ${JSON.stringify(keyOf(count - 1))};`,
        `declare const mixed: ${JSON.stringify(keyOf(0))} | 'missing.png';`,
        `declare const knownArray: ReadonlyArray<${JSON.stringify(keyOf(0))} | ${JSON.stringify(keyOf(count - 1))}>;`,
        `export const first: LoadingQueue<Texture> = app.loader.load(${JSON.stringify(keyOf(0))});`,
        `export const last: LoadingQueue<Texture> = scope.load(${JSON.stringify(keyOf(count - 1))});`,
        `export const group: LoadingQueue<{ first: Texture; last: Texture }> = app.loader.load({ first: ${JSON.stringify(keyOf(0))}, last: ${JSON.stringify(keyOf(count - 1))} });`,
        `export const inferredGroup = scope.load({ first: ${JSON.stringify(keyOf(0))}, last: ${JSON.stringify(keyOf(count - 1))} });`,
        'export type ExactGroup = Expect<Equal<Awaited<typeof inferredGroup>, { first: Texture; last: Texture }>>;',
        `export const tuple: LoadingQueue<[Texture, Texture]> = app.loader.load([${JSON.stringify(keyOf(0))}, ${JSON.stringify(keyOf(count - 1))}]);`,
        `export const inferredTuple = scope.load([${JSON.stringify(keyOf(0))}, ${JSON.stringify(keyOf(count - 1))}]);`,
        'export type ExactTuple = Expect<Equal<Awaited<typeof inferredTuple>, [Texture, Texture]>>;',
        'export const array: LoadingQueue<Texture[]> = scope.load(knownArray);',
        'export const union: LoadingQueue<Texture> = app.loader.load(known);',
        "export const explicit = app.loader.load({ type: 'texture', source: dynamic });",
        '// @ts-expect-error strict mode rejects missing literals',
        "app.loader.load('missing.png');",
        '// @ts-expect-error broad strings must not bypass strict paths',
        'app.loader.load(dynamic);',
        '// @ts-expect-error scopes obey strict paths',
        'scope.load(dynamic);',
        '// @ts-expect-error strict mode rejects a missing group value',
        `app.loader.load({ first: ${JSON.stringify(keyOf(0))}, bad: 'missing.png' });`,
        '// @ts-expect-error strict mode rejects a missing tuple value',
        `scope.load([${JSON.stringify(keyOf(0))}, 'missing.png']);`,
        '// @ts-expect-error broad array entries must not bypass strict paths',
        'app.loader.load(dynamicArray);',
        '// @ts-expect-error unknown template literal paths require descriptors',
        'scope.load(dynamicTemplate);',
        '// @ts-expect-error a union containing a missing path is rejected',
        'app.loader.load(mixed);',
        '',
      ].join('\n'),
    );
    writeFileSync(probe, 'import type { Application } from "@codexo/exojs";\ndeclare const app: Application;\napp.loader.load("");\n');

    const compilation = compile([consumerSource, definitions], consumer);
    const completions = measureCompletions([probe, definitions], probe, consumer, count);
    const first = discovery.assets[0];

    assert(first);

    const changed: AssetDiscovery = { ...discovery, assets: [{ ...first, key: 'textures/replaced.png' }, ...discovery.assets.slice(1)] };
    const changedStarted = performance.now();
    const changeReport = build.generateProjectAssetDefinitions(config, changed);
    const oneEntryChangeRegenerationMs = performance.now() - changedStarted;

    assert.equal(changeReport.changed.length, 1);

    return {
      count,
      declarationBytes: generated.bytes,
      generationMs,
      unchangedRegenerationMs,
      unchangedTimestamp: true,
      oneEntryChangeRegenerationMs,
      ...compilation,
      completions,
      peakRssKiB: process.resourceUsage().maxRSS,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const argument = (name: string, fallback?: string): string => {
  const index = process.argv.indexOf(name);
  const value = index < 0 ? fallback : process.argv[index + 1];

  assert(value && !value.startsWith('--'), `Missing ${name}.`);

  return value;
};

const filename = fileURLToPath(import.meta.url);

if (process.argv[2] === '--child') {
  process.stdout.write(JSON.stringify(await measure(resolve(argument('--consumer')), Number(argument('--count')))));
} else {
  const consumer = resolve(argument('--consumer'));
  const counts = argument('--counts', '1000,10000,100000').split(',').map(Number);
  const repetitions = Number(argument('--repetitions', '3'));
  const output = resolve(argument('--out', '.workspace/exopack/types-qualification.json'));
  const samples = `${output.replace(/\.json$/, '')}.samples.jsonl`;
  const measurements: Array<Measurement & { repetition: number }> = [];

  assert(
    counts.every(count => Number.isSafeInteger(count) && count > 0 && count <= 100_000),
    'Counts must be positive integers at most 100000.',
  );
  assert(Number.isSafeInteger(repetitions) && repetitions > 0 && repetitions <= 20, 'Repetitions must be in [1, 20].');
  await installedBuild(consumer);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(
    samples,
    `${JSON.stringify({
      event: 'started',
      time: new Date().toISOString(),
      counts,
      repetitions,
      consumer,
      scriptSha256: createHash('sha256').update(readFileSync(filename)).digest('hex'),
    })}\n`,
    { flag: 'wx' },
  );

  for (let repetition = 0; repetition < repetitions; repetition++) {
    for (const count of [...counts.slice(repetition % counts.length), ...counts.slice(0, repetition % counts.length)]) {
      const child = spawnSync(process.execPath, ['--expose-gc', filename, '--child', '--consumer', consumer, '--count', String(count)], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 240_000,
      });

      if (child.status !== 0) {
        appendFileSync(
          samples,
          `${JSON.stringify({
            event: 'failure',
            count,
            repetition,
            status: child.status,
            signal: child.signal,
            stdout: child.stdout,
            stderr: child.stderr,
            error: child.error?.message,
          })}\n`,
        );
      }

      assert.equal(child.status, 0, child.stderr || String(child.error ?? 'Type benchmark child failed.'));

      const measurement = { ...(JSON.parse(child.stdout) as Measurement), repetition };

      measurements.push(measurement);
      appendFileSync(samples, `${JSON.stringify({ event: 'sample', ...measurement })}\n`);
      process.stderr.write(`Measured ${count} installed asset paths, repetition ${repetition + 1}/${repetitions}.\n`);
    }
  }

  const version = (name: string): string =>
    (JSON.parse(readFileSync(join(consumer, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version;
  const report = {
    schema: 1,
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      architecture: process.arch,
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      typescript: ts.version,
      engine: version('@codexo/exojs'),
      build: version('@codexo/exojs-build'),
      scriptSha256: createHash('sha256').update(readFileSync(filename)).digest('hex'),
      generatorSha256: createHash('sha256')
        .update(readFileSync(join(consumer, 'node_modules/@codexo/exojs-build/dist/esm/assetImports/projectAssetDefinitions.js')))
        .digest('hex'),
      engineDeclarationSha256: createHash('sha256')
        .update(readFileSync(join(consumer, 'node_modules/@codexo/exojs/dist/esm/index.d.ts')))
        .digest('hex'),
      assetLoadGroupSha256: createHash('sha256')
        .update(readFileSync(join(consumer, 'node_modules/@codexo/exojs/dist/esm/assets/assetLoadGroup.d.ts')))
        .digest('hex'),
    },
    methodology: {
      repetitions,
      counts,
      isolatedProcesses: true,
      order: 'rotated',
      declarations: 'Installed npm artifacts only; no workspace engine source, skipLibCheck:false, strict:true.',
      workload:
        'Synthetic texture discovery; flat path map with one reused resource type. No filesystem discovery, content schemas, cooking, catalog emission or network acquisition.',
      generation:
        'Actual installed generator; includes its currently eager optional catalog rendering. Unchanged generation verifies output timestamp is preserved.',
      completions:
        'TypeScript getCompletionsAtPosition at an empty Loader.load string: cold program construction and warm repeated completion. All generated entries must be returned.',
      memory:
        'Explicit collection before snapshots; compilation delta includes the retained Program; completion delta includes its LanguageService and one completion result; peak RSS includes synthetic input, generators and compiler. This measures the TypeScript service, not editor UI rendering.',
      consumerLocation: relative(process.cwd(), consumer).replaceAll('\\', '/'),
    },
    measurements,
  };

  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`Wrote installed type benchmark: ${output}\n`);
}
