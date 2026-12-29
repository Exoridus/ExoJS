/**
 * External consumer smoke for the coordinated release.
 *
 * Installs the packed tarballs into a throwaway project OUTSIDE the
 * repository (so no workspace/source resolution can leak in) and proves they
 * work for the audiences a published release must serve:
 *
 *   - Node (ESM runtime): `import` each package and every Core subpath, and
 *     assert key exports exist and share one Core.
 *   - TypeScript / Vite (bundler resolution): type-check a consumer module with
 *     `moduleResolution: bundler` - exactly the resolution Vite/esbuild use -
 *     against the shipped `.d.ts`. Combined with `attw`'s `bundler 🟢` this is
 *     the Vite-consumer proof without needing Vite installed.
 *   - TypeScript under Node's own resolution (`NodeNext`), which reads the same
 *     `exports` map but requires every relative specifier in the shipped
 *     declarations to name a real file.
 *   - TypeScript subpath entries: one program per documented subpath that never
 *     imports the root barrel. A root-barrel import anywhere in the same
 *     program would pull in whatever ambient globals the root's `.d.ts` carries
 *     and mask a defect that only affects a consumer whose program never
 *     reaches it.
 *
 *   - Legacy shims, when installed: every retired package name forwards the
 *     very bindings of its Core entry, imports with no side effect, and
 *     type-checks under both resolutions.
 *
 * Every TypeScript check is `strict`, with `skipLibCheck: false` and no
 * `paths`: the shipped declarations have to stand on their own.
 *
 * Consumer installs are offline. Verification of shims from an earlier Core
 * line first obtains that line's exact published Core tarball.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runtimeEntries } from '../lib/runtime-entries.ts';
import { lineOf } from './legacy-shims.ts';
import { LEGACY_SHIM_LINE, LEGACY_SHIMS, type LegacyShim, LOCKSTEP_PACKAGES } from './lockstep-packages.ts';
import { type ReleaseManifest, verifyManifestArtifacts } from './manifest.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// This is a *consumer* compiler, deliberately not the native TypeScript 7
// compiler that emits the shipped declarations. The point of the check is that a
// project on an ordinary TypeScript release can consume the published `.d.ts`,
// so it must keep running a mainstream JS-API compiler. Resolved from the
// installed manifest rather than a hard-coded `node_modules` path so the
// side-by-side native install cannot change which binary this reaches.
const consumerTscBin = resolve(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');

export interface ConsumerCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

/** The Core subpaths a consumer can import, beyond the root entry. */
export const CORE_SUBPATHS: readonly string[] = runtimeEntries
  .filter(entry => entry.name !== '@codexo/exojs' && entry.import)
  .map(entry => entry.name.slice('@codexo/exojs/'.length));

export const run = (command: string, args: string[], cwd: string): { code: number; output: string } => {
  try {
    const output = execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      shell: process.platform === 'win32',
      env: { ...process.env, FORCE_COLOR: '0' },
    });

    return { code: 0, output };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string; message?: string };

    return { code: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}${e.message ?? ''}` };
  }
};

const lastLines = (output: string, count: number): string => output.trim().split('\n').slice(-count).join(' ');

/**
 * Packs the package in `packageDir` into `destination` without running its
 * build scripts and returns the tarball path.
 */
export const packPackage = (packageDir: string, destination: string): string => {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { name: string; version: string };
  const r = run('pnpm', ['pack', '--pack-destination', destination, '--config.ignore-scripts=true'], packageDir);

  if (r.code !== 0) {
    throw new Error(`pack failed for ${packageDir}:\n${r.output}`);
  }

  const tarball = join(destination, `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`);

  if (!existsSync(tarball)) {
    throw new Error(`pack of ${packageDir} produced no ${tarball}`);
  }

  return tarball;
};

/**
 * Creates a throwaway ESM project outside the repository with `tarballs`
 * installed offline. The caller removes the returned directory.
 */
export const createConsumerProject = (tarballs: readonly string[]): { dir: string; install: ConsumerCheck } => {
  const dir = mkdtempSync(join(tmpdir(), 'exo-consumer-'));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'exo-external-consumer', private: true, type: 'module', version: '1.0.0' }, null, 2),
  );

  // `--no-save` keeps package.json clean; tarballs are passed positionally.
  const install = run('npm', ['install', '--no-audit', '--no-fund', '--offline', '--no-save', ...tarballs], dir);
  const ok = install.code === 0 && existsSync(join(dir, 'node_modules', '@codexo', 'exojs'));
  const errorCode = install.output.match(/^npm (?:error|ERR!) code \w+/m)?.[0];

  return {
    dir,
    install: {
      name: `install (offline, ${tarballs.length} tarballs)`,
      ok,
      ...(ok ? {} : { detail: [errorCode, lastLines(install.output, 3)].filter(Boolean).join(' ') }),
    },
  };
};

/** Use the built Core on the shim peer line, or prove rejection before testing its published peer. */
export const resolveLegacyShimCore = (coreDir: string, coreTarball: string, shims: readonly string[]): string => {
  const { version } = JSON.parse(readFileSync(join(coreDir, 'package.json'), 'utf8')) as { version: string };

  if (lineOf(version) === LEGACY_SHIM_LINE && !/^\d+\.\d+\.\d+-/.test(version)) {
    return coreTarball;
  }

  const rejected = createConsumerProject([coreTarball, ...shims]);

  try {
    if (rejected.install.ok || !/^npm (?:error|ERR!) code ERESOLVE\b/.test(rejected.install.detail ?? '')) {
      throw new Error(`Expected legacy shims to reject Core ${version} with ERESOLVE. ${rejected.install.detail ?? 'Install succeeded.'}`);
    }
  } finally {
    rmSync(rejected.dir, { recursive: true, force: true });
  }

  const directory = dirname(coreTarball);
  const compatibleVersion = `${LEGACY_SHIM_LINE}.0`;
  const archived = run('npm', ['pack', `@codexo/exojs@${compatibleVersion}`, '--ignore-scripts', '--prefer-offline'], directory);

  if (archived.code !== 0) {
    throw new Error(`Could not pack the published compatible Core:\n${archived.output}`);
  }

  return join(directory, `codexo-exojs-${compatibleVersion}.tgz`);
};

/** Runs `source` as an ES module in the consumer project and expects it to print `marker`. */
export const runNodeCheck = (dir: string, name: string, fileName: string, source: string, marker: string): ConsumerCheck => {
  writeFileSync(join(dir, fileName), source);
  const node = run('node', [fileName], dir);
  const ok = node.code === 0 && node.output.includes(marker);

  return { name, ok, ...(ok ? {} : { detail: lastLines(node.output, 5) }) };
};

export type ConsumerResolution = 'bundler' | 'nodenext';

const consumerTsconfig = (resolution: ConsumerResolution, include: string): string =>
  JSON.stringify(
    {
      compilerOptions: {
        module: resolution === 'bundler' ? 'esnext' : 'nodenext',
        moduleResolution: resolution,
        target: 'es2022',
        lib: ['es2022', 'dom', 'dom.iterable'],
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: [],
      },
      include: [include],
    },
    null,
    2,
  );

/**
 * Type-checks `source` as its own program in the consumer project: strict, no
 * `paths`, no `skipLibCheck`, resolving the installed packages only through
 * their manifests.
 */
export const typecheckConsumer = (
  dir: string,
  name: string,
  baseName: string,
  source: string,
  resolution: ConsumerResolution,
): ConsumerCheck => {
  writeFileSync(join(dir, `${baseName}.ts`), source);
  writeFileSync(join(dir, `tsconfig.${baseName}.json`), consumerTsconfig(resolution, `${baseName}.ts`));
  const tsc = run('node', [consumerTscBin, '--noEmit', '-p', `tsconfig.${baseName}.json`], dir);

  return { name, ok: tsc.code === 0, ...(tsc.code === 0 ? {} : { detail: lastLines(tsc.output, 5) }) };
};

/** A program that reaches exactly one Core subpath and nothing else. */
export const subpathConsumerSource = (subpath: string): string =>
  `import * as entry from '@codexo/exojs/${subpath}';\n\nexport type Surface = typeof entry;\nexport const surface: Surface = entry;\n`;

const CONSUMER_TS = `import { ActionMap, ButtonAction, Keyboard } from '@codexo/exojs/input'; import { Application, Scene } from '@codexo/exojs'; import { Container } from '@codexo/exojs/rendering';
import { DebugLayer, DebugOverlay } from '@codexo/exojs/debug'; import { PhysicsDebugDraw, type PhysicsDebugDrawOptions } from '@codexo/exojs/debug/physics/2d';
import { ParticleSystem, particlesExtension } from '@codexo/exojs/vfx';
import { TileMap, tilemapExtension } from '@codexo/exojs/tilemap';
import { TiledMap, tiledExtension } from '@codexo/exojs-tiled';
import '@codexo/exojs-tiled/xml';
import '@codexo/exojs-tiled/formats';
import '@codexo/exojs-aseprite/binary';
import '@codexo/exojs-aseprite/formats';
import '@codexo/exojs-ldtk/formats';
import { PhysicsWorld } from '@codexo/exojs/physics/2d';
import { AudioAnalyser, ReverbEffect } from '@codexo/exojs/audio/dsp'; import { BeatDetector } from '@codexo/exojs/audio/music';
import { AsepriteSheet, asepriteExtension } from '@codexo/exojs-aseprite';
import { LdtkMap, ldtkExtension } from '@codexo/exojs-ldtk';
import { TileColliderStreamer } from '@codexo/exojs/tilemap/physics';
import { Lighting, LitMaterial, PointLight } from '@codexo/exojs/lighting/2d';
import { GridSpace, Pathfinder, WaypointGraph } from '@codexo/exojs/navigation/2d';
import { Skeleton, SkeletonData, skeletonExtension } from '@codexo/exojs/skeleton';
import { GpuField } from '@codexo/exojs/vfx';

export class DemoScene extends Scene {}

export function verifyCoreProtocols(container: Container): void {
    // ActionMap exposes its actions as named properties, not as an iterable —
    // unlike Container below, which does implement Symbol.iterator.
    const actions = new ActionMap({ jump: new ButtonAction(Keyboard.Space) });
    void actions.jump.active;
    for (const child of container) void child;

    // The binding is constructed (and therefore owned) right here, not
    // accepted as a parameter — \`using\` disposes what this scope created,
    // mirroring \`InputSystem.onStart\`'s own "manual lifecycle" contract
    // rather than disposing a caller's binding out from under them.
    const app = new Application();
    using ownedBinding = app.input.onStart(Keyboard.Space, () => {});
    void ownedBinding.active;
}

export function physicsLayer(app: Application, world: PhysicsWorld, options: PhysicsDebugDrawOptions): DebugLayer {
    return new PhysicsDebugDraw(app, world, options);
}

export function bootstrap(): { app: Application; system: typeof ParticleSystem; tiles: typeof TileMap; map: typeof TiledMap } {
    const app = new Application();
    void particlesExtension;
    void tilemapExtension;
    void tiledExtension;
    void DebugOverlay;
    void AudioAnalyser;
    void BeatDetector;
    void ReverbEffect;
    void AsepriteSheet;
    void asepriteExtension;
    void LdtkMap;
    void ldtkExtension;
    void TileColliderStreamer;
    void Lighting;
    void LitMaterial;
    void PointLight;
    void GridSpace;
    void Pathfinder;
    void WaypointGraph;
    void Skeleton;
    void SkeletonData;
    void skeletonExtension;
    void GpuField;
    return { app, system: ParticleSystem, tiles: TileMap, map: TiledMap };
}
`;

/**
 * Core and every Core subpath in one program, with no adapter: the adapters'
 * own declarations are not part of the Core contract under Node's resolution.
 */
const namespaceFor = (subpath: string): string => `${subpath.replaceAll(/[-/]/g, '_')}Entry`;

export const CORE_CONSUMER_TS = `import { Application } from '@codexo/exojs'; import { Container } from '@codexo/exojs/rendering';
${CORE_SUBPATHS.map(subpath => `import * as ${namespaceFor(subpath)} from '@codexo/exojs/${subpath}';`).join('\n')}

export const entries = { ${CORE_SUBPATHS.map(namespaceFor).join(', ')} };

export function physicsLayer(app: Application, world: physics_2dEntry.PhysicsWorld): debugEntry.DebugLayer {
    return new debug_physics_2dEntry.PhysicsDebugDraw(app, world);
}

export function isNode(value: unknown): value is Container {
    return value instanceof Container;
}
`;

const NODE_SMOKE = `import * as exo from '@codexo/exojs';
import * as debug from '@codexo/exojs/debug';
import * as physicsDebug from '@codexo/exojs/debug/physics/2d';
import * as music from '@codexo/exojs/audio/music';
import * as tilemap from '@codexo/exojs/tilemap';
import * as tiled from '@codexo/exojs-tiled';
import * as physics from '@codexo/exojs/physics/2d';
import * as audioFx from '@codexo/exojs/audio/dsp';
import * as aseprite from '@codexo/exojs-aseprite';
import * as ldtk from '@codexo/exojs-ldtk';
import * as tilemapPhysics from '@codexo/exojs/tilemap/physics';
import * as lighting from '@codexo/exojs/lighting/2d';
import * as pathfinding from '@codexo/exojs/navigation/2d';
import * as skeleton from '@codexo/exojs/skeleton';
import * as vfx from '@codexo/exojs/vfx';

const checks = [
  ['@codexo/exojs Application', typeof exo.Application === 'function'],
  ['@codexo/exojs Scene', typeof exo.Scene === 'function'],
  ['@codexo/exojs/debug DebugOverlay', typeof debug.DebugOverlay === 'function'],
  ['@codexo/exojs/debug/physics/2d PhysicsDebugDraw extends DebugLayer', Object.getPrototypeOf(physicsDebug.PhysicsDebugDraw) === debug.DebugLayer],
  ['@codexo/exojs/vfx ParticleSystem', typeof vfx.ParticleSystem === 'function'],
  ['@codexo/exojs/vfx particlesExtension', vfx.particlesExtension != null],
  ['@codexo/exojs/tilemap TileMap', typeof tilemap.TileMap === 'function'],
  ['@codexo/exojs/tilemap tilemapExtension', tilemap.tilemapExtension != null],
  ['@codexo/exojs-tiled TiledMap', typeof tiled.TiledMap === 'function'],
  ['@codexo/exojs-tiled tiledExtension', tiled.tiledExtension != null],
  ['facade TileMap identity (tiled === tilemap)', tiled.TileMap === tilemap.TileMap],
  ['@codexo/exojs/physics/2d PhysicsWorld', typeof physics.PhysicsWorld === 'function'],
  ['@codexo/exojs/audio/dsp AudioAnalyser', typeof audioFx.AudioAnalyser === 'function'],
  ['@codexo/exojs/audio/music BeatDetector', typeof music.BeatDetector === 'function'],
  ['@codexo/exojs/audio/dsp ReverbEffect', typeof audioFx.ReverbEffect === 'function'],
  ['@codexo/exojs-aseprite AsepriteSheet', typeof aseprite.AsepriteSheet === 'function'],
  ['@codexo/exojs-aseprite asepriteExtension', aseprite.asepriteExtension != null],
  ['@codexo/exojs-ldtk LdtkMap', typeof ldtk.LdtkMap === 'function'],
  ['@codexo/exojs-ldtk ldtkExtension', ldtk.ldtkExtension != null],
  ['facade ldtk TileMap identity (ldtk === tilemap)', ldtk.TileMap === tilemap.TileMap],
  ['@codexo/exojs/tilemap/physics TileColliderStreamer', typeof tilemapPhysics.TileColliderStreamer === 'function'],
  ['@codexo/exojs/tilemap/physics buildObjectLayerColliders', typeof tilemapPhysics.buildObjectLayerColliders === 'function'],
  ['@codexo/exojs/lighting/2d Lighting', typeof lighting.Lighting === 'function'],
  ['@codexo/exojs/lighting/2d LitMaterial', typeof lighting.LitMaterial === 'function'],
  ['@codexo/exojs/lighting/2d PointLight', typeof lighting.PointLight === 'function'],
  ['@codexo/exojs/navigation/2d Pathfinder', typeof pathfinding.Pathfinder === 'function'],
  ['@codexo/exojs/navigation/2d GridSpace', typeof pathfinding.GridSpace === 'function'],
  ['@codexo/exojs/navigation/2d WaypointGraph', typeof pathfinding.WaypointGraph === 'function'],
  ['@codexo/exojs/skeleton Skeleton', typeof skeleton.Skeleton === 'function'],
  ['@codexo/exojs/skeleton SkeletonData', typeof skeleton.SkeletonData === 'function'],
  ['@codexo/exojs/skeleton skeletonExtension', skeleton.skeletonExtension != null],
  ['@codexo/exojs/vfx GpuField', typeof vfx.GpuField === 'function'],
];
const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length > 0) {
  console.error('MISSING:' + failed.join(','));
  process.exit(1);
}
console.log('NODE_OK ' + checks.length);
`;

/** One import of a legacy shim and the Core entry it stands for. */
interface ShimRoute {
  readonly from: string;
  readonly target: string;
  /** The forwarded names, or `null` when the shim forwards the target's whole surface. */
  readonly names: readonly string[] | null;
}

const shimRoutes = (shims: readonly LegacyShim[]): ShimRoute[] =>
  shims.flatMap(shim =>
    shim.entries.map(entry => ({
      from: entry.entry === '.' ? shim.name : `${shim.name}/${entry.entry.slice(2)}`,
      target: entry.target,
      names: entry.names === undefined ? null : [...entry.names.values],
    })),
  );

/**
 * A Node program that proves each legacy shim forwards rather than copies: per
 * entry, the shim exports exactly the target's value names and each is the very
 * same object; `PhysicsDebugDraw` is one class through the retired entry, the
 * Core debug entry and the physics module's own file; and every module loaded
 * from an `@codexo` package comes from the one installed Core or from a shim,
 * with Core's `Application` loaded once.
 */
export const legacyShimIdentityProbe = (shims: readonly LegacyShim[]): string => `import { registerHooks } from 'node:module';

const loads = [];
registerHooks({
  load(url, context, nextLoad) {
    loads.push(url);
    return nextLoad(url, context);
  },
});

const routes = ${JSON.stringify(shimRoutes(shims))};
const shimNames = ${JSON.stringify(shims.map(shim => shim.name))};
const problems = [];
let compared = 0;

for (const route of routes) {
  const legacy = await import(route.from);
  const modern = await import(route.target);
  const expected = [...(route.names ?? Object.keys(modern))].sort();
  const actual = Object.keys(legacy).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    problems.push(route.from + ' exports ' + actual.length + ' names, ' + route.target + ' ' + expected.length);
  }
  for (const name of expected) {
    compared += 1;
    if (legacy[name] !== modern[name]) problems.push(route.from + ' ' + name + ' is not the ' + route.target + ' binding');
  }
}

const draws = [
  (await import('@codexo/exojs/debug')).PhysicsDebugDraw,
  (await import('@codexo/exojs-physics/debug')).PhysicsDebugDraw,
  (await import(new URL('./node_modules/@codexo/exojs/dist/esm/physics/debug/index.js', import.meta.url).href)).PhysicsDebugDraw,
];
if (typeof draws[0] !== 'function' || draws.some(draw => draw !== draws[0])) problems.push('PhysicsDebugDraw differs across its three entries');

const coreRoot = new URL('./node_modules/@codexo/exojs/', import.meta.url).href;
const shimRoots = shimNames.map(name => new URL('./node_modules/' + name + '/', import.meta.url).href);
const packaged = loads.filter(url => url.startsWith('file:') && url.includes('/node_modules/'));
const foreign = packaged.filter(url => !url.startsWith(coreRoot) && !shimRoots.some(root => url.startsWith(root)));
if (foreign.length > 0) problems.push('modules from outside Core and the shims: ' + foreign.join(', '));
const applications = packaged.filter(url => url.endsWith('/dist/esm/core/Application.js')).length;
if (applications !== 1) problems.push('Core Application loaded ' + applications + ' times');

if (problems.length > 0) {
  console.log('SHIM_IDENTITY_BAD ' + JSON.stringify(problems));
  process.exit(1);
}
console.log('SHIM_IDENTITY_OK ' + JSON.stringify({ routes: routes.length, compared }));
`;

/**
 * A Node program that imports `specifiers` with timers, animation frames, DOM,
 * audio, workers, channels and the global symbol registry instrumented, and
 * fails if any of them is touched or a global appears.
 */
export const importSideEffectProbe = (specifiers: readonly string[]): string => `const specifiers = ${JSON.stringify(specifiers)};
const calls = [];
const record = name => () => { calls.push(name); return 0; };
for (const name of ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'requestIdleCallback']) {
  globalThis[name] = record(name);
}
for (const name of ['AudioContext', 'OfflineAudioContext', 'AudioWorkletNode', 'Worker', 'MessageChannel', 'BroadcastChannel']) {
  globalThis[name] = class { constructor() { calls.push(name); } };
}
globalThis.document = new Proxy({}, { get: (_target, key) => { calls.push('document.' + String(key)); return undefined; } });
globalThis.window = new Proxy({}, { get: (_target, key) => { calls.push('window.' + String(key)); return undefined; } });
const symbolFor = Symbol.for;
Symbol.for = key => { if (key !== 'Symbol.dispose') calls.push('Symbol.for ' + key); return symbolFor(key); };
const before = new Set(Reflect.ownKeys(globalThis));
for (const specifier of specifiers) await import(specifier);
const added = Reflect.ownKeys(globalThis).filter(key => !before.has(key)).map(String);
if (calls.length > 0 || added.length > 0) {
  console.log('SIDE_EFFECTS ' + JSON.stringify({ calls, added }));
  process.exit(1);
}
console.log('NO_SIDE_EFFECTS ' + specifiers.length);
`;

/** A public type-only export of each runtime module, so a consumer program proves the shims forward types as well as values. */
const SHIM_TYPE_PROBES: Readonly<Record<string, string>> = {
  tilemap: 'TileOrientation',
  particles: 'ParticlesBuildInfo',
  'audio-fx': 'AutoWahEffectOptions',
  physics: 'CharacterMovementOptions',
  'tilemap-physics': 'TileColliderOptions',
  lighting: 'LightingOptions',
  pathfinding: 'NavigationAgentOptions',
};

/**
 * A strict consumer program importing every legacy shim entry by its retired
 * name: each shim's value surface must be the type of its Core entry's, and a
 * type-only export must arrive as the identical type.
 */
export const legacyShimConsumerSource = (shims: readonly LegacyShim[]): string => {
  const lines = ['type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;', ''];

  shims.forEach((shim, index) => {
    const typeName = SHIM_TYPE_PROBES[shim.subpath];

    lines.push(`import * as legacy${index} from '${shim.name}';`, `import * as modern${index} from '@codexo/exojs/${shim.subpath}';`);
    lines.push(`export const values${index}: Equal<typeof legacy${index}, typeof modern${index}> = true;`);

    if (typeName !== undefined) {
      lines.push(
        `import type { ${typeName} as LegacyType${index} } from '${shim.name}';`,
        `export const types${index}: Equal<LegacyType${index}, modern${index}.${typeName}> = true;`,
      );
    }

    lines.push('');
  });

  lines.push(
    "import { PhysicsDebugDraw as LegacyDraw, type PhysicsDebugDrawOptions as LegacyDrawOptions } from '@codexo/exojs-physics/debug';",
    "import { PhysicsDebugDraw, type DebugLayer, type PhysicsDebugDrawOptions } from '@codexo/exojs/debug';",
    'export const drawClass: Equal<typeof LegacyDraw, typeof PhysicsDebugDraw> = true;',
    'export const drawOptions: Equal<LegacyDrawOptions, PhysicsDebugDrawOptions> = true;',
    'export const drawLayer: DebugLayer = null as unknown as LegacyDraw;',
    '',
  );

  return lines.join('\n');
};

const JSX_ELEMENTS = `import { Container } from '@codexo/exojs/rendering';
import type { JSX } from '@codexo/exojs/jsx';

export class Tile extends Container {
  public readonly size: number;

  public constructor(options: { readonly size?: number } = {}) {
    super();
    this.size = options.size ?? 16;
  }
}

interface RowProps {
  readonly count: number;
  readonly children?: JSX.Element;
}

export function Row(props: RowProps): JSX.Element {
  return (
    <Container name="row">
      {Array.from({ length: props.count }, (_, index) => <Tile size={index} x={index * 16} />)}
      {props.children}
    </Container>
  );
}
`;

/** Element misuse a consumer compiler must reject, on top of {@link JSX_ELEMENTS}. */
const JSX_TYPE_SOURCE = `${JSX_ELEMENTS}
import { bindProperty, combineObservables, Observable, type ReadonlyObservable } from '@codexo/exojs'; import { Dropdown, type DropdownItem } from '@codexo/exojs/ui';

const equipment = new Observable<ReadonlyArray<DropdownItem<number>>>([{ label: 'Sword', value: 1 }]);
const dropdown = new Dropdown({ items: equipment.value });
const NumericDropdown = Dropdown<number>;
dropdown.items = equipment.value;
export const unbindEquipment: () => void = bindProperty(dropdown, 'items', equipment);
export const equipmentMenu = <NumericDropdown items={equipment} selectedIndex={0} onChange={value => void value.toFixed()} />;
export const equipmentRef = <NumericDropdown items={equipment} ref={node => { const selected: number | null = node.selectedValue; void selected; }} />;
// @ts-expect-error a numeric dropdown rejects string-valued entries
dropdown.items = [{ label: 'Sword', value: 'sword' }];
// @ts-expect-error JSX bindings preserve the item value type
export const invalidEquipment = <NumericDropdown items={new Observable([{ label: 'Sword', value: 'sword' }])} />;
// @ts-expect-error ordinary JSX entries retain the specialized value type
export const invalidPlainEquipment = <NumericDropdown items={[{ label: 'Sword', value: 'sword' }]} />;
const health = new Observable(80);
const maximum = new Observable(100);
const caption = new Observable('HP');
export const combined: ReadonlyObservable<string> = combineObservables([health, maximum, caption], (hp, max, label) => {
  const amount: number = hp;
  const limit: number = max;
  const text: string = label;
  // @ts-expect-error a numeric source does not become any
  hp.toUpperCase();
  // @ts-expect-error a text source does not become any
  label.toFixed();
  return text + ' ' + amount.toFixed() + '/' + limit.toFixed();
});
export const combinedHud = <Container name={combined} visible={combineObservables([health, maximum], (hp, max) => hp < max)} />;
// @ts-expect-error a combined result is read-only
combined.value = 'Changed';
// @ts-expect-error every source must implement the observable contract
combineObservables([health, 100], () => 0);
// @ts-expect-error a numeric source cannot be projected as a string
combineObservables([health], (hp: string) => hp.toUpperCase());

export const valid: JSX.Element = <Row count={2}><Tile onPointerDown={event => void event.target} /></Row>;
// @ts-expect-error no such prop
export const unknownProp = <Tile sizee={1} />;
// @ts-expect-error text is not a scene node child
export const textChild = <Container>text</Container>;
// @ts-expect-error the handler does not match the signal's arguments
export const badHandler = <Tile onPointerDown={(value: number) => value} />;
`;

/** A program that builds a tree through the compiled runtime and checks its shape in Node. */
const JSX_RUN_SOURCE = `${JSX_ELEMENTS}
import { combineObservables, Observable, type ReadonlyObservable } from '@codexo/exojs';

const current = new Observable(3);
const maximum = new Observable(10);
// The existing manual derivation remains valid and should produce the same result.
const manualFraction = new Observable(current.value / maximum.value);
const updateManual = (): void => { manualFraction.value = current.value / maximum.value; };
const stopCurrent = current.subscribe(updateManual);
const stopMaximum = maximum.subscribe(updateManual);
const previousHud = (<Container x={manualFraction} />) as Container;
const fraction = combineObservables([current, maximum], (amount, limit) => amount / limit);
const hud = (<Container x={fraction} visible={combineObservables([current, maximum], (amount, limit) => amount < limit)} />) as Container;
const initialFraction = hud.x;
const initialEquivalent = previousHud.x === hud.x;
Observable.batch(() => {
  current.value = 8;
  maximum.value = 20;
});
const changedFraction = hud.x;
const combinedVisible = hud.visible;
const changedEquivalent = previousHud.x === hud.x;
hud.destroy();
const manualStillObserves = current.subscriberCount === 1 && maximum.subscriberCount === 1;
previousHud.destroy();
stopCurrent();
stopMaximum();
manualFraction.destroy();
const combinedReleased = current.subscriberCount === 0 && maximum.subscriberCount === 0;
let reusedValue: number | undefined;
const stopReuse = current.subscribe(value => { reusedValue = value; });
current.value = 4;
const sourceStillReusable = current.value === 4 && reusedValue === 4;
stopReuse();
const reuseReleased = current.subscriberCount === 0;

const externalLeft = new Observable(1);
const externalBacking = new Observable(10);
let synchronizeExternal = false;
const external: ReadonlyObservable<number> = {
  get value() {
    if (synchronizeExternal) {
      synchronizeExternal = false;
      externalLeft.value = 2;
    }
    return externalBacking.value;
  },
  subscribe: listener => externalBacking.subscribe(listener),
  map: project => externalBacking.map(project),
};
const externalSum = combineObservables([externalLeft, external], (left, right) => left + right);
const reentrantValues: number[] = [];
const stopExternal = externalSum.subscribe(value => reentrantValues.push(value));
synchronizeExternal = true;
externalBacking.value = 11;
const reentryPreserved = reentrantValues.length > 0 && reentrantValues.every(Number.isFinite) && externalSum.value === 13;
stopExternal();
const reentryReleased = externalLeft.subscriberCount === 0 && externalBacking.subscriberCount === 0;

const existing = new Tile({ size: 99 });
let pressed = 0;
const tree = (
  <Container name="root">
    <Row count={3}>{existing}</Row>
    <>
      <Tile onPointerDown={() => (pressed += 1)} />
    </>
  </Container>
) as Container;

const row = tree.children[0] as Container;
const tile = tree.children[1] as Tile;
tile.onPointerDown.dispatch(null as never);

const problems = [
  row.name === 'row' || 'row name',
  row.children.length === 4 || 'row children',
  row.children[3] === existing || 'existing instance adopted',
  (row.children[2] as Tile).size === 2 || 'constructor options',
  row.children[1]!.x === 16 || 'node props',
  tree.children.length === 2 || 'fragment flattened',
  pressed === 1 || 'signal handler',
  initialFraction === 0.3 || 'combined initial value',
  changedFraction === 0.4 || 'combined batched value',
  combinedVisible || 'combined visibility',
  initialEquivalent && changedEquivalent || 'manual and combined derivation agree',
  manualStillObserves || 'shared source subscriptions survive HUD destruction',
  combinedReleased || 'combined subscriptions released',
  sourceStillReusable || 'combined inputs support fresh subscriptions after cleanup',
  reuseReleased || 'reuse subscription released',
  reentryPreserved || 'reentrant external getter preserves numeric projection arguments',
  reentryReleased || 'reentrant external subscriptions released',
].filter(result => result !== true);

console.log(problems.length === 0 ? 'JSX_RUN_OK' : 'JSX_RUN_BAD ' + problems.join(','));
`;

const jsxTsconfig = (resolution: ConsumerResolution, jsx: 'react-jsx' | 'react-jsxdev', file: string, outDir: string | null): string =>
  JSON.stringify(
    {
      compilerOptions: {
        module: resolution === 'bundler' ? 'esnext' : 'nodenext',
        moduleResolution: resolution,
        target: 'es2022',
        lib: ['es2022', 'dom', 'dom.iterable'],
        strict: true,
        skipLibCheck: false,
        types: [],
        jsx,
        jsxImportSource: '@codexo/exojs',
        ...(outDir === null ? { noEmit: true } : { outDir }),
      },
      include: [file],
    },
    null,
    2,
  );

/**
 * The JSX contract as a consumer meets it: the automatic transform resolves
 * \`@codexo/exojs/jsx-runtime\` (and the dev variant) through the package
 * manifest, the shipped declarations accept valid elements and reject misuse,
 * and the compiled output builds a working tree in Node.
 */
export const jsxConsumerChecks = (consumerDir: string): ConsumerCheck[] => {
  const checks: ConsumerCheck[] = [];
  writeFileSync(join(consumerDir, 'jsx-types.tsx'), JSX_TYPE_SOURCE);
  writeFileSync(join(consumerDir, 'jsx-run.tsx'), JSX_RUN_SOURCE);

  for (const resolution of ['bundler', 'nodenext'] as const) {
    const config = `tsconfig.jsx-types-${resolution}.json`;
    writeFileSync(join(consumerDir, config), jsxTsconfig(resolution, 'react-jsx', 'jsx-types.tsx', null));
    const tsc = run('node', [consumerTscBin, '-p', config], consumerDir);
    checks.push({
      name: `TypeScript JSX elements (${resolution}) type-check`,
      ok: tsc.code === 0,
      ...(tsc.code === 0 ? {} : { detail: lastLines(tsc.output, 5) }),
    });
  }

  for (const jsx of ['react-jsx', 'react-jsxdev'] as const) {
    const outDir = `jsx-out-${jsx}`;
    const config = `tsconfig.${outDir}.json`;
    writeFileSync(join(consumerDir, config), jsxTsconfig('bundler', jsx, 'jsx-run.tsx', outDir));
    const tsc = run('node', [consumerTscBin, '-p', config], consumerDir);

    if (tsc.code !== 0) {
      checks.push({ name: `JSX (${jsx}) compiles and builds a tree in Node`, ok: false, detail: lastLines(tsc.output, 5) });
      continue;
    }

    // The emitted file sits beside node_modules' parent, so its bare specifiers resolve through the installed manifest.
    writeFileSync(join(consumerDir, outDir, 'package.json'), JSON.stringify({ type: 'module' }));
    const node = run('node', [join(outDir, 'jsx-run.js')], consumerDir);
    const ok = node.code === 0 && node.output.includes('JSX_RUN_OK');
    checks.push({ name: `JSX (${jsx}) compiles and builds a tree in Node`, ok, ...(ok ? {} : { detail: lastLines(node.output, 5) }) });
  }

  return checks;
};

const REACT_COEXISTENCE_EXO = `import { Container } from '@codexo/exojs/rendering'; import { live, Observable } from '@codexo/exojs';

export const health = new Observable(100);
export const buildHud = (): Container => (<Container name={live\`HP \${health}\`} x={health} />) as Container;
// @ts-expect-error ExoJS has no intrinsic elements; React's are not visible in this file
export const intrinsic = (): unknown => <div />;
`;

const REACT_COEXISTENCE_REACT = `/** @jsxImportSource react */
import type { ReactElement } from 'react';

export const Badge = (props: { readonly label: string }): ReactElement => <span className="badge">{props.label}</span>;
export const panel = (): ReactElement => (
  <section>
    <Badge label="ExoJS" />
  </section>
);
`;

const REACT_COEXISTENCE_MAIN = `import { buildHud, health } from './react-coexistence-exo.js';
import { panel } from './react-coexistence-react.js';

const element = panel();
const hud = buildHud();
health.value = 75;

const problems = [
  element.type === 'section' || 'react element',
  hud.x === 75 || 'exojs binding',
  hud.name === 'HP 75' || 'exojs live text',
].filter(result => result !== true);

console.log(problems.length === 0 ? 'REACT_COEXISTENCE_OK' : 'REACT_COEXISTENCE_BAD ' + problems.join(','));
`;

/**
 * Copies the workspace's own React and its type packages into the consumer
 * project, since the offline install cannot fetch them.
 */
const installWorkspaceReact = (consumerDir: string): void => {
  const reactAdapter = join(repoRoot, 'packages', 'exojs-react');
  const resolveFrom = createRequire(join(reactAdapter, 'package.json'));
  const reactTypes = dirname(resolveFrom.resolve('@types/react/package.json'));
  const packages: Array<[name: string, dir: string]> = [
    ['react', dirname(resolveFrom.resolve('react/package.json'))],
    ['@types/react', reactTypes],
    ['csstype', dirname(createRequire(join(realpathSync(reactTypes), 'package.json')).resolve('csstype/package.json'))],
  ];

  for (const [name, dir] of packages) {
    cpSync(realpathSync(dir), join(consumerDir, 'node_modules', name), { recursive: true, dereference: true });
  }
};

/**
 * A project that mixes React and ExoJS JSX: the tsconfig points the automatic
 * transform at ExoJS, a React file opts out with a per-file
 * `@jsxImportSource react` pragma, both type-check in one program, and the
 * compiled output builds a React element and a bound ExoJS node side by side.
 */
export const reactCoexistenceChecks = (consumerDir: string): ConsumerCheck[] => {
  const name = 'React and ExoJS JSX coexist in one program';

  try {
    installWorkspaceReact(consumerDir);
  } catch (error) {
    return [{ name, ok: false, detail: `React from the workspace could not be installed: ${String(error)}` }];
  }

  writeFileSync(join(consumerDir, 'react-coexistence-exo.tsx'), REACT_COEXISTENCE_EXO);
  writeFileSync(join(consumerDir, 'react-coexistence-react.tsx'), REACT_COEXISTENCE_REACT);
  writeFileSync(join(consumerDir, 'react-coexistence.ts'), REACT_COEXISTENCE_MAIN);

  const outDir = 'react-coexistence-out';
  const config = JSON.parse(jsxTsconfig('bundler', 'react-jsx', 'react-coexistence.ts', outDir)) as { include: string[] };
  config.include = ['react-coexistence.ts', 'react-coexistence-exo.tsx', 'react-coexistence-react.tsx'];
  writeFileSync(join(consumerDir, 'tsconfig.react-coexistence.json'), JSON.stringify(config, null, 2));

  const tsc = run('node', [consumerTscBin, '-p', 'tsconfig.react-coexistence.json'], consumerDir);

  if (tsc.code !== 0) {
    return [{ name, ok: false, detail: lastLines(tsc.output, 5) }];
  }

  writeFileSync(join(consumerDir, outDir, 'package.json'), JSON.stringify({ type: 'module' }));
  const node = run('node', [join(outDir, 'react-coexistence.js')], consumerDir);
  const ok = node.code === 0 && node.output.includes('REACT_COEXISTENCE_OK');
  const firstError = node.output.split('\n').find(line => /Error|BAD/.test(line)) ?? lastLines(node.output, 5);

  return [{ name, ok, ...(ok ? {} : { detail: firstError.trim() }) }];
};

/** The legacy shims among the installed packages of a consumer project. */
const installedShims = (consumerDir: string): LegacyShim[] =>
  LEGACY_SHIMS.filter(shim => existsSync(join(consumerDir, 'node_modules', ...shim.name.split('/'), 'package.json')));

/** Every check of the legacy shims installed in `consumerDir`, or none when no shim is installed. */
export const legacyShimChecks = (consumerDir: string): ConsumerCheck[] => {
  const shims = installedShims(consumerDir);

  if (shims.length === 0) {
    return [];
  }

  const specifiers = shimRoutes(shims).map(route => route.from);
  const source = legacyShimConsumerSource(shims);

  return [
    runNodeCheck(
      consumerDir,
      `legacy shims forward the Core bindings (${shims.length} shims)`,
      'shim-identity.mjs',
      legacyShimIdentityProbe(shims),
      'SHIM_IDENTITY_OK',
    ),
    runNodeCheck(
      consumerDir,
      'legacy shims import without side effects',
      'shim-side-effects.mjs',
      importSideEffectProbe(specifiers),
      'NO_SIDE_EFFECTS',
    ),
    ...(['bundler', 'nodenext'] as const).map(resolution =>
      typecheckConsumer(
        consumerDir,
        `TypeScript ${resolution} type-check of the legacy shim names`,
        `consumer-shims-${resolution}`,
        source,
        resolution,
      ),
    ),
  ];
};

/**
 * Runs the external-consumer checks against the packed tarball paths. Returns
 * one {@link ConsumerCheck} per audience; `ok` overall is the conjunction.
 */
export const verifyExternalConsumers = (tarballs: string[]): { ok: boolean; consumerDir: string; checks: ConsumerCheck[] } => {
  const { dir: consumerDir, install } = createConsumerProject(tarballs);
  const checks: ConsumerCheck[] = [install];

  try {
    if (!install.ok) {
      return { ok: false, consumerDir, checks };
    }

    checks.push(runNodeCheck(consumerDir, 'Node ESM import', 'node-smoke.mjs', NODE_SMOKE, 'NODE_OK'));
    checks.push(typecheckConsumer(consumerDir, 'TypeScript bundler-resolution type-check', 'consumer', CONSUMER_TS, 'bundler'));
    checks.push(
      typecheckConsumer(
        consumerDir,
        'TypeScript NodeNext-resolution type-check (including adapter entries)',
        'consumer-adapters-node',
        CONSUMER_TS,
        'nodenext',
      ),
    );
    checks.push(
      typecheckConsumer(
        consumerDir,
        'TypeScript NodeNext-resolution type-check (Core and subpaths)',
        'consumer-core-node',
        CORE_CONSUMER_TS,
        'nodenext',
      ),
    );

    for (const resolution of ['bundler', 'nodenext'] as const) {
      for (const subpath of CORE_SUBPATHS) {
        const name = `TypeScript subpath-entry (${subpath}, ${resolution}) type-check`;
        checks.push(
          typecheckConsumer(
            consumerDir,
            name,
            `consumer-${resolution}-${subpath.replaceAll('/', '-')}`,
            subpathConsumerSource(subpath),
            resolution,
          ),
        );
      }
    }

    checks.push(...jsxConsumerChecks(consumerDir));
    checks.push(...reactCoexistenceChecks(consumerDir));
    checks.push(...legacyShimChecks(consumerDir));

    return { ok: checks.every(c => c.ok), consumerDir, checks };
  } finally {
    rmSync(consumerDir, { recursive: true, force: true });
  }
};

/** Reuse the exact Core tarball already qualified by release prepare. */
export const preparedCoreTarball = (rootDir: string, manifestPath: string): string => {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ReleaseManifest;
  const version = (JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version: string }).version;
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
  const drift = verifyManifestArtifacts(manifest, file => join(dirname(manifestPath), file));

  if (manifest.version !== version || manifest.revision !== revision || drift.length > 0) {
    throw new Error('Prepared consumer artifacts do not match this checkout, version, or recorded hashes. Run release prepare first.');
  }

  return join(dirname(manifestPath), manifest.packages.find(pkg => pkg.name === '@codexo/exojs')!.file);
};

// CLI: pack the official packages into a temp dir and run the checks.
if (import.meta.url.startsWith('file:') && fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) {
  const staging = mkdtempSync(join(tmpdir(), 'exo-cons-pack-'));

  try {
    const legacyOnly = process.argv.includes('--legacy-only');
    const preparedIndex = process.argv.indexOf('--prepared');
    const preparedPath = preparedIndex === -1 ? undefined : process.argv[preparedIndex + 1];

    if (legacyOnly && (!preparedPath || preparedPath.startsWith('--'))) {
      throw new Error('--legacy-only requires --prepared <release-manifest.json> from the successful prepare step.');
    }

    const tarballs = legacyOnly
      ? (() => {
          const prepared = preparedCoreTarball(repoRoot, resolve(repoRoot, preparedPath!));
          const copied = join(staging, 'prepared-core.tgz');
          cpSync(prepared, copied);

          return [copied];
        })()
      : LOCKSTEP_PACKAGES.filter(p => p.inOfflineSmoke).map(p => packPackage(resolve(repoRoot, p.dir), staging));
    const core = tarballs[0]!;
    const shims = LEGACY_SHIMS.map(shim => packPackage(resolve(repoRoot, shim.dir), staging));
    const shimCore = resolveLegacyShimCore(repoRoot, core, shims);
    const checks: ConsumerCheck[] = legacyOnly
      ? []
      : verifyExternalConsumers(shimCore === core ? [...tarballs, ...shims] : tarballs).checks;

    if (legacyOnly || shimCore !== core) {
      const { dir, install } = createConsumerProject([shimCore, ...shims]);

      try {
        checks.push(install);

        if (install.ok) {
          checks.push(...legacyShimChecks(dir));
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    process.stdout.write('\n=== verify:external-consumers ===\n');

    for (const check of checks) {
      process.stdout.write(`  ${check.ok ? '✓' : '✗'} ${check.name}${check.detail ? ` — ${check.detail}` : ''}\n`);
    }

    const ok = checks.every(check => check.ok);
    process.stdout.write(`\n${ok ? 'external consumers: all pass' : 'external consumers: FAILED'}\n`);
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
