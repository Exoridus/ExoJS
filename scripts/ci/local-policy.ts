import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runtimeSources } from '../lib/runtime-entries.ts';
import { GATE_GROUPS, orderGates } from './gate-groups.ts';
import { isRelatedEligible } from './related-tests.ts';
import { CHECKED_README_PATHS, isApiGenerator, LIGHTING_VISUAL_INPUTS, selectAreas, SHARED_BENCH_TOOLING_FILES } from './select-lanes.ts';

const ALL_GATES = orderGates(Object.values(GATE_GROUPS).flat());
const ALL_BROWSER = ['webgl', 'webgpu', 'lighting-visual', 'audio', 'tilemap'] as const;
const CORE_GATES = [
  'typecheck',
  'typecheck:test',
  'typecheck:workers',
  'lint',
  'lint:source-hygiene',
  'lint:file-symbols',
  'format:check',
  'docs:api:check',
  'docs:history:check',
];
const PACKAGE_GATES = ['lint', 'lint:source-hygiene', 'lint:file-symbols', 'format:check', 'docs:api:check'];
const SITE_GATES = ['typecheck:site', 'typecheck:site-scripts', 'lint:site', 'format:check'];
const CORE_WITHOUT_BROWSER = new Set([
  'src/math/Random.ts',
  'src/input/gamepadMappings.ts',
  'src/input/keyboardCodes.ts',
  'src/input/gamepadDefinitions.ts',
]);

export interface LocalPolicy {
  gates: string[];
  packageTypechecks: string[];
  unitProjects: string[];
  unitFilter?: string;
  fullUnit: boolean;
  browser: string[];
  smoke: boolean;
  bench: boolean;
  allocation: boolean;
  physicsPerf: boolean;
  needsDist: boolean;
  /** Run the dependency-free supervisor tests (`node --test`) that the unit lane starts with. */
  nodeTests: boolean;
  /** Discover affected files across the normal workspace unit inventory; uncertain changes keep it full. */
  relatedTests: boolean;
}

interface PackageManifest {
  name: string;
  /** Directory under `packages/`, which is also the package's Vitest project name. */
  directory: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const packages = (): PackageManifest[] =>
  readdirSync(resolve('packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => {
      try {
        const manifest = JSON.parse(readFileSync(resolve('packages', entry.name, 'package.json'), 'utf8')) as Omit<
          PackageManifest,
          'directory'
        >;

        return [{ ...manifest, directory: entry.name }];
      } catch {
        return [];
      }
    });

const RUNTIME_MODULE_PREFIX = '@codexo/exojs-module-';

const listSources = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const path = resolve(dir, entry.name);

        if (entry.isDirectory()) {
          return listSources(path);
        }

        return /\.tsx?$/.test(entry.name) ? [path] : [];
      })
    : [];

const packageConsumers = () => {
  const manifests = packages();
  const owners = new Map<string, string>();

  for (const manifest of manifests) {
    if (manifest.name.startsWith(RUNTIME_MODULE_PREFIX)) {
      for (const [entry, source] of Object.entries(runtimeSources)) {
        if (source.startsWith(`packages/${manifest.directory}/`)) {
          owners.set(entry, manifest.name);
        }
      }
    }
  }

  const edges = new Map<string, string[]>();

  for (const manifest of manifests) {
    const dependencies = new Set(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies }));

    for (const file of ['src', 'test'].flatMap(dir => listSources(resolve('packages', manifest.directory, dir)))) {
      for (const [, entry] of readFileSync(file, 'utf8').matchAll(/['"](@codexo\/exojs\/[\w/-]+)['"]/g)) {
        const owner = owners.get(entry!);

        if (owner) {
          dependencies.add(owner);
        }
      }
    }

    edges.set(manifest.name, [...dependencies]);
  }

  return (name: string): PackageManifest[] => {
    const selected = new Set([name]);
    let changed = true;

    while (changed) {
      changed = false;

      for (const manifest of manifests) {
        if (selected.has(manifest.name)) {
          continue;
        }

        if ((edges.get(manifest.name) ?? []).some(dependency => selected.has(dependency))) {
          selected.add(manifest.name);
          changed = true;
        }
      }
    }

    return manifests.filter(manifest => selected.has(manifest.name));
  };
};

const hasUnitProject = (manifest: PackageManifest): boolean =>
  manifest.directory.startsWith('exojs-') && existsSync(resolve('packages', manifest.directory, 'test'));

/**
 * Validation tooling that no engine, extension, example or site code reaches:
 * every importer of these files is `test/ci`, another file in this set, or an
 * entry point named in `package.json` or a workflow. A change to them can only
 * break the validation scripts and their own tests, which the tooling scope
 * runs. Deliberately absent, because something else imports them:
 * `browser-profiles.ts` and `file-progress-reporter.ts` (`vitest.config.ts`,
 * hence every test project), `bundle-size-summary.ts` and
 * `verify-esm-importmap.ts` (build and release checks), `trust.ts` (release
 * planning and release trust tests), `scripts/lib/output.ts`
 * (`verify-publish.ts`), and anything new - an
 * unlisted file under `scripts/ci/` stays global.
 */
export const CI_TOOLING_FILES: ReadonlySet<string> = new Set([
  ...[
    'affected-plan',
    'affected-probe',
    'affected-process',
    'affected-range',
    'affected-reporter',
    'affected-run',
    'affected-tests',
    'browser-probe',
    'capability',
    'gate-groups',
    'gates',
    'lanes',
    'local-lanes',
    'local-policy',
    'push-range',
    'push-scope',
    'qualify',
    'related-tests',
    'select-lanes',
    'verdict',
  ].map(name => `scripts/ci/${name}.ts`),
  'scripts/lanes.ts',
  'scripts/qualification/animation-gallery.ts',
]);

export const isCiTooling = (file: string): boolean =>
  CI_TOOLING_FILES.has(file) ||
  file.startsWith('test/ci/') ||
  file === '.husky/pre-push' ||
  file === '.husky/pre-commit' ||
  file === '.husky/commit-msg';

/** Static gates for a tooling change: scripts and tests typecheck, lint and format, plus the hygiene checks that read tracked files. */
const TOOLING_GATES = [
  'typecheck:scripts',
  'typecheck:test',
  'lint',
  'lint:source-hygiene',
  'lint:file-symbols',
  'lint:config-paths',
  'lint:js-files',
  'format:check',
];

/** Test files that import tooling outside `test/ci` must run with their tooling dependency. */
const toolingTestFilters = (file: string): string[] => {
  const filters = ['test/ci'];

  if (file === 'scripts/ci/select-lanes.ts') {
    filters.push('test/site/readme-examples');
  } else if (file === 'scripts/ci/lanes.ts') {
    filters.push('test/release/release-train');
  }

  return filters;
};

const isInfrastructureDocumentation = (file: string): boolean => /\.mdx?$/.test(file) && !/(?:^|\/)(?:dist|generated)\//.test(file);

const isGlobal = (file: string): boolean =>
  file === 'package.json' ||
  file === 'pnpm-lock.yaml' ||
  file === 'pnpm-workspace.yaml' ||
  file === 'vitest.config.ts' ||
  (((file.startsWith('scripts/ci/') && !isCiTooling(file)) || file.startsWith('.github/workflows/')) &&
    !isInfrastructureDocumentation(file)) ||
  file.startsWith('packages/exojs-config/') ||
  file.startsWith('packages/exojs-build/') ||
  file === 'packages/exojs-cli/src/commands/assetsProject.ts' ||
  /^tsconfig\..*\.json$/.test(file);

const emptyPolicy = (): LocalPolicy => ({
  gates: [],
  packageTypechecks: [],
  unitProjects: [],
  fullUnit: false,
  browser: [],
  smoke: false,
  bench: false,
  allocation: false,
  physicsPerf: false,
  needsDist: false,
  nodeTests: false,
  relatedTests: false,
});

const historyInputs = (): Set<string> => {
  const files = new Set(['document-history.lock.json']);

  if (existsSync('document-history.lock.json')) {
    try {
      const entries = JSON.parse(readFileSync('document-history.lock.json', 'utf8')) as unknown;

      if (Array.isArray(entries)) {
        for (const entry of entries as Array<{ declaration?: unknown; fixture?: unknown } | null>) {
          for (const path of [entry?.declaration, entry?.fixture]) {
            if (typeof path === 'string') {
              files.add(path.replaceAll('\\', '/'));
            }
          }
        }
      }
    } catch {
      // The history gate reports invalid lock input when the lock itself changes.
    }
  }

  return files;
};

/** Local pre-push selection. Unknown files take the complete policy; CI keeps its own authoritative matrix. */
export const selectLocalPolicy = (changedFiles: readonly string[]): LocalPolicy => {
  const files = changedFiles.filter(Boolean);
  const policy = emptyPolicy();
  const gates = new Set<string>();
  const projects = new Set<string>();
  const browsers = new Set<string>();
  let affectedPackages: ReturnType<typeof packageConsumers> | undefined;
  const typechecks = new Set<string>();
  let broad = files.length === 0;
  let siteOnlyUnits = true;
  let siteUnits = false;
  const toolingFilters = new Set<string>();
  const documents = historyInputs();

  const add = (...names: string[]): void => {
    for (const name of names) {
      gates.add(name);
    }
  };

  for (const file of files) {
    if (documents.has(file)) {
      add('docs:history:check');
    }

    if (isGlobal(file)) {
      broad = true;
      continue;
    }

    if (isCiTooling(file) || SHARED_BENCH_TOOLING_FILES.has(file)) {
      add(...TOOLING_GATES);
      projects.add('exojs');
      policy.nodeTests = true;

      for (const filter of toolingTestFilters(file)) {
        toolingFilters.add(filter);
      }

      if (SHARED_BENCH_TOOLING_FILES.has(file)) {
        policy.bench = true;
        projects.add('exojs-bench');
        toolingFilters.add('packages/exojs-bench/test');

        if (file === 'scripts/lib/validation-lock.ts') {
          add(...SITE_GATES, 'docs:api:check');
          toolingFilters.add('test/site');
          policy.needsDist = true;
        }
      }
    } else if (file === 'README.md' || CHECKED_README_PATHS.includes(file)) {
      add('format:check');
      projects.add('exojs');
      siteUnits = true;
    } else if (/\.mdx?$/.test(file) || /(^|\/)LICENSE$/.test(file)) {
      add('format:check');

      if (file.startsWith('site/src/content/')) {
        add('typecheck:guides', 'typecheck:site');
        add('format:check');
        projects.add('exojs');
        siteUnits = true;
        policy.needsDist = true;
      }
    } else if (file.startsWith('src/')) {
      siteOnlyUnits = false;
      add(...CORE_GATES);
      projects.add('exojs');

      if (/^src\/(index\.ts|renderer-sdk\.ts|extensions\/)/.test(file) || file.endsWith('/index.ts')) {
        add('typecheck:packages', 'dist:check');
        policy.needsDist = true;

        for (const manifest of packages()) {
          if (hasUnitProject(manifest)) {
            projects.add(manifest.directory);
          }
        }
      }

      if (file.startsWith('src/rendering/') || file.startsWith('src/assets/')) {
        browsers.add('webgl');
        browsers.add('webgpu');
        policy.smoke = true;
        policy.needsDist = true;

        if (file.startsWith('src/rendering/')) {
          projects.add('rendering-perf');
          policy.allocation = true;
          policy.bench = true;
        }
      } else if (!CORE_WITHOUT_BROWSER.has(file)) {
        browsers.add('webgl');
        browsers.add('webgpu');
        policy.smoke = true;
        policy.needsDist = true;
      }
    } else if (file.startsWith('packages/legacy/')) {
      // Generated forwarders: the generator check and the release tests that
      // install them next to the Core tarball are what can notice a change.
      siteOnlyUnits = false;
      add('legacy-shims:check', 'format:check');
      projects.add('exojs');
      policy.needsDist = true;
    } else if (file.startsWith('packages/')) {
      siteOnlyUnits = false;
      const packageDirectory = file.split('/')[1]!;
      let manifest: PackageManifest;

      try {
        manifest = JSON.parse(readFileSync(resolve('packages', packageDirectory, 'package.json'), 'utf8')) as PackageManifest;
      } catch {
        broad = true;
        continue;
      }

      add(...PACKAGE_GATES);

      affectedPackages ??= packageConsumers();

      for (const affected of affectedPackages(manifest.name)) {
        if (affected.scripts?.typecheck && affected.name !== '@codexo/exojs-bench') {
          typechecks.add(affected.name);
        }

        if (hasUnitProject(affected)) {
          projects.add(affected.directory);
        }
      }

      if (
        packageDirectory === 'exojs-particles' ||
        packageDirectory === 'exojs-tilemap' ||
        packageDirectory === 'exojs-tiled' ||
        packageDirectory === 'exojs-lighting' ||
        packageDirectory === 'exojs-vfx' ||
        packageDirectory === 'exojs-spatial'
      ) {
        browsers.add('webgl');
        browsers.add('webgpu');
        policy.smoke = true;
        policy.needsDist = true;
      }

      if (packageDirectory === 'exojs-particles' || (packageDirectory === 'exojs-bench' && selectAreas([file]).benchStructural)) {
        policy.bench = true;
      }

      if (packageDirectory === 'exojs-tilemap') {
        browsers.add('tilemap');
      }

      if (packageDirectory === 'exojs-pathfinding') {
        policy.allocation = true;
      }

      if (packageDirectory === 'exojs-physics') {
        policy.physicsPerf = true;
      }
    } else if (file.startsWith('examples/')) {
      add('typecheck:examples', 'examples:sync:check', 'assets:compact:check', ...SITE_GATES);
      projects.add('exojs');
      siteUnits = true;
      policy.smoke = true;
      policy.needsDist = true;

      if (LIGHTING_VISUAL_INPUTS.has(file)) {
        siteOnlyUnits = false;
        browsers.add('webgl');
        browsers.add('webgpu');
      }
    } else if (file.startsWith('site/')) {
      add(...SITE_GATES);
      policy.needsDist = true;

      if (file.startsWith('site/src/content/')) {
        add('typecheck:guides');
        projects.add('exojs');
        siteUnits = true;
      }

      if (isApiGenerator(file)) {
        add('docs:api:check');
      }

      if (file.startsWith('site/src/lib/') || isApiGenerator(file)) {
        projects.add('exojs');
        siteUnits = true;
      }

      if (file.startsWith('site/src/pages/') || file.startsWith('site/src/components/') || file === 'site/scripts/smoke-examples.ts') {
        policy.smoke = true;
      }
    } else if (file.startsWith('test/')) {
      siteOnlyUnits = false;
      add('typecheck:test', 'lint', 'format:check');
      projects.add('exojs');

      if (file.startsWith('test/rendering/')) {
        browsers.add('webgl');
        browsers.add('webgpu');
      }
    } else {
      broad = true;
    }
  }

  if (broad) {
    return {
      gates: [...ALL_GATES],
      packageTypechecks: [],
      unitProjects: [],
      fullUnit: true,
      browser: [...ALL_BROWSER],
      smoke: true,
      bench: true,
      allocation: true,
      physicsPerf: true,
      needsDist: true,
      nodeTests: true,
      relatedTests: false,
    };
  }

  if (browsers.has('webgl') || browsers.has('webgpu')) {
    browsers.add('lighting-visual');
  }

  // Native audio covers core voices as well as worklets. Reuse the hosted
  // classifier so local filtering cannot discard one of its audio inputs.
  if (selectAreas(files).audioFx) {
    browsers.add('audio');
  }

  policy.gates = orderGates([
    ...ALL_GATES.filter(name => gates.has(name)),
    ...[...gates].filter(name => !ALL_GATES.some(gate => gate === name)),
  ]);
  policy.packageTypechecks = [...typechecks].sort();
  // Runtime consumers include workspace extensions even when no package
  // manifest names a Core subpath. Vite determines which files can observe it.
  policy.unitProjects = !siteOnlyUnits && projects.size > 0 ? ['exojs*', 'rendering-perf'] : [...projects].sort();
  // Content contributes its own gates and its readers remain in the graph plan.
  const graphInputs = files.filter(file => !/\.mdx?$/.test(file) && !/(^|\/)LICENSE$/.test(file));
  policy.relatedTests = !siteOnlyUnits && projects.size > 0 && !files.some(isCiTooling) && isRelatedEligible(graphInputs);

  if (siteOnlyUnits && projects.has('exojs')) {
    policy.unitFilter = [...(siteUnits ? ['test/site'] : []), ...toolingFilters].join(' ');
  }

  policy.browser = [...browsers];

  return policy;
};

/** Renames count as a deletion plus an addition, so the vanished original path is seen. */
export const changedFilesBetween = (base: string, head: string, cwd?: string): string[] =>
  execFileSync('git', ['diff', '-z', '--name-only', '--no-renames', `${base}..${head}`], { encoding: 'utf8', cwd })
    .split('\0')
    .filter(Boolean);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option, ...args] = process.argv.slice(2);

  if (option === '--files') {
    process.stdout.write(`${JSON.stringify(selectLocalPolicy(args), null, 2)}\n`);
  } else if (option === '--needs-dist') {
    const [base, head] = args;

    try {
      process.stdout.write(`${selectLocalPolicy(base && head ? changedFilesBetween(base, head) : []).needsDist}\n`);
    } catch {
      process.stdout.write('true\n');
    }
  } else {
    throw new Error('Usage: node scripts/ci/local-policy.ts --files <paths...> | --needs-dist <base> <head>');
  }
}
