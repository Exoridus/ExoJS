import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { ALL_AREAS, type EffectiveLanes, effectiveLanes, fullValidationReason, type LaneAreas, selectAreas } from './select-lanes.ts';

/**
 * The lane table - the single description of what CI and the pre-push hook run.
 *
 * `ci.yml` has one matrix job per stage and reads its entries from `planCi`;
 * `scripts/lanes.ts` runs the same table locally. A lane is added here and
 * nowhere else. The workflow never names a lane.
 *
 * Dependency-free and erasable TypeScript, like `select-lanes.ts`: the `plan`
 * job runs this with plain `node` before any install, so nothing outside
 * `node:` may be imported and the syntax must be type-strippable.
 */

export type Stage = 'gates' | 'test' | 'verify';

export interface Lane {
  /** Matrix entry name, also the JUnit artifact and Codecov flag. */
  id: string;
  stage: Stage;
  /** The effective lane that enables this entry; `always` runs on every event. */
  when: keyof EffectiveLanes | 'always';
  /** What the developer runs locally. */
  run: string;
  /** Replaces `run` on CI: reporters, display wrappers and environment. */
  ciRun?: string;
  /** Replaces `ciRun` when the run collects coverage (pushes to a long-lived branch). */
  coverageRun?: string;
  /** Playwright browser to install with its host dependencies, including Xvfb. */
  browser?: 'chromium' | 'firefox';
  /** Extra apt packages the runner needs. */
  apt?: readonly string[];
  /** Needs the Naga WGSL validator on PATH. */
  naga?: boolean;
  /** Needs the built dist artifact. */
  dist?: boolean;
  /** Needs a browser locally too (skipped by `lanes --quick`). */
  local?: 'browser' | 'gate';
  /** Has a dedicated hosted job and no separate local invocation. */
  ciOnly?: boolean;
  /** Lowest output mode this lane permits; useful for reportable measurements. */
  minimumOutput?: 'compact' | 'normal' | 'silent' | 'verbose';
  /** Emits `test-results/<id>.junit.xml` for the skip budget and Codecov. */
  junit?: boolean;
  /** Vitest projects selected on ordinary PRs and audited against full execution in shadow mode. */
  affectedProjects?: readonly string[];
  /** Pull requests only. */
  pullRequestOnly?: boolean;
  timeoutMinutes?: number;
}

export const laneTimeoutMinutes = (lane: Pick<Lane, 'timeoutMinutes'>): number => lane.timeoutMinutes ?? 20;

const supervisorTests = 'node --test test/ci/validation.node.ts test/ci/qualify.node.ts && ';

const junit = (id: string): string =>
  `--reporter=minimal --reporter=junit --reporter=./scripts/ci/affected-reporter.ts --outputFile.junit=./test-results/${id}.junit.xml`;

/** One row of the browser qualification matrix; `pnpm qualify` runs it. */
interface QualifiedRow {
  name: string;
  command: string;
  /** Browser profile probed before the command runs; see `scripts/ci/browser-profiles.ts`. */
  preflight?: 'chromium-webgl2' | 'chromium-webgpu' | 'firefox-webgl2' | 'firefox-webgpu';
  requires?: readonly string[];
  /** Informational rows report UNSUPPORTED HOST or FAIL without failing the job. */
  informational?: boolean;
  /** Outer deadline in minutes: how long a healthy run may take, with headroom, not a budget to grow when a run hangs. */
  timeoutMinutes: number;
  /** Runs only when the named row did not find its capability unavailable. */
  after?: string;
  env?: string;
  /** Runs under a virtual display: a headed browser on a Linux runner. */
  xvfb?: boolean;
}

const qualifiedRow = (row: QualifiedRow): string => {
  const flags = [
    `--row "${row.name}"`,
    row.informational ? '--policy informational' : '',
    row.preflight ? `--preflight ${row.preflight}` : '',
    row.requires?.length ? `--requires ${row.requires.join(',')}` : '',
    row.after ? `--after "${row.after}"` : '',
    `--timeout ${row.timeoutMinutes}`,
  ].filter(Boolean);

  return `${row.env ? `${row.env} ` : ''}${row.xvfb ? 'xvfb-run -a ' : ''}pnpm qualify ${flags.join(' ')} -- ${row.command}`;
};

// Independent required rows should all leave evidence even if one fails.
const rows = (...list: QualifiedRow[]): string => {
  const commands = list.map(row => `${qualifiedRow(row)} || qualification_status=$?`);

  return `qualification_status=0; ${commands.join('; ')}; exit "$qualification_status"`;
};

const coverageFlags =
  '--coverage.thresholds.statements=0 --coverage.thresholds.branches=0 --coverage.thresholds.functions=0 --coverage.thresholds.lines=0';

// Only the merged unit report is subject to the project-wide thresholds.
const coverageShard = (id: string, directory = 'blob'): string =>
  `--coverage --coverage.reporter=text-summary ${coverageFlags} --reporter=blob --outputFile.blob=./test-results/${directory}/${id}.json`;

const webgl2Row = (coverage: boolean): QualifiedRow => ({
  name: 'Chromium / WebGL2 Core',
  preflight: 'chromium-webgl2',
  requires: ['webgl2'],
  timeoutMinutes: coverage ? 14 : 9,
  command: `node scripts/ci/affected-run.ts --project=browser-webgl-chromium ${junit('webgl')}${coverage ? ` ${coverageShard('webgl', 'webgl-blobs')}` : ''}`,
});

const webgl2WorkloadsRow = (coverage: boolean): QualifiedRow => ({
  name: 'Chromium / WebGL2 Workloads',
  preflight: 'chromium-webgl2',
  requires: ['webgl2'],
  timeoutMinutes: coverage ? 8 : 6,
  command: `node scripts/ci/affected-run.ts --project=browser-webgl-workloads ${junit('webgl-workloads')}${coverage ? ` ${coverageShard('webgl-workloads', 'webgl-blobs')}` : ''}`,
});

const mergeWebglCoverage = qualifiedRow({
  name: 'Chromium / WebGL2 Coverage',
  timeoutMinutes: 2,
  command: `node scripts/run-tests.ts --merge-reports=test-results/webgl-blobs --coverage --coverage.reporter=lcov --coverage.reporter=text-summary ${coverageFlags} --reporter=dot`,
});

const webgl2LightingVisualRow: QualifiedRow = {
  name: 'Chromium / WebGL2 Lighting Visual',
  preflight: 'chromium-webgl2',
  requires: ['webgl2'],
  timeoutMinutes: 6,
  command: `node scripts/ci/affected-run.ts --project=browser-webgl-lighting-visual ${junit('lighting-visual')}`,
};

/** Chromium suites with no GPU contract of their own: the build output, the asset cache and core surfaces jsdom cannot host. */
const chromiumHostRows: QualifiedRow[] = [
  {
    name: 'Chromium / Build Output',
    timeoutMinutes: 3,
    command: `node scripts/ci/affected-run.ts --project=browser-build-chromium ${junit('webgl-build')}`,
  },
  {
    name: 'Chromium / Assets',
    timeoutMinutes: 3,
    command: `node scripts/ci/affected-run.ts --project=browser-assets-chromium ${junit('webgl-assets')}`,
  },
  {
    name: 'Chromium / Core Surfaces',
    timeoutMinutes: 3,
    command: `node scripts/ci/affected-run.ts --project=browser-core-chromium ${junit('webgl-core')}`,
  },
];

// Chromium's Dawn brings its own SwiftShader Vulkan implementation, which is the adapter this lane
// runs on. The runner installs no system Vulkan driver on purpose: with Mesa's lavapipe present and
// no `VK_DRIVER_FILES` pin the loader offers a second implementation and roughly half of the Core
// suite fails.
const webgpuEnv = 'EXOJS_WEBGPU_CI_HEADED=1';
const firefoxEnv = 'LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe';

export const LANES: readonly Lane[] = [
  { id: 'typecheck', stage: 'gates', when: 'typecheck', run: 'pnpm gates typecheck', local: 'gate' },
  { id: 'lint', stage: 'gates', when: 'lint', run: 'pnpm gates lint', local: 'gate' },
  { id: 'sync', stage: 'gates', when: 'always', run: 'pnpm gates sync', local: 'gate' },

  {
    id: 'unit',
    stage: 'test',
    when: 'unit',
    run: `${supervisorTests}pnpm test && pnpm test:alloc && pnpm test:physics-perf`,
    // The WGSL tests validate through Naga when it is on PATH and skip
    // otherwise; CI installs it and refuses the skip.
    // Core and the packages run on separate runners: together they need most of
    // a job's window, and nearly all of it once instrumented for coverage.
    ciRun: `${supervisorTests}EXOJS_REQUIRE_NAGA=1 pnpm test:unit:core ${junit('unit')}`,
    coverageRun: `${supervisorTests}EXOJS_REQUIRE_NAGA=1 pnpm test:unit:core ${junit('unit')} ${coverageShard('unit')}`,
    naga: true,
    junit: true,
    affectedProjects: ['exojs'],
  },
  {
    id: 'unit-packages',
    stage: 'test',
    when: 'unit',
    run: 'pnpm test:unit:packages',
    ciRun: `pnpm test:unit:packages ${junit('unit-packages')}`,
    coverageRun: `pnpm test:unit:packages ${junit('unit-packages')} ${coverageShard('unit-packages')}`,
    // The local `unit` lane already runs every project in one process.
    ciOnly: true,
    junit: true,
    affectedProjects: ['exojs-*', 'rendering-perf'],
  },
  {
    id: 'unit-perf',
    stage: 'test',
    when: 'unit',
    // Coverage can consume the whole unit job window. Keep these checks in
    // their own hosted job and in the existing sequential local unit run.
    run: 'pnpm test:alloc && pnpm test:physics-perf',
    ciRun: `pnpm test:alloc ${junit('unit-perf')} && pnpm test:physics-perf ${junit('physics-perf')}`,
    junit: true,
    ciOnly: true,
  },
  {
    id: 'webgl',
    stage: 'test',
    when: 'browserWebgl2',
    run: 'pnpm test:browser:webgl && pnpm test:browser:build && pnpm test:browser:assets && pnpm test:browser:core',
    ciRun: rows(webgl2Row(false), webgl2WorkloadsRow(false), ...chromiumHostRows),
    coverageRun:
      `(${rows(webgl2Row(true), webgl2WorkloadsRow(true), ...chromiumHostRows)}) && ` +
      `test -s test-results/webgl-blobs/webgl.json && test -s test-results/webgl-blobs/webgl-workloads.json && ${mergeWebglCoverage}`,
    browser: 'chromium',
    apt: ['ffmpeg'],
    local: 'browser',
    junit: true,
    affectedProjects: [
      'browser-webgl-chromium',
      'browser-webgl-workloads',
      'browser-build-chromium',
      'browser-assets-chromium',
      'browser-core-chromium',
    ],
    // Under instrumentation, allow 14 + 8 for WebGL, 3 x 3 for host suites and 2 for the merge.
    timeoutMinutes: 35,
  },
  {
    id: 'webgpu',
    stage: 'test',
    when: 'browserWebgpu',
    run: 'pnpm test:browser:webgpu --no-file-parallelism && pnpm test:browser:webgpu:media',
    // Local diagnostics avoid concurrent files competing for one GPU process.
    // Vitest 5 also uses one file worker in CI's headed browser pool;
    // Media is serial in its project definition. Each row gets its own
    // virtual display so one row's X server cannot outlive it into the next.
    ciRun: rows(
      {
        name: 'Chromium / WebGPU Core',
        preflight: 'chromium-webgpu',
        requires: ['webgpu-device'],
        // Every file alike takes up to 1.6 times as long on a slow runner. The
        // specs in the workloads row carry half of the suite's running time.
        timeoutMinutes: 15,
        env: webgpuEnv,
        xvfb: true,
        command: `node scripts/ci/affected-run.ts --project=browser-webgpu ${junit('webgpu')}`,
      },
      {
        name: 'Chromium / WebGPU Media',
        preflight: 'chromium-webgpu',
        requires: ['webgpu-device', 'media-frame'],
        timeoutMinutes: 6,
        env: webgpuEnv,
        xvfb: true,
        command: `node scripts/ci/affected-run.ts --project=browser-webgpu-media ${junit('webgpu-media')}`,
      },
    ),
    browser: 'chromium',
    local: 'browser',
    junit: true,
    affectedProjects: ['browser-webgpu', 'browser-webgpu-media'],
    // Core and Media retain independent row deadlines inside the existing job cap.
    timeoutMinutes: 35,
  },
  {
    id: 'webgpu-workloads',
    stage: 'test',
    when: 'browserWebgpu',
    run: 'pnpm test:browser:webgpu:workloads --no-file-parallelism',
    ciRun: rows({
      name: 'Chromium / WebGPU Workloads',
      preflight: 'chromium-webgpu',
      requires: ['webgpu-device'],
      timeoutMinutes: 15,
      env: webgpuEnv,
      xvfb: true,
      command: `node scripts/ci/affected-run.ts --project=browser-webgpu-workloads ${junit('webgpu-workloads')}`,
    }),
    browser: 'chromium',
    local: 'browser',
    junit: true,
    affectedProjects: ['browser-webgpu-workloads'],
  },
  {
    id: 'lighting-visual',
    stage: 'test',
    when: 'browserWebgl2',
    run: 'pnpm test:browser:webgl:lighting-visual && pnpm test:browser:webgpu:lighting-visual',
    ciRun: rows(
      webgl2LightingVisualRow,
      {
        name: 'Chromium / WebGPU Lighting Visual',
        preflight: 'chromium-webgpu',
        requires: ['webgpu-device'],
        timeoutMinutes: 6,
        env: webgpuEnv,
        xvfb: true,
        command: `node scripts/ci/affected-run.ts --project=browser-webgpu-lighting-visual ${junit('webgpu-lighting-visual')}`,
      },
      {
        name: 'Chromium / WebGPU Radiance Visual',
        preflight: 'chromium-webgpu',
        requires: ['webgpu-device'],
        timeoutMinutes: 6,
        env: webgpuEnv,
        xvfb: true,
        command: `node scripts/ci/affected-run.ts --project=browser-webgpu-radiance-visual ${junit('webgpu-radiance-visual')}`,
      },
    ),
    browser: 'chromium',
    local: 'browser',
    junit: true,
    affectedProjects: ['browser-webgl-lighting-visual', 'browser-webgpu-lighting-visual', 'browser-webgpu-radiance-visual'],
    // Each of the three supervised recordings can use its six-minute bound.
    // Leave room for setup and receipt collection before the job deadline.
    timeoutMinutes: 20,
  },
  {
    id: 'firefox',
    stage: 'test',
    when: 'browserFirefox',
    run: 'pnpm test:browser:webgl:firefox',
    // Firefox only exposes WebGL2 to a headed session, and only WebGL2 is a
    // blocking contract. Firefox WebGPU is informational: its adapter is probed
    // under the same virtual display first, and a host without one reports
    // UNSUPPORTED HOST in seconds instead of running the suite. Its results stay
    // out of the skip budget on purpose: they describe this runner's Firefox, not
    // the engine.
    ciRun: rows(
      {
        name: 'Firefox / WebGL2 Core',
        preflight: 'firefox-webgl2',
        requires: ['webgl2'],
        timeoutMinutes: 8,
        env: `EXOJS_FIREFOX_CI_HEADED=1 ${firefoxEnv}`,
        xvfb: true,
        command: `node scripts/ci/affected-run.ts --project=browser-webgl-firefox ${junit('firefox')}`,
      },
      {
        name: 'Firefox / WebGPU Core',
        preflight: 'firefox-webgpu',
        requires: ['webgpu-device'],
        informational: true,
        timeoutMinutes: 10,
        env: firefoxEnv,
        xvfb: true,
        command: 'pnpm test:browser:webgpu:firefox',
      },
      {
        name: 'Firefox / WebGPU Media',
        preflight: 'firefox-webgpu',
        requires: ['webgpu-device', 'media-frame'],
        informational: true,
        after: 'Firefox / WebGPU Core',
        timeoutMinutes: 5,
        env: firefoxEnv,
        xvfb: true,
        command: 'pnpm test:browser:webgpu:firefox:media',
      },
      {
        name: 'Firefox / WebGPU Isolated Specs',
        preflight: 'firefox-webgpu',
        requires: ['webgpu-device'],
        informational: true,
        after: 'Firefox / WebGPU Core',
        timeoutMinutes: 4,
        env: firefoxEnv,
        xvfb: true,
        command: 'pnpm test:browser:webgpu:firefox:isolated',
      },
    ),
    browser: 'firefox',
    apt: ['pulseaudio', 'pulseaudio-utils'],
    local: 'browser',
    ciOnly: true,
    junit: true,
    affectedProjects: ['browser-webgl-firefox'],
    timeoutMinutes: 30,
  },
  {
    id: 'firefox-workloads',
    stage: 'test',
    when: 'browserFirefox',
    run: 'pnpm test:browser:webgl:firefox:workloads',
    ciRun: rows({
      name: 'Firefox / WebGL2 Workloads',
      preflight: 'firefox-webgl2',
      requires: ['webgl2'],
      timeoutMinutes: 8,
      env: `EXOJS_FIREFOX_CI_HEADED=1 ${firefoxEnv}`,
      xvfb: true,
      command: `node scripts/ci/affected-run.ts --project=browser-webgl-firefox-workloads ${junit('firefox-workloads')}`,
    }),
    browser: 'firefox',
    apt: ['pulseaudio', 'pulseaudio-utils'],
    local: 'browser',
    ciOnly: true,
    junit: true,
    affectedProjects: ['browser-webgl-firefox-workloads'],
  },
  {
    id: 'audio',
    stage: 'test',
    when: 'browserAudio',
    run: 'pnpm test:browser:audio',
    ciRun: rows({
      name: 'Chromium / Audio Worklets',
      timeoutMinutes: 8,
      command: `node scripts/ci/affected-run.ts --project=browser-audio-chromium ${junit('audio')}`,
    }),
    browser: 'chromium',
    local: 'browser',
    junit: true,
    affectedProjects: ['browser-audio-chromium'],
  },
  {
    id: 'tilemap',
    stage: 'test',
    when: 'browserTilemapWorker',
    run: 'pnpm test:browser:tilemap',
    ciRun: rows({
      name: 'Chromium / Tilemap Worker',
      timeoutMinutes: 8,
      command: `node scripts/ci/affected-run.ts --project=browser-tilemap-chromium ${junit('tilemap')}`,
    }),
    browser: 'chromium',
    local: 'browser',
    junit: true,
    affectedProjects: ['browser-tilemap-chromium'],
  },
  {
    id: 'bench',
    stage: 'test',
    when: 'benchStructural',
    // The harness typecheck needs the competitor libraries (the adapters are
    // typed against them, which is what catches an upstream API change on a
    // version bump), so it lives here, path-gated, rather than in
    // `typecheck:packages`. The harness's unit tests need none of them and run
    // in the ordinary `test` project list.
    run: 'pnpm typecheck:bench && pnpm gate:bench:structural && pnpm test:bench:browser',
    ciRun: `pnpm typecheck:bench && ${qualifiedRow({ name: 'Chromium / Bench Structural', timeoutMinutes: 25, command: 'pnpm gate:bench:structural' })} && ${qualifiedRow({ name: 'Chromium / Bench Browser Tests', timeoutMinutes: 4, command: 'pnpm test:bench:browser' })}`,
    browser: 'chromium',
    local: 'browser',
    minimumOutput: 'compact',
    timeoutMinutes: 30,
  },

  {
    id: 'package',
    stage: 'verify',
    when: 'packageVerify',
    // The external consumer installs the packed tarballs into a project outside
    // the repository, so a public API or runtime change is proven against what
    // npm would ship, not only against the source tree.
    run: 'pnpm size && pnpm size:summary && pnpm verify:exports && pnpm verify:declaration-imports && pnpm verify:declaration-semantics && node --import tsx scripts/verify-package-surface.ts && pnpm verify:lockstep && pnpm verify:release-matrix && pnpm verify:publish && pnpm verify:external-consumers',
    dist: true,
  },
  {
    id: 'release',
    stage: 'verify',
    when: 'releaseDryRun',
    // Verify the exact tarballs from the qualified production tree.
    run: 'pnpm release prepare --skip-zip',
    dist: true,
    pullRequestOnly: true,
    minimumOutput: 'normal',
  },
  {
    id: 'create-exo-app',
    stage: 'verify',
    when: 'createExoAppVerify',
    run: 'pnpm verify:create-exo-app',
    // The real-consumer step packs the built engine packages and installs them
    // into each generated project, so this lane needs the dist trees. They come
    // from the authoritative build job rather than from a build hidden inside the
    // verifier - otherwise a scaffolder change would build the engine twice and
    // a published consumer would be judged against a different tree than the one
    // the release lane ships.
    dist: true,
  },
];

/** A `test`/`verify` matrix entry as the workflow consumes it. */
export interface MatrixEntry {
  id: string;
  run: string;
  browser: string;
  apt: string;
  naga: boolean;
  dist: boolean;
  junit: boolean;
  coverage: boolean;
  affectedProjects: readonly string[];
  /** Empty outside supported PR lanes; shadow retains native execution. */
  affectedMode: '' | 'enforce' | 'shadow';
  timeoutMinutes: number;
}

export interface SmokeEntry {
  id: string;
  suite: 'examples' | 'playground';
  run: string;
}

const smokeEntries = (sample: boolean): SmokeEntry[] => [
  ...(sample
    ? [{ id: 'examples', suite: 'examples' as const, run: 'pnpm test:examples:smoke --renderer webgl2 --sample' }]
    : [1, 2, 3].map(index => ({
        id: `examples-${index}`,
        suite: 'examples' as const,
        run: `pnpm test:examples:smoke --renderer webgl2 --shard ${index}/3`,
      }))),
  ...['shell', 'rendering', 'lifecycle', 'assets'].map(suite => ({
    id: `playground-${suite}`,
    suite: 'playground' as const,
    run: `pnpm test:playground:e2e --suite ${suite}`,
  })),
];

export interface CiPlan {
  areas: LaneAreas;
  gates: MatrixEntry[];
  test: MatrixEntry[];
  verify: MatrixEntry[];
  /** Run the build job (dist artifact). */
  build: boolean;
  /** Run the site job (site artifact). */
  site: boolean;
  /** Smoke the example catalog against the site artifact. */
  smoke: boolean;
  /** Smoke one example per category rather than the whole catalog. */
  smokeSample: boolean;
  /** Direct edits augment both the category sample and gallery checks. */
  changedExamples: string[];
  /** Only a Next deployment push produces a publishable gallery here. */
  produceGallery: boolean;
  /** Disjoint smoke inventories on independent runners, against the same candidate. */
  smokeMatrix: SmokeEntry[];
  /** Evaluate the skip budget over the test lanes' JUnit reports. */
  skipBudget: boolean;
  /** Collect and upload coverage. */
  coverage: boolean;
  /** Merge the unit lanes' coverage and hold it to the thresholds. */
  unitCoverage: boolean;
  /** A final-candidate request overrides all selective and sampled paths. */
  fullQualification: boolean;
}

export interface PlanInput {
  eventName: string;
  /**
   * Files the triggering event changed: a pull request's full diff, or a
   * branch push's `before..after` range. Empty means the diff is unknown (a
   * new branch, a force-push with no shared history) or genuinely touched
   * nothing; either way `planCi` falls back to full validation for a push.
   * Ignored for every other event, which always validates everything.
   */
  changedFiles: readonly string[];
  /** Branch the event ran on; coverage is collected on the long-lived ones. */
  refName: string;
  /** Request all areas, coverage and the complete example catalog on this exact head. */
  fullQualification?: boolean;
  /** Shadow/probe labels request full execution with scenario audits. */
  affectedShadow?: boolean;
  reuseNextQualification?: boolean;
}

const COVERAGE_BRANCHES = new Set(['main', 'next']);

/** Branches whose pushes publish a site channel; see `scripts/pages/site-channel.ts`. */
const CHANNEL_BRANCHES = new Set(['main', 'next']);

const toEntry = (lane: Lane, coverage: boolean, affectedMode: MatrixEntry['affectedMode']): MatrixEntry => ({
  id: lane.id,
  run: (coverage && lane.coverageRun) || lane.ciRun || lane.run,
  browser: lane.browser ?? '',
  apt: (lane.apt ?? []).join(' '),
  naga: lane.naga ?? false,
  dist: lane.dist ?? false,
  junit: lane.junit ?? false,
  coverage: coverage && lane.coverageRun !== undefined,
  affectedProjects: lane.affectedProjects ?? [],
  affectedMode: lane.affectedProjects?.length ? affectedMode : '',
  timeoutMinutes: laneTimeoutMinutes(lane),
});

export const selectLanes = (effective: EffectiveLanes, isPullRequest: boolean): Lane[] =>
  LANES.filter(lane => lane.when === 'always' || effective[lane.when]).filter(lane => !lane.pullRequestOnly || isPullRequest);

/**
 * Everything `ci.yml` needs to know, from the event alone. A pull request
 * always narrows to what it changed; a branch push to `main`/`next` narrows
 * the same way whenever its diff resolved to at least one file. Anything
 * else - an unresolved push diff, `merge_group`, a tag/release or a manual
 * dispatch - validates every area, fail closed.
 */
export const planCi = ({
  eventName,
  changedFiles,
  refName,
  fullQualification = false,
  affectedShadow = false,
  reuseNextQualification = false,
}: PlanInput): CiPlan => {
  fullQualification ||= eventName === 'merge_group' || eventName === 'schedule';
  const isPullRequest = eventName === 'pull_request';
  const isSelectivePush = eventName === 'push' && changedFiles.length > 0;
  const areas =
    !fullQualification && ((isPullRequest && changedFiles.length > 0) || isSelectivePush) ? selectAreas(changedFiles) : ALL_AREAS;

  // The trusted diff permits only the benchmark summary. Next still builds
  // and smokes the changed website. Main publishes Stable through Release.
  const dataOnly = refName === 'next' && changedFiles.length === 1 && changedFiles[0] === 'packages/exojs-bench/results/release.json';

  if (reuseNextQualification && eventName === 'push' && (refName === 'main' || dataOnly) && !fullQualification) {
    const entry = toEntry(
      LANES.find(lane => lane.id === 'lint')!,
      false,
      '',
    );
    const dataTests = {
      ...entry,
      id: 'release-data',
      junit: true,
      run: `pnpm exec vitest run --project=exojs test/ci/bench-results.test.ts test/site/bench-*.test.ts ${junit('release-data')}`,
    };

    return {
      areas,
      gates: [{ ...entry, id: 'release-data', run: 'pnpm verify:bench-results' }],
      test: dataOnly ? [dataTests] : [],
      verify: [],
      build: dataOnly,
      site: dataOnly,
      smoke: dataOnly,
      smokeSample: dataOnly,
      changedExamples: [],
      produceGallery: dataOnly,
      smokeMatrix: dataOnly ? smokeEntries(true) : [],
      skipBudget: dataOnly,
      coverage: false,
      unitCoverage: false,
      fullQualification: false,
    };
  }

  const effective = effectiveLanes(areas);
  const coverage = fullQualification || (eventName === 'push' && COVERAGE_BRANCHES.has(refName));
  const affectedMode = isPullRequest && !fullQualification && !coverage ? (affectedShadow ? 'shadow' : 'enforce') : '';
  const lanes = selectLanes(effective, isPullRequest);
  const stage = (name: Stage): MatrixEntry[] =>
    lanes.filter(lane => lane.stage === name).map(lane => toEntry(lane, coverage, affectedMode));
  // The smoke drives the site job's artifact, so a catalog change builds the
  // site even when nothing under site/ changed.
  const site = areas.site || areas.exampleCatalog;
  // A push to a channel branch uploads the tree the Pages publisher deploys, so
  // that tree is always smoked at its real base before the run can turn green;
  // one example per category suffices when the catalog itself is unchanged.
  const candidate = eventName === 'push' && CHANNEL_BRANCHES.has(refName) && site;
  const smoke = areas.exampleCatalog || candidate;
  const changedExamples = changedFiles
    .filter(path => /^examples\/(?:[\w-]+\/)+[\w-]+\.tsx?$/.test(path))
    .map(path => path.slice('examples/'.length).replace(/\.tsx?$/, '.js'));
  const sharedExamples = changedFiles.some(path => /^examples\/(?:assets\/|shared\/|examples\.json$)/.test(path));
  const smokeSample = !fullQualification && !sharedExamples && (isPullRequest || !areas.exampleCatalog);

  return {
    areas,
    gates: stage('gates'),
    test: stage('test'),
    verify: stage('verify'),
    // The scaffolder's real-consumer step resolves the built engine packages, so
    // a create-exo-app change needs the dist trees even when no engine file
    // changed.
    build: areas.engine || areas.createExoApp || site,
    site,
    smoke,
    smokeSample,
    changedExamples,
    produceGallery: candidate && refName === 'next',
    smokeMatrix: smoke ? smokeEntries(smokeSample) : [],
    skipBudget: lanes.some(lane => lane.junit),
    coverage,
    unitCoverage: coverage && effective.unit,
    fullQualification,
  };
};

// Record every Vitest invocation, including secondary rows in the same job.
// Only selected PR runs have a validated path to a zero-test JUnit document.
export const junitReports = (plan: CiPlan): Record<string, boolean> => {
  const reports: Record<string, boolean> = plan.build ? { build: false, 'production-stripping': false } : {};

  for (const lane of plan.test.filter(entry => entry.junit)) {
    const outputs = [...lane.run.matchAll(/--outputFile\.junit=\.\/test-results\/([\w-]+)\.junit\.xml/g)];

    if (!outputs.some(match => match[1] === lane.id) || outputs.length !== lane.run.split('--reporter=junit').length - 1) {
      throw new Error(`Incomplete JUnit outputs for ${lane.id}`);
    }

    for (const [, id] of outputs) {
      if (Object.hasOwn(reports, id)) {
        throw new Error(`Duplicate JUnit output for ${id}`);
      }

      reports[id] = lane.affectedMode === 'enforce';
    }
  }

  return reports;
};

const parseChangedFiles = (raw: string | undefined): string[] => {
  const text = (raw ?? '').trim();

  if (text === '') {
    return [];
  }

  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text);

      if (Array.isArray(parsed)) {
        return parsed.map(String);
      }
    } catch {
      // Not JSON after all - fall through to the newline form.
    }
  }

  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
};

/**
 * CLI entry for the `plan` job: reads the event from the environment and
 * prints one `key=value` line per plan field for `$GITHUB_OUTPUT`. Matrices
 * are JSON; every other value is a plain `true`/`false`.
 */
const main = (): void => {
  const changedFilesPath = process.env['CHANGED_FILES_FILE'];
  const changedFiles = changedFilesPath ? readFileSync(changedFilesPath, 'utf8') : process.env['CHANGED_FILES'];
  const plan = planCi({
    eventName: process.env['EVENT_NAME'] ?? '',
    changedFiles: parseChangedFiles(changedFiles),
    refName: process.env['REF_NAME'] ?? '',
    fullQualification: process.env['FULL_QUALIFICATION'] === 'true',
    affectedShadow: process.env['AFFECTED_SHADOW'] === 'true',
    reuseNextQualification: /^[1-9][0-9]*$/.test(process.env['REUSED_QUALIFICATION'] ?? ''),
  });

  const { areas, gates, test, verify, smokeMatrix, changedExamples, ...flags } = plan;
  process.stderr.write(`plan: ${JSON.stringify({ areas, lanes: [...gates, ...test, ...verify].map(entry => entry.id), ...flags })}\n`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];

  if (summary) {
    const reasons = parseChangedFiles(changedFiles).map(fullValidationReason).filter(Boolean);
    const escape = (text: string): string =>
      text
        .replaceAll('|', '\\|')
        .replaceAll('`', "'")
        .replace(/[\r\n]/g, ' ');
    const selected = new Set([...gates, ...test, ...verify].map(lane => lane.id));
    const rows = LANES.map(
      lane =>
        `| ${lane.id} | ${selected.has(lane.id) ? 'run' : 'skip'} | ${lane.when === 'always' ? 'always required' : lane.when} | \`${escape(lane.run)}\` |`,
    );
    appendFileSync(
      summary,
      [
        '## Validation plan',
        '',
        `Source: \`${process.env['GITHUB_SHA'] ?? 'local'}\`. ${plan.fullQualification ? 'Full qualification explicitly requested.' : 'Conservative changed-input selection; unknown inputs retain full coverage.'}`,
        ...(process.env['REUSED_QUALIFICATION'] ? [`- Reused qualified next workflow run ${process.env['REUSED_QUALIFICATION']}.`] : []),
        ...reasons.slice(0, 20).map(reason => `- ${escape(reason!)}`),
        '',
        '| Lane | Decision | Selection rule | Local reproduction |',
        '| --- | --- | --- | --- |',
        ...rows,
        '',
        `Build: ${plan.build}; site: ${plan.site}; smoke: ${plan.smoke}; coverage: ${plan.coverage}.`,
        '',
      ].join('\n'),
    );
  }

  const lines = [
    `gates=${JSON.stringify(gates)}`,
    `test=${JSON.stringify(test)}`,
    `junitReports=${JSON.stringify(junitReports(plan))}`,
    `verify=${JSON.stringify(verify)}`,
    `smokeMatrix=${JSON.stringify(smokeMatrix)}`,
    `changedExamples=${JSON.stringify(changedExamples)}`,
    `hasTest=${test.length > 0}`,
    `hasVerify=${verify.length > 0}`,
    ...Object.entries(flags).map(([key, value]) => `${key}=${value}`),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
