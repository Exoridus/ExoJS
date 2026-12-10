import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

type Backend = 'webgl2' | 'webgpu';
type SoftwareProfile = 'chromium-vulkan';
type Mode = 'native-2d' | 'available-2d' | 'projected' | 'spatial-sprites' | 'hybrid' | 'meshes' | 'mixed';
type RecordValue = Record<string, unknown>;
interface Settings {
  mode: Mode;
  count: number;
  dynamic: boolean;
  orbit: boolean;
  depth: boolean;
  transparent: boolean;
  textureCount: number;
  geometryCount: number;
  orthographic: boolean;
  culling: boolean;
  ui: boolean;
  diagnostic: boolean;
}
interface LabApi {
  ready: boolean;
  metadata(): Promise<RecordValue>;
  configure(settings: Partial<Settings>): Promise<void>;
  step(time: number): Promise<RecordValue>;
  setCamera(settings: { yaw: number; pitch: number; distance: number; orthographic: boolean }): void;
  verify(): Promise<unknown>;
}
interface Options {
  url: string;
  out: string;
  full: boolean;
  physical: boolean;
  softwareProfile?: SoftwareProfile;
  headed: boolean;
  media: boolean;
  video: boolean;
  executable?: string;
  backends: Backend[];
  modes: Mode[];
  counts?: number[];
  cells: string[];
  warmup: number;
  samples: number;
  repeats: number;
  timeout: number;
  seed: number;
  list: boolean;
}
interface Cell {
  id: string;
  family: string;
  comparison: string;
  settings: Settings;
}
interface FileDigest {
  path: string;
  bytes: number;
  sha256: string;
}
interface CellResult {
  backend: Backend;
  repeat: number;
  ordinal: number;
  cell: Cell;
  status: 'complete' | 'failed';
  samples: number;
  metadata?: RecordValue;
  surface?: RecordValue;
  device?: RecordValue;
  launch?: { profile: string; args: string[] };
  startupMs?: number;
  configureMs?: number;
  metrics?: Record<string, { count: number; median: number; p95: number; min: number; max: number }>;
  error?: RecordValue;
}

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const allModes: Mode[] = ['native-2d', 'available-2d', 'projected', 'spatial-sprites', 'hybrid', 'meshes', 'mixed'];
const camera = { yaw: 0.65, pitch: 0.55, distance: 19, orthographic: false };
const width = 960;
const height = 600;
const dpr = 1;
let interrupted = false;

const usage = `Spatial research runner (not a release qualification)

node --import tsx experiments/spatial/measure.ts --url http://127.0.0.1:4178 --out .workspace/spatial/run-01 [options]

  --quick | --full        Default quick: counts 128,1024; full adds 8192 and stress cells
  --backends <csv>        webgl2,webgpu (sequential, default both)
  --modes <csv>           native-2d,available-2d,projected,spatial-sprites,hybrid,meshes,mixed
  --counts <csv>          Override populations (1..100000)
  --cells <csv>           Exact cell IDs or ID substrings, combined with mode/count filters
  --warmup <n>           Default 12; 0..1000
  --samples <n>          Default 32; 1..10000
  --repeats <n>          Default 2; 1..20; alternating shuffled/reversed order
  --seed <n>             Deterministic order seed, default 16751059
  --timeout <ms>         Per navigation/API operation, default 45000, maximum 60000
  --executable <path>    Explicit Chromium executable, otherwise Playwright's installed browser
  --physical             No software-forcing flags; headed; reject software/unknown device identity
  --software-profile <id> Optional chromium-vulkan software workaround; incompatible with --physical
  --headed               Show browser (default headless unless --physical)
  --no-media             Skip screenshots and deterministic motion capture
  --no-video             Keep stills, skip the 4-second frame sequence and optional MP4
  --list                 Print selected cells without starting a browser; --out is unnecessary
  --help                 Print this help

Each timed cell gets a fresh page. Native/unused-availability cells use /native.html;
other cells use /. No pages or backend measurements run concurrently.
Output must be a new empty directory outside Git tracking (inside the repo it must be ignored).
`;

function parseOptions(argv: string[]): Options {
  const options: Options = {
    url: 'http://127.0.0.1:4178',
    out: '',
    full: false,
    physical: false,
    headed: false,
    media: true,
    video: true,
    backends: ['webgl2', 'webgpu'],
    modes: [...allModes],
    cells: [],
    warmup: 12,
    samples: 32,
    repeats: 2,
    timeout: 45_000,
    seed: 16_751_059,
    list: false,
  };
  const integer = (value: string, name: string, min: number, max: number): number => {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer in ${min}..${max}.`);
    return n;
  };
  const csv = (value: string): string[] => [
    ...new Set(
      value
        .split(',')
        .map(part => part.trim())
        .filter(Boolean),
    ),
  ];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
      return value;
    };
    switch (flag) {
      case '--quick':
        options.full = false;
        break;
      case '--full':
        options.full = true;
        break;
      case '--physical':
        options.physical = true;
        options.headed = true;
        break;
      case '--software-profile': {
        const value = next();
        if (value !== 'chromium-vulkan') throw new Error('Unknown software profile; supported: chromium-vulkan.');
        options.softwareProfile = value;
        break;
      }
      case '--headed':
        options.headed = true;
        break;
      case '--no-media':
        options.media = false;
        options.video = false;
        break;
      case '--no-video':
        options.video = false;
        break;
      case '--list':
        options.list = true;
        break;
      case '--url':
        options.url = next();
        break;
      case '--out':
        options.out = resolve(next());
        break;
      case '--executable':
        options.executable = next();
        break;
      case '--backends': {
        const values = csv(next());
        if (values.length === 0 || values.some(value => value !== 'webgl2' && value !== 'webgpu')) throw new Error('Invalid --backends.');
        options.backends = values as Backend[];
        break;
      }
      case '--modes': {
        const values = csv(next());
        if (values.length === 0 || values.some(value => !allModes.includes(value as Mode))) throw new Error('Invalid --modes.');
        options.modes = values as Mode[];
        break;
      }
      case '--counts':
        options.counts = csv(next()).map(value => integer(value, flag, 1, 100_000));
        break;
      case '--cells':
        options.cells = csv(next());
        break;
      case '--warmup':
        options.warmup = integer(next(), flag, 0, 1000);
        break;
      case '--samples':
        options.samples = integer(next(), flag, 1, 10_000);
        break;
      case '--repeats':
        options.repeats = integer(next(), flag, 1, 20);
        break;
      case '--timeout':
        options.timeout = integer(next(), flag, 1000, 60_000);
        break;
      case '--seed':
        options.seed = integer(next(), flag, 0, 0xffff_ffff);
        break;
      default:
        throw new Error(`Unknown option ${flag}. Use --help.`);
    }
  }
  const url = new URL(options.url);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('--url must be an HTTP(S) URL.');
  if (options.physical && options.softwareProfile !== undefined) throw new Error('--physical cannot be combined with --software-profile.');
  if (!options.list && !options.out) throw new Error('--out is required.');
  return options;
}

function browserProfile(options: Options, backend: Backend): { profile: string; args: string[] } {
  if (options.softwareProfile === 'chromium-vulkan') {
    // Explicit diagnostic workaround. Keep the two backend launches identical;
    // this is not a replacement for the repository or physical-hardware profile.
    return {
      profile: 'chromium-vulkan',
      args: [
        '--enable-webgl',
        '--enable-unsafe-webgpu',
        '--ignore-gpu-blocklist',
        '--enable-features=Vulkan',
        '--use-vulkan=swiftshader',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--disable-vulkan-surface',
      ],
    };
  }
  // Mirror scripts/ci/browser-profiles.ts without modifying its defaults.
  // Physical GL never inherits the default software-forcing ANGLE flag.
  return {
    profile: options.physical ? 'physical-default' : 'repository-default',
    args:
      backend === 'webgpu'
        ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
        : options.physical
          ? ['--enable-webgl']
          : ['--enable-webgl', '--use-angle=swiftshader'],
  };
}

function makeCells(options: Options): Cell[] {
  const counts = options.counts ?? (options.full ? [128, 1024, 8192] : [128, 1024]);
  const result: Cell[] = [];
  const add = (mode: Mode, count: number, variant: string, extra: Partial<Settings> = {}): void => {
    if (!options.modes.includes(mode)) return;
    const planar = ['native-2d', 'available-2d', 'projected', 'spatial-sprites'].includes(mode);
    result.push({
      id: `${mode}-${count}-${variant}`,
      family: planar
        ? extra.dynamic || extra.orbit
          ? 'spatial-sprite-motion'
          : 'shared-planar-fixture'
        : mode === 'mixed'
          ? 'mixed-50pct-meshes-with-optional-ui'
          : mode === 'hybrid'
            ? 'hybrid-25pct-meshes-without-ui'
            : 'indexed-meshes',
      comparison: planar
        ? 'Only native-2d/available-2d promise identical execution semantics. Static frozen fixtures match placement/size; depth, ordering and target composition remain intentional differences. Native dynamic motion is 5 pixel units; projected/spatial dynamic motion is 0.35 world units and is not a matched motion workload. Orbit changes the spatial camera and has no ordinary native-2d camera equivalent.'
        : mode === 'hybrid'
          ? 'Every fourth object is an indexed cube and the others are spatial quads (25%/75% at standard counts), without UI. Different geometry/coverage from planar sprites; no sprite speed ratio.'
          : mode === 'mixed'
            ? 'Population alternates indexed cubes and spatial quads (50% each at the standard even counts), with UI unless the cell disables it. Different geometry/composition from planar sprites; no sprite speed ratio.'
            : 'Indexed geometry population; geometry-2 also includes quad geometry. Different geometry/coverage from planar sprites; no sprite speed ratio.',
      settings: {
        mode,
        count,
        dynamic: false,
        orbit: false,
        depth: true,
        transparent: false,
        textureCount: 1,
        geometryCount: 1,
        orthographic: false,
        culling: false,
        ui: mode === 'mixed',
        diagnostic: false,
        ...extra,
      },
    });
  };
  for (const count of counts) {
    for (const mode of allModes) add(mode, count, 'static');
    if (options.full) {
      for (const mode of ['projected', 'spatial-sprites', 'meshes', 'mixed'] as Mode[]) {
        add(mode, count, 'dynamic', { dynamic: true });
        add(mode, count, 'orbit', { orbit: true });
      }
      for (const mode of ['spatial-sprites', 'meshes'] as Mode[]) {
        add(mode, count, 'textures-16', { textureCount: Math.min(16, count) });
        add(mode, count, 'transparent-orbit', { transparent: true, orbit: true });
        add(mode, count, 'culled-orbit', { culling: true, orbit: true });
      }
      add('meshes', count, 'geometry-2', { geometryCount: 2 });
      add('spatial-sprites', count, 'orthographic', { orthographic: true });
      add('spatial-sprites', count, 'depth-disabled', { depth: false });
      add('mixed', count, 'without-ui', { ui: false });
    }
  }
  return result.filter(cell => options.cells.length === 0 || options.cells.some(part => cell.id.includes(part)));
}

function shuffled<T>(values: readonly T[], seed: number): T[] {
  const result = [...values];
  let state = seed || 0x9e3779b9;
  for (let i = result.length - 1; i > 0; i--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const j = (state >>> 0) % (i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

function serialize(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, item: unknown) => (typeof item === 'number' && !Number.isFinite(item) ? { nonFinite: String(item) } : item),
    2,
  );
}
function errorInfo(error: unknown): RecordValue {
  return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { message: String(error) };
}
function digest(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
async function saveJson(path: string, value: unknown): Promise<void> {
  await writeFile(`${path}.tmp`, `${serialize(value)}\n`);
  await rename(`${path}.tmp`, path);
}
function appendJson(path: string, value: unknown): void {
  appendFileSync(
    path,
    `${JSON.stringify(value, (_key, item: unknown) => (typeof item === 'number' && !Number.isFinite(item) ? { nonFinite: String(item) } : item))}\n`,
  );
}
async function bounded<T>(promise: Promise<T>, timeout: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`${label} exceeded ${timeout} ms.`);
          error.name = 'LabTimeoutError';
          reject(error);
        }, timeout);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
async function git(args: string[]): Promise<string> {
  return (await execFileAsync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 })).stdout;
}
async function sourceIdentity(): Promise<RecordValue> {
  const paths = (await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']))
    .split('\0')
    .filter(
      path =>
        path.startsWith('src/') ||
        path.startsWith('experiments/spatial/') ||
        /^packages\/[^/]+\/src\//.test(path) ||
        /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|vite[^/]*\.[cm]?ts)$/.test(path) ||
        path === 'scripts/ci/browser-profiles.ts',
    );
  const files: FileDigest[] = [];
  for (const path of [...new Set(paths)].sort()) {
    try {
      const bytes = await readFile(join(root, path));
      files.push({ path, bytes: bytes.length, sha256: digest(bytes) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const runtime = files.filter(file => file.path !== 'experiments/spatial/measure.ts');
  return {
    revision: (await git(['rev-parse', 'HEAD'])).trim(),
    branch: (await git(['branch', '--show-current'])).trim(),
    dirty: (await git(['status', '--porcelain=v1', '-z'])).split('\0').filter(Boolean),
    files,
    inputFingerprint: digest(serialize(files)),
    runtimeFingerprint: digest(serialize(runtime)),
    identityPolicy:
      'Source and experiment bytes plus dependency/config inputs. Dirty research trees are preserved explicitly; this is not release-profile qualification.',
  };
}

function identityValues(metadata: RecordValue): { text: string; fallback: boolean; known: boolean } {
  const values: string[] = [];
  let fallback = false;
  const visit = (value: unknown, key = ''): void => {
    if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    } else if (
      typeof value === 'string' &&
      /^(vendor|device|architecture|description|renderer|unmaskedRenderer|unmaskedVendor|gpuName)$/i.test(key)
    )
      values.push(value);
    else if (value === true && /^(isFallbackAdapter|software|isSoftware)$/i.test(key)) fallback = true;
  };
  for (const key of ['adapter', 'adapterInfo', 'device', 'renderer', 'vendor', 'gpu', 'isFallbackAdapter', 'software'])
    visit(metadata[key], key);
  const text = values.join(' | ');
  const known =
    /nvidia|geforce|quadro|rtx|radeon|amd|\bati\b|intel|apple|adreno|mali|powervr|qualcomm|xclipse|imagination|broadcom|0x10de|0x1002|0x8086|0x106b/i.test(
      text,
    );
  return { text, fallback, known };
}
function classifyDevice(metadata: RecordValue, backend: Backend, physical: boolean): RecordValue {
  const actualBackend = String(metadata['backend'] ?? '').toLowerCase();
  if (actualBackend !== backend) throw new Error(`Requested ${backend}, lab reports ${actualBackend || 'no backend identity'}.`);
  const id = identityValues(metadata);
  const software = id.fallback || /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software|basic render|\bwarp\b|\bcpu\b/i.test(id.text);
  if (physical && (software || !id.known))
    throw new Error(
      `Physical run rejected: ${software ? 'software/fallback adapter' : 'unverified hardware identity'} (${id.text || 'empty'}).`,
    );
  return {
    identity: id.text,
    software,
    fallback: id.fallback,
    recognizedHardware: id.known,
    classification: physical ? 'physical-research-measurement' : software ? 'software-diagnostics' : 'unqualified-environment-diagnostics',
  };
}

function numericFields(value: RecordValue): Record<string, number> {
  const result: Record<string, number> = {};
  const visit = (item: unknown, path: string): void => {
    if (typeof item === 'number' && Number.isFinite(item)) result[path] = item;
    else if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      for (const [key, child] of Object.entries(item)) visit(child, path ? `${path}.${key}` : key);
    }
  };
  visit(value, '');
  return result;
}
function summarize(samples: RecordValue[]): NonNullable<CellResult['metrics']> {
  const columns = new Map<string, number[]>();
  for (const sample of samples)
    for (const [key, value] of Object.entries(numericFields(sample))) {
      if (!columns.has(key)) columns.set(key, []);
      columns.get(key)!.push(value);
    }
  const result: NonNullable<CellResult['metrics']> = {};
  for (const [key, values] of columns) {
    values.sort((a, b) => a - b);
    const n = values.length;
    result[key] = {
      count: n,
      median: n % 2 ? values[n >> 1]! : (values[n / 2 - 1]! + values[n / 2]!) / 2,
      p95: values[Math.ceil(n * 0.95) - 1]!,
      min: values[0]!,
      max: values[n - 1]!,
    };
  }
  return result;
}

function attachEvents(page: Page, file: string, scope: RecordValue): { failures: RecordValue[] } {
  const failures: RecordValue[] = [];
  const event = (type: string, details: RecordValue, fatal: boolean): void => {
    const value = { at: new Date().toISOString(), ...scope, type, ...details };
    appendJson(file, value);
    if (fatal) failures.push(value);
  };
  page.on('console', message =>
    event(
      'console',
      { level: message.type(), message: message.text(), location: message.location() },
      message.type() === 'error' && /validation|GL_INVALID|GL_OUT_OF_MEMORY|WGSL|device.*lost|pipeline.*invalid/i.test(message.text()),
    ),
  );
  page.on('pageerror', error => event('pageerror', errorInfo(error), true));
  page.on('crash', () => event('crash', { message: 'Page crashed.' }, true));
  page.on('requestfailed', request => event('requestfailed', { url: request.url(), failure: request.failure() }, false));
  page.on('response', response => {
    if (response.status() >= 400) event('http-error', { url: response.url(), status: response.status() }, false);
  });
  return { failures };
}

async function openLab(
  context: BrowserContext,
  options: Options,
  backend: Backend,
  mode: Mode,
  scope: RecordValue,
): Promise<{ page: Page; failures: RecordValue[]; startupMs: number }> {
  const page = await context.newPage();
  page.setDefaultTimeout(options.timeout);
  const events = attachEvents(page, join(options.out, 'browser-events.jsonl'), scope);
  const url = new URL(mode === 'native-2d' || mode === 'available-2d' ? 'native.html' : './', `${options.url.replace(/\/$/, '')}/`);
  url.searchParams.set('backend', backend);
  url.searchParams.set('manual', '1');
  url.searchParams.set('benchmark', '1');
  const start = performance.now();
  try {
    await page.goto(url.href, { waitUntil: 'load', timeout: options.timeout });
    await page.waitForFunction(() => (window as unknown as { spatialLab?: LabApi }).spatialLab?.ready === true, undefined, {
      timeout: options.timeout,
    });
    return { page, failures: events.failures, startupMs: performance.now() - start };
  } catch (error) {
    await page.close().catch(() => undefined);
    throw error;
  }
}

async function configure(page: Page, options: Options, settings: Settings): Promise<void> {
  await bounded(
    page.evaluate(
      async ({ configuration, view }) => {
        const lab = (window as unknown as { spatialLab: LabApi }).spatialLab;
        await lab.configure(configuration);
        if (configuration.mode !== 'native-2d' && configuration.mode !== 'available-2d') {
          lab.setCamera({ ...view, orthographic: configuration.orthographic });
        }
      },
      { configuration: settings, view: camera },
    ),
    options.timeout,
    'Lab configuration',
  );
}

async function validateSurface(page: Page, metadata: RecordValue): Promise<RecordValue> {
  const surface = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (canvas === null) throw new Error('No experiment canvas exists.');
    return {
      width: canvas.width,
      height: canvas.height,
      devicePixelRatio: window.devicePixelRatio,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  const resolution = metadata['resolution'];
  if (
    surface.width !== width ||
    surface.height !== height ||
    surface.devicePixelRatio !== dpr ||
    !Array.isArray(resolution) ||
    resolution[0] !== width ||
    resolution[1] !== height ||
    metadata['devicePixelRatio'] !== dpr
  ) {
    throw new Error(
      `Unexpected measurement surface: ${serialize({ expected: { width, height, dpr }, actual: surface, resolution, engineDpr: metadata['devicePixelRatio'] })}`,
    );
  }
  if (metadata['manual'] !== true) throw new Error('Lab must run in manual deterministic stepping mode.');
  return surface;
}

async function runCell(
  context: BrowserContext,
  options: Options,
  backend: Backend,
  cell: Cell,
  repeat: number,
  ordinal: number,
): Promise<CellResult> {
  const result: CellResult = { backend, repeat, ordinal, cell, status: 'failed', samples: 0, launch: browserProfile(options, backend) };
  const samples: RecordValue[] = [];
  let page: Page | undefined;
  try {
    const opened = await openLab(context, options, backend, cell.settings.mode, { backend, repeat, cell: cell.id, stage: 'measurement' });
    page = opened.page;
    result.startupMs = opened.startupMs;
    const configureStart = performance.now();
    await configure(page, options, cell.settings);
    result.configureMs = performance.now() - configureStart;
    result.metadata = await bounded(
      page.evaluate(() => (window as unknown as { spatialLab: LabApi }).spatialLab.metadata()),
      options.timeout,
      'Lab metadata',
    );
    result.surface = await validateSurface(page, result.metadata);
    result.device = classifyDevice(result.metadata, backend, options.physical);
    appendJson(join(options.out, 'cell-metadata.jsonl'), {
      backend,
      repeat,
      ordinal,
      cell,
      metadata: result.metadata,
      surface: result.surface,
      device: result.device,
      launch: result.launch,
      startupMs: result.startupMs,
      configureMs: result.configureMs,
    });
    for (let frame = 0; frame < options.warmup + options.samples; frame++) {
      if (interrupted) throw new Error('Run interrupted.');
      const timeSeconds = frame / 60;
      const wallStart = performance.now();
      const sample = await bounded(
        page.evaluate(time => (window as unknown as { spatialLab: LabApi }).spatialLab.step(time), timeSeconds),
        options.timeout,
        `Frame ${frame}`,
      );
      const driverWallMs = performance.now() - wallStart;
      const measured = frame >= options.warmup;
      appendJson(join(options.out, 'samples.jsonl'), {
        backend,
        repeat,
        ordinal,
        cell: cell.id,
        frame,
        timeSeconds,
        phase: measured ? 'sample' : 'warmup',
        driverWallMs,
        sample,
      });
      if (typeof sample['cpuMs'] !== 'number' || !Number.isFinite(sample['cpuMs'])) throw new Error('Lab sample has no finite cpuMs.');
      if (measured) {
        samples.push(sample);
        result.samples++;
      }
      if (opened.failures.length > 0)
        throw new Error(`Browser reported ${opened.failures.length} execution/validation failure(s); see browser-events.jsonl.`);
    }
    result.status = 'complete';
  } catch (error) {
    result.error = errorInfo(error);
  } finally {
    if (page) await page.close().catch(() => undefined);
  }
  result.metrics = summarize(samples);
  appendJson(join(options.out, 'cells.jsonl'), result);
  const cpu = result.metrics['cpuMs'];
  process.stdout.write(
    `${backend} repeat ${repeat + 1} ${cell.id}: ${result.status}${cpu ? `, CPU median ${cpu.median.toFixed(3)} ms, p95 ${cpu.p95.toFixed(3)} ms` : ''}\n`,
  );
  return result;
}

function verificationFailed(value: unknown): boolean {
  if (value === false) return true;
  if (!value || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (/^(passed|ok|success)$/i.test(key) && child === false) return true;
    if (/^(errors|failures)$/i.test(key) && Array.isArray(child) && child.length > 0) return true;
    if (typeof child === 'object' && verificationFailed(child)) return true;
  }
  return false;
}

async function inspectAndCapture(context: BrowserContext, options: Options, backend: Backend): Promise<RecordValue> {
  const directory = join(options.out, 'media', backend);
  const results: RecordValue = {
    backend,
    launch: browserProfile(options, backend),
    screenshots: [],
    motion: { status: 'disabled' },
    verificationPolicy:
      'Lab diagnostics and reported errors are preserved. Independent correctness oracles belong to separate experiment tests; nonzero image differences alone do not prove correctness.',
  };
  let opened: Awaited<ReturnType<typeof openLab>> | undefined;
  try {
    opened = await openLab(context, options, backend, 'hybrid', { backend, stage: 'verification-and-capture' });
    const metadata = await bounded(
      opened.page.evaluate(() => (window as unknown as { spatialLab: LabApi }).spatialLab.metadata()),
      options.timeout,
      'Capture metadata',
    );
    results['metadata'] = metadata;
    results['surface'] = await validateSurface(opened.page, metadata);
    results['device'] = classifyDevice(metadata, backend, options.physical);
    results['verification'] = await bounded(
      opened.page.evaluate(() => (window as unknown as { spatialLab: LabApi }).spatialLab.verify()),
      options.timeout,
      'Lab verification',
    );
    results['verificationFailed'] = verificationFailed(results['verification']);
    if (!options.media) return results;
    await mkdir(directory, { recursive: true });
    const captures: { name: string; settings: Settings; time: number }[] = [
      {
        name: 'a-projected-perspective',
        settings: { ...makeCells({ ...options, full: false, modes: ['projected'], counts: [128], cells: [] })[0]!.settings, ui: true },
        time: 0.6,
      },
      {
        name: 'b-hybrid-depth',
        settings: {
          ...makeCells({ ...options, full: false, modes: ['hybrid'], counts: [128], cells: [] })[0]!.settings,
          diagnostic: true,
          ui: true,
        },
        time: 0.6,
      },
      {
        name: 'c-native-indexed-geometry',
        settings: {
          ...makeCells({ ...options, full: false, modes: ['meshes'], counts: [128], cells: [] })[0]!.settings,
          geometryCount: 2,
          dynamic: true,
          ui: true,
        },
        time: 0.6,
      },
    ];
    for (const capture of captures) {
      await configure(opened.page, options, capture.settings);
      await bounded(
        opened.page.evaluate(time => (window as unknown as { spatialLab: LabApi }).spatialLab.step(time), capture.time),
        options.timeout,
        'Capture frame',
      );
      const filename = `${capture.name}.png`;
      await opened.page
        .locator('canvas')
        .first()
        .screenshot({ path: join(directory, filename) });
      (results['screenshots'] as RecordValue[]).push({
        file: `media/${backend}/${filename}`,
        settings: capture.settings,
        timeSeconds: capture.time,
      });
    }
    if (options.video) {
      const settings = { ...captures[1]!.settings, orbit: true, dynamic: true };
      await configure(opened.page, options, settings);
      const frames = join(directory, 'hybrid-motion-frames');
      await mkdir(frames);
      const fps = 12;
      const duration = 4;
      for (let i = 0; i < fps * duration; i++) {
        if (interrupted) throw new Error('Run interrupted during capture.');
        await bounded(
          opened.page.evaluate(time => (window as unknown as { spatialLab: LabApi }).spatialLab.step(time), i / fps),
          options.timeout,
          'Motion frame',
        );
        await opened.page
          .locator('canvas')
          .first()
          .screenshot({ path: join(frames, `frame-${String(i).padStart(4, '0')}.png`) });
      }
      const video = join(directory, 'hybrid-motion.mp4');
      results['motion'] = {
        status: 'frames-captured',
        frames: fps * duration,
        fps,
        durationSeconds: duration,
        settings,
        caveat: 'Deterministically stepped frame sequence encoded at 12 fps; playback does not represent realtime throughput.',
        directory: `media/${backend}/hybrid-motion-frames`,
      };
      try {
        const encoded = await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-framerate',
            String(fps),
            '-i',
            join(frames, 'frame-%04d.png'),
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            video,
          ],
          { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
        );
        await writeFile(join(directory, 'ffmpeg.log'), `${encoded.stdout}\n${encoded.stderr}`);
        Object.assign(results['motion'] as RecordValue, { status: 'encoded', file: `media/${backend}/hybrid-motion.mp4` });
      } catch (error) {
        Object.assign(results['motion'] as RecordValue, { encoderError: errorInfo(error) });
      }
    }
    return results;
  } catch (error) {
    results['error'] = errorInfo(error);
    return results;
  } finally {
    if (opened !== undefined) {
      if (opened.failures.length > 0) results['browserFailures'] = [...opened.failures];
      await opened.page.close().catch(() => undefined);
    }
    appendJson(join(options.out, 'verification-and-media.jsonl'), results);
  }
}

async function browserIdentity(browser: Browser): Promise<unknown> {
  try {
    const session = await browser.newBrowserCDPSession();
    try {
      return { version: await session.send('Browser.getVersion'), system: await session.send('SystemInfo.getInfo') };
    } finally {
      await session.detach();
    }
  } catch (error) {
    return { unavailable: errorInfo(error) };
  }
}

async function outputDigests(directory: string, prefix = ''): Promise<FileDigest[]> {
  const files: FileDigest[] = [];
  for (const entry of (await readdir(join(directory, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await outputDigests(directory, path)));
    else if (entry.isFile() && path !== 'SHA256SUMS.json') {
      const bytes = await readFile(join(directory, path));
      files.push({ path, bytes: bytes.length, sha256: digest(bytes) });
    }
  }
  return files;
}

async function prepareOutput(options: Options): Promise<void> {
  const inside = relative(root, options.out);
  if (inside === '' || (!inside.startsWith(`..${sep}`) && !isAbsolute(inside))) {
    if (!inside) throw new Error('Output cannot be the repository root.');
    try {
      await git(['check-ignore', '--quiet', '--', `${inside.replaceAll(sep, '/')}/probe.json`]);
    } catch {
      throw new Error('Output inside the repository must be ignored, for example .workspace/spatial/run-01.');
    }
  }
  await mkdir(options.out, { recursive: true });
  if ((await readdir(options.out)).length > 0)
    throw new Error('Output directory is not empty; choose a fresh path to preserve previous evidence.');
}

function reportMarkdown(run: RecordValue, cells: CellResult[], media: RecordValue[]): string {
  const lines = [
    '# Spatial rendering research measurements',
    '',
    `Status: ${String(run['status'])}. Started: ${String(run['startedAt'])}.`,
    '',
    'These are research measurements. Software adapters are diagnostics and do not qualify physical GPU performance. Each row is one repeat; p95 uses nearest rank. No cross-workload speed ratios are computed.',
    '',
    'CPU fields are reported by the lab. Driver wall time includes browser automation and GPU completion. Engine GPU timers, when populated, are asynchronous and not paired with the current CPU sample; their values are diagnostic only. No zero is substituted for unavailable measurements.',
    '',
    '| Backend | Cell | Repeat | Status | Samples | CPU median ms | CPU p95 ms | Draw calls median | Upload bytes median |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const metric = (cell: CellResult, field: string, key: 'median' | 'p95' = 'median'): string =>
    cell.metrics?.[field]?.[key]?.toFixed(3) ?? 'unavailable';
  for (const cell of cells)
    lines.push(
      `| ${cell.backend} | ${cell.cell.id} | ${cell.repeat + 1} | ${cell.status} | ${cell.samples} | ${metric(cell, 'cpuMs')} | ${metric(cell, 'cpuMs', 'p95')} | ${metric(cell, 'drawCalls')} | ${metric(cell, 'bufferUploadBytes')} |`,
    );
  lines.push(
    '',
    '## Reproduction and integrity',
    '',
    'See run.json for the exact command, protocol, ordered cells, launch options, hardware evidence and caveats. Source identities before/after record revision, dirty state and input file SHA-256 values. samples.jsonl retains warmup and measured observations; cells.jsonl and browser-events.jsonl retain failed cases. SHA256SUMS.json covers the resulting evidence files.',
    '',
    '## Visual evidence',
    '',
  );
  for (const entry of media) {
    lines.push(`### ${String(entry['backend'])}`, '', `Verification failed: ${String(entry['verificationFailed'] ?? 'unavailable')}.`, '');
    for (const shot of (entry['screenshots'] ?? []) as RecordValue[]) lines.push(`- [${String(shot['file'])}](${String(shot['file'])})`);
    const motion = entry['motion'] as RecordValue | undefined;
    if (motion?.['file']) lines.push(`- [Deterministically stepped 4-second motion clip](${String(motion['file'])})`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  if (process.argv.slice(2).includes('--help')) {
    process.stdout.write(usage);
    return;
  }
  const options = parseOptions(process.argv.slice(2));
  const cells = makeCells(options);
  if (cells.length === 0) throw new Error('No cells match the selectors. Use --list with broader selectors.');
  if (options.list) {
    process.stdout.write(
      `${serialize({ backends: options.backends, launches: options.backends.map(backend => ({ backend, ...browserProfile(options, backend) })), warmup: options.warmup, samples: options.samples, repeats: options.repeats, cells })}\n`,
    );
    return;
  }
  await prepareOutput(options);
  process.once('SIGINT', () => {
    interrupted = true;
  });
  process.once('SIGTERM', () => {
    interrupted = true;
  });
  const startIdentity = await sourceIdentity();
  await saveJson(join(options.out, 'source-before.json'), startIdentity);
  const patch = await git(['diff', '--binary', 'HEAD', '--', 'src', 'packages', 'experiments/spatial', 'package.json', 'pnpm-lock.yaml']);
  await writeFile(join(options.out, 'tracked-input.patch'), patch);
  const order = shuffled(cells, options.seed);
  const schedule = Array.from({ length: options.repeats }, (_unused, repeat) => (repeat % 2 === 0 ? order : [...order].reverse()));
  const protocol = {
    viewport: { width, height, dpr },
    camera,
    timestep: 'timeSeconds = frame / 60; reset per cell/repeat',
    warmup: options.warmup,
    samples: options.samples,
    repeats: options.repeats,
    seed: options.seed,
    launches: options.backends.map(backend => ({ backend, ...browserProfile(options, backend) })),
    schedule: schedule.map(repeat => repeat.map(cell => cell.id)),
    cells,
    pagePolicy: 'Fresh page per timed cell; previous page closed before next. Native/availability route is native.html.',
  };
  const run: RecordValue = {
    schema: 'exojs-spatial-research-v1',
    startedAt: new Date().toISOString(),
    status: 'running',
    command: [process.execPath, '--import', 'tsx', 'experiments/spatial/measure.ts', ...process.argv.slice(2)],
    options,
    protocol,
    protocolSha256: digest(serialize(protocol)),
    host: {
      platform: platform(),
      release: release(),
      arch: process.arch,
      node: process.version,
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model,
      totalMemoryBytes: totalmem(),
    },
    sourceBefore: {
      revision: startIdentity['revision'],
      inputFingerprint: startIdentity['inputFingerprint'],
      runtimeFingerprint: startIdentity['runtimeFingerprint'],
    },
    qualifications: [
      'Research only; no release or hardware qualification claim.',
      'The physical option verifies reported adapter identity; it does not certify performance quality.',
      'No concurrent pages/backend measurements.',
      'GPU timers are asynchronous unpaired diagnostics; CPU/GPU durations must not be added.',
      'Warmup/cold configuration and capture are outside measured samples.',
      'Mesh and mixed workloads are not speed comparisons with planar sprites.',
    ],
    browsers: [],
    errors: [],
  };
  const results: CellResult[] = [];
  const media: RecordValue[] = [];
  await saveJson(join(options.out, 'run.json'), run);
  try {
    for (const backend of options.backends) {
      if (interrupted) break;
      const { profile, args } = browserProfile(options, backend);
      let browser: Browser | undefined;
      try {
        browser = await chromium.launch({ executablePath: options.executable, headless: !options.headed, args, timeout: options.timeout });
        (run['browsers'] as unknown[]).push({
          backend,
          profile,
          version: browser.version(),
          executable: options.executable ?? chromium.executablePath(),
          args,
          headless: !options.headed,
          cdp: await browserIdentity(browser),
        });
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr });
        try {
          let failures = 0;
          let ordinal = 0;
          for (let repeat = 0; repeat < schedule.length && !interrupted; repeat++) {
            for (const cell of schedule[repeat]!) {
              if (interrupted) break;
              const result = await runCell(context, options, backend, cell, repeat, ordinal++);
              results.push(result);
              failures = result.status === 'failed' ? failures + 1 : 0;
              if (failures >= 3 || (options.physical && result.status === 'failed' && !result.device))
                throw new Error('Backend aborted after consecutive failures or rejected physical identity; partial evidence retained.');
            }
          }
          if (!interrupted) media.push(await inspectAndCapture(context, options, backend));
        } finally {
          await context.close();
        }
      } catch (error) {
        (run['errors'] as unknown[]).push({ backend, ...errorInfo(error) });
      } finally {
        if (browser) await browser.close().catch(() => undefined);
      }
      await saveJson(join(options.out, 'run.json'), run);
    }
  } finally {
    const endIdentity = await sourceIdentity();
    await saveJson(join(options.out, 'source-after.json'), endIdentity);
    const inputsStable = startIdentity['inputFingerprint'] === endIdentity['inputFingerprint'];
    run['sourceAfter'] = {
      revision: endIdentity['revision'],
      inputFingerprint: endIdentity['inputFingerprint'],
      runtimeFingerprint: endIdentity['runtimeFingerprint'],
    };
    run['inputsStable'] = inputsStable;
    run['finishedAt'] = new Date().toISOString();
    run['completedCells'] = results.filter(result => result.status === 'complete').length;
    run['failedCells'] = results.filter(result => result.status === 'failed').length;
    run['expectedCells'] = cells.length * options.repeats * options.backends.length;
    run['status'] = interrupted
      ? 'interrupted'
      : !inputsStable
        ? 'invalid-inputs-changed'
        : (run['errors'] as unknown[]).length > 0 ||
            run['failedCells'] !== 0 ||
            run['completedCells'] !== run['expectedCells'] ||
            media.some(entry => entry['verificationFailed'] === true || entry['browserFailures'] || entry['error'])
          ? 'failed'
          : 'complete';
    await saveJson(join(options.out, 'verification-and-media.json'), media);
    await saveJson(join(options.out, 'summary.json'), results);
    await saveJson(join(options.out, 'run.json'), run);
    await writeFile(join(options.out, 'README.md'), reportMarkdown(run, results, media));
    await saveJson(join(options.out, 'SHA256SUMS.json'), { algorithm: 'sha256', files: await outputDigests(options.out) });
    process.stdout.write(`Evidence: ${options.out}\nStatus: ${String(run['status'])}\n`);
    if (run['status'] !== 'complete') process.exitCode = interrupted ? 130 : 1;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${serialize(errorInfo(error))}\n`);
  process.exitCode = 1;
});
