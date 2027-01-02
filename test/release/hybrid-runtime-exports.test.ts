/**
 * The Core tarball alone carries every runtime module: installed with nothing
 * else, it resolves all runtime subpaths and the debug entry at runtime and under
 * both TypeScript module resolutions, ships every file its `exports` map names,
 * and its module declarations need no source checkout to resolve.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findModuleSpecifiers } from '../../scripts/lib/module-specifiers';
import {
  CORE_CONSUMER_TS,
  CORE_SUBPATHS,
  jsxConsumerChecks,
  runNodeCheck,
  subpathConsumerSource,
  typecheckConsumer,
} from '../../scripts/release/external-consumers';
import { workspaceSkeletonSource } from '../../site/scripts/workspace-skeleton-fixture';
import { type InstalledConsumer, installHybridConsumer, repoRoot, runsAgainstBuild } from '../support/hybrid-runtime-package';

const ENTRY_SUBPATHS = CORE_SUBPATHS;

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );

const collectTargets = (value: unknown): string[] => {
  if (typeof value === 'string') {
    return [value];
  }

  return value !== null && typeof value === 'object' ? Object.values(value as Record<string, unknown>).flatMap(collectTargets) : [];
};

const ENTRY_IMPORTS = `const entries = ['@codexo/exojs', ${ENTRY_SUBPATHS.map(subpath => `'@codexo/exojs/${subpath}'`).join(', ')}];`;

const importOrderScript = (physicsDebugFirst: boolean): string => `${ENTRY_IMPORTS}
const physicsDebugUrl = new URL('./node_modules/@codexo/exojs/dist/esm/debug/physics/PhysicsDebugDraw.js', import.meta.url);
${physicsDebugFirst ? 'const physicsDebug = await import(physicsDebugUrl.href);' : ''}
const debug = await import('@codexo/exojs/debug');
${physicsDebugFirst ? '' : 'const physicsDebug = await import(physicsDebugUrl.href);'}
const draw = await import('@codexo/exojs/debug/physics');
const empty = [];
for (const entry of entries) {
  if (Object.keys(await import(entry)).length === 0) empty.push(entry);
}
const ok =
  empty.length === 0 && !('PhysicsDebugDraw' in debug) &&
  typeof draw.PhysicsDebugDraw === 'function' &&
  draw.PhysicsDebugDraw === physicsDebug.PhysicsDebugDraw &&
  Object.getPrototypeOf(draw.PhysicsDebugDraw) === debug.DebugLayer;
console.log(ok ? 'ENTRIES_OK' : 'ENTRIES_BAD ' + JSON.stringify({ empty, draw: typeof draw.PhysicsDebugDraw }));
`;

const SIDE_EFFECT_PROBE = `${ENTRY_IMPORTS}
const calls = [];
const record = name => () => { calls.push(name); return 0; };
for (const name of ['setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame', 'requestIdleCallback']) {
  globalThis[name] = record(name);
}
for (const name of ['AudioContext', 'OfflineAudioContext', 'Worker', 'MessageChannel', 'BroadcastChannel']) {
  globalThis[name] = class { constructor() { calls.push(name); } };
}
globalThis.document = new Proxy({}, { get: (_target, key) => { calls.push('document.' + String(key)); return undefined; } });
const before = new Set(Reflect.ownKeys(globalThis));
for (const entry of entries) await import(entry);
const added = Reflect.ownKeys(globalThis).filter(key => !before.has(key)).map(String);
if (calls.length > 0 || added.length > 0) {
  console.log('SIDE_EFFECTS ' + JSON.stringify({ calls, added }));
  process.exit(1);
}
console.log('NO_SIDE_EFFECTS');
`;

describe.runIf(runsAgainstBuild(['dist/esm/index.js']))('hybrid runtime: Core tarball alone', () => {
  let consumer: InstalledConsumer;

  beforeAll(() => {
    consumer = installHybridConsumer();
  }, 180_000);

  afterAll(() => consumer?.dispose());

  it('qualifies native JSX and dropdown bindings from installed declarations', () => {
    const checks = jsxConsumerChecks(consumer.dir);

    expect(checks.filter(check => !check.ok)).toEqual([]);
  }, 120_000);

  it('installs without any retired runtime package and depends on none', () => {
    const manifest = JSON.parse(readFileSync(join(consumer.coreDir, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const declared = Object.keys({ ...manifest['dependencies'], ...manifest['peerDependencies'], ...manifest['optionalDependencies'] });

    expect(declared.filter(name => name.startsWith('@codexo/'))).toEqual([]);
    expect(readdirSync(join(consumer.dir, 'node_modules', '@codexo'))).toEqual(['exojs']);
  });

  it('exports every runtime module subpath with the same condition shape as the root', () => {
    const exports = (JSON.parse(readFileSync(join(consumer.coreDir, 'package.json'), 'utf8')) as { exports: Record<string, unknown> })
      .exports;

    for (const subpath of ENTRY_SUBPATHS) {
      const entry = exports[`./${subpath}`] as { types: string; import: string; default: string };
      expect(entry.import).toMatch(/^\.\/dist\/esm\/.+\.js$/);
      expect(entry).toEqual({ types: entry.import.replace(/\.js$/, '.d.ts'), import: entry.import, default: entry.import });
    }

    expect(Object.keys(exports).sort()).toEqual(
      [
        '.',
        './math',
        './platform',
        './input',
        './ui',
        './jsx',
        './jsx-runtime',
        './jsx-dev-runtime',
        './network',
        './rendering',
        './rendering/sdk',
        './rendering/3d',
        './lighting/2d',
        './lighting/3d',
        './animation',
        './skeleton',
        './skeleton/3d',
        './physics',
        './physics/2d',
        './physics/3d',
        './navigation',
        './tilemap',
        './tilemap/physics',
        './vfx',
        './vfx/3d',
        './vfx/lighting',
        './audio',
        './audio/dsp',
        './audio/music',
        './debug',
        './debug/physics',
        './assets',
        './assets/streaming',
        './exopack',
        './assets/formats',
        './gltf',
        './gltf/formats',
        './fbx',
        './fbx/formats',
        './spine',
        './ldtk',
        './ldtk/formats',
        './aseprite',
        './aseprite/formats',
        './tiled',
        './tiled/xml',
        './tiled/formats',
        './package.json',
      ].sort(),
    );
  });

  it('ships every exports target in the tarball', () => {
    const exports = (JSON.parse(readFileSync(join(consumer.coreDir, 'package.json'), 'utf8')) as { exports: unknown }).exports;
    const missing = collectTargets(exports).filter(target => !existsSync(resolve(consumer.coreDir, target)));

    expect(missing).toEqual([]);
  });

  it.each([false, true])('imports every subpath and the debug entry in Node (physics debug module first: %s)', physicsDebugFirst => {
    const check = runNodeCheck(
      consumer.dir,
      'entries',
      `entries-${String(physicsDebugFirst)}.mjs`,
      importOrderScript(physicsDebugFirst),
      'ENTRIES_OK',
    );

    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it('resolves all declarations inside the installed Core tree', () => {
    const tree = join(consumer.coreDir, 'dist', 'esm');
    const manifest = JSON.parse(readFileSync(join(consumer.coreDir, 'package.json'), 'utf8')) as {
      exports: Record<string, { types?: string }>;
    };
    const declarations = listFiles(tree).filter(path => path.endsWith('.d.ts'));
    const offending: string[] = [];
    const dangling: string[] = [];

    for (const file of declarations) {
      const text = readFileSync(file, 'utf8');

      for (const { specifier, start } of findModuleSpecifiers(file, text)) {
        if (specifier.startsWith('#') && !existsSync(resolve(tree, `${specifier.slice(1)}.d.ts`))) {
          dangling.push(`${file}: ${specifier}`);
        } else if (specifier === '@codexo/exojs/assets' && /declare\s+module\s+$/.test(text.slice(0, start))) {
          // Importer declarations augment the public asset registry in this same tarball.
          const types = manifest.exports['./assets']?.types;

          if (!types?.startsWith('./dist/esm/') || !existsSync(resolve(consumer.coreDir, types))) {
            dangling.push(`${file}: ${specifier}`);
          }
        } else if (specifier.startsWith('@codexo/')) {
          offending.push(`${file}: ${specifier}`);
        } else if (specifier.startsWith('.') && !existsSync(resolve(dirname(file), specifier.replace(/\.js$/, '.d.ts')))) {
          dangling.push(`${file}: ${specifier}`);
        }
      }
    }

    expect(offending).toEqual([]);
    expect(dangling).toEqual([]);
  });

  it.each(['bundler', 'nodenext'] as const)(
    'type-checks a strict %s consumer of every subpath without paths or skipLibCheck',
    resolution => {
      const combined = typecheckConsumer(consumer.dir, 'combined', `combined-${resolution}`, CORE_CONSUMER_TS, resolution);
      const isolated = ENTRY_SUBPATHS.map(subpath =>
        typecheckConsumer(
          consumer.dir,
          subpath,
          `isolated-${resolution}-${subpath.replaceAll('/', '-')}`,
          subpath === 'spine' ? workspaceSkeletonSource : subpathConsumerSource(subpath),
          resolution,
        ),
      );
      const failures = [combined, ...isolated].filter(check => !check.ok).map(check => `${check.name}: ${check.detail ?? ''}`);

      expect(failures).toEqual([]);
    },
    180_000,
  );

  it.each(['bundler', 'nodenext'] as const)(
    'type-checks scoped subscriptions in a strict %s packed consumer',
    resolution => {
      const source = readFileSync(resolve(repoRoot, 'test/type-tests/scoped-subscriptions.type-test.ts'), 'utf8');
      const check = typecheckConsumer(consumer.dir, 'scoped subscriptions', `scoped-subscriptions-${resolution}`, source, resolution);

      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );

  it('runs scoped subscriptions from the installed Core tarball', () => {
    const check = runNodeCheck(
      consumer.dir,
      'scoped subscriptions',
      'scoped-subscriptions.mjs',
      `import assert from 'node:assert/strict';
import { DestroyScope, Observable, Signal } from '@codexo/exojs';

const scope = new DestroyScope();
const signal = new Signal();
const value = new Observable(0);
const notifications = [];

scope.track(signal.subscribe(number => notifications.push('signal:' + number)));
scope.track(signal.subscribe(number => notifications.push('once:' + number), { once: true }));
scope.track({ destroy: value.subscribe(number => notifications.push('value:' + number)) });

signal.dispatch(1);
value.value = 1;
signal.dispatch(2);
scope.destroy();
scope.destroy();
signal.dispatch(3);
value.value = 2;

assert.deepEqual(notifications, ['signal:1', 'once:1', 'value:1', 'signal:2']);
assert.equal(signal.count, 0);
assert.equal(scope.size, 0);
console.log('SCOPED_SUBSCRIPTIONS_OK');
`,
      'SCOPED_SUBSCRIPTIONS_OK',
    );

    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it('creates no DOM access, timer, audio context, worker or global on import', () => {
    const check = runNodeCheck(consumer.dir, 'side effects', 'side-effects.mjs', SIDE_EFFECT_PROBE, 'NO_SIDE_EFFECTS');

    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it.each(['bundler', 'nodenext'] as const)(
    'infers mixed sequence operation results from installed %s declarations',
    resolution => {
      const source = readFileSync(resolve(repoRoot, 'test/type-tests/sequence.type-test.ts'), 'utf8');
      const check = typecheckConsumer(consumer.dir, 'sequence operations', `sequence-operations-${resolution}`, source, resolution);

      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );

  it('joins native operations from the installed runtime while preserving borrowed race losers', () => {
    const source = `import { Sequencer, Time } from '@codexo/exojs'; import { Tween } from '@codexo/exojs/animation';
const sequencer = new Sequencer();
const target = { x: 0 };
const tween = new Tween(target).to({ x: 10 }, 1);
const fade = tween.start();
const ready = Promise.resolve('ready');
const run = sequencer.play(function* (context) {
  return yield* context.all([fade, branch => branch.waitFor(ready), function* (branch) {
    yield* branch.wait(0.25);
    return 42;
  }]);
});
const borrowedTarget = { x: 0 };
const borrowedTween = new Tween(borrowedTarget).to({ x: 20 }, 1);
try {
  sequencer.update(Time.seconds(0));
  await Promise.resolve();
  tween.update(1);
  sequencer.update(Time.seconds(1));
  if (run.status !== 'completed' || target.x !== 10 || run.result?.[0] !== undefined || run.result?.[1] !== 'ready' || run.result?.[2] !== 42) {
    throw new Error('Direct operation join did not preserve the mixed results and final tween state.');
  }
  const borrowed = borrowedTween.start();
  const race = sequencer.play(function* (context) {
    return yield* context.race([borrowed, function* (branch) {
      yield* branch.wait(0.25);
      return 'timeout';
    }]);
  });
  sequencer.update(Time.seconds(0));
  sequencer.update(Time.seconds(0.25));
  if (race.result !== 'timeout' || borrowed.outcome !== undefined) {
    throw new Error('Losing a direct operation race cancelled borrowed work.');
  }
  borrowedTween.update(1);
  if (borrowed.outcome?.status !== 'completed' || borrowedTarget.x !== 20) {
    throw new Error('Borrowed work could not finish after its observer stopped waiting.');
  }
} finally {
  sequencer.cancelAll();
  tween.stop();
  borrowedTween.stop();
}
console.log('SEQUENCE_OPERATIONS_OK');
`;
    const check = runNodeCheck(consumer.dir, 'sequence operations', 'sequence-operations.mjs', source, 'SEQUENCE_OPERATIONS_OK');
    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it('closes a button activation signal with its native owner', () => {
    const check = runNodeCheck(
      consumer.dir,
      'button lifetime',
      'button-lifetime.mjs',
      `import { Button } from '@codexo/exojs/ui'; import { Container } from '@codexo/exojs/rendering';
const owner = new Container();
const button = new Button();
const clicks = button.onClick;
let count = 0;
owner.addChild(button);
clicks.add(() => count++);
clicks.dispatch(button);
if (count !== 1) throw new Error('Live button activation failed.');
owner.removeChild(button);
owner.destroy();
if (button.destroyed || clicks.count !== 1) throw new Error('Detachment destroyed a reusable button.');
const nextOwner = new Container();
nextOwner.addChild(button);
nextOwner.destroy();
if (!button.destroyed || clicks.count !== 0) throw new Error('Parent destruction retained activation listeners.');
clicks.dispatch(button);
clicks.add(() => count++);
if (count !== 1 || clicks.count !== 0) throw new Error('Destroyed activation channel remained live.');
button.destroy();
const selfDestructing = new Button();
selfDestructing.onClick.add(() => selfDestructing.destroy());
selfDestructing.onClick.add(() => { throw new Error('Activation continued after destruction.'); });
selfDestructing.onClick.dispatch(selfDestructing);
console.log('BUTTON_LIFETIME_OK');
`,
      'BUTTON_LIFETIME_OK',
    );

    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it('does not reference a retired runtime package anywhere in the shipped tree', () => {
    const files = listFiles(join(consumer.coreDir, 'dist', 'esm')).filter(path => /\.(?:js|d\.ts)$/.test(path));
    const offending = files.flatMap(file =>
      findModuleSpecifiers(file, readFileSync(file, 'utf8'))
        .map(occurrence => occurrence.specifier)
        .filter(specifier => specifier.startsWith('@codexo/exojs-'))
        .map(specifier => `${file}: ${specifier}`),
    );

    expect(offending).toEqual([]);
  });
});
