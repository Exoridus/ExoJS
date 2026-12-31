/**
 * Read-only qualification of independently built baseline/candidate distributions.
 * node --import tsx scripts/qualification/unified-vfx-bundles.ts --baseline /checkout/baseline --candidate /checkout/candidate --output /evidence/bundles
 * No build, source edit, package install or budget override is performed. Every run retains
 * raw bundles, module membership, production fingerprints and the original size-limit result.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { rolldown, VERSION as rolldownVersion } from 'rolldown';

import { runtimeAliases } from '../lib/runtime-entries.ts';
import { readSourceStamp, SOURCE_STAMP_FILE } from '../source-hash.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: process.cwd() },
    output: { type: 'string', default: '.workspace/unified-vfx-bundles' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'Usage: node --import tsx scripts/qualification/unified-vfx-bundles.ts --baseline <built checkout> [--candidate <built checkout>] [--output <new evidence directory>]',
  );
  process.exit(0);
}

if (values.baseline === undefined || process.env['EXOJS_SKIP_DIST_CHECK'] === '1') {
  throw new Error('Provide --baseline <independently built checkout>; real distribution freshness checks must remain enabled.');
}

type Arm = 'baseline' | 'candidate';
const roots: Record<Arm, string> = { baseline: realpathSync(values.baseline), candidate: realpathSync(values.candidate) };

const canonicalPath = (path: string): string => {
  const absolute = resolve(path);

  return existsSync(absolute) ? realpathSync(absolute) : join(canonicalPath(dirname(absolute)), basename(absolute));
};

const outputDirectory = canonicalPath(values.output);

if (roots.baseline === roots.candidate) {
  throw new Error('Baseline and candidate must be different, independently built checkouts.');
}

for (const checkout of Object.values(roots)) {
  const path = relative(canonicalPath(join(checkout, 'dist')), outputDirectory);

  if (path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))) {
    throw new Error('Evidence must not be written into either measured distribution.');
  }
}

if (existsSync(outputDirectory)) {
  throw new Error('This evidence directory already exists. Choose a new --output to retain every previous attempt.');
}

mkdirSync(outputDirectory, { recursive: true });

const posix = (path: string): string => path.replaceAll('\\', '/');
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const describeError = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));
const bytesReport = (bytes: Uint8Array) => ({
  bytes: bytes.byteLength,
  gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
  sha256: sha256(bytes),
});
const git = (checkout: string, args: string[]): string => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();

const fingerprint = (checkout: string) => {
  const files: Array<{ path: string; bytes: number; sha256: string }> = [];

  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);

      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile()) {
        const bytes = readFileSync(path);
        files.push({ path: posix(relative(checkout, path)), bytes: bytes.byteLength, sha256: sha256(bytes) });
      } else {
        throw new Error(`Distribution contains a nonregular entry: ${path}`);
      }
    }
  };

  visit(join(checkout, 'dist'));
  files.sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));

  return {
    sha256: sha256(files.map(file => `${file.path}\0${file.bytes}\0${file.sha256}\n`).join('')),
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    fileCount: files.length,
    files,
  };
};

interface CommandResult {
  readonly command: readonly string[];
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly error: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

const command = (cwd: string, args: readonly string[]): Promise<CommandResult> =>
  new Promise(resolveResult => {
    const child = spawn(args[0]!, args.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let error: string | null = null;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      stdout += text;
    });
    child.stderr.on('data', (text: string) => {
      stderr += text;
    });
    child.on('error', value => {
      error = describeError(value);
    });
    child.on('close', (exitCode, signal) => {
      resolveResult({ command: args, cwd, exitCode, signal, error, stdout, stderr });
    });
  });

const provenance = async (checkout: string) => {
  if (realpathSync(git(checkout, ['rev-parse', '--show-toplevel'])) !== checkout) {
    throw new Error('Each measured path must be the root of its own Git checkout.');
  }

  const freshness = await command(checkout, [process.execPath, '--import', 'tsx', 'scripts/check-dist-fresh.ts']);
  const packageBytes = readFileSync(join(checkout, 'package.json'));
  const manifest = JSON.parse(packageBytes.toString('utf8')) as Record<string, unknown>;
  const budgets = manifest['size-limit'];

  return {
    checkout,
    head: git(checkout, ['rev-parse', 'HEAD']),
    committedTree: git(checkout, ['rev-parse', 'HEAD^{tree}']),
    status: git(checkout, ['status', '--porcelain=v1', '--untracked-files=normal']),
    trackedDiffSha256: sha256(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: checkout })),
    sourceStamp: readSourceStamp(join(checkout, 'dist')),
    sourceStampFile: existsSync(join(checkout, 'dist', SOURCE_STAMP_FILE))
      ? readFileSync(join(checkout, 'dist', SOURCE_STAMP_FILE), 'utf8')
      : null,
    packageSha256: sha256(packageBytes),
    lockfileSha256: sha256(readFileSync(join(checkout, 'pnpm-lock.yaml'))),
    originalSizeBudgetConfiguration: budgets ?? null,
    sizeBudgetConfigurationSha256: sha256(JSON.stringify(budgets ?? null)),
    freshness,
    distribution: freshness.exitCode === 0 ? fingerprint(checkout) : null,
  };
};

// Freeze the Session B public runtime surface, rather than relabeling the expanded
// unified namespace as a like-for-like comparison with the old field package.
const legacyFields = [
  'GpuField',
  'DistortionField',
  'DistortionSource',
  'DistortionPass',
  'RefractionFilter',
  'FluidField',
  'FluidSource',
  'FluidObstacle',
  'FluidRenderer',
  'FeedbackField',
  'OpticalGlow',
] as const;
const ordinaryParticles = ['ParticleSystem', 'BurstSpawn', 'ApplyForce'] as const;
const ordinaryForward = ['ForwardLighting', 'PointLight', 'SpotLight', 'LitMaterial', 'NormalMap'] as const;
interface BundleCase {
  readonly arm: Arm;
  readonly name: string;
  readonly entry: string;
  readonly exports: readonly string[] | '*';
  readonly incremental: boolean;
}

const cases: BundleCase[] = [];

const add = (arm: Arm, name: string, entry: string, exports: readonly string[] | '*', withIncremental = true): void => {
  cases.push({ arm, name: `${arm}-${name}-with-core`, entry, exports, incremental: false });

  if (withIncremental) {
    cases.push({ arm, name: `${arm}-${name}-incremental`, entry, exports, incremental: true });
  }
};

for (const arm of ['baseline', 'candidate'] as const) {
  add(arm, 'core-application', 'index.js', ['Application'], false);
  add(arm, 'legacy-fields', 'vfx/index.js', legacyFields);
  add(
    arm,
    'ordinary-particles',
    existsSync(join(roots[arm], 'dist/esm/vfx/particles')) ? 'vfx/particles/ParticleSystem.js' : 'particles/index.js',
    ordinaryParticles,
  );
  add(arm, 'field', 'vfx/index.js', ['GpuField']);
  add(
    arm,
    'forward-lighting',
    existsSync(join(roots[arm], 'dist/esm/lighting/2d/index.js')) ? 'lighting/2d/index.js' : 'lighting/index.js',
    ordinaryForward,
  );
}

add('candidate', 'unified-ordinary-particles', 'vfx/index.js', ordinaryParticles);
add('candidate', 'gpu-particles-trails', 'vfx/index.js', [
  'ParticleSystem',
  'GpuParticleProgram',
  'GpuTrailParticles',
  'ParticleRenderOutput',
  'QuadParticles',
]);
add('candidate', 'composition', 'vfx/index.js', ['VisualEffect', 'EffectTimeline', 'VisualEffectSystem']);
add('candidate', 'density-medium', 'lighting/2d/index.js', ['DensityMedium']);
add('candidate', 'full-unified', 'vfx/index.js', '*');

interface ModuleEvidence {
  readonly id: string;
  readonly renderedLength: number;
  readonly renderedExports: readonly string[];
  readonly renderedCodeSha256: string | null;
}

// A consolidated build imports Core leaves directly. Include only the exact
// leaves of each flattened Core entry, never entire directories or transitive
// dependencies. A baseline build still imports those entries by filename.
const coreEntries = (checkout: string): Map<string, string> => {
  const entries = runtimeAliases(checkout);
  const names = [
    '',
    '/renderer-sdk',
    '/rendering/sdk',
    '/math',
    '/rendering',
    '/animation',
    '/assets',
    '/audio',
    '/platform',
    '/input',
    '/ui',
  ];
  const files = new Map<string, string>();

  for (const suffix of names) {
    const name = `@codexo/exojs${suffix}`;
    const file = entries[name];

    if (file) {
      files.set(file, name);

      if (existsSync(file) && entries['@codexo/exojs/rendering/sdk']) {
        for (const match of readFileSync(file, 'utf8').matchAll(/^import .* from "([.][^"]+)"/gm)) {
          const leaf = resolve(dirname(file), match[1]);
          const id = posix(relative(join(checkout, 'dist/esm'), leaf));

          if (!/^(?:animation\/3d|rendering\/3d|vfx|lighting|particles)\//.test(id)) {
            files.set(leaf, name);
          }
        }
      }
    }
  }

  return files;
};

const boundaries = { baseline: coreEntries(roots.baseline), candidate: coreEntries(roots.candidate) };

const measure = async (item: BundleCase) => {
  const checkout = roots[item.arm];
  const entryFile = join(outputDirectory, `${item.name}.entry.mjs`);
  const target = posix(join(checkout, 'dist/esm', item.entry));
  const imports = item.exports === '*' ? '* as measured' : `{ ${item.exports.join(', ')} }`;
  const retained = item.exports === '*' ? 'measured' : `{ ${item.exports.join(', ')} }`;
  // Keep the installed particle leaves in their original traversal order. The
  // direct control imports no VFX barrel or other effect implementation.
  let entry = target;

  if (item.entry === 'vfx/particles/ParticleSystem.js') {
    const barrel = join(checkout, 'dist/esm/vfx/index.js');
    const leaves = [...readFileSync(barrel, 'utf8').matchAll(/^import (\{[^}]+\}) from "(\.\/particles\/[^"]+\.js)";/gm)];
    const particleNames = new Set(
      leaves.flatMap(([, group]) =>
        group
          .slice(1, -1)
          .split(',')
          .map(name => name.trim()),
      ),
    );

    if (particleNames.size !== 58 || !ordinaryParticles.every(name => particleNames.has(name))) {
      throw new Error('Expected all 58 installed particle exports, including the three measured bindings.');
    }

    entry = posix(join(outputDirectory, `${item.name}.implementation.mjs`));
    const direct = leaves.map(([, names, path]) => `export ${names} from ${JSON.stringify(posix(resolve(dirname(barrel), path)))};`);
    writeFileSync(entry, direct.join('\n'));
  }

  const publicEntries = runtimeAliases(checkout);
  const texture = posix(publicEntries['@codexo/exojs/rendering']);
  const preamble = item.name.includes('ordinary-particles-')
    ? `import { Texture } from ${JSON.stringify(texture)};\nglobalThis.texture = Texture.empty;\n`
    : '';
  // Fix external declaration order before tree shaking. Unused imports
  // disappear because Core entries are side-effect-free, leaving the same
  // three selected particle exports and the same external dependencies.
  const orderedCore =
    item.incremental && preamble.length > 0
      ? ['', '/rendering/sdk', '/renderer-sdk', '/math']
          .map(suffix => publicEntries[`@codexo/exojs${suffix}`])
          .filter(Boolean)
          .map(file => `import ${JSON.stringify(posix(file))};\n`)
          .join('')
      : '';
  writeFileSync(
    entryFile,
    `${preamble}${orderedCore}import ${imports} from ${JSON.stringify(entry)};\nglobalThis.__exoBundleMeasurement = ${retained};\n`,
  );
  const canonicalCore = boundaries[item.arm];
  const externalized = new Set<string>();
  const warnings: Array<{ level: string; code: string | undefined; message: string }> = [];
  const build = await rolldown({
    input: entryFile,
    cwd: checkout,
    platform: 'browser',
    onLog: (level, log) => {
      warnings.push({ level, code: log.code, message: log.message });
    },
    plugins: [
      {
        name: 'exact-canonical-core-boundary',
        resolveId(source, importer) {
          if (!item.incremental || importer === undefined || (!source.startsWith('.') && !isAbsolute(source))) {
            return null;
          }

          const path = isAbsolute(source) ? resolve(source) : resolve(dirname(importer), source);
          const canonical = canonicalCore.get(path);

          if (canonical === undefined) {
            return null;
          }

          externalized.add(posix(relative(checkout, path)));

          return { id: canonical, external: true, moduleSideEffects: false };
        },
      },
    ],
  });

  try {
    const { output } = await build.generate({ format: 'es', minify: true });
    const modules: ModuleEvidence[] = [];
    const files = output.map((chunk, index) => {
      const filename = `${item.name}.${index}.${chunk.type === 'chunk' ? 'mjs' : 'asset'}`;
      const bytes = Buffer.from(chunk.type === 'chunk' ? chunk.code : chunk.source);
      writeFileSync(join(outputDirectory, filename), bytes);

      if (chunk.type === 'chunk') {
        for (const [id, info] of Object.entries(chunk.modules)) {
          if (id !== entryFile) {
            modules.push({
              id: posix(relative(checkout, id)),
              renderedLength: info.renderedLength,
              renderedExports: info.renderedExports,
              renderedCodeSha256: info.code === null ? null : sha256(info.code),
            });
          }
        }
      }

      return { filename, generatedName: chunk.fileName, kind: chunk.type, ...bytesReport(bytes) };
    });
    modules.sort((a, b) => (a.id < b.id ? -1 : Number(a.id > b.id)));

    return {
      ...item,
      status: 'measured' as const,
      externalizedCanonicalEntries: [...externalized].sort(),
      warnings,
      bytes: files.reduce((total, file) => total + file.bytes, 0),
      gzipBytes: files.reduce((total, file) => total + file.gzipBytes, 0),
      codeSha256: sha256(
        files
          .map(file => `${file.kind}\0${file.sha256}\n`)
          .sort()
          .join(''),
      ),
      files,
      moduleIds: modules.map(module => module.id),
      modules,
      retainedModuleIds: modules.filter(module => module.renderedLength > 0).map(module => module.id),
    };
  } finally {
    await build.close();
  }
};

type BundleMeasurement = Awaited<ReturnType<typeof measure>>;
type BundleResult = BundleMeasurement | (BundleCase & { readonly status: 'failed' | 'not-run'; readonly error: string });
interface Assertion {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: unknown;
}

const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, architecture: process.arch, rolldown: rolldownVersion },
  harnessSha256: sha256(readFileSync(new URL(import.meta.url))),
  interpretation: {
    incremental:
      'Only the root, renderer SDK, Core entries and their direct public leaves become external. Particle, VFX, lighting and other optional implementations remain counted.',
    bodies: 'Byte identity compares the entire flattened minified output, including the consumer and canonical external imports.',
    gzip: 'gzip level 9 per generated output; totals are summed exact bytes, not rounded KB.',
    matched:
      'legacy-fields fixes the eleven original Session B runtime exports. ordinary-particles fixes ParticleSystem/BurstSpawn/ApplyForce with Texture.empty as the shared input. Expanded full-unified is a new API closure, not a matched baseline workload.',
    budgets:
      'The unchanged checkout size-limit configuration executes independently of these exploratory bundles. A failed budget remains a failed gate.',
  },
  builds: {} as Partial<Record<Arm, Awaited<ReturnType<typeof provenance>>>>,
  failures: [] as Array<{ phase: string; arm?: Arm; error: string }>,
  bundles: [] as BundleResult[],
  assertions: [] as Assertion[],
  comparisons: [] as Array<{ baseline: string; candidate: string; bytesDelta: number; gzipBytesDelta: number }>,
  originalSizeBudgetResults: {} as Partial<Record<Arm, { invocation: CommandResult; parsed: unknown; toolVersion: unknown }>>,
  completed: false,
};

const persist = (): void => {
  writeFileSync(join(outputDirectory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
};

persist();

for (const arm of ['baseline', 'candidate'] as const) {
  try {
    report.builds[arm] = await provenance(roots[arm]);
  } catch (error: unknown) {
    report.failures.push({ phase: 'provenance', arm, error: describeError(error) });
  }

  persist();
}

for (const item of cases) {
  if (report.builds[item.arm]?.distribution === null || report.builds[item.arm]?.distribution === undefined) {
    report.bundles.push({
      ...item,
      status: 'not-run',
      error: 'The distribution failed freshness validation or could not be fingerprinted.',
    });
  } else {
    try {
      report.bundles.push(await measure(item));
    } catch (error: unknown) {
      report.bundles.push({ ...item, status: 'failed', error: describeError(error) });
    }
  }

  console.log(`${item.name}: ${report.bundles.at(-1)?.status}`);
  persist();
}

const measured = new Map(
  report.bundles.filter((item): item is BundleMeasurement => item.status === 'measured').map(item => [item.name, item]),
);

const check = (name: string, passed: boolean, detail: unknown): void => {
  report.assertions.push({ name, passed, detail });
};

const excludes = (name: string, pattern: RegExp): void => {
  const item = measured.get(name);
  const unexpected = item?.retainedModuleIds.filter(id => pattern.test(id)) ?? [];
  check(`${name}: optional isolation`, item !== undefined && unexpected.length === 0, { unexpected, pattern: pattern.source });
};

for (const arm of ['baseline', 'candidate'] as const) {
  excludes(`${arm}-core-application-with-core`, /dist\/esm\/(?:particles|vfx|lighting)\//);

  excludes(`${arm}-ordinary-particles-incremental`, /dist\/esm\/(?:math|rendering|assets|animation|audio|platform|input|ui)\//);

  for (const suffix of ['with-core', 'incremental']) {
    excludes(
      `${arm}-ordinary-particles-${suffix}`,
      /dist\/esm\/(?:vfx\/(?!particles\/)|lighting\/)|\/(?:GpuParticleProgram|ParticleGpuPopulation)\.js$/,
    );
    excludes(`${arm}-field-${suffix}`, /dist\/esm\/(?:particles|lighting)\/|\/vfx\/(?!GpuField\.js$|backendAvailability\.js$|index\.js$)/);
    excludes(`${arm}-forward-lighting-${suffix}`, /dist\/esm\/(?:particles|vfx)\/|\/DensityMedium\.js$/);
  }
}

for (const suffix of ['with-core', 'incremental']) {
  const old = measured.get(`candidate-ordinary-particles-${suffix}`);
  const current = measured.get(`candidate-unified-ordinary-particles-${suffix}`);
  const oldTree = old?.retainedModuleIds ?? [];
  const currentTree = current?.retainedModuleIds ?? [];
  check(
    `direct/unified particles ${suffix}: byte-identical bodies`,
    old !== undefined && current !== undefined && old.codeSha256 === current.codeSha256,
    { old: old?.codeSha256, unified: current?.codeSha256 },
  );
  check(
    `direct/unified particles ${suffix}: identical retained module tree`,
    old !== undefined && current !== undefined && JSON.stringify(oldTree) === JSON.stringify(currentTree),
    { old: oldTree, unified: currentTree },
  );
  check(
    `direct/unified particles ${suffix}: canonical population retained`,
    currentTree.includes('dist/esm/vfx/particles/ParticleSystem.js'),
    { path: 'dist/esm/vfx/particles/ParticleSystem.js' },
  );
  excludes(
    `candidate-unified-ordinary-particles-${suffix}`,
    /dist\/esm\/(?:vfx\/(?!particles\/)|lighting\/)|\/(?:GpuParticleProgram|ParticleGpuPopulation)\.js$/,
  );
  excludes(`candidate-density-medium-${suffix}`, /dist\/esm\/(?:particles|vfx)\//);
}

for (const item of measured.values()) {
  const allowed = [...boundaries[item.arm].keys()].map(path => posix(relative(roots[item.arm], path)));
  check(
    `${item.name}: exact external boundary`,
    item.externalizedCanonicalEntries.every(id => allowed.includes(id)),
    { externalized: item.externalizedCanonicalEntries },
  );

  if (item.arm === 'baseline') {
    const candidate = measured.get(item.name.replace('baseline-', 'candidate-'));

    if (candidate !== undefined) {
      report.comparisons.push({
        baseline: item.name,
        candidate: candidate.name,
        bytesDelta: candidate.bytes - item.bytes,
        gzipBytesDelta: candidate.gzipBytes - item.gzipBytes,
      });
    }
  }
}

const baselineBudget = report.builds.baseline?.sizeBudgetConfigurationSha256;
const candidateBudget = report.builds.candidate?.sizeBudgetConfigurationSha256;
// Pin the reviewed d2c1a5c089c6 and consolidated workloads. All 28 byte limits are unchanged.
// Any subsequent adjustment remains a failed comparison. Both original gates run below.
const domainMigration =
  baselineBudget === '6388a0227443e0956eb3fe97c170362bbc2e5b567bda026c380f93fdd8333a8d' &&
  candidateBudget === '1ba3cf80e017ac150fd51e6b94fa57e895d0a6840293512dbc6fde257474e585';
check(
  'size-budget configuration unchanged or exact domain migration',
  baselineBudget !== undefined && (baselineBudget === candidateBudget || domainMigration),
  {
    domainMigration,
    baseline: baselineBudget,
    candidate: candidateBudget,
  },
);
persist();

for (const arm of ['baseline', 'candidate'] as const) {
  if (report.builds[arm]?.distribution == null) {
    continue;
  }

  try {
    const require = createRequire(join(roots[arm], 'package.json'));
    const manifestPath = require.resolve('size-limit/package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bin: string; version: unknown };
    // Baselines before consolidation declare all boundaries directly in package.json.
    const config = existsSync(join(roots[arm], 'size-limit.config.ts')) ? ['--config', 'size-limit.config.ts'] : [];
    const invocation = await command(roots[arm], [process.execPath, resolve(dirname(manifestPath), manifest.bin), ...config, '--json']);
    writeFileSync(join(outputDirectory, `${arm}.size-limit.stdout.log`), invocation.stdout);
    writeFileSync(join(outputDirectory, `${arm}.size-limit.stderr.log`), invocation.stderr);
    let parsed: unknown = null;

    try {
      parsed = JSON.parse(invocation.stdout);
    } catch {
      /* Raw output and the original exit status remain authoritative. */
    }

    report.originalSizeBudgetResults[arm] = { invocation, parsed, toolVersion: manifest.version };
    check(`${arm}: original size-budget gate`, invocation.exitCode === 0 && invocation.error === null, {
      exitCode: invocation.exitCode,
      error: invocation.error,
    });
    const after = await provenance(roots[arm]);
    const before = report.builds[arm];
    check(
      `${arm}: measured distribution stayed fresh and unchanged`,
      after.distribution !== null &&
        after.distribution.sha256 === before?.distribution?.sha256 &&
        after.sourceStamp === before.sourceStamp &&
        after.sizeBudgetConfigurationSha256 === before.sizeBudgetConfigurationSha256,
      { before: before?.distribution?.sha256, after: after.distribution?.sha256, finalFreshness: after.freshness },
    );
  } catch (error: unknown) {
    report.failures.push({ phase: 'original-budgets-or-final-fingerprint', arm, error: describeError(error) });
  }

  persist();
}

report.completed = true;
persist();
const failed =
  report.failures.length > 0 || report.bundles.some(item => item.status !== 'measured') || report.assertions.some(item => !item.passed);
console.log(
  JSON.stringify(
    {
      report: join(outputDirectory, 'report.json'),
      passed: !failed,
      assertionsFailed: report.assertions.filter(item => !item.passed).map(item => item.name),
      bundles: [...measured.values()].map(({ name, bytes, gzipBytes }) => ({ name, bytes, gzipBytes })),
    },
    null,
    2,
  ),
);
process.exitCode = failed ? 1 : 0;
