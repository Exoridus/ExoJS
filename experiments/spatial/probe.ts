import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

import type { LabSettings } from './SpatialPopulation';

type Backend = 'webgl2' | 'webgpu';
type JsonRecord = Record<string, unknown>;
type Kind = 'culling' | 'texture-order' | 'queue-counter' | 'gl-recovery' | 'depth-lifetime' | 'gpu-terminal';
interface Options {
  url: string;
  out: string;
  executable?: string;
  softwareProfile: 'default' | 'chromium-vulkan';
  timeout: number;
}
interface ProbeCase {
  id: string;
  kind: Kind;
  settings: LabSettings;
  camera: { yaw: number; pitch: number; distance: number; orthographic: boolean };
}
interface LabApi {
  ready: boolean;
  configure(settings: Partial<LabSettings>): Promise<void>;
  setCamera(settings: ProbeCase['camera']): void;
  step(time: number): Promise<JsonRecord>;
  metadata(): Promise<JsonRecord>;
  dispose(): Promise<void>;
  verifyGlRecovery(): Promise<JsonRecord>;
  probeBaselineDepthLifetime(): Promise<JsonRecord>;
  verifyGpuIntentionalLoss(): Promise<JsonRecord>;
  scene: { settings: LabSettings; spatial: { target: unknown } | null };
  app: {
    width: number;
    height: number;
    pixelRatio: number;
    backend: {
      device: GPUDevice;
      readPixels(target: unknown, x: number, y: number, width: number, height: number): Promise<Uint8ClampedArray>;
    };
  };
}
interface FileDigest {
  path: string;
  bytes: number;
  sha256: string;
}
interface SourceIdentity {
  revision: string;
  status: string;
  files: FileDigest[];
  fingerprint: string;
  runtimeFingerprint: string;
}
interface BuildIdentity {
  url: string;
  manifest: JsonRecord;
  manifestSha256: string;
  artifacts: FileDigest[];
  artifactFingerprint: string;
  runtimeSourceMismatches: string[];
}
interface ProbeResult {
  backend: Backend;
  definition: ProbeCase;
  acquisition: 'running' | 'complete' | 'failed' | 'interrupted';
  check: 'diagnostic' | 'passed' | 'failed' | 'known-baseline-defect' | 'unsupported';
  events: JsonRecord[];
  warmup: JsonRecord[];
  samples: JsonRecord[];
  metadataBefore?: JsonRecord;
  metadataAfter?: JsonRecord;
  actualSettings?: LabSettings;
  pixels?: JsonRecord;
  observation?: JsonRecord;
  error?: JsonRecord;
  cleanupError?: JsonRecord;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const execFileAsync = promisify(execFile);
const runtimeNames = new Set([
  'LabScene.ts',
  'SpatialCamera.ts',
  'SpatialPopulation.ts',
  'SpatialRenderer.ts',
  'geometry.ts',
  'lab.ts',
  'lifecycleChecks.ts',
  'native.ts',
  'pixelChecks.ts',
  'spatialMath.ts',
  'spatial.vert',
  'spatial.frag',
  'spatial.wgsl',
  'index.html',
  'native.html',
  'lab.css',
]);
const camera = { yaw: 0.65, pitch: 0.55, distance: 19, orthographic: false };
const baseSettings: LabSettings = {
  mode: 'spatial-sprites',
  count: 8192,
  dynamic: false,
  orbit: false,
  depth: true,
  transparent: false,
  textureCount: 1,
  geometryCount: 1,
  orthographic: false,
  culling: false,
  ui: false,
  diagnostic: false,
};
const warmTimes = [0, 1 / 60];
const sampleTimes = [2 / 60, 3 / 60, 4 / 60, 5 / 60];
let interrupted = false;
let interruptCode = 130;
let activeContext: BrowserContext | undefined;

const usage = `Supplemental spatial diagnostics; no throughput or hardware qualification

node --import tsx experiments/spatial/probe.ts --url http://127.0.0.1:4178 --out .workspace/spatial/probe-01 [options]

  --executable <path>          Explicit Chromium executable
  --software-profile <id>     default or chromium-vulkan (default: default)
  --timeout <ms>              Per operation, 1000..60000 (default: 45000)
  --help                     Print help without starting a browser

Both backends run sequentially, with a fresh page for every case and manual=1&benchmark=1.
Culling compares 8192 objects at distance 6 with identical time/settings except the culling flag.
Texture-order cases compare opaque/transparent populations of 1024 and 8192 using 16 textures.
Each counter case retains two warm frames and four sampled frames, not a timing distribution.
WebGPU also instruments actual queue.writeBuffer bytes for projected dynamic sprites.
Lifecycle checks use separate pages; the known baseline depth leak remains an explicit failure.
Output must be a new empty ignored directory, or an external directory outside the repository.
The caller owns the server. No core source or running server is changed by this command.
`;

function parseOptions(argv: string[]): Options {
  const options: Options = { url: 'http://127.0.0.1:4178', out: '', softwareProfile: 'default', timeout: 45_000 };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    const value = argv[++index];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
    if (flag === '--url') options.url = value;
    else if (flag === '--out') options.out = resolve(value);
    else if (flag === '--executable') options.executable = resolve(value);
    else if (flag === '--software-profile') {
      if (value !== 'default' && value !== 'chromium-vulkan') throw new Error('Unsupported software profile.');
      options.softwareProfile = value;
    } else if (flag === '--timeout') {
      const timeout = Number(value);
      if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 60_000) throw new Error('--timeout must be 1000..60000.');
      options.timeout = timeout;
    } else throw new Error(`Unknown option ${flag}.`);
  }
  if (!options.out) throw new Error('--out is required.');
  const url = new URL(options.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('--url must use HTTP(S).');
  return options;
}

function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}
function errorInfo(error: unknown): JsonRecord {
  return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { message: String(error) };
}
async function saveJson(path: string, value: unknown): Promise<void> {
  await writeFile(
    `${path}.tmp`,
    `${JSON.stringify(
      value,
      (_key, item: unknown) => (typeof item === 'number' && !Number.isFinite(item) ? { nonFinite: String(item) } : item),
      2,
    )}\n`,
  );
  await rename(`${path}.tmp`, path);
}
async function bounded<T>(promise: Promise<T>, timeout: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${timeout} ms.`)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function git(args: string[]): Promise<string> {
  return (await execFileAsync('git', args, { cwd: root, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })).stdout;
}
async function prepareOutput(directory: string): Promise<void> {
  const local = relative(root, directory);
  if (local === '') throw new Error('Output cannot be the repository root.');
  if (!local.startsWith(`..${sep}`) && !isAbsolute(local)) {
    await git(['check-ignore', '--quiet', '--', join(local, 'probe.json')]).catch(() => {
      throw new Error('Repository-local output must be ignored by Git.');
    });
  }
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length !== 0) throw new Error('Output directory must be empty; prior evidence is never overwritten.');
}
async function sourceIdentity(): Promise<SourceIdentity> {
  const paths = (await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']))
    .split('\0')
    .filter(
      path =>
        path.startsWith('src/') ||
        /^packages\/[^/]+\/src\//.test(path) ||
        /^experiments\/spatial\/[^/]+\.(?:ts|vert|frag|wgsl|html|css)$/.test(path) ||
        /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json)$/.test(path),
    );
  const files: FileDigest[] = [];
  for (const path of [...new Set(paths)].sort()) {
    const bytes = await readFile(join(root, path));
    files.push({ path, bytes: bytes.length, sha256: digest(bytes) });
  }
  const runtime = files.filter(file => !file.path.startsWith('experiments/spatial/') || runtimeNames.has(basename(file.path)));
  return {
    revision: (await git(['rev-parse', 'HEAD'])).trim(),
    status: (await git(['status', '--porcelain'])).trim(),
    files,
    fingerprint: digest(JSON.stringify(files)),
    runtimeFingerprint: digest(JSON.stringify(runtime)),
  };
}
async function buildIdentity(options: Options, sources: SourceIdentity): Promise<BuildIdentity> {
  const manifestUrl = new URL('/build-manifest.json', options.url).href;
  const response = await fetch(manifestUrl, { signal: AbortSignal.timeout(options.timeout), cache: 'no-store' });
  if (!response.ok) throw new Error(`Build manifest returned HTTP ${response.status}.`);
  const raw = await response.text();
  const manifest = JSON.parse(raw) as JsonRecord;
  const files = manifest['files'] as Record<string, unknown> | undefined;
  if (files === undefined || typeof files !== 'object') throw new Error('Build manifest has no source file identities.');
  const runtimeSourceMismatches = sources.files
    .filter(
      file => file.path.startsWith('experiments/spatial/') && runtimeNames.has(basename(file.path)) && files[file.path] !== file.sha256,
    )
    .map(file => file.path);
  const metafile = manifest['metafile'] as { outputs?: Record<string, unknown> } | undefined;
  const artifactNames = [
    ...new Set(['index.html', 'native.html', 'lab.css', ...Object.keys(metafile?.outputs ?? {}).map(path => basename(path))]),
  ].sort();
  const artifacts: FileDigest[] = [];
  for (const path of artifactNames) {
    const artifact = await fetch(new URL(`/${path}`, options.url), { signal: AbortSignal.timeout(options.timeout), cache: 'no-store' });
    if (!artifact.ok) throw new Error(`Served artifact ${path} returned HTTP ${artifact.status}.`);
    const bytes = new Uint8Array(await artifact.arrayBuffer());
    artifacts.push({ path, bytes: bytes.length, sha256: digest(bytes) });
  }
  return {
    url: manifestUrl,
    manifest,
    manifestSha256: digest(raw),
    artifacts,
    artifactFingerprint: digest(JSON.stringify(artifacts)),
    runtimeSourceMismatches,
  };
}
function launchArgs(options: Options, backend: Backend): string[] {
  if (options.softwareProfile === 'chromium-vulkan')
    return [
      '--enable-webgl',
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--enable-features=Vulkan',
      '--use-vulkan=swiftshader',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-vulkan-surface',
    ];
  return backend === 'webgpu' ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] : ['--enable-webgl', '--use-angle=swiftshader'];
}
function cases(backend: Backend): ProbeCase[] {
  const result: ProbeCase[] = [false, true].map(culling => ({
    id: `culling-8192-${culling ? 'on' : 'off'}`,
    kind: 'culling',
    settings: { ...baseSettings, culling },
    camera: { ...camera, distance: 6 },
  }));
  for (const count of [1024, 8192])
    for (const transparent of [false, true])
      result.push({
        id: `textures16-${count}-${transparent ? 'transparent' : 'opaque'}-orbit`,
        kind: 'texture-order',
        settings: { ...baseSettings, count, textureCount: 16, transparent, orbit: true },
        camera: { ...camera },
      });
  if (backend === 'webgpu')
    result.push({
      id: 'projected-1024-dynamic-queue-counter',
      kind: 'queue-counter',
      settings: { ...baseSettings, mode: 'projected', count: 1024, dynamic: true, depth: false },
      camera: { ...camera },
    });
  if (backend === 'webgl2')
    result.push({
      id: 'context-loss-restoration',
      kind: 'gl-recovery',
      settings: { ...baseSettings, mode: 'hybrid', count: 128, ui: true, diagnostic: true },
      camera: { ...camera },
    });
  else {
    result.push({
      id: 'baseline-depth-target-lifetime',
      kind: 'depth-lifetime',
      settings: { ...baseSettings, mode: 'projected', count: 128, depth: false },
      camera: { ...camera },
    });
    result.push({
      id: 'intentional-device-destruction',
      kind: 'gpu-terminal',
      settings: { ...baseSettings, mode: 'hybrid', count: 128, ui: true, diagnostic: true },
      camera: { ...camera },
    });
  }
  return result;
}

async function pixelIdentity(page: Page): Promise<JsonRecord> {
  return page.evaluate(async () => {
    const api = (window as unknown as { spatialLab: LabApi }).spatialLab;
    const target = api.scene.spatial?.target;
    if (target === undefined) throw new Error('Culling readback requires the native spatial target.');
    const { width, height } = api.app;
    const pixels = await api.app.backend.readPixels(target, 0, 0, width, height);
    const bytes = new Uint8Array(pixels.length);
    bytes.set(pixels);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    let nonClearPixels = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset] !== 15 || pixels[offset + 1] !== 23 || pixels[offset + 2] !== 31 || pixels[offset + 3] !== 255) nonClearPixels++;
    }
    return {
      width,
      height,
      bytes: pixels.length,
      sha256: [...hash].map(value => value.toString(16).padStart(2, '0')).join(''),
      nonClearPixels,
      source: 'actual ExoJS backend.readPixels(spatial target), after all sampled frames',
      comparison: 'Exact RGBA hash; no tolerance, screenshot rescaling or asynchronous presentation involved.',
    };
  });
}

async function queueCounter(page: Page): Promise<{ warmup: JsonRecord[]; samples: JsonRecord[]; observation: JsonRecord }> {
  return page.evaluate(
    async ({ warmTimes, sampleTimes }) => {
      const api = (window as unknown as { spatialLab: LabApi }).spatialLab;
      const queue = api.app.backend.device.queue;
      const original = queue.writeBuffer;
      const descriptor = Object.getOwnPropertyDescriptor(queue, 'writeBuffer');
      let calls: JsonRecord[] = [];
      // Avoid tsx's inferred-function-name helper in Playwright's serialized
      // callback: the browser must execute this closure without host helpers.
      const replacement: GPUQueue['writeBuffer'] = Object.assign((...args: Parameters<GPUQueue['writeBuffer']>) => {
        const [buffer, bufferOffset, data, dataOffset = 0, size] = args;
        const elementBytes =
          ArrayBuffer.isView(data) && 'BYTES_PER_ELEMENT' in data
            ? Number((data as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT)
            : 1;
        const bytes = size === undefined ? data.byteLength - dataOffset * elementBytes : size * elementBytes;
        // Forward exactly the original arguments. Typed-array offsets/sizes are
        // elements; DataView, ArrayBuffer and SharedArrayBuffer offsets are bytes.
        Reflect.apply(original, queue, args);
        calls.push({
          bytes,
          elementBytes,
          bufferOffset,
          dataOffset,
          size: size ?? null,
          dataType: data.constructor.name,
          destinationLabel: buffer.label,
          destinationBytes: buffer.size,
        });
        return undefined;
      }, {});
      const warmup: JsonRecord[] = [];
      const samples: JsonRecord[] = [];
      let restored = false;
      Object.defineProperty(queue, 'writeBuffer', { configurable: true, writable: true, value: replacement });
      try {
        for (const [phase, times] of [
          ['warmup', warmTimes],
          ['sample', sampleTimes],
        ] as const) {
          for (const time of times) {
            calls = [];
            const sample = await api.step(time);
            const actualWriteBufferBytes = calls.reduce((sum, call) => sum + Number(call['bytes']), 0);
            const logicalBufferUploadBytes = Number(sample['bufferUploadBytes']);
            const value = {
              time,
              ...sample,
              actualWriteBufferCalls: [...calls],
              actualWriteBufferBytes,
              logicalBufferUploadBytes,
              counterShortfallBytes: actualWriteBufferBytes - logicalBufferUploadBytes,
              timingQualification: 'Instrumented queue method; CPU/GPU timings are raw diagnostics and must not enter timing comparisons.',
            };
            (phase === 'warmup' ? warmup : samples).push(value);
          }
        }
      } finally {
        if (descriptor === undefined) Reflect.deleteProperty(queue, 'writeBuffer');
        else Object.defineProperty(queue, 'writeBuffer', descriptor);
        restored = queue.writeBuffer === original;
      }
      if (!restored) throw new Error('The original GPUQueue.writeBuffer method was not restored.');
      return {
        warmup,
        samples,
        observation: {
          instrumented: true,
          methodRestored: restored,
          measuredFramesWithUnderreport: samples.filter(sample => Number(sample['counterShortfallBytes']) > 0).length,
          measuredFramesWithZeroLogicalButActualWrites: samples.filter(
            sample => Number(sample['logicalBufferUploadBytes']) === 0 && Number(sample['actualWriteBufferBytes']) > 0,
          ).length,
          scope:
            'Actual GPUQueue.writeBuffer traffic versus native bufferUploadBytes; excludes writeTexture, command-buffer copies and driver allocation.',
        },
      };
    },
    { warmTimes, sampleTimes },
  );
}

async function runCase(browser: Browser, backend: Backend, definition: ProbeCase, options: Options): Promise<ProbeResult> {
  const result: ProbeResult = { backend, definition, acquisition: 'running', check: 'diagnostic', events: [], warmup: [], samples: [] };
  const path = join(options.out, `${backend}-${definition.id}.json`);
  const context = await browser.newContext({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
  activeContext = context;
  const page = await context.newPage();
  page.setDefaultTimeout(options.timeout);
  const event = (kind: string, details: JsonRecord): void => {
    if (result.events.length < 1000) result.events.push({ at: new Date().toISOString(), kind, ...details });
  };
  page.on('pageerror', error => event('pageerror', errorInfo(error)));
  page.on('crash', () => event('crash', {}));
  page.on('console', message => {
    if (message.type() === 'warning' || message.type() === 'error') event('console', { level: message.type(), message: message.text() });
  });
  page.on('requestfailed', request => event('requestfailed', { url: request.url(), error: request.failure()?.errorText }));
  const call = <T>(promise: Promise<T>, label: string): Promise<T> =>
    bounded(promise, options.timeout, `${backend}/${definition.id}: ${label}`);
  try {
    const url = new URL('/', options.url);
    url.searchParams.set('backend', backend);
    url.searchParams.set('manual', '1');
    url.searchParams.set('benchmark', '1');
    await page.goto(url.href, { waitUntil: 'load', timeout: options.timeout });
    await page.waitForFunction(() => (window as unknown as { spatialLab?: LabApi }).spatialLab?.ready === true);
    result.metadataBefore = await call(
      page.evaluate(() => (window as unknown as { spatialLab: LabApi }).spatialLab.metadata()),
      'metadata',
    );
    if (result.metadataBefore['backend'] !== backend)
      throw new Error(`Requested ${backend}, received ${String(result.metadataBefore['backend'])}.`);
    result.actualSettings = await call(
      page.evaluate(
        async ({ settings, camera }) => {
          const api = (window as unknown as { spatialLab: LabApi }).spatialLab;
          await api.configure(settings);
          api.setCamera(camera);
          return { ...api.scene.settings };
        },
        { settings: definition.settings, camera: definition.camera },
      ),
      'configure',
    );
    await saveJson(path, result);
    if (definition.kind === 'queue-counter') {
      Object.assign(result, await call(queueCounter(page), 'instrumented queue counter'));
      if (Number(result.observation?.['measuredFramesWithUnderreport'] ?? 0) > 0) result.check = 'known-baseline-defect';
    } else {
      for (const time of warmTimes)
        result.warmup.push(
          await call(
            page.evaluate(
              time => (window as unknown as { spatialLab: LabApi }).spatialLab.step(time),
              definition.kind === 'culling' ? 0 : time,
            ),
            'warm frame',
          ),
        );
      if (definition.kind === 'culling' || definition.kind === 'texture-order') {
        for (const time of sampleTimes) {
          result.samples.push(
            await call(
              page.evaluate(
                time => (window as unknown as { spatialLab: LabApi }).spatialLab.step(time),
                definition.kind === 'culling' ? 0 : time,
              ),
              'sample frame',
            ),
          );
          await saveJson(path, result);
        }
        if (definition.kind === 'culling') result.pixels = await call(pixelIdentity(page), 'target pixel hash');
      } else {
        result.observation = await call(
          page.evaluate(async kind => {
            const api = (window as unknown as { spatialLab: LabApi }).spatialLab;
            if (kind === 'gl-recovery') return api.verifyGlRecovery();
            if (kind === 'depth-lifetime') return api.probeBaselineDepthLifetime();
            return api.verifyGpuIntentionalLoss();
          }, definition.kind),
          'lifecycle diagnostic',
        );
        const observation = result.observation;
        const cycles = observation['cycles'];
        const knownLeak =
          definition.kind === 'depth-lifetime' &&
          observation['passed'] === false &&
          Array.isArray(cycles) &&
          cycles.length === 4 &&
          cycles.every((cycle: unknown) => cycle !== null && typeof cycle === 'object' && (cycle as JsonRecord)['leakedBytes'] === 4096);
        result.check =
          observation['supported'] === false
            ? 'unsupported'
            : observation['passed'] === true
              ? 'passed'
              : knownLeak
                ? 'known-baseline-defect'
                : 'failed';
      }
    }
    result.metadataAfter = await call(
      page.evaluate(() => (window as unknown as { spatialLab: LabApi }).spatialLab.metadata()),
      'final metadata',
    );
    const engineErrors = result.metadataAfter['errors'];
    if (Array.isArray(engineErrors) && engineErrors.length > 0) throw new Error(`Native rendering errors: ${JSON.stringify(engineErrors)}`);
    if (result.events.some(value => value['kind'] === 'pageerror' || value['kind'] === 'crash'))
      throw new Error('Page error/crash recorded.');
    result.acquisition = 'complete';
  } catch (error) {
    result.acquisition = interrupted ? 'interrupted' : 'failed';
    result.check = 'failed';
    result.error = errorInfo(error);
  } finally {
    // Intentional device destruction is terminal. Closing its page is cleanup;
    // no queue wait or rendering is attempted on that deliberately dead device.
    if (!interrupted && definition.kind !== 'gpu-terminal' && !page.isClosed()) {
      try {
        await call(
          page.evaluate(() => (window as unknown as { spatialLab?: LabApi }).spatialLab?.dispose()),
          'dispose',
        );
      } catch (error) {
        result.cleanupError = errorInfo(error);
        result.acquisition = 'failed';
        result.check = 'failed';
      }
    }
    await context.close().catch(error => {
      result.cleanupError = errorInfo(error);
      result.acquisition = 'failed';
      result.check = 'failed';
    });
    activeContext = undefined;
    await saveJson(path, result);
  }
  console.log(`${backend}/${definition.id}: ${result.acquisition}, ${result.check}`);
  return result;
}

function comparisons(results: ProbeResult[]): JsonRecord {
  const culling: JsonRecord[] = [];
  const textureOrder: JsonRecord[] = [];
  for (const backend of ['webgl2', 'webgpu'] as const) {
    const off = results.find(result => result.backend === backend && result.definition.id === 'culling-8192-off');
    const on = results.find(result => result.backend === backend && result.definition.id === 'culling-8192-on');
    const offHash = off?.pixels?.['sha256'];
    const onHash = on?.pixels?.['sha256'];
    culling.push({
      backend,
      count: 8192,
      distance: 6,
      time: 0,
      checks: {
        bothAcquired: off?.acquisition === 'complete' && on?.acquisition === 'complete',
        exactPixelsPreserved: typeof offHash === 'string' && offHash === onHash,
        visibleContent: Number(on?.pixels?.['nonClearPixels'] ?? 0) > 0,
        cullingActuallyRemovedObjects: on?.samples.length === 4 && on.samples.every(sample => Number(sample['spatialCulled']) > 0),
        uncullSubmittedAll: off?.samples.length === 4 && off.samples.every(sample => Number(sample['spatialSubmitted']) === 8192),
      },
      offHash: offHash ?? null,
      onHash: onHash ?? null,
      offCounters: off?.samples ?? [],
      onCounters: on?.samples ?? [],
    });
    for (const count of [1024, 8192]) {
      const selected = results.filter(
        result => result.backend === backend && result.definition.kind === 'texture-order' && result.definition.settings.count === count,
      );
      textureOrder.push({
        backend,
        count,
        textureCount: 16,
        cases: selected.map(result => ({
          transparent: result.definition.settings.transparent,
          acquisition: result.acquisition,
          samples: result.samples,
        })),
        interpretation:
          'Ordering/batching counter diagnostic. Opaque and blended pixels have different semantics; no frame-time speedup claim.',
      });
    }
  }
  return { culling, textureOrder };
}

async function main(options: Options): Promise<void> {
  await prepareOutput(options.out);
  const sourceBefore = await sourceIdentity();
  await saveJson(join(options.out, 'source-before.json'), sourceBefore);
  const buildBefore = await buildIdentity(options, sourceBefore);
  await saveJson(join(options.out, 'served-build-before.json'), buildBefore);
  if (buildBefore.runtimeSourceMismatches.length > 0)
    throw new Error(`Served runtime differs from local source: ${buildBefore.runtimeSourceMismatches.join(', ')}`);
  const results: ProbeResult[] = [];
  const report: JsonRecord = {
    startedAt: new Date().toISOString(),
    options,
    classification: 'supplemental correctness and counter diagnostics',
    protocol: {
      backends: ['webgl2', 'webgpu'],
      sequential: true,
      freshPagePerCase: true,
      viewport: [960, 600],
      dpr: 1,
      warmupFrames: 2,
      sampledFrames: 4,
      cullingTime: 0,
      warmTimes,
      sampleTimes,
      expectedCases: 16,
    },
    limitations: [
      'No throughput distribution, physical GPU qualification or backend speed ranking.',
      'Raw frame timings are incidental; the queue-counter case changes method dispatch and must not enter timing comparisons.',
      'Culling uses identical image inputs except visibility rejection. Transparency changes compositing semantics.',
      'Known baseline depth-lifetime failures and observed native counter underreport remain failures and are excluded from passed checks.',
      'Intentional WebGPU destruction is terminal and does not qualify unknown-loss recovery.',
      'Heap/forced-GC diagnostics are intentionally omitted.',
    ],
    browsers: [],
    errors: [],
  };
  await saveJson(join(options.out, 'probe.json'), report);
  try {
    for (const backend of ['webgl2', 'webgpu'] as const) {
      if (interrupted) break;
      let browser: Browser | undefined;
      try {
        const args = launchArgs(options, backend);
        browser = await chromium.launch({ executablePath: options.executable, headless: true, args, timeout: options.timeout });
        (report['browsers'] as JsonRecord[]).push({
          backend,
          version: browser.version(),
          executable: options.executable ?? chromium.executablePath(),
          args,
          profile: options.softwareProfile,
        });
        for (const definition of cases(backend)) {
          if (interrupted) break;
          results.push(await runCase(browser, backend, definition, options));
          report['results'] = results.map(result => ({
            backend: result.backend,
            id: result.definition.id,
            acquisition: result.acquisition,
            check: result.check,
          }));
          await saveJson(join(options.out, 'probe.json'), report);
        }
      } catch (error) {
        (report['errors'] as JsonRecord[]).push({ backend, ...errorInfo(error) });
      } finally {
        if (browser !== undefined) await browser.close().catch(() => undefined);
      }
    }
  } finally {
    const sourceAfter = await sourceIdentity();
    await saveJson(join(options.out, 'source-after.json'), sourceAfter);
    let buildAfter: BuildIdentity | undefined;
    try {
      buildAfter = await buildIdentity(options, sourceAfter);
      await saveJson(join(options.out, 'served-build-after.json'), buildAfter);
    } catch (error) {
      (report['errors'] as JsonRecord[]).push({ stage: 'final-build-identity', ...errorInfo(error) });
    }
    const compared = comparisons(results);
    await saveJson(join(options.out, 'comparisons.json'), compared);
    const cullingPassed = (compared['culling'] as JsonRecord[]).every(row =>
      Object.values(row['checks'] as JsonRecord).every(value => value === true),
    );
    const stable =
      sourceBefore.fingerprint === sourceAfter.fingerprint &&
      buildAfter !== undefined &&
      buildBefore.manifestSha256 === buildAfter.manifestSha256 &&
      buildBefore.artifactFingerprint === buildAfter.artifactFingerprint &&
      buildAfter.runtimeSourceMismatches.length === 0;
    Object.assign(report, {
      finishedAt: new Date().toISOString(),
      interrupted,
      sourceStable: sourceBefore.fingerprint === sourceAfter.fingerprint,
      runtimeStable: sourceBefore.runtimeFingerprint === sourceAfter.runtimeFingerprint,
      servedInputsStable: stable,
      completedCases: results.filter(result => result.acquisition === 'complete').length,
      failedCases: results.filter(result => result.acquisition === 'failed').length,
      passedChecks: results.filter(result => result.check === 'passed').length,
      knownBaselineFailures: results.filter(result => result.check === 'known-baseline-defect').length,
      failedChecks: results.filter(result => result.check === 'failed').length,
      unsupportedChecks: results.filter(result => result.check === 'unsupported').length,
      cullingChecksPassed: cullingPassed,
      qualification: 'not performed',
    });
    const acquired =
      !interrupted &&
      stable &&
      cullingPassed &&
      results.length === 16 &&
      results.every(result => result.acquisition === 'complete' && result.check !== 'failed') &&
      (report['errors'] as unknown[]).length === 0;
    report['acquisitionComplete'] = acquired;
    report['allChecksPassed'] =
      acquired && !results.some(result => result.check === 'known-baseline-defect' || result.check === 'unsupported');
    await saveJson(join(options.out, 'probe.json'), report);
    const evidence = [];
    for (const path of (await readdir(options.out)).filter(path => path.endsWith('.json')).sort()) {
      const bytes = await readFile(join(options.out, path));
      evidence.push({ path, bytes: bytes.length, sha256: digest(bytes) });
    }
    await saveJson(join(options.out, 'SHA256SUMS.json'), evidence);
    process.exitCode = interrupted ? interruptCode : acquired ? 0 : 1;
  }
}

if (process.argv.includes('--help')) console.log(usage);
else {
  process.on('SIGINT', () => {
    interrupted = true;
    interruptCode = 130;
    void activeContext?.close().catch(() => undefined);
  });
  process.on('SIGTERM', () => {
    interrupted = true;
    interruptCode = 143;
    void activeContext?.close().catch(() => undefined);
  });
  await main(parseOptions(process.argv.slice(2))).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
