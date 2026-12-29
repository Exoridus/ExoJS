import { INDEPENDENT_PACKAGES, LOCKSTEP_PACKAGES, RUNTIME_MODULES } from '../release/lockstep-packages.ts';

/**
 * CI lane selection - the single source of truth for which validation lanes a
 * set of changed files must trigger.
 *
 * Consumed by:
 *   - scripts/ci/lanes.ts, which the `plan` job in .github/workflows/ci.yml runs (plain
 *     `node`, no `pnpm install`); and
 *   - test/ci/select-lanes.test.ts, which asserts representative changed-file
 *     sets against `selectAreas` / `effectiveLanes`.
 *
 * Dependency-free ESM on purpose: the detector job runs this BEFORE any
 * dependency install, so it may import only dependency-free local metadata or
 * `node:` built-ins. Adding a third-party runtime import would force a `pnpm install`
 * into the always-on detector job. For the same reason the syntax has to stay
 * erasable (no enums, no parameter properties): node strips the types itself,
 * and there is no compiler in that job to fall back on.
 *
 * Background / the defect this prevents:
 * a PR touching only `packages/exojs-tilemap/**` or `packages/exojs-tiled/**`
 * used to leave `engine` false, so the unit, package-verify and browser lanes
 * were skipped while the required check still went green. The extension packages are
 * runtime engine code (their source is imported by the in-repo unit AND browser
 * tests via the vitest aliases), so a change to them must run the full engine
 * validation set - not just the docs/site lane.
 */

/** The validation areas a changed-file set maps onto. */
export interface LaneAreas {
  engine: boolean;
  site: boolean;
  audioFx: boolean;
  tilemapWorker: boolean;
  exampleCatalog: boolean;
  benchStructural: boolean;
  release: boolean;
  guides: boolean;
  siteData: boolean;
  createExoApp: boolean;
  authoredMapFixture: boolean;
}

/** The concrete CI lanes those areas enable. */
export interface EffectiveLanes {
  typecheck: boolean;
  lint: boolean;
  unit: boolean;
  coverage: boolean;
  browserWebgl2: boolean;
  browserWebgpu: boolean;
  browserFirefox: boolean;
  browserAudio: boolean;
  browserTilemapWorker: boolean;
  packageVerify: boolean;
  siteBuild: boolean;
  benchStructural: boolean;
  exampleSmoke: boolean;
  releaseDryRun: boolean;
  createExoAppVerify: boolean;
}

/** Runtime and tooling packages derive from the same dependency-free matrix as releases. */
const RUNTIME_PACKAGES = [...LOCKSTEP_PACKAGES, ...RUNTIME_MODULES, ...INDEPENDENT_PACKAGES]
  .filter(pkg => pkg.dir !== '.' && pkg.name !== 'create-exo-app')
  .map(pkg => pkg.dir.slice('packages/'.length));

/**
 * Prose and licence text, wherever it sits. No lane executes, imports, bundles
 * or typechecks it, so a change limited to these must NOT drag in the expensive
 * code lanes - it still triggers the docs/site lane via the `site` area, because
 * package and guide prose feed the generated pages.
 *
 * Depth matters, which is why the shape is an extension rather than a fixed set
 * of paths: prose lives under `scripts/`, `test/` and `packages/<pkg>/src/` too
 * (`scripts/release/RELEASING.md`, `test/perf/rendering/README.md`, the bench
 * harness reference), and each of those prefixes otherwise selects a code area.
 * Guide content keeps its own area (see `isGuidesPath`), because the unit lane
 * carries the tests that read it.
 */
const isDocPath = (file: string): boolean => /\.mdx?$/.test(file) || /(^|\/)LICENSE$/.test(file);

/** Example sources imported directly by the required native lighting captures. */
export const LIGHTING_VISUAL_INPUTS: ReadonlySet<string> = new Set([
  'examples/shared/advanced-lighting.ts',
  'examples/shared/radiance-showcase.ts',
  'examples/shared/runtime.ts',
]);

/**
 * Engine area: core runtime code, shared root tooling, and runtime-package CODE.
 * Gates the unit/coverage, package-build-and-verify and browser lanes.
 */
const isEnginePath = (file: string): boolean => {
  // The release version-coherence tests derive expectations from the root
  // CHANGELOG, so a changelog-only PR must still run the unit lane (a docs-only
  // changelog edit once skipped it and the mismatch only failed on main). It is
  // the one doc file that gates code, so it is read before the doc exemption.
  if (file === 'CHANGELOG.md') {
    return true;
  }

  if (isDocPath(file)) {
    return false;
  }

  if (LIGHTING_VISUAL_INPUTS.has(file)) {
    return true;
  }

  // Core engine source, in-repo tests (incl. the browser/perf suites that import
  // package source through the vitest aliases), and repo automation scripts.
  if (file.startsWith('src/')) {
    return true;
  }

  if (file.startsWith('test/')) {
    return true;
  }

  if (file.startsWith('scripts/') || file.startsWith('.husky/')) {
    return true;
  }

  // A workflow change can alter any lane, so revalidate everything.
  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  // Shared root build / test / type configuration.
  if (file === 'vitest.config.ts') {
    return true;
  }

  if (file.startsWith('tsconfig.') && file.endsWith('.json')) {
    return true;
  }

  // Root manifest + lockfile + workspace topology all affect the whole build.
  if (file === 'package.json' || file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml') {
    return true;
  }

  // Runtime-package CODE (source, tests, build config, manifest).
  for (const pkg of RUNTIME_PACKAGES) {
    if (file.startsWith(`packages/${pkg}/`)) {
      return true;
    }
  }

  return false;
};

/**
 * The browser-audio lane renders core voices and audio-fx worklets through a
 * real OfflineAudioContext in headless Chromium. Select it for either audio
 * implementation and the shared roots that can change how they build or test.
 * Unrelated engine changes do not require native audio rendering.
 */
const isAudioFxPath = (file: string): boolean => {
  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  if (file === 'vitest.config.ts') {
    return true;
  }

  if (file === 'package.json' || file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml') {
    return true;
  }

  if (file.startsWith('packages/exojs-config/')) {
    return true;
  }

  if (file.startsWith('packages/exojs-audio-fx/')) {
    return true;
  }

  if (file.startsWith('src/audio/') || file.startsWith('test/audio/')) {
    return true;
  }

  return false;
};

/**
 * Tilemap-worker area: the browser-tilemap-worker lane runs
 * WorkerSampledChunkSource's real-Worker round trip in headless Chromium
 * (jsdom implements neither Worker nor URL.createObjectURL). Narrow gate,
 * same reasoning as isAudioFxPath: expensive relative to its blast radius.
 */
const isTilemapWorkerPath = (file: string): boolean => {
  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  if (file === 'vitest.config.ts') {
    return true;
  }

  if (file === 'package.json' || file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml') {
    return true;
  }

  if (file.startsWith('packages/exojs-config/')) {
    return true;
  }

  if (file.startsWith('packages/exojs-tilemap/')) {
    return true;
  }

  return false;
};

/**
 * Example-catalog area: the playground catalog itself and the machinery that
 * puts it in front of a browser. Gates the example-smoke lane, which boots
 * every catalog entry in headless Chromium.
 *
 * Nothing else in CI executes an example. `typecheck:examples` compiles the
 * sources, `examples:sync:check` proves they generate deterministically, and
 * the site build only has to render the pages that link them - an
 * example whose scene throws on start passes all three and still ships a black
 * canvas.
 *
 * Narrower than `site`: the lane drives a real browser over the whole catalog,
 * so an unrelated site page or a package README must not pull it in.
 *
 * Engine and extension sources ARE in this set. They were once excluded on the
 * assumption that the browser rendering lanes cover the same runtime, but those
 * lanes exercise the engine through purpose-built suites, not through the
 * catalog: an engine change that leaves every unit and rendering test green can
 * still stop every example in a chapter from drawing, and nothing would have
 * run an example to notice.
 */
const isExampleCatalogPath = (file: string): boolean => {
  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  if (file === 'package.json' || file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml') {
    return true;
  }

  // The catalog sources, the example assets, and `examples.json` - the
  // manifest the harness iterates.
  if (file.startsWith('examples/')) {
    return true;
  }

  // Engine and extension runtime code: what the examples actually execute.
  if (file.startsWith('src/')) {
    return true;
  }

  // Published benchmark profiles are measured data: the site renders them, but
  // no example imports or executes them.
  if (file.startsWith('packages/exojs-bench/results/')) {
    return false;
  }

  if (file.startsWith('packages/')) {
    return true;
  }

  // The harness, the playground route it drives, the page the preview iframe
  // loads, and the generator that copies the catalog into the served site.
  if (
    /^site\/(?:scripts\/(?:smoke-|capture-|gallery-|verify-gallery|preview-|home-|playground-)|src\/(?:home\/|lib\/gallery-))/.test(file)
  ) {
    return true;
  }

  if (file === 'site/scripts/sync-examples-static.ts') {
    return true;
  }

  if (file === 'site/public/preview.html') {
    return true;
  }

  if (file.startsWith('site/src/components/')) {
    return true;
  }

  if (file.startsWith('site/src/pages/')) {
    return true;
  }

  return false;
};

/**
 * Root tooling the site build runs or vendors the output of: the dist builders
 * whose bundles the site serves, the freshness check `site:build` starts
 * with, and the channel contract and manifest writer under `scripts/pages/`.
 */
const SITE_BUILD_TOOLING = new Set([
  'scripts/build.ts',
  'scripts/build-extension.ts',
  'scripts/check-dist-fresh.ts',
  'scripts/dist-freshness.ts',
  'scripts/lib/validation-lock.ts',
]);

/**
 * Site area: anything that can change the generated examples site / API docs.
 * Gates the site-build lane. Mirrors (and intentionally keeps) the prior `site`
 * filter: every `packages/**` change - docs included - can affect generated docs
 * or example builds.
 */
const isSitePath = (file: string): boolean => {
  if (file.startsWith('site/')) {
    return true;
  }

  if (file.startsWith('scripts/pages/') || SITE_BUILD_TOOLING.has(file)) {
    return true;
  }

  if (file.startsWith('examples/')) {
    return true;
  }

  if (file.startsWith('packages/')) {
    return true;
  }

  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  if (file === 'tsconfig.guides.json' || file === 'tsconfig.examples.json') {
    return true;
  }

  if (file === 'package.json' || file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml') {
    return true;
  }

  return false;
};

/**
 * Classify a list of changed files into the effective validation areas.
 */
/**
 * Bench structural-gate area: the gate compares the draw/bind/upload counters the
 * rendering path submits against a committed baseline, so it has to run when
 * either side of that comparison moves - the rendering source, the harness that
 * drives it, or the baseline itself.
 *
 * Narrower than `engine` on purpose: a change to audio, assets or input cannot
 * move a draw-call count, and the gate costs a browser run.
 */
export const SHARED_BENCH_TOOLING_FILES: ReadonlySet<string> = new Set([
  'scripts/lib/process-tree.ts',
  'scripts/lib/run-command.ts',
  'scripts/lib/stop-process-tree.ps1',
  'scripts/lib/validation-lock.ts',
]);

const isBenchStructuralPath = (file: string): boolean => {
  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('src/rendering/')) {
    return true;
  }

  if (file.startsWith('packages/exojs-bench/src/') || SHARED_BENCH_TOOLING_FILES.has(file)) {
    return true;
  }

  if (file.startsWith('packages/exojs-bench/test/')) {
    return true;
  }

  if (file.startsWith('packages/exojs-bench/baselines/')) {
    return true;
  }

  if (file === 'packages/exojs-bench/package.json') {
    return true;
  }

  // The particle package owns the renderers the `particles-*` archetypes
  // measure. Without it here, a particles-only change alters exactly the
  // counters this gate guards and never runs the gate that would notice: the
  // WebGL2 particle simulation moved to a transform-feedback one, the
  // `particles-lifecycle` cell moved from 1/0/1 to 6/12/10, and the gate stayed
  // green on the merge because nothing in that PR selected this lane.
  if (file.startsWith('packages/exojs-particles/src/')) {
    return true;
  }

  if (file === 'packages/exojs-particles/package.json') {
    return true;
  }

  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  return false;
};

/**
 * Guides area: guide content itself. `test/site/guide-*.test.ts` validates
 * exactly these files but lives under `test/`, so it already runs on every
 * engine change and would otherwise never run on the content change it
 * exists to check. Gates the unit lane on its own, independent of `engine`.
 */
const isGuidesPath = (file: string): boolean => file.startsWith('site/src/content/');

/**
 * READMEs that promise complete, typechecked TypeScript examples rather than
 * caller-owned fragments. `test/site/readme-examples.test.ts` reads this list,
 * so adding a README there also routes its changes to the unit lane.
 */
export const CHECKED_README_PATHS: readonly string[] = [
  'README.md',
  ...[
    'exojs-physics',
    'exojs-particles',
    'exojs-lighting',
    'exojs-tiled',
    'exojs-ldtk',
    'exojs-aseprite',
    'exojs-audio-fx',
    'exojs-pathfinding',
    'exojs-skeleton',
    'exojs-assets',
  ].map(name => `packages/${name}/README.md`),
];

export const isApiGenerator = (file: string): boolean => /^site\/scripts\/(?:build-api|api-cache|sort-union-members)\.ts$/.test(file);

/**
 * Site-data area: the sources the remaining `test/site/**` suites read. Same
 * reasoning as `isGuidesPath` - those suites live under `test/`, so they run on
 * every engine change and would otherwise never run on the change they exist to
 * check.
 *
 *   - `site/src/lib/`                    every site suite that is not a guide
 *                                        suite imports from here (bench cards
 *                                        and profiles, playground navigation,
 *                                        URL state, the example catalog, source
 *                                        snippets, footgun diagnostics).
 *   - `examples/`                        the catalog sources and their generated
 *                                        twins, which `examples-sync` and
 *                                        `runtime-dts` read directly.
 *   - `packages/exojs-bench/results/`    the committed profiles, which
 *                                        `site/src/lib/bench-profiles` globs and
 *                                        three suites validate. The bench
 *                                        package is not a runtime package and
 *                                        the structural gate covers only `src/`,
 *                                        `test/` and `baselines/`, so a
 *                                        profile-only commit reaches no other
 *                                        area that runs a test.
 *
 *   - `packages/create-exo-app/templates/top-down/`, `.../platformer/`
 *                                        the starters that
 *                                        `test/templates/*-consumer` suites
 *                                        play end to end. The create-exo-app
 *                                        area only scaffolds and builds them, so a
 *                                        template-only change would otherwise
 *                                        never run the suite that plays it.
 *
 *   - `CHECKED_README_PATHS`             the READMEs whose complete examples
 *                                        `test/site/readme-examples` typechecks.
 *                                        Read before the prose exemption, or a
 *                                        README-only change - the one that can
 *                                        break those examples - would never run
 *                                        the suite that guards them.
 *
 * Deliberately not `site/src/pages/` or `site/src/components/`: no suite reads
 * them, and the site build already gates on the wider `site` area.
 */
const isSiteDataPath = (file: string): boolean => {
  if (CHECKED_README_PATHS.includes(file)) {
    return true;
  }

  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('site/src/lib/') || isApiGenerator(file)) {
    return true;
  }

  if (file.startsWith('examples/')) {
    return true;
  }

  if (file.startsWith('packages/exojs-bench/results/')) {
    return true;
  }

  if (/^packages\/create-exo-app\/templates\/(?:top-down|platformer)\//.test(file)) {
    return true;
  }

  return false;
};

/**
 * Authored-map fixture area: the top-down starter's map and atlas. A real
 * WebGL2 test loads and renders exactly these files, but it runs in the WebGL2
 * browser lane, which otherwise follows `engine` only; the unit lane's consumer
 * suite (see `isSiteDataPath`) proves the map imports and plays, not that it
 * draws. Gates that one browser lane and nothing else of `engine`.
 */
const isAuthoredMapFixturePath = (file: string): boolean =>
  !isDocPath(file) && file.startsWith('packages/create-exo-app/templates/top-down/public/assets/');

/**
 * create-exo-app area: the scaffolding CLI is a standalone package with no
 * engine or browser impact, so it is deliberately outside `RUNTIME_PACKAGES`
 * and outside `engine`. Gates its own verify script instead.
 */
const isCreateExoAppPath = (file: string): boolean => {
  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('.github/workflows/')) {
    return true;
  }

  if (file === 'package.json' || file === 'pnpm-lock.yaml' || file === 'pnpm-workspace.yaml') {
    return true;
  }

  if (file.startsWith('packages/create-exo-app/')) {
    return true;
  }

  return false;
};

/**
 * Release area: the release tooling and every manifest it packs. Gates the
 * release dry run, which packs the already verified production build.
 */
const isReleasePath = (file: string): boolean => {
  if (isDocPath(file)) {
    return false;
  }

  if (file.startsWith('scripts/release/')) {
    return true;
  }

  if (file === 'package.json' || file === 'pnpm-lock.yaml') {
    return true;
  }

  if (/^packages\/[^/]+\/package\.json$/.test(file)) {
    return true;
  }

  // The legacy shims are packed as they are committed; every file is release content.
  if (file.startsWith('packages/legacy/')) {
    return true;
  }

  if (file === '.github/workflows/release.yml') {
    return true;
  }

  return false;
};

export const ALL_AREAS: Readonly<LaneAreas> = {
  engine: true,
  site: true,
  audioFx: true,
  tilemapWorker: true,
  exampleCatalog: true,
  benchStructural: true,
  release: true,
  guides: true,
  siteData: true,
  createExoApp: true,
  authoredMapFixture: true,
};

/** A selector cannot prove impact outside known inputs; retain full qualification. */
export const fullValidationReason = (raw: string): string | undefined => {
  const file = raw.replaceAll('\\', '/').trim();

  if (!file || isDocPath(file)) {
    return undefined;
  }

  if (file.startsWith('.github/actions/') || ['.nvmrc', '.npmrc', '.pnpmfile.cjs', 'pnpm-workspace.yaml'].includes(file)) {
    return `Shared environment or composite action changed: ${file}`;
  }

  if (/^(?:eslint|vitest|rollup|rolldown|vite|oxlint|oxfmt)\.config\.|^tsconfig.*\.json$/.test(file)) {
    return `Shared build or test configuration changed: ${file}`;
  }

  const packageName = /^packages\/([^/]+)\//.exec(file)?.[1];

  if (packageName && ![...RUNTIME_PACKAGES, 'exojs-bench', 'exojs-assets', 'create-exo-app', 'legacy'].includes(packageName)) {
    return `Package is absent from the release/workspace classification: ${packageName}`;
  }

  const known = isEnginePath(file) || isSitePath(file) || isBenchStructuralPath(file) || isReleasePath(file) || isSiteDataPath(file);

  return known ? undefined : `Unclassified input; dependency impact is unknown: ${file}`;
};

export const selectAreas = (changedFiles: readonly string[]): LaneAreas => {
  if (changedFiles.some(file => fullValidationReason(file) !== undefined)) {
    return { ...ALL_AREAS };
  }

  let engine = false;
  let site = false;
  let audioFx = false;
  let tilemapWorker = false;
  let exampleCatalog = false;
  let benchStructural = false;
  let release = false;
  let guides = false;
  let siteData = false;
  let createExoApp = false;
  let authoredMapFixture = false;

  for (const raw of changedFiles) {
    // Normalise Windows separators and trim stray whitespace/blank entries.
    const file = String(raw).replace(/\\/g, '/').trim();

    if (file === '') {
      continue;
    }

    if (!engine && isEnginePath(file)) {
      engine = true;
    }

    if (!site && isSitePath(file)) {
      site = true;
    }

    if (!audioFx && isAudioFxPath(file)) {
      audioFx = true;
    }

    if (!tilemapWorker && isTilemapWorkerPath(file)) {
      tilemapWorker = true;
    }

    if (!exampleCatalog && isExampleCatalogPath(file)) {
      exampleCatalog = true;
    }

    if (!benchStructural && isBenchStructuralPath(file)) {
      benchStructural = true;
    }

    if (!release && isReleasePath(file)) {
      release = true;
    }

    if (!guides && isGuidesPath(file)) {
      guides = true;
    }

    if (!siteData && isSiteDataPath(file)) {
      siteData = true;
    }

    if (!createExoApp && isCreateExoAppPath(file)) {
      createExoApp = true;
    }

    if (!authoredMapFixture && isAuthoredMapFixturePath(file)) {
      authoredMapFixture = true;
    }

    if (
      engine &&
      site &&
      audioFx &&
      tilemapWorker &&
      exampleCatalog &&
      benchStructural &&
      release &&
      guides &&
      siteData &&
      createExoApp &&
      authoredMapFixture
    ) {
      break;
    }
  }

  return {
    engine,
    site,
    audioFx,
    tilemapWorker,
    exampleCatalog,
    benchStructural,
    release,
    guides,
    siteData,
    createExoApp,
    authoredMapFixture,
  };
};

/**
 * Map effective areas to the concrete CI lanes. The lane table in `lanes.ts`
 * reads these to decide what each stage's matrix contains:
 *   - typecheck + lint are ungated (always run, on every PR);
 *   - unit/coverage, package-verify and all three browser lanes gate on `engine`
 *     (all required browser rows remain blocking);
 *   - site-build gates on `site`;
 *   - the browser-audio lane gates on `audioFx` (a narrow subset of engine);
 *   - example-smoke gates on `exampleCatalog` (a narrow subset of site) and
 *     additionally waits for site-build, because it smokes that job's artifact
 *     rather than building the site a second time;
 *   - bench-structural-gate gates on `benchStructural` (rendering source, the
 *     bench harness, or the committed counter baseline);
 *   - the unit lane also gates on `guides` (guide content under
 *     `site/src/content/**`, which the `test/site/guide-*` suites validate) and
 *     on `siteData` (the sources the remaining `test/site/**` suites read);
 *   - the WebGL2 browser lane also gates on `authoredMapFixture` (the
 *     starter's authored map, which a WebGL2 test renders);
 *   - create-exo-app-verify gates on `createExoApp`, independent of `engine`
 *     (the scaffolder has no engine or browser impact of its own).
 */
export const effectiveLanes = (areas: LaneAreas): EffectiveLanes => {
  const {
    engine,
    site,
    audioFx,
    tilemapWorker,
    exampleCatalog,
    benchStructural,
    release,
    guides,
    siteData,
    createExoApp,
    authoredMapFixture,
  } = areas;

  return {
    typecheck: true,
    lint: true,
    unit: engine || guides || siteData || benchStructural,
    coverage: engine,
    browserWebgl2: engine || authoredMapFixture,
    browserWebgpu: engine,
    browserFirefox: engine,
    browserAudio: audioFx,
    browserTilemapWorker: tilemapWorker,
    packageVerify: engine,
    siteBuild: site,
    exampleSmoke: exampleCatalog,
    benchStructural,
    releaseDryRun: release,
    createExoAppVerify: createExoApp,
  };
};
