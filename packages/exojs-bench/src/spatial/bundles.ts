import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import { build, version as esbuildVersion } from 'esbuild';

import { fingerprintProductionExecutable, readSourceStamp, sha256 } from '../shared/execution';
import { consumerFixture, profiles } from './consumerFixtures';
import { armKey, type Plan, referencePins } from './plan';
import type { Engine } from './workload';

const sources = { three: 'three', babylon: '@babylonjs/core', playcanvas: 'playcanvas' } as const;
const require = createRequire(import.meta.url);

const fileIdentity = (path: string) => {
  const bytes = readFileSync(path);

  return {
    sha256: sha256(bytes),
    bytes: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).length,
  };
};

export const freezeExo = (checkout: string, commit: string, destination: string) => {
  const source = readSourceStamp(checkout);

  if (!/^[0-9a-f]{40}$/.test(commit) || source.commit !== commit || source.dirty) {
    throw new Error('ExoJS requires a clean checkout at the full --exo-commit SHA.');
  }

  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: checkout, stdio: 'pipe' });
  const packagePath = join(checkout, 'package.json');
  const packageBytes = readFileSync(packagePath);
  const version = (JSON.parse(packageBytes.toString()) as { version: string }).version;
  const buildInfo = readFileSync(join(checkout, 'dist/esm/core/BuildInfo.js'), 'utf8');
  const compiled = /revision:\s*["']([0-9a-f]+)["']/.exec(buildInfo)?.[1];

  if (
    !compiled ||
    !commit.startsWith(compiled) ||
    !/development:\s*false/.test(buildInfo) ||
    !buildInfo.includes(JSON.stringify(version))
  ) {
    throw new Error('ExoJS dist identifies a different revision, version or development build.');
  }

  const fingerprint = fingerprintProductionExecutable(checkout);
  cpSync(join(checkout, 'dist/esm'), join(destination, 'dist/esm'), { recursive: true, errorOnExist: true, force: false });
  copyFileSync(packagePath, join(destination, 'package.json'));

  if (
    fingerprintProductionExecutable(destination) !== fingerprint ||
    sha256(readFileSync(join(destination, 'package.json'))) !== sha256(packageBytes) ||
    JSON.stringify(readSourceStamp(checkout)) !== JSON.stringify(source)
  ) {
    throw new Error('ExoJS source or executable changed while freezing the candidate.');
  }

  return {
    source,
    version,
    fingerprint,
    packageSha256: sha256(packageBytes),
    sourceStamp: sha256(readFileSync(join(checkout, 'dist/source-stamp.json'))),
  };
};

const referenceIdentity = (engine: Exclude<Engine, 'exojs'>) => {
  const name = sources[engine];
  let directory = dirname(require.resolve(name));

  while (directory !== dirname(directory)) {
    const path = join(directory, 'package.json');

    if (existsSync(path)) {
      const bytes = readFileSync(path);
      const manifest = JSON.parse(bytes.toString()) as { name: string; version: string };

      if (manifest.name === name) {
        if (manifest.version !== referencePins[engine]) {
          throw new Error(`Expected ${name}@${referencePins[engine]}, installed ${manifest.version}.`);
        }

        return { name, version: manifest.version, packageSha256: sha256(bytes) };
      }
    }

    directory = dirname(directory);
  }

  throw new Error(`Cannot resolve ${name} version.`);
};

export const buildBundles = async (out: string, plan: Plan, checkout: string | undefined, commit: string | undefined) => {
  const snapshot = join(out, 'candidate');
  const exo = plan.engines.includes('exojs') ? freezeExo(checkout!, commit!, snapshot) : null;
  const candidateEntries: Record<string, string> = {
    '@codexo/exojs': 'index.js',
    '@codexo/exojs/spatial': 'spatial/index.js',
    '@codexo/exojs/math': 'math/index.js',
    '@codexo/exojs/rendering': 'rendering/public.js',
    '@codexo/exojs/lighting/3d': 'spatial/lighting/index.js',
  };
  const buildSettings = {
    target: 'chrome130',
    minify: true,
    bundle: true,
    splitting: true,
    platform: 'browser',
    format: 'esm',
    conditions: ['production'],
    ...(plan.instrumentation === 'cpu-profile' && { keepNames: true, sourcemap: 'external' as const }),
  } as const;

  const compile = async (directory: string, contents: string, webgpu: boolean) => {
    const result = await build({
      ...buildSettings,
      conditions: [...buildSettings.conditions],
      outdir: join(out, directory),
      metafile: true,
      entryNames: 'main',
      chunkNames: 'chunks/[name]-[hash]',
      legalComments: 'eof',
      stdin: {
        contents,
        resolveDir: import.meta.dirname,
        sourcefile: 'entry.ts',
        loader: 'ts',
      },
      define: {
        'process.env.NODE_ENV': '"production"',
        __SPATIAL_WEBGPU__: String(webgpu),
        __SPATIAL_GPU_VISIBILITY__: String(plan.exoVisibility === 'gpu'),
      },
      plugins: [
        {
          name: 'frozen-candidate',
          setup: context => {
            context.onResolve({ filter: /^(?:@codexo\/exojs|@codexo\/exojs\/spatial|@codexo\/exojs\/spatial\/gpu)$/ }, args => ({
              path: join(snapshot, 'dist/esm', candidateEntries[args.path]!),
            }));
          },
        },
      ],
    });

    return Object.keys(result.metafile.outputs).map(file => {
      const full = resolve(file);

      return { path: relative(out, full).replaceAll('\\', '/'), ...fileIdentity(full) };
    });
  };

  const bundles = [];
  const consumers = [];

  for (const engine of plan.engines) {
    const identity = engine === 'exojs' ? exo! : referenceIdentity(engine);

    for (const backend of plan.backends) {
      const key = armKey(engine, backend);
      const files = await compile(
        `bundles/${key}`,
        `import { create } from './adapters/${engine}'; import { run } from './browser'; void run(create);`,
        backend === 'webgpu',
      );
      bundles.push({ key, engine, backend, identity, files });
    }

    if (plan.instrumentation === 'timing' && plan.mode === 'physical') {
      for (const profile of profiles) {
        const files = await compile(`consumers/${engine}/${profile}`, consumerFixture(engine, profile), false);
        consumers.push({ engine, profile, files });
      }
    }
  }

  return { esbuildVersion, buildSettings, bundles, consumers };
};

export type Bundles = Awaited<ReturnType<typeof buildBundles>>;
