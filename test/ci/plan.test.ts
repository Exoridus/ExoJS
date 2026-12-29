import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type CiPlan, junitReports, LANES, planCi } from '../../scripts/ci/lanes';
import { PLAYGROUND_SUITES } from '../../site/scripts/playground-suites.ts';

/**
 * What `ci.yml` receives from the `plan` job for representative events. The
 * verdict job fails a skipped job the plan asked for, so these are also the
 * assertions that a path-filter regression cannot pass unnoticed.
 */

const repoRoot = resolve(import.meta.dirname!, '../..');
const workflow = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');

const pullRequest = (changedFiles: string[]): CiPlan => planCi({ eventName: 'pull_request', changedFiles, refName: 'feature' });
const push = (changedFiles: string[], refName = 'next'): CiPlan => planCi({ eventName: 'push', changedFiles, refName });
const ids = (entries: Array<{ id: string }>): string[] => entries.map(entry => entry.id);

describe('planner changed-file transport', () => {
  it('reads a complete file list larger than a Linux environment entry', () => {
    const directory = mkdtempSync(resolve(tmpdir(), 'exo-ci-plan-'));
    const file = resolve(directory, 'changed files.json');
    const files = Array.from({ length: 6000 }, (_, index) => `docs/generated/reference/long-public-symbol-${index}.json`);
    files.push('packages/exojs-audio-fx/src/effect.ts');
    const json = JSON.stringify(files);
    expect(Buffer.byteLength(json)).toBeGreaterThan(128 * 1024);

    try {
      writeFileSync(file, json);
      const output = execFileSync(process.execPath, ['scripts/ci/lanes.ts'], {
        cwd: repoRoot,
        env: { ...process.env, EVENT_NAME: 'pull_request', REF_NAME: 'feature', CHANGED_FILES: '', CHANGED_FILES_FILE: file },
        encoding: 'utf8',
      });
      const actual = Object.fromEntries(
        output
          .trim()
          .split('\n')
          .map(line => {
            const separator = line.indexOf('=');

            return [line.slice(0, separator), JSON.parse(line.slice(separator + 1)) as unknown];
          }),
      );
      const expected = pullRequest(files);
      expect(actual['test']).toEqual(expected.test);
      expect(actual['verify']).toEqual(expected.verify);
      expect(actual['site']).toBe(expected.site);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not silently ignore a configured file that cannot be read', () => {
    const directory = mkdtempSync(resolve(tmpdir(), 'exo-ci-plan-'));

    try {
      expect(() =>
        execFileSync(process.execPath, ['scripts/ci/lanes.ts'], {
          cwd: repoRoot,
          env: { ...process.env, EVENT_NAME: 'pull_request', REF_NAME: 'feature', CHANGED_FILES_FILE: resolve(directory, 'missing') },
          stdio: 'pipe',
        }),
      ).toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps changed paths out of the step environment and writes pull-request JSON literally', () => {
    expect(workflow).not.toMatch(/^\s+CHANGED_FILES:/m);
    expect(workflow).toContain('CHANGED_FILES_FILE:');
    expect(workflow).toContain("<<'CHANGED_FILES_JSON'");
  });
});

describe('lane table', () => {
  it.each(['examples/shared/advanced-lighting.ts', 'examples/shared/radiance-showcase.ts', 'examples/shared/runtime.ts'])(
    'requires native lighting captures for a direct example dependency change: %s',
    file => {
      const plan = pullRequest([file]);
      expect(plan.areas.engine).toBe(true);
      expect(plan.test.find(lane => lane.id === 'lighting-visual')).toMatchObject({
        browser: 'chromium',
        junit: true,
        timeoutMinutes: 20,
        affectedProjects: ['browser-webgl-lighting-visual', 'browser-webgpu-lighting-visual', 'browser-webgpu-radiance-visual'],
      });
    },
  );

  it('keeps ordinary example-only edits outside the native lighting lane', () => {
    const plan = pullRequest(['examples/basic/hello.ts']);
    expect(plan.areas.engine).toBe(false);
    expect(plan.test.some(lane => lane.id === 'lighting-visual')).toBe(false);
  });

  it('fails closed on an empty or unresolved PR file list', () => {
    const plan = pullRequest([]);
    expect(plan.build).toBe(true);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
      'bench',
    ]);
  });

  it('packs the shared artifact in the release lane without another production build', () => {
    const release = pullRequest(['scripts/release/prepare.ts']).verify.find(entry => entry.id === 'release');
    expect(release?.dist).toBe(true);
    expect(release?.run).toContain('pnpm release prepare --skip-zip');
    expect(release?.run).not.toContain('--build');
  });
  it('has a unique id per lane', () => {
    const all = LANES.map(lane => lane.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('gives every browser and unit suite in the skip budget a JUnit report', () => {
    for (const lane of LANES.filter(lane => lane.stage === 'test' && lane.id !== 'bench')) {
      expect(lane.junit, `${lane.id} feeds the skip budget`).toBe(true);
      expect(lane.ciRun, `${lane.id} writes its report on CI`).toContain(`test-results/${lane.id}.junit.xml`);
    }
  });

  it('budgets every invocation, allowing zero tests only for affected PR selections', () => {
    const full = junitReports(push([]));
    expect(Object.keys(full).sort()).toEqual([
      'audio',
      'build',
      'firefox',
      'firefox-workloads',
      'lighting-visual',
      'physics-perf',
      'production-stripping',
      'tilemap',
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgl-assets',
      'webgl-build',
      'webgl-core',
      'webgl-workloads',
      'webgpu',
      'webgpu-lighting-visual',
      'webgpu-media',
      'webgpu-radiance-visual',
      'webgpu-workloads',
    ]);
    expect(Object.values(full).some(Boolean)).toBe(false);
    expect(junitReports(pullRequest(['README.md']))).toEqual({
      unit: true,
      'unit-packages': true,
      'unit-perf': false,
      'physics-perf': false,
    });
    expect(junitReports(pullRequest(['site/src/pages/index.astro']))).toEqual({ build: false, 'production-stripping': false });
    expect(junitReports(pullRequest(['CONTRIBUTING.md']))).toEqual({});
    const plan = pullRequest(['src/rendering/webgl2/backend.ts']);
    expect(junitReports(plan)['webgl-workloads']).toBe(true);
    const webgl = plan.test.find(lane => lane.id === 'webgl')!;
    webgl.run = webgl.run.replace('webgl-assets.junit.xml', 'webgl-core.junit.xml');
    expect(() => junitReports(plan)).toThrow('Duplicate');
    webgl.run = webgl.run.replace('--outputFile.junit=', '--outputFile=');
    expect(() => junitReports(plan)).toThrow('Incomplete');
  });

  it('audits every blocking Vitest lane while retaining its ordinary full command', () => {
    const plan = planCi({ eventName: 'workflow_dispatch', changedFiles: [], refName: 'next' });

    for (const entry of plan.test.filter(lane => lane.junit && lane.id !== 'unit-perf')) {
      expect(entry.affectedProjects.length, `${entry.id} has a discovery inventory`).toBeGreaterThan(0);
      expect(entry.run).toContain('--reporter=./scripts/ci/affected-reporter.ts');
      expect(entry.run).not.toContain('affected-plan.ts');
      expect(entry.run).not.toContain('--changed');
      expect(entry.run).not.toContain('--related');
    }
  });

  it('never mentions a lane by name in the workflow', () => {
    for (const lane of LANES) {
      expect(workflow).not.toMatch(new RegExp(`\\b${lane.run.split(' ').slice(0, 3).join(' ')}\\b`));
    }
  });
});

describe('affected-test CI activation contract', () => {
  const shadow = workflow.slice(
    workflow.indexOf('      - name: Calculate affected tests'),
    workflow.indexOf('      - name: Keep the JUnit'),
  );

  it('discovers only the planner-selected mode from the exact event base', () => {
    expect(shadow).toContain("if: ${{ matrix.affectedMode != '' }}");
    expect(shadow).toContain('AFFECTED_BASE: ${{ github.event.pull_request.base.sha }}');
    expect(shadow).toContain('AFFECTED_MODE: ${{ matrix.affectedMode }}');
    expect(shadow).toContain('run: ${{ matrix.run }}');
    expect(shadow).not.toMatch(/affected-plan\.ts[^\n]* --run\b/);
    expect(shadow).not.toContain('continue-on-error:');
  });

  it('still executes the full lane if discovery fails and retains its shadow evidence', () => {
    expect(shadow).toMatch(/- run: \$\{\{ matrix\.run \}\}\n\s+if: \$\{\{ !cancelled\(\) \}\}/);
    expect(shadow).toContain('name: affected-tests-${{ matrix.id }}');
    expect(shadow).toContain('include-hidden-files: true');
    expect(shadow).toContain('if-no-files-found: error');
    expect(shadow).toContain("!cancelled() && matrix.affectedMode != ''");
  });

  it('reserves scenario audits for the explicit shadow and probe labels', () => {
    expect(workflow).toContain(
      "AFFECTED_SHADOW: ${{ contains(github.event.pull_request.labels.*.name, 'ci:affected-shadow') || contains(github.event.pull_request.labels.*.name, 'ci:affected-probe') }}",
    );
    expect(workflow).toContain(
      "FULL_QUALIFICATION: ${{ inputs.full_qualification || contains(github.event.pull_request.labels.*.name, 'ci:full') }}",
    );
  });

  it('measures subsets only after successful full execution and keeps their reports outside the skip budget', () => {
    const probe = shadow.slice(shadow.indexOf('- name: Measure an audited affected subset'));

    expect(shadow.indexOf('run: ${{ matrix.run }}')).toBeLessThan(shadow.indexOf('- name: Measure an audited affected subset'));
    expect(probe).toContain('success()');
    expect(probe).toContain("'ci:affected-probe'");
    expect(probe).toContain("matrix.affectedMode == 'shadow'");
    expect(probe).toContain('affected-probe.ts --plan');
    expect(probe).toContain('--results .workspace/affected-tests/results');
    expect(probe).toContain("matrix.id == 'unit-packages'");
    expect(probe).toContain("join(matrix.affectedProjects, ',')");
    expect(probe).toContain('probe-$AFFECTED_LANE.junit.xml');
    expect(probe).not.toContain('--outputFile.junit=./test-results/');
  });

  it('proves browser receipt delivery with the Media project after the complete scenario audit', () => {
    const probe = shadow.slice(shadow.indexOf('- name: Measure an audited affected subset'));

    expect(probe).toContain('--scenario AnimatedSprite');
    expect(probe).toContain(
      "--row 'Diagnostic / AnimatedSprite WebGPU Media' --preflight chromium-webgpu --requires webgpu-device,media-frame --timeout 6",
    );
    expect(probe).toContain('node scripts/ci/affected-run.ts --project=browser-webgpu-media ');
    expect(probe).toContain('--outputFile.junit=.workspace/affected-tests/probe-webgpu-media.junit.xml');
    expect(probe).not.toContain('--project=browser-webgpu ');
    expect(probe).toContain('EXOJS_AFFECTED_EXECUTION_DIR=.workspace/affected-tests/probe-execution');
  });

  const runDiscovery = (mode: string, discoveryExit = 0, fetchExit = 0) => {
    const directory = mkdtempSync(resolve(tmpdir(), 'exo-ci-discovery-'));
    const output = resolve(directory, 'affected plan', 'webgpu.json');
    const environment = resolve(directory, 'github-env');
    const calls = resolve(directory, 'calls');
    const calculation = shadow.slice(0, shadow.indexOf('      # A browser lane'));
    const script = calculation
      .slice(calculation.indexOf('        run: |\n') + '        run: |\n'.length)
      .trimEnd()
      .split('\n')
      .map(line => line.slice(10))
      .join('\n');

    try {
      mkdirSync(resolve(directory, 'affected plan'));
      writeFileSync(environment, '');
      const result = spawnSync(
        'bash',
        [
          '--noprofile',
          '--norc',
          '-eo',
          'pipefail',
          '-c',
          [
            'git() { return "$CI_FETCH_EXIT"; }',
            'node() {',
            '  printf \'%s\\0\' "$@" > "$CI_DISCOVERY_CALLS"',
            "  printf 'fixture discovery output\\n'",
            "  printf 'fixture discovery diagnostic\\n' >&2",
            '  if [ "$CI_DISCOVERY_EXIT" = 0 ]; then printf \'{}\\n\' > "$AFFECTED_OUTPUT"; fi',
            '  return "$CI_DISCOVERY_EXIT"',
            '}',
            script,
          ].join('\n'),
        ],
        {
          cwd: directory,
          env: {
            ...process.env,
            AFFECTED_MODE: mode,
            AFFECTED_BASE: '0123456789abcdef0123456789abcdef01234567',
            AFFECTED_PROJECTS: 'browser-webgpu,browser-webgpu-media',
            AFFECTED_OUTPUT: output,
            GITHUB_ENV: environment,
            CI_DISCOVERY_CALLS: calls,
            CI_DISCOVERY_EXIT: String(discoveryExit),
            CI_FETCH_EXIT: String(fetchExit),
          },
          encoding: 'utf8',
        },
      );

      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        output,
        args: existsSync(calls) ? readFileSync(calls, 'utf8').split('\0').slice(0, -1) : [],
        environment: Object.fromEntries(
          readFileSync(environment, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(line => {
              const separator = line.indexOf('=');

              return [line.slice(0, separator), line.slice(separator + 1)];
            }),
        ),
        log: existsSync(output.replace(/\.json$/, '.log')) ? readFileSync(output.replace(/\.json$/, '.log'), 'utf8') : '',
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it.skipIf(process.platform === 'win32').each(['enforce', 'shadow'])(
    'exports a successful %s plan and preserves exact project/output arguments',
    mode => {
      const result = runDiscovery(mode);

      expect(result.status).toBe(0);
      expect(result.args).toEqual([
        'scripts/ci/affected-plan.ts',
        '--base',
        '0123456789abcdef0123456789abcdef01234567',
        '--committed',
        ...(mode === 'shadow' ? ['--scenarios'] : []),
        '--output',
        result.output,
        '--',
        '--project=browser-webgpu',
        '--project=browser-webgpu-media',
      ]);
      expect(result.environment).toEqual({ EXOJS_AFFECTED_PLAN: result.output, EXOJS_AFFECTED_MODE: mode });
    },
  );

  it.skipIf(process.platform === 'win32').each(['enforce', 'shadow'])(
    'leaves native execution active and preserves failed %s discovery diagnostics',
    mode => {
      const result = runDiscovery(mode, 17);

      expect(result.status).toBe(17);
      expect(result.environment).toEqual({ EXOJS_AFFECTED_PLAN: '', EXOJS_AFFECTED_MODE: '' });
      expect(result.log).toContain('fixture discovery output');
      expect(result.log).toContain('fixture discovery diagnostic');
    },
  );

  it.skipIf(process.platform === 'win32')('lets the range reader fail closed when fetching the base fails', () => {
    const result = runDiscovery('enforce', 0, 1);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('could not fetch its base');
    expect(result.args.slice(0, 3)).toEqual(['scripts/ci/affected-plan.ts', '--base', '0123456789abcdef0123456789abcdef01234567']);
    expect(result.environment['EXOJS_AFFECTED_MODE']).toBe('enforce');
  });

  it.skipIf(process.platform === 'win32')('rejects an unknown discovery mode without enabling selected execution', () => {
    const result = runDiscovery('invalid');

    expect(result.status).not.toBe(0);
    expect(result.args).toEqual([]);
    expect(result.environment).toEqual({ EXOJS_AFFECTED_PLAN: '', EXOJS_AFFECTED_MODE: '' });
  });
});

describe('affected execution modes in the CI matrix', () => {
  const projects = {
    webgl: [
      'browser-webgl-chromium',
      'browser-webgl-workloads',
      'browser-build-chromium',
      'browser-assets-chromium',
      'browser-core-chromium',
    ],
    webgpu: ['browser-webgpu', 'browser-webgpu-media'],
    'webgpu-workloads': ['browser-webgpu-workloads'],
    'lighting-visual': ['browser-webgl-lighting-visual', 'browser-webgpu-lighting-visual', 'browser-webgpu-radiance-visual'],
    firefox: ['browser-webgl-firefox'],
    'firefox-workloads': ['browser-webgl-firefox-workloads'],
    audio: ['browser-audio-chromium'],
    tilemap: ['browser-tilemap-chromium'],
  };

  it('enforces only supported blocking test lanes on an ordinary pull request', () => {
    const plan = pullRequest(['.github/workflows/ci.yml']);

    expect(plan.test.filter(entry => entry.affectedMode === 'enforce').map(entry => entry.id)).toEqual([
      'unit',
      'unit-packages',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
    ]);
    expect([...plan.gates, ...plan.verify, plan.test.find(entry => entry.id === 'bench')!].every(entry => entry.affectedMode === '')).toBe(
      true,
    );
    expect(plan.coverage).toBe(false);
  });

  it('uses full native execution with scenario audits for an explicit shadow request', () => {
    const plan = planCi({
      eventName: 'pull_request',
      changedFiles: ['.github/workflows/ci.yml'],
      refName: 'feature',
      affectedShadow: true,
    });

    expect(plan.test.filter(entry => entry.affectedMode === 'shadow').map(entry => entry.id)).toEqual([
      'unit',
      'unit-packages',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
    ]);
    expect(plan.test.every(entry => entry.affectedMode !== 'enforce')).toBe(true);
  });

  it.each([false, true])('disables both selection and shadow discovery for full qualification (shadow=%s)', affectedShadow => {
    const plan = planCi({ eventName: 'pull_request', changedFiles: [], refName: 'feature', fullQualification: true, affectedShadow });

    expect(plan.coverage).toBe(true);
    expect(plan.test.every(entry => entry.affectedMode === '')).toBe(true);
    expect(plan.test.find(entry => entry.id === 'unit')?.run).toContain('pnpm test:unit:core --reporter');
  });

  it.each(['push', 'workflow_dispatch', 'merge_group'])('never selects a subset on %s, even with a shadow request', eventName => {
    const plan = planCi({ eventName, changedFiles: [], refName: 'next', affectedShadow: true });

    expect(plan.test.every(entry => entry.affectedMode === '')).toBe(true);
  });

  it.each(Object.entries(projects))(
    'routes every blocking %s row through its matching project without changing local commands',
    (id, expected) => {
      const lane = LANES.find(entry => entry.id === id)!;
      const commands = [...lane.ciRun!.matchAll(/node scripts\/ci\/affected-run\.ts --project=([\w-]+)/g)].map(match => match[1]);

      expect(commands).toEqual(expected);
      expect(lane.affectedProjects).toEqual(expected);
      expect(lane.run).not.toContain('affected-run.ts');
      expect(lane.run).toContain('pnpm test:browser:');
    },
  );

  it('keeps informational Firefox rows native and outside the affected project inventory', () => {
    const lane = LANES.find(entry => entry.id === 'firefox')!;
    const informational = lane
      .ciRun!.split('; ')
      .filter(command => command.includes('pnpm qualify'))
      .slice(1);

    expect(informational).toHaveLength(3);
    expect(informational.every(command => command.includes('--policy informational'))).toBe(true);
    expect(informational.every(command => !command.includes('affected-run.ts'))).toBe(true);
    const suiteCommands = informational.map(row => {
      const command = row.split(' || qualification_status=$?')[0]!;

      return command.slice(command.lastIndexOf(' -- ') + 4);
    });

    expect(suiteCommands).toEqual([
      'pnpm test:browser:webgpu:firefox',
      'pnpm test:browser:webgpu:firefox:media',
      'pnpm test:browser:webgpu:firefox:isolated',
    ]);
  });

  it('retains unit supervision and keeps allocation and physics in their own hosted job', () => {
    const plan = pullRequest(['src/rendering/sprite/Sprite.ts']);
    const command = plan.test.find(entry => entry.id === 'unit')!.run;

    expect(command).toMatch(
      /^node --test test\/ci\/validation\.node\.ts test\/ci\/qualify\.node\.ts && EXOJS_REQUIRE_NAGA=1 pnpm test:unit:core /,
    );
    expect(command).not.toContain('pnpm test:alloc');
    expect(plan.test.find(entry => entry.id === 'unit-perf')).toMatchObject({
      run: expect.stringMatching(/^pnpm test:alloc .*unit-perf\.junit\.xml && pnpm test:physics-perf .*physics-perf\.junit\.xml$/),
      affectedMode: '',
      coverage: false,
      junit: true,
    });
  });

  it.each([
    ['false', 'enforce'],
    ['true', 'shadow'],
  ])('transports the shadow request %s through the dependency-free planner CLI', (shadow, mode) => {
    const output = execFileSync(process.execPath, ['scripts/ci/lanes.ts'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        EVENT_NAME: 'pull_request',
        REF_NAME: 'feature',
        CHANGED_FILES: '["src/rendering/sprite/Sprite.ts"]',
        CHANGED_FILES_FILE: '',
        FULL_QUALIFICATION: 'false',
        AFFECTED_SHADOW: shadow,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const matrix = JSON.parse(
      output
        .split('\n')
        .find(line => line.startsWith('test='))!
        .slice(5),
    ) as CiPlan['test'];

    expect(matrix.find(entry => entry.id === 'unit')?.affectedMode).toBe(mode);
  });
});

describe('plan for a push to a long-lived branch', () => {
  const plan = planCi({ eventName: 'push', changedFiles: [], refName: 'next' });

  it('runs every stage in full with coverage', () => {
    expect(ids(plan.gates)).toEqual(['typecheck', 'lint', 'sync']);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
      'bench',
    ]);
    expect(ids(plan.verify)).toEqual(['package', 'create-exo-app']);
    expect(plan).toMatchObject({ build: true, site: true, smoke: true, smokeSample: false, skipBudget: true, coverage: true });
  });

  it('instruments the lanes that upload coverage and no other', () => {
    expect(plan.test.filter(entry => entry.coverage).map(entry => entry.id)).toEqual(['unit', 'unit-packages', 'webgl']);
    expect(plan.test.find(entry => entry.id === 'unit')?.run).toContain('pnpm test:unit:core --reporter');
  });

  it('leaves the unit thresholds to one job that needs the part of both unit lanes', () => {
    expect(plan.unitCoverage).toBe(true);

    for (const id of ['unit', 'unit-packages']) {
      expect(plan.test.find(entry => entry.id === id)?.run).toContain(`--outputFile.blob=./test-results/blob/${id}.json`);
    }

    const job = workflow.slice(workflow.indexOf('\n  coverage:\n'), workflow.indexOf('\n  build:\n'));

    expect(job).toContain('test -s coverage-blobs/unit.json && test -s coverage-blobs/unit-packages.json');
    expect(job).toContain('--merge-reports=coverage-blobs --coverage');
    expect(job).not.toContain('thresholds.');
    expect(job).not.toContain('continue-on-error');
    expect(pullRequest(['src/rendering/webgl2/backend.ts']).unitCoverage).toBe(false);
  });

  it('collects no coverage on a push to any other branch', () => {
    expect(planCi({ eventName: 'push', changedFiles: [], refName: 'release/0.15.x' }).coverage).toBe(false);
  });
});

describe('plan for a push whose before..after diff did not resolve', () => {
  // The workflow leaves `changedFiles` empty both when `before` is unknown (a
  // new branch, a force-push with no shared history) and when the diff ran but
  // legitimately touched nothing; `planCi` cannot tell those apart and must not
  // skip validation for either, on any branch.
  it('validates every area, regardless of branch', () => {
    const plan = planCi({ eventName: 'push', changedFiles: [], refName: 'feature-x' });
    expect(Object.values(plan.areas).every(Boolean)).toBe(true);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
      'bench',
    ]);
  });
});

describe('plan for a push with a resolved diff', () => {
  it('narrows to the engine lanes for an engine change, same as a pull request', () => {
    const plan = push(['src/rendering/webgl2/backend.ts']);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'bench',
    ]);
    expect(ids(plan.verify)).toEqual(['package']);
    expect(plan).toMatchObject({ build: true, site: true, smoke: true, smokeSample: false });
  });

  it('builds the site without the engine lanes for a site-only change', () => {
    const plan = push(['site/src/pages/index.astro']);
    expect(plan.test).toEqual([]);
    expect(plan).toMatchObject({ build: true, site: true, smoke: true });
  });

  it('runs the engine lanes without the site build for an engine-test-only change', () => {
    const plan = push(['test/rendering/webgl2/backend.test.ts']);
    expect(ids(plan.test)).toContain('unit');
    expect(plan).toMatchObject({ site: false, smoke: false });
  });

  it('builds the engine for a scaffolder change, whose verify lane installs the built packages', () => {
    // The real-consumer step of `verify:create-exo-app` packs the built engine
    // packages and installs them into each generated project, so the build
    // artifact has to exist even though no engine source changed.
    const plan = push(['packages/create-exo-app/templates/minimal/package.json']);
    expect(ids(plan.verify)).toContain('create-exo-app');
    expect(plan.build).toBe(true);
  });

  it('runs only the gates for a docs-only change', () => {
    const plan = push(['CONTRIBUTING.md']);
    expect(ids(plan.gates)).toEqual(['typecheck', 'lint', 'sync']);
    expect(plan.test).toEqual([]);
    expect(plan.verify).toEqual([]);
    expect(plan).toMatchObject({ build: false, site: false, smoke: false });
  });

  it('never enables the pull-request-only release lane', () => {
    expect(ids(push(['scripts/release/prepare.ts']).verify)).toEqual(['package']);
  });
});

describe('plan for a push that publishes a site channel', () => {
  // A green push to main or next is what the Pages publisher deploys from, so
  // every change that can alter the served bytes has to produce a candidate,
  // and that candidate has to have been smoked at its real base path.
  it.each(['main', 'next'])('builds and smokes a candidate for a guide-only change on %s, sampled', refName => {
    const plan = push(['site/src/content/guide/audio/audio-basics.mdx'], refName);
    expect(plan).toMatchObject({ build: true, site: true, smoke: true, smokeSample: true });
  });

  it('builds a candidate when the tooling that builds the vendored dist or the manifest changes', () => {
    for (const file of [
      'scripts/build.ts',
      'scripts/build-extension.ts',
      'scripts/pages/site-manifest.ts',
      'scripts/check-dist-fresh.ts',
    ]) {
      expect(push([file]), `${file}`).toMatchObject({ site: true, smoke: true });
    }
  });

  it('smokes the whole catalog when the catalog itself changed', () => {
    expect(push(['examples/sprites/basic.ts'])).toMatchObject({ smoke: true, smokeSample: false });
  });

  it('does not smoke a guide-only change of a pull request or another branch', () => {
    expect(pullRequest(['site/src/content/guide/audio/audio-basics.mdx'])).toMatchObject({ site: true, smoke: false });
    expect(push(['site/src/content/guide/audio/audio-basics.mdx'], 'release/0.15.x')).toMatchObject({ site: true, smoke: false });
  });
});

describe('plan for events that always validate everything', () => {
  it('ignores a changed-file list on a manual dispatch', () => {
    const plan = planCi({ eventName: 'workflow_dispatch', changedFiles: ['README.md'], refName: 'next' });
    expect(plan.areas).toEqual(planCi({ eventName: 'workflow_dispatch', changedFiles: [], refName: 'next' }).areas);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
      'bench',
    ]);
  });

  it('qualifies a final PR head in full even when its diff would only need documentation gates', () => {
    const plan = planCi({ eventName: 'pull_request', changedFiles: ['CONTRIBUTING.md'], refName: 'feature', fullQualification: true });

    expect(Object.values(plan.areas).every(Boolean)).toBe(true);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'audio',
      'tilemap',
      'bench',
    ]);
    expect(ids(plan.verify)).toEqual(['package', 'release', 'create-exo-app']);
    expect(plan).toMatchObject({ fullQualification: true, coverage: true, build: true, site: true, smoke: true, smokeSample: false });
    expect(plan.test.find(entry => entry.id === 'unit')?.run).toContain('pnpm test:unit:core --reporter');
  });

  it('retains ordinary selective, uninstrumented PR validation without a full request', () => {
    expect(pullRequest(['CONTRIBUTING.md'])).toMatchObject({ fullQualification: false, coverage: false, test: [] });
  });
});

describe('independent smoke inventories', () => {
  it('reserves gallery production for deployable Next pushes and keeps changed examples in the sample', () => {
    const files = ['examples/filters/custom-fragment-shader.ts'];
    expect(pullRequest(files)).toMatchObject({
      produceGallery: false,
      smokeSample: true,
      changedExamples: ['filters/custom-fragment-shader.js'],
    });
    expect(push(files).produceGallery).toBe(true);
    expect(push(files, 'main').produceGallery).toBe(false);
    expect(pullRequest(['examples/shared/runtime.ts']).smokeSample).toBe(false);
    expect(pullRequest(['site/scripts/home-e2e.ts']).smoke).toBe(true);

    for (const eventName of ['schedule', 'merge_group']) {
      expect(planCi({ eventName, refName: 'next', changedFiles: files })).toMatchObject({
        produceGallery: false,
        fullQualification: true,
        coverage: true,
        smokeSample: false,
      });
    }
  });

  it('keeps the PR category sample on one runner and all four Playground suites', () => {
    const plan = pullRequest(['src/rendering/sprite/Sprite.ts']);

    expect(plan.smokeMatrix.filter(entry => entry.suite === 'examples').map(entry => entry.run)).toEqual([
      'pnpm test:examples:smoke --renderer webgl2 --sample',
    ]);
    expect(plan.smokeMatrix.filter(entry => entry.suite === 'playground')).toHaveLength(4);
  });

  it('requires every full-catalog shard and every Playground suite exactly once', () => {
    const plan = planCi({ eventName: 'pull_request', changedFiles: [], refName: 'feature', fullQualification: true });

    expect(new Set(plan.smokeMatrix.map(entry => entry.id)).size).toBe(7);
    expect(plan.smokeMatrix.filter(entry => entry.suite === 'examples').map(entry => entry.run)).toEqual(
      ['1/3', '2/3', '3/3'].map(shard => `pnpm test:examples:smoke --renderer webgl2 --shard ${shard}`),
    );
    expect(plan.smokeMatrix.filter(entry => entry.suite === 'playground').map(entry => entry.run)).toEqual(
      PLAYGROUND_SUITES.map(suite => `pnpm test:playground:e2e --suite ${suite}`),
    );
  });

  it('executes one required command in each smoke row and retains distinct artifacts', () => {
    const smoke = workflow.slice(workflow.indexOf('\n  smoke:\n'), workflow.indexOf('\n  verdict:\n'));

    expect(smoke).toContain('include: ${{ fromJSON(needs.plan.outputs.smokeMatrix) }}');
    expect(smoke).toContain('run: ${{ matrix.run }}');
    expect(smoke).toContain('name: smoke-${{ matrix.id }}');
    expect(smoke).not.toContain('continue-on-error');
  });
});

describe('plan for a pull request', () => {
  it('runs everything for an engine change, uninstrumented, with a sampled smoke', () => {
    const plan = pullRequest(['src/rendering/webgl2/backend.ts']);
    expect(ids(plan.test)).toEqual([
      'unit',
      'unit-packages',
      'unit-perf',
      'webgl',
      'webgpu',
      'webgpu-workloads',
      'lighting-visual',
      'firefox',
      'firefox-workloads',
      'bench',
    ]);
    expect(ids(plan.verify)).toEqual(['package']);
    expect(plan).toMatchObject({ build: true, site: true, smoke: true, smokeSample: true, skipBudget: true, coverage: false });
    expect(plan.test.find(entry => entry.id === 'unit')?.run).not.toContain('coverage');
  });

  it('adds the release dry run when the release tooling or a packed manifest changes', () => {
    expect(ids(pullRequest(['scripts/release/prepare.ts']).verify)).toEqual(['package', 'release']);
    expect(ids(pullRequest(['packages/exojs-tiled/package.json']).verify)).toEqual(['package', 'release']);
    expect(ids(planCi({ eventName: 'push', changedFiles: [], refName: 'next' }).verify)).toEqual(['package', 'create-exo-app']);
  });

  it('runs only the gates for a docs-only change', () => {
    const plan = pullRequest(['CONTRIBUTING.md']);
    expect(ids(plan.gates)).toEqual(['typecheck', 'lint', 'sync']);
    expect(plan.test).toEqual([]);
    expect(plan.verify).toEqual([]);
    expect(plan).toMatchObject({ build: false, site: false, smoke: false, skipBudget: false });
  });

  it('runs the unit lane for a README whose examples are typechecked', () => {
    const plan = pullRequest(['README.md']);
    expect(ids(plan.test)).toEqual(['unit', 'unit-packages', 'unit-perf']);
    expect(plan.verify).toEqual([]);
    expect(plan).toMatchObject({ site: false, smoke: false });
  });

  it('adds the audio lane for an audio-fx change and the tilemap lane for a tilemap change', () => {
    expect(ids(pullRequest(['packages/exojs-audio-fx/src/reverb.ts']).test)).toContain('audio');
    expect(ids(pullRequest(['packages/exojs-tilemap/src/worker.ts']).test)).toContain('tilemap');
    expect(ids(pullRequest(['src/scene/node.ts']).test)).not.toContain('audio');
  });

  it('builds the site without the engine lanes for a site-only change', () => {
    const plan = pullRequest(['site/src/pages/index.astro']);
    expect(plan.test).toEqual([]);
    expect(plan).toMatchObject({ build: true, site: true, smoke: true });
  });
});

describe('the matrix entries carry what the setup action needs', () => {
  const plan = planCi({ eventName: 'push', changedFiles: [], refName: 'main' });

  it('names the browser and the apt packages per lane', () => {
    const byId = Object.fromEntries(plan.test.map(entry => [entry.id, entry]));
    expect(byId['webgl']).toMatchObject({ browser: 'chromium', apt: 'ffmpeg' });
    expect(byId['webgpu']).toMatchObject({ browser: 'chromium', apt: '' });
    expect(byId['firefox']).toMatchObject({ browser: 'firefox', apt: 'pulseaudio pulseaudio-utils' });
    expect(byId['unit']).toMatchObject({ browser: '', apt: '', naga: true });
  });

  it('asks for the dist only where the lane packs it', () => {
    expect(plan.verify.find(entry => entry.id === 'package')?.dist).toBe(true);
    expect(plan.test.every(entry => !entry.dist)).toBe(true);
  });
});

describe('the external tarball consumer', () => {
  const EXTERNAL_CONSUMER = 'pnpm verify:external-consumers';

  /** The required verify entries whose command runs the external consumer, and how. */
  const consumerRuns = (plan: CiPlan): Array<{ id: string; dist: boolean; segment: string }> =>
    plan.verify.flatMap(entry =>
      entry.run
        .split(' && ')
        .filter(segment => segment.includes(EXTERNAL_CONSUMER))
        .map(segment => ({ id: entry.id, dist: entry.dist, segment })),
    );

  it.each([
    ['a Core runtime source', 'src/core/Application.ts'],
    ['the Core root barrel', 'src/index.ts'],
    ['a documented Core subpath entry', 'src/renderer-sdk.ts'],
    ['a public rendering barrel', 'src/rendering/public.ts'],
    ['a physics runtime source', 'packages/exojs-physics/src/PhysicsWorld.ts'],
    ['the physics barrel', 'packages/exojs-physics/src/index.ts'],
    ['a tilemap runtime source', 'packages/exojs-tilemap/src/TileLayerNode.ts'],
    ['the tilemap public barrel', 'packages/exojs-tilemap/src/public.ts'],
  ])('installs the packed packages for %s change, on a pull request and on a push', (_label, file) => {
    for (const plan of [pullRequest([file]), push([file])]) {
      // The package lane fails on the consumer's own exit code: a plain command
      // in its `&&` chain, run against the build job's dist.
      expect(consumerRuns(plan)).toEqual([{ id: 'package', dist: true, segment: EXTERNAL_CONSUMER }]);
    }
  });

  it('runs on every event that validates everything', () => {
    expect(consumerRuns(planCi({ eventName: 'workflow_dispatch', changedFiles: [], refName: 'next' }))).toHaveLength(1);
    expect(consumerRuns(push([]))).toHaveLength(1);
  });

  it.each([
    ['a contributor document', 'CONTRIBUTING.md'],
    ['a package README', 'packages/exojs-tilemap/README.md'],
    ['a guide page', 'site/src/content/guide/assets/tiled-maps.mdx'],
  ])('stays off for %s change', (_label, file) => {
    expect(consumerRuns(pullRequest([file]))).toEqual([]);
    expect(consumerRuns(push([file]))).toEqual([]);
  });
});

it('reuses equivalent next qualification on main while validating versioned results', () => {
  const options = { eventName: 'push', refName: 'main', changedFiles: ['src/core/Application.ts'], reuseNextQualification: true };
  const promoted = planCi(options);
  expect(promoted.gates.map(gate => gate.run)).toEqual(['pnpm verify:bench-results']);
  expect(promoted).toMatchObject({ build: false, site: false, smoke: false, test: [], verify: [] });
  expect(planCi({ ...options, refName: 'next' }).build).toBe(true);
  expect(planCi({ ...options, fullQualification: true }).build).toBe(true);
});
