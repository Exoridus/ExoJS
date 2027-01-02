/** Measure the complete native VFX examples with real RAF scheduling and explicit adapter provenance. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { buildSync } from 'esbuild';
import { type Browser, chromium, type Page } from 'playwright';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';
import { runtimeImportMap } from '../lib/runtime-entries.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../source-hash.ts';
import type { VfxBrowserObservation } from './vfx-performance-browser.ts';
import {
  type AdapterVerification,
  getVfxLaunchArgs,
  summarizeVfxFrames,
  verifyVfxAdapter,
  VFX_QUALITIES,
  VFX_SCENARIOS,
  type VfxBackend,
  type VfxQuality,
  type VfxScenario,
  type VfxTransport,
} from './vfx-performance-report.ts';

interface Settings {
  readonly sha: string;
  readonly output: string;
  readonly backends: readonly VfxBackend[];
  readonly scenarios: readonly VfxScenario[];
  readonly qualities: readonly VfxQuality[];
  readonly sourceCounts: ReadonlyArray<number | null>;
  readonly transports: readonly VfxTransport[];
  readonly captureSteps: number | null;
  readonly repeats: number;
  readonly warmupFrames: number;
  readonly frames: number;
  readonly timeoutMs: number;
  readonly requiredAdapter: string;
  readonly software: boolean;
  readonly softwareVulkan: boolean;
  readonly allowDirty: boolean;
  readonly headless: boolean;
  readonly executablePath?: string;
}

interface Profile {
  readonly backend: VfxBackend;
  readonly scenario: VfxScenario;
  readonly quality: VfxQuality;
  readonly transport: VfxTransport;
  readonly repeat: number;
  capture?: string;
  readonly sourceCount: number | null;
  status: 'running' | 'passed' | 'failed';
  failure: string | null;
  readonly startedAt: string;
  finishedAt: string | null;
  navigationWallMs: number | null;
  browserVersion: string | null;
  observation: VfxBrowserObservation | null;
  adapterVerification: AdapterVerification | null;
  summary: ReturnType<typeof summarizeVfxFrames> | null;
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
}

interface ServedFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const help = `Native ExoJS VFX qualification

node --import tsx scripts/qualification/vfx-performance.ts --sha <full HEAD>

Requires a fresh pnpm build and pnpm examples:generate. Hardware runs require a
clean checkout and the active device's explicit RTX 5070 Ti label by default.

  --backends webgl2,webgpu       Native backends, serial (default both)
  --scenarios black-hole,inferno,living-fog   Native examples, or all
  --qualities low,balanced,high  Native quality controls (default all)
  --source-counts 0,8,32         Controlled Shockwave Lab contributors (sole scenario)
  --transports native,semi-lagrangian   Fluid scalar transport: the example's own, or forced
                                 semi-Lagrangian; everything else stays identical (default native)
  --capture-steps 240            After measuring, reset and advance this many fixed 1/60 s steps,
                                 one per presented frame, then save a canvas PNG per profile
  --repeats 3                   Independent contexts per profile
  --warmup-frames 60            Real native frames before measurement
  --frames 120                  Measured native frames per profile
  --timeout-ms 120000            Per-profile deadline
  --expect-adapter "RTX 5070 Ti" Active device identity required for hardware
  --headless                    Headless Chromium (hardware default headed)
  --executable-path <path>       Optional Chromium executable
  --output <directory>          New directory below .workspace
  --software                    Explicit diagnostic run; no physical GPU claim
  --software-vulkan             Explicit WebGPU Vulkan/SwiftShader canvas recipe;
                                requires --software, leaves WebGL2 unchanged
  --allow-dirty                 Permit dirty source only with --software
  --help                        Print this message

Software example (small samples are diagnostic, not stable performance estimates):
node --import tsx scripts/qualification/vfx-performance.ts --sha <full HEAD> \\
  --software --allow-dirty --backends webgl2 --scenarios inferno \\
  --qualities low --repeats 1 --warmup-frames 4 --frames 8
`;

const selections = <T extends string>(input: string, allowed: readonly T[], name: string): T[] => {
  const result = input.split(',').map(value => allowed.find(option => option.toLowerCase() === value.trim().toLowerCase()));

  assert(result.length > 0 && result.every(value => value !== undefined), `Invalid ${name}; choose from ${allowed.join(', ')}.`);
  assert(new Set(result).size === result.length, `Duplicate ${name} are not allowed.`);

  return result as T[];
};

const positiveInteger = (input: string, name: string, minimum: number, maximum: number): number => {
  const value = Number(input);

  assert(Number.isInteger(value) && value >= minimum && value <= maximum, `${name} must be an integer from ${minimum} to ${maximum}.`);

  return value;
};

const parseSettings = (args: readonly string[]): Settings | null => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      sha: { type: 'string' },
      output: { type: 'string' },
      backends: { type: 'string', default: 'webgl2,webgpu' },
      scenarios: { type: 'string', default: 'black-hole,inferno,living-fog' },
      qualities: { type: 'string', default: 'low,balanced,high' },
      'source-counts': { type: 'string' },
      transports: { type: 'string', default: 'native' },
      'capture-steps': { type: 'string' },
      repeats: { type: 'string', default: '3' },
      'warmup-frames': { type: 'string', default: '60' },
      frames: { type: 'string', default: '120' },
      'timeout-ms': { type: 'string', default: '120000' },
      'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
      'executable-path': { type: 'string' },
      software: { type: 'boolean', default: false },
      'software-vulkan': { type: 'boolean', default: false },
      'allow-dirty': { type: 'boolean', default: false },
      headless: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(help);

    return null;
  }

  assert(values.sha !== undefined && /^[a-f\d]{40}$/i.test(values.sha), '--sha must be the full 40-character current HEAD.');
  assert(values.software || !values['allow-dirty'], '--allow-dirty is restricted to explicit software diagnostic runs.');
  assert(values.software || !values['software-vulkan'], '--software-vulkan requires --software.');
  assert(
    values['expect-adapter'].replaceAll(/[^a-z0-9]/gi, '').length >= 3,
    '--expect-adapter must identify a concrete device with at least three letters or digits.',
  );
  const scenarios = values.scenarios === 'all' ? [...VFX_SCENARIOS] : selections(values.scenarios, VFX_SCENARIOS, 'scenarios');
  const sourceCounts =
    values['source-counts'] === undefined
      ? [null]
      : values['source-counts'].split(',').map(value => positiveInteger(value, 'source-counts', 0, 32));

  assert(new Set(sourceCounts).size === sourceCounts.length, 'Duplicate source counts are not allowed.');
  assert(
    values['source-counts'] === undefined || (scenarios.length === 1 && scenarios[0] === 'shockwave-impact-lab'),
    '--source-counts requires --scenarios shockwave-impact-lab.',
  );

  return {
    sha: values.sha.toLowerCase(),
    output: values.output ?? `.workspace/vfx-qualification/${new Date().toISOString().replaceAll(/[:.]/g, '-')}`,
    backends: selections(values.backends, ['webgl2', 'webgpu'], 'backends'),
    scenarios,
    qualities: selections(values.qualities, VFX_QUALITIES, 'qualities'),
    sourceCounts,
    transports: selections(values.transports, ['native', 'semi-lagrangian'] as const, 'transports'),
    captureSteps: values['capture-steps'] === undefined ? null : positiveInteger(values['capture-steps'], 'capture-steps', 1, 3600),
    repeats: positiveInteger(values.repeats, 'repeats', 1, 10),
    warmupFrames: positiveInteger(values['warmup-frames'], 'warmup-frames', 0, 3600),
    frames: positiveInteger(values.frames, 'frames', 2, 3600),
    timeoutMs: positiveInteger(values['timeout-ms'], 'timeout-ms', 1000, 600000),
    requiredAdapter: values['expect-adapter'].trim(),
    software: values.software,
    softwareVulkan: values['software-vulkan'],
    allowDirty: values['allow-dirty'],
    headless: values.software || values.headless,
    executablePath: values['executable-path'],
  };
};

const readBrowserState = (page: Page): Promise<VfxBrowserObservation> =>
  page.evaluate(() => (window as unknown as { __VFX_QUALIFICATION__: VfxBrowserObservation }).__VFX_QUALIFICATION__);

const summaryMarkdown = (settings: Settings, profiles: readonly Profile[]): string => {
  const recipe = settings.softwareVulkan
    ? 'WebGPU uses the explicitly selected Vulkan/SwiftShader software canvas recipe. WebGL2 uses its standard software recipe.'
    : 'Selected backends use their standard software recipes.';
  const rows = profiles.map(profile => {
    const summary = profile.summary;
    const fixed = (value: number | undefined): string => (value === undefined ? 'n/a' : value.toFixed(2));

    return `| ${profile.backend} | ${profile.scenario} | ${profile.quality} | ${profile.transport} | ${profile.sourceCount ?? 'native'} | ${profile.repeat} | ${profile.status} | ${fixed(summary?.rafDeltaMs?.median)} | ${fixed(summary?.cpuFrameMs?.median)} | ${fixed(summary?.latestAvailableGpuFrameMs?.median)} | ${fixed(summary?.renderPasses?.median)} |`;
  });

  return `# Native VFX qualification\n\n${settings.software ? `Explicit software diagnostic run. These observations do not qualify physical GPU performance. ${recipe}` : `Requested physical adapter: ${settings.requiredAdapter}. See each active-device identity and verification in report.json.`}\n\n| Backend | Native example | Quality | Transport | Sources | Repeat | Status | RAF median ms | CPU median ms | Latest GPU observation median ms | Render passes median |\n| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |\n${rows.join('\n')}\n\nRaw per-frame observations, startup samples, device labels, exact served-byte hashes and failures are retained in report.json. GPU observations resolve asynchronously and can repeat; they are not aligned to the other columns. WebGL2 times the GL command stream, including uploads; WebGPU sums render passes, excluding queue uploads. A null value means unavailable, never an estimated GPU duration. Engine-accounted GPU bytes are not driver VRAM.\n\nEach profile uses a fresh browser context, but browser/driver caches are not purged. Real RAF scheduling is unchanged. The native examples clamp incoming simulation time; compare wallSeconds, sceneAdvanceSeconds and simulationAdvanceSeconds before drawing any real-time conclusion. Samples shorter than a sustained workload must be treated as diagnostics.\n`;
};

export const runVfxPerformance = async (args: readonly string[]): Promise<void> => {
  const settings = parseSettings(args);

  if (settings === null) {
    return;
  }

  const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const output = resolve(repository, settings.output);
  const workspace = resolve(repository, '.workspace');

  assert(output.startsWith(`${workspace}${sep}`), 'Keep raw evidence in a new directory below .workspace.');
  mkdirSync(resolve(output, '..'), { recursive: true });
  mkdirSync(output);
  const git = (...arguments_: string[]): string => execFileSync('git', arguments_, { cwd: repository, encoding: 'utf8' }).trim();
  const profiles: Profile[] = [];
  const servedFiles = new Map<string, ServedFile>();
  const serverErrors: string[] = [];
  const report: Record<string, unknown> = {
    schema: 1,
    status: 'preparing',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    settings,
    command: [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
    scope: 'Complete native scene: backdrop, shared distortion capture, fluid solve, presentation, glow, foreground and native controls.',
    scheduling: 'Unmodified requestAnimationFrame; no deterministic stepping or simulation-only prewarm.',
    gpuTimingSemantics: {
      webgl2: 'Latest resolved timer for the complete GL frame command stream, including uploads.',
      webgpu: 'Latest resolved sum of frame render-pass timestamps, excluding queue uploads.',
      alignment: 'Asynchronous latest-available values may repeat and are not aligned to CPU/frame samples.',
    },
    allocationSemantics: {
      owned: 'Exact logical field/render-target ownership from native example metrics; resource pairs persist across frames.',
      residentBytes: 'Backend-accounted live texture/buffer bytes, not queried driver VRAM.',
      actualGpuAllocationCount: null,
      unavailableReason: 'RenderStats does not expose texture/buffer creation counts; no device-call interception is used during timing.',
    },
    environment: {
      node: process.version,
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model ?? null,
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
    },
    profiles,
    serverErrors,
  };

  const save = (): void => {
    report['servedFiles'] = [...servedFiles.values()].sort((a, b) => a.path.localeCompare(b.path));
    writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(output, 'summary.md'), summaryMarkdown(settings, profiles));
  };

  const sourceHash = (): string => hashSourceTree(coreSourceRoots(repository));
  const examplesHash = (): string => hashSourceTree([join(repository, 'examples/shared'), join(repository, 'examples/vfx')]);
  let browser: Browser | undefined;
  let startSource: string | undefined;
  let startExamples: string | undefined;
  const server = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');

      response.setHeader('Cache-Control', 'no-store');

      if (url.pathname === '/favicon.ico') {
        response.writeHead(204).end();

        return;
      }

      if (url.pathname === '/vfx.html') {
        const scenario = url.searchParams.get('scenario');

        assert(VFX_SCENARIOS.includes(scenario as VfxScenario), 'Unknown native example.');
        const imports = {
          ...runtimeImportMap('/dist/esm'),
          '@examples/runtime': '/examples/shared/runtime.js',
          '@examples/vfx-scene': '/examples/shared/vfx-scene.js',
        };

        response.setHeader('Content-Type', 'text/html');
        response.end(
          `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#040a12}canvas{outline:none;display:block}</style><script type="importmap">${JSON.stringify({ imports })}</script></head><body><script type="module">import { startVfxExample } from '@examples/vfx-scene'; await startVfxExample('${scenario}');</script></body></html>`,
        );

        return;
      }

      assert(
        ['/dist/esm/', '/examples/shared/', '/examples/vfx/'].some(prefix => url.pathname.startsWith(prefix)),
        'Path is outside the native runtime.',
      );
      const file = realpathSync(resolve(repository, `.${decodeURIComponent(url.pathname)}`));

      assert(
        ['dist/esm', 'examples/shared', 'examples/vfx'].some(directory => file.startsWith(`${join(repository, directory)}${sep}`)),
        'Path is outside the native runtime.',
      );
      const bytes = readFileSync(file);
      const path = relative(repository, file).split(sep).join('/');
      const entry = { path, bytes: bytes.length, sha256: hash(bytes) };
      const previous = servedFiles.get(path);

      assert(previous === undefined || previous.sha256 === entry.sha256, `Runtime bytes changed during the run: ${path}.`);
      servedFiles.set(path, entry);
      response.setHeader('Content-Type', extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream');
      response.end(bytes);
    } catch (error) {
      serverErrors.push(`${request.url}: ${errorMessage(error)}`);
      response.writeHead(404).end();
    }
  });

  try {
    assert.equal(git('rev-parse', 'HEAD'), settings.sha, '--sha does not match the current checkout.');
    const status = git('status', '--porcelain');

    assert(
      settings.allowDirty || status === '',
      'The checkout is dirty. Commit the candidate, or use explicit --software --allow-dirty diagnostics.',
    );
    startSource = sourceHash();
    startExamples = examplesHash();
    assert.equal(readSourceStamp(join(repository, 'dist')), startSource, 'dist is stale; run pnpm build before qualification.');
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-examples-sync.ts'], {
      cwd: repository,
      encoding: 'utf8',
      timeout: 60000,
    });
    report['provenance'] = {
      head: settings.sha,
      dirty: status !== '',
      gitStatus: status,
      trackedDiffSha256: hash(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: repository })),
      sourceHash: startSource,
      buildSourceStamp: readSourceStamp(join(repository, 'dist')),
      exampleSourceAndGeneratedHash: startExamples,
      runnerSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
      browserObserverSha256: hash(readFileSync(fileURLToPath(new URL('./vfx-performance-browser.ts', import.meta.url)))),
      reportPolicySha256: hash(readFileSync(fileURLToPath(new URL('./vfx-performance-report.ts', import.meta.url)))),
    };
    // Compile this standalone observer rather than serializing tsx functions,
    // whose injected naming helpers are closures unavailable in the browser.
    const observer = buildSync({
      entryPoints: [fileURLToPath(new URL('./vfx-performance-browser.ts', import.meta.url))],
      bundle: true,
      format: 'iife',
      globalName: 'ExoVfxObserver',
      platform: 'browser',
      target: 'es2022',
      keepNames: false,
      write: false,
    }).outputFiles[0].text;

    report['compiledObserverSha256'] = hash(observer);
    await new Promise<void>((resolveServer, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolveServer);
    });
    const address = server.address();

    assert(address !== null && typeof address !== 'string');
    report['status'] = 'running';
    save();

    for (const backend of settings.backends) {
      const launchArgs = getVfxLaunchArgs(backend, settings.software, settings.softwareVulkan);

      report[`launch-${backend}`] = {
        headless: settings.headless,
        executablePath: settings.executablePath ?? null,
        recipe: settings.software
          ? backend === 'webgpu' && settings.softwareVulkan
            ? 'software-vulkan'
            : 'standard-software'
          : 'hardware',
        args: launchArgs,
      };
      browser = await chromium.launch(
        automatedBrowserOptions('chromium', {
          headless: settings.headless,
          // The bundled headless shell has no WebGPU; the full Chromium channel does, headed or not.
          ...(settings.executablePath === undefined ? { channel: 'chromium' } : { executablePath: settings.executablePath }),
          args: launchArgs,
        }),
      );

      for (let repeat = 1; repeat <= settings.repeats; repeat++) {
        // Rotate quality order across repetitions to expose simple warm-cache/thermal order bias.
        const offset = (repeat - 1) % settings.qualities.length;
        const qualities: VfxQuality[] = [...settings.qualities.slice(offset), ...settings.qualities.slice(0, offset)];

        for (const scenario of settings.scenarios) {
          for (const quality of qualities) {
            for (const sourceCount of settings.sourceCounts) {
              for (const transport of settings.transports) {
                const profile: Profile = {
                  backend,
                  scenario,
                  quality,
                  transport,
                  repeat,
                  sourceCount,
                  status: 'running',
                  failure: null,
                  startedAt: new Date().toISOString(),
                  finishedAt: null,
                  navigationWallMs: null,
                  browserVersion: browser.version(),
                  observation: null,
                  adapterVerification: null,
                  summary: null,
                  pageErrors: [],
                  consoleErrors: [],
                };

                profiles.push(profile);
                save();
                console.log(
                  `VFX ${backend} ${scenario} ${quality} ${transport} sources ${sourceCount ?? 'native'} repeat ${repeat}: starting`,
                );
                const context = await browser.newContext({ viewport: { width: 1200, height: 720 }, deviceScaleFactor: 1 });
                let page: Page | undefined;

                try {
                  const observerOptions = {
                    backend,
                    quality,
                    warmupFrames: settings.warmupFrames,
                    frames: settings.frames,
                    timeoutMs: settings.timeoutMs,
                    sourceCount,
                    transport,
                  };

                  await context.addInitScript({
                    content: `${observer}\nExoVfxObserver.installVfxObserver(${JSON.stringify(observerOptions)});`,
                  });
                  page = await context.newPage();

                  page.on('pageerror', error => profile.pageErrors.push(error.message));
                  page.on('console', message => {
                    if (message.type() === 'error') {
                      profile.consoleErrors.push(message.text());
                    }
                  });
                  const navigationStart = performance.now();

                  await page.goto(`http://127.0.0.1:${address.port}/vfx.html?scenario=${scenario}`, {
                    waitUntil: 'domcontentloaded',
                    timeout: settings.timeoutMs,
                  });
                  profile.navigationWallMs = performance.now() - navigationStart;
                  await page.waitForFunction(
                    () => {
                      const state = (window as unknown as { __VFX_QUALIFICATION__?: VfxBrowserObservation }).__VFX_QUALIFICATION__;

                      return state?.ready || state?.done;
                    },
                    undefined,
                    { timeout: settings.timeoutMs, polling: 100 },
                  );
                  profile.observation = await readBrowserState(page);
                  assert.equal(profile.observation.failure, null);
                  assert(profile.observation.adapter !== null, 'The active backend did not report adapter metadata.');
                  profile.adapterVerification = verifyVfxAdapter(profile.observation.adapter, settings.requiredAdapter, settings.software);
                  assert(settings.software || profile.adapterVerification.verified, profile.adapterVerification.reason);
                  save();
                  await page.waitForFunction(
                    () => (window as unknown as { __VFX_QUALIFICATION__: VfxBrowserObservation }).__VFX_QUALIFICATION__.done,
                    undefined,
                    { timeout: settings.timeoutMs + 1000, polling: 100 },
                  );
                  profile.observation = await readBrowserState(page);
                  assert.equal(profile.observation.failure, null);
                  assert.equal(profile.observation.samples.length, settings.frames, 'The sample inventory is incomplete.');
                  assert.equal(
                    profile.observation.metadata['quality'],
                    quality,
                    'The native quality control did not match the requested profile.',
                  );

                  if (sourceCount !== null) {
                    const metrics = profile.observation.metadata['ownedResourcesAtEnd'] as Record<string, number>;

                    assert.equal(
                      metrics['activeDistortionSources'],
                      sourceCount,
                      'Active native distortion source count does not match the profile.',
                    );
                  }

                  assert.equal(
                    profile.observation.errors.length + profile.pageErrors.length + profile.consoleErrors.length,
                    0,
                    'The native example reported rendering errors.',
                  );
                  assert.deepEqual(profile.observation.metadata['engineErrorsAtEnd'], [], 'The engine retained rendering errors.');
                  assert.deepEqual(
                    profile.observation.metadata['controlsAtEnd'],
                    profile.observation.metadata['controls'],
                    'Native example controls changed during measurement.',
                  );

                  for (const sample of profile.observation.samples) {
                    assert(
                      Object.values(sample).every(value => value === null || Number.isFinite(value)),
                      'A non-finite frame observation was recorded.',
                    );
                  }

                  if (transport === 'semi-lagrangian') {
                    assert.equal(profile.observation.metadata['transport'], 'semi-lagrangian', 'The forced transport did not apply.');
                  }

                  profile.summary = summarizeVfxFrames(profile.observation.samples);

                  if (settings.captureSteps !== null) {
                    // Deterministic still: the same reset state advanced by identical fixed steps, one
                    // presented frame per step, so captures differ only by the selected profile.
                    // A string keeps tsx helpers such as __name out of the page.
                    await page.evaluate(`(async () => {
                    const scene = window.__EXO_VFX_EXAMPLE__.scene;
                    const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                    scene.step();
                    await frame();
                    scene.reset();
                    for (let index = 0; index < ${settings.captureSteps}; index++) {
                      scene.step();
                      await frame();
                    }
                  })()`);
                    const capture = join(settings.output, `${backend}-${scenario}-${quality}-${transport}-r${repeat}.png`);

                    await page.locator('canvas').first().screenshot({ path: capture });
                    profile.capture = relative(settings.output, capture).replaceAll('\\', '/');
                  }

                  profile.status = 'passed';
                  console.log(
                    `VFX ${backend} ${scenario} ${quality} ${transport} repeat ${repeat}: ${settings.frames} frames, ${profile.summary.wallSeconds.toFixed(2)} wall seconds`,
                  );
                } catch (error) {
                  profile.status = 'failed';
                  profile.failure = errorMessage(error);

                  if (page !== undefined) {
                    // Preserve partial observations even when the frame deadline expires.
                    // A stuck renderer must not make failure reporting wait indefinitely.
                    const partial = await Promise.race([
                      readBrowserState(page).catch(() => undefined),
                      new Promise<undefined>(resolvePartial => setTimeout(() => resolvePartial(undefined), 1000)),
                    ]);

                    if (partial !== undefined) {
                      profile.observation = partial;
                    }
                  }

                  throw error;
                } finally {
                  profile.finishedAt = new Date().toISOString();
                  save();
                  await context.close();
                }
              }
            }
          }
        }
      }

      await browser.close();
      browser = undefined;
    }

    assert.equal(serverErrors.length, 0, 'Some native runtime assets did not load.');
    assert.equal(git('rev-parse', 'HEAD'), settings.sha, 'HEAD changed during qualification.');
    assert.equal(sourceHash(), startSource, 'Runtime sources changed during qualification.');
    assert.equal(examplesHash(), startExamples, 'Example sources or generated files changed during qualification.');
    assert.equal(readSourceStamp(join(repository, 'dist')), startSource, 'The build stamp changed during qualification.');

    for (const file of servedFiles.values()) {
      assert.equal(hash(readFileSync(join(repository, file.path))), file.sha256, `Served runtime bytes changed: ${file.path}.`);
    }

    if (!settings.allowDirty) {
      assert.equal(git('status', '--porcelain'), '', 'The checkout changed during hardware qualification.');
    }

    report['status'] = settings.software ? 'diagnostic-passed' : 'hardware-profile-passed';
    report['finishedHead'] = git('rev-parse', 'HEAD');
  } catch (error) {
    report['status'] = 'failed';
    report['failure'] = errorMessage(error);

    throw error;
  } finally {
    report['finishedAt'] = new Date().toISOString();
    save();
    await browser?.close();
    await new Promise<void>(resolveServer => server.close(() => resolveServer()));
    console.log(`VFX evidence: ${relative(repository, output)}`);
  }
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await runVfxPerformance(process.argv.slice(2));
}
