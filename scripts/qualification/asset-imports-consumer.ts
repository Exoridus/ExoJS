/**
 * Installed-package qualification of typed asset imports.
 *
 * Packs Core, the Tiled, Aseprite and LDtk adapters, the build package and the
 * CLI as npm would publish them, installs the tarballs into a project outside
 * the repository, and drives the consumer workflow end to end:
 *
 *   1. a clean checkout fails to type-check before declarations exist;
 *   2. `exo assets types public --declarations` writes them, `tsc` passes,
 *      including `@ts-expect-error` rejections of names the files lack;
 *   3. `vite build` with a deployment base path emits descriptors only, keeps
 *      multi-file assets unhashed beside their dependencies and strips the
 *      declarations from the output;
 *   4. the built app loads every asset through a real Application in headless
 *      Chromium, from `vite preview` under that base path;
 *   5. a Rollup build of the same imports, and the CLI's stale-declaration check.
 *
 * Prerequisite: `pnpm build` and `pnpm --filter @codexo/exojs-tiled --filter
 * @codexo/exojs-aseprite --filter @codexo/exojs-ldtk --filter @codexo/exojs-cli
 * --filter create-exo-app build`. Run with `node --import tsx`; pass `--keep`
 * to keep the consumer project.
 */
import { execFileSync, execSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { chromium } from 'playwright';

/** What the consumer page reports back. */
interface ConsumerWindow {
  __result?: unknown;
  __error?: string;
}

const repo = resolve(import.meta.dirname, '..', '..');
const keep = process.argv.includes('--keep');
const staging = mkdtempSync(join(tmpdir(), 'exojs-asset-imports-'));
const consumer = join(staging, 'consumer');
const results: Record<string, unknown> = {};

const run = (command: string, args: readonly string[], cwd = consumer): { code: number; output: string } => {
  try {
    // `pnpm` is a .cmd shim on Windows, which Node spawns only through a shell, so it gets one command line.
    const output =
      command === 'pnpm'
        ? execSync(['pnpm', ...args.map(arg => JSON.stringify(arg))].join(' '), { cwd, encoding: 'utf8', stdio: 'pipe' })
        : execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' });

    return { code: 0, output };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };

    return { code: failure.status ?? 1, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` };
  }
};

const succeed = (label: string, command: string, args: readonly string[], cwd = consumer): string => {
  const { code, output } = run(command, args, cwd);

  if (code !== 0) {
    throw new Error(`${label} failed (exit ${code}):\n${output}`);
  }

  return output;
};

const check = (label: string, condition: boolean, detail?: unknown): void => {
  results[label] = condition ? 'pass' : { fail: detail ?? true };

  if (!condition) {
    throw new Error(`${label} failed: ${JSON.stringify(detail)}`);
  }
};

const extractTarball = (tarball: string, destination: string): void => {
  const archive = gunzipSync(readFileSync(tarball));
  const field = (header: Buffer, start: number, length: number): string =>
    header
      .subarray(start, start + length)
      .toString('utf8')
      .replace(/\0.*$/s, '');

  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    const name = field(header, 0, 100);

    if (name === '') {
      break;
    }

    const prefix = field(header, 345, 155);
    const size = Number.parseInt(field(header, 124, 12).trim(), 8) || 0;
    const isFile = header[156] === 0 || header[156] === 0x30;
    const entry = (prefix ? `${prefix}/${name}` : name).split('/').slice(1);

    offset += 512;

    if (isFile && entry.length > 0) {
      const target = join(destination, ...entry);

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, archive.subarray(offset, offset + size));
    }

    offset += Math.ceil(size / 512) * 512;
  }
};

const write = (path: string, content: unknown): void => {
  const target = join(consumer, path);

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
};

const copy = (from: string, to: string): void => {
  mkdirSync(dirname(join(consumer, to)), { recursive: true });
  cpSync(join(repo, from), join(consumer, to));
};

const link = (name: string, from: string): void => {
  const destination = join(consumer, 'node_modules', name);

  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(realpathSync(join(from, 'node_modules', name)), destination, 'junction');
};

// ── 1. Pack and install ──────────────────────────────────────────────────────
const packages: ReadonlyArray<readonly [directory: string, name: string]> = [
  ['.', '@codexo/exojs'],
  ['packages/exojs-tiled', '@codexo/exojs-tiled'],
  ['packages/exojs-aseprite', '@codexo/exojs-aseprite'],
  ['packages/exojs-ldtk', '@codexo/exojs-ldtk'],
  ['packages/exojs-build', '@codexo/exojs-build'],
  ['packages/exojs-cli', '@codexo/exojs-cli'],
  ['packages/create-exo-app', 'create-exo-app'],
];

for (const [directory, name] of packages) {
  const before = new Set(readdirSync(staging));

  succeed(`pack ${name}`, 'pnpm', ['pack', '--pack-destination', staging], join(repo, directory));

  const tarball = readdirSync(staging).find(file => file.endsWith('.tgz') && !before.has(file));

  if (tarball === undefined) {
    throw new Error(`pack ${name} produced no tarball`);
  }

  extractTarball(join(staging, tarball), join(consumer, 'node_modules', name));
}

link('vite', join(repo, 'packages', 'exojs-build'));
link('rollup', join(repo, 'packages', 'exojs-build'));
link('esbuild', join(repo, 'packages', 'exojs-build'));
link('typescript', repo);

// ── 2. The consumer project ──────────────────────────────────────────────────
write('package.json', { name: 'asset-imports-consumer', private: true, type: 'module', imports: { '#quests': './src/quests.ts' } });
write(
  'index.html',
  '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"></head><body><script type="module" src="/src/main.ts"></script></body></html>\n',
);
write('tsconfig.json', {
  compilerOptions: {
    target: 'es2022',
    module: 'esnext',
    moduleResolution: 'bundler',
    lib: ['es2022', 'dom', 'dom.iterable'],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    resolveJsonModule: true,
    allowArbitraryExtensions: true,
    allowImportingTsExtensions: true,
    types: ['vite/client'],
  },
  include: ['src'],
});

// Tiled: an embedded tileset whose image lies outside the map's directory.
copy('examples/assets/maps/tiny-dungeon-map.tmx', 'public/maps/tiny-dungeon-map.tmx');
copy('examples/assets/maps/tiny-dungeon.tsx', 'public/maps/tiny-dungeon.tsx');
copy('examples/assets/images/cinder.aseprite', 'public/sprites/cinder.aseprite');
copy('examples/assets/maps/tiny-dungeon-map.tmj', 'public/maps/tiny-dungeon-map.tmj');
copy('examples/assets/images/tiny-dungeon-tiles.png', 'public/images/tiny-dungeon-tiles.png');
// The same map with its tileset and a chest object saved as external files.
const dungeonMap = JSON.parse(readFileSync(join(repo, 'examples/assets/maps/tiny-dungeon-map.tmj'), 'utf8')) as {
  tilesets: Array<Record<string, unknown>>;
  layers: Array<Record<string, unknown> & { objects?: Array<Record<string, unknown>> }>;
};
const [embedded] = dungeonMap.tilesets;

write('public/tilesets/tiny-dungeon.tsj', { ...embedded, firstgid: undefined, image: '../images/tiny-dungeon-tiles.png' });
write('public/templates/chest.tj', {
  type: 'template',
  object: { name: 'Chest', type: 'chest', width: 16, height: 16, properties: [{ name: 'loot', type: 'string', value: 'gems' }] },
});
write('public/maps/split-dungeon.tmj', {
  ...dungeonMap,
  tilesets: [{ firstgid: embedded?.firstgid ?? 1, source: '../tilesets/tiny-dungeon.tsj' }],
  layers: dungeonMap.layers.map(layer =>
    layer.name === 'Zones'
      ? { ...layer, objects: [...(layer.objects ?? []), { id: 99, template: '../templates/chest.tj', x: 48, y: 48 }] }
      : layer,
  ),
});
// LDtk: a world project whose tileset image lies outside its directory.
copy('examples/assets/maps/harbor-world-project.ldtk', 'public/maps/harbor-world-project.ldtk');
copy('examples/assets/images/map-pack-tilesheet.png', 'public/images/map-pack-tilesheet.png');

// The same project with its levels saved as external .ldtkl files beside it.
const harborProject = JSON.parse(readFileSync(join(repo, 'examples/assets/maps/harbor-world-project.ldtk'), 'utf8')) as {
  externalLevels?: boolean;
  levels: Array<Record<string, unknown> & { identifier: string }>;
};

write('public/maps/split-world.ldtk', {
  ...harborProject,
  externalLevels: true,
  levels: harborProject.levels.map(level => {
    write(`public/maps/split-world/${level.identifier}.ldtkl`, level);

    return { ...level, layerInstances: null, externalRelPath: `split-world/${level.identifier}.ldtkl` };
  }),
});
// A sound sprite sheet beside its audio, named explicitly.
copy('examples/assets/audio/digital-sound-sprite.ogg', 'public/audio/digital.ogg');
copy('examples/assets/audio/digital-sound-sprite.json', 'public/audio/digital.sprites.json');
// Aseprite, sprite sheet and skeleton documents that reference images.
copy('examples/assets/images/pixel-grid-128.png', 'public/sprites/hero.png');
write('public/sprites/hero.aseprite.json', {
  frames: {
    'hero 0.aseprite': {
      frame: { x: 0, y: 0, w: 32, h: 32 },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: 32, h: 32 },
      sourceSize: { w: 32, h: 32 },
      duration: 100,
    },
    'hero 1.aseprite': {
      frame: { x: 32, y: 0, w: 32, h: 32 },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: 32, h: 32 },
      sourceSize: { w: 32, h: 32 },
      duration: 100,
    },
  },
  meta: {
    image: 'hero.png',
    size: { w: 128, h: 128 },
    frameTags: [
      { name: 'idle', from: 0, to: 0, direction: 'forward' },
      { name: 'attack', from: 0, to: 1, direction: 'forward' },
    ],
    layers: [{ name: 'body' }],
    slices: [],
  },
});
copy('examples/assets/images/pixel-grid-128.png', 'public/sprites/coins.png');
write('public/sprites/coins.spritesheet.json', {
  frames: [
    { filename: 'coin_0', frame: { x: 0, y: 0, w: 16, h: 16 } },
    { filename: 'coin_1', frame: { x: 16, y: 0, w: 16, h: 16 } },
  ],
  animations: { spin: ['coin_0', 'coin_1'] },
  meta: { image: 'coins.png' },
});
copy('examples/assets/images/pixel-grid-128.png', 'public/rigs/dragon.png');
write('public/rigs/dragon.skeleton.json', {
  format: 'exojs-skeleton',
  version: 1,
  bones: [{ name: 'root' }, { name: 'neck', parent: 'root', y: -10 }],
  slots: [{ name: 'body', bone: 'root', attachment: 'body' }],
  skins: { default: { body: { body: { type: 'region', width: 16, height: 16 } } } },
  images: { body: 'dragon.png' },
  animations: {
    fire: {
      bones: {
        neck: {
          rotate: [
            { time: 0, value: 0 },
            { time: 0.5, value: 20 },
          ],
        },
      },
    },
  },
});
// Ordinary data and a project-defined format.
write('public/data/plain.json', { answer: 42 });
write('public/quests/act1.quests.json', { quests: [{ id: 'rescue-smith' }, { id: 'escape-tower' }] });

write(
  'src/quests.ts',
  `import { AssetType, type AssetFactory, jsonSourceCodec, type AssetSourceCodec } from '@codexo/exojs/assets';

export interface QuestSchema { readonly quests: string }

export class QuestBook<Schema extends QuestSchema = QuestSchema> {
  public constructor(public readonly ids: readonly string[]) {}

  public has(id: Schema['quests']): boolean {
    return this.ids.includes(id);
  }
}

class QuestsType extends AssetType<{ quests: Array<{ id: string }> }, QuestBook, undefined, string> {
  public readonly id = 'com.example.quests';
  public override readonly _token = QuestBook;
  public override readonly codec = jsonSourceCodec as AssetSourceCodec<{ quests: Array<{ id: string }> }, string>;

  public createFactory(): AssetFactory<{ quests: Array<{ id: string }> }, QuestBook> {
    return { create: data => Promise.resolve(new QuestBook(data.quests.map(quest => quest.id))) };
  }
}

export const questsType = new QuestsType();
`,
);
write(
  'asset-formats.ts',
  `import { soundSpritesImport, spritesheetImport, type AssetImportFormat } from '@codexo/exojs/assets/formats';
import { skeletonImport } from '@codexo/exojs/skeleton/formats';
import { asepriteBinaryImport, asepriteSheetImport } from '@codexo/exojs-aseprite/formats';
import { ldtkMapImport, ldtkProjectImport } from '@codexo/exojs-ldtk/formats';
import { tileMapImport, tileMapXmlImport } from '@codexo/exojs-tiled/formats';

const questsImport: AssetImportFormat = {
  id: 'com.example.quests',
  extensions: ['quests.json'],
  runtime: { module: '#quests', name: 'questsType' },
  resource: { imports: [{ module: '#quests', name: 'QuestBook' }], type: schema => \`QuestBook<\${schema}>\` },
  analyze(context) {
    const data = context.json() as { quests?: Array<{ id?: unknown }> };

    if (!Array.isArray(data.quests)) {
      return context.fail('expected a "quests" array');
    }

    return { schema: { members: [{ name: 'quests', type: { literals: data.quests.map(quest => String(quest.id)) } }] } };
  },
};

export default [tileMapImport, tileMapXmlImport, asepriteBinaryImport, asepriteSheetImport, ldtkMapImport, ldtkProjectImport, skeletonImport, spritesheetImport, soundSpritesImport, questsImport];
`,
);
write(
  'vite.config.ts',
  `import { exojs } from '@codexo/exojs-build';
import { defineConfig } from 'vite';

import assetTypes from './asset-formats.ts';

export default defineConfig({ base: '/game/', plugins: exojs({ assetTypes }) });
`,
);
write(
  'src/main.ts',
  `import { Application } from '@codexo/exojs'; import { Texture } from '@codexo/exojs/rendering';

import ui from '../public/audio/digital.sprites.json';
import plain from '../public/data/plain.json';
import gridUrl from '../public/images/tiny-dungeon-tiles.png?url';
import harbor, { project } from '../public/maps/harbor-world-project.ldtk';
import split from '../public/maps/split-world.ldtk';
import splitDungeon from '../public/maps/split-dungeon.tmj';
import dungeon from '../public/maps/tiny-dungeon-map.tmj';
import xmlDungeon from '../public/maps/tiny-dungeon-map.tmx';
import cinder from '../public/sprites/cinder.aseprite';
import act1 from '../public/quests/act1.quests.json';
import dragon from '../public/rigs/dragon.skeleton.json';
import coins from '../public/sprites/coins.spritesheet.json';
import hero from '../public/sprites/hero.aseprite.json';

declare global {
  interface Window { __result?: unknown; __error?: string }
}

const run = async (): Promise<void> => {
  const canvas = document.createElement('canvas');

  document.body.append(canvas);

  const app = new Application({ canvas: { element: canvas, width: 64, height: 64 }, loader: { basePath: import.meta.env.BASE_URL } });
  const assets = await app.loader.load({ dungeon, xmlDungeon, splitDungeon, cinder, hero, harbor, project, split, dragon, coins, ui, act1 });

  assets.xmlDungeon.getTileLayer('Floor');
  assets.cinder.createAnimatedSprite().play('hover');
  assets.dungeon.getTileLayer('Floor');
  assets.hero.createAnimatedSprite().play('attack');
  assets.dragon.animation('fire');
  assets.coins.getFrame('coin_1');
  assets.ui.sprite('laser');
  assets.act1.has('rescue-smith');

  // Compile-time only: each name is absent from its file, so each call is rejected.
  const rejected = (): void => {
    // @ts-expect-error - absent from the native document.
    assets.cinder.createAnimatedSprite().play('missing');
    // @ts-expect-error - absent from the XML map.
    assets.xmlDungeon.getTileLayer('Lava');
    // @ts-expect-error - not a tile layer of the map.
    assets.dungeon.getTileLayer('Lava');
    // @ts-expect-error - not a frame tag of the export.
    assets.hero.createAnimatedSprite().play('run');
    // @ts-expect-error - not an animation of the rig.
    assets.dragon.animation('roar');
    // @ts-expect-error - not a sprite of the sheet.
    assets.ui.sprite('explosion');
    // @ts-expect-error - not a quest of act 1.
    assets.act1.has('slay');
  };

  void rejected;

  const grid = await app.loader.load({ type: Texture, source: gridUrl });

  window.__result = {
    descriptorsFrozen: Object.isFrozen(dungeon) && Object.isFrozen(project),
    sources: [dungeon.source, hero.source, harbor.source, project.source, dragon.source, coins.source, ui.source, ui.sprites, act1.source],
    nativeParity: assets.cinder.tags.has('hover') &&
      assets.xmlDungeon.getObjectLayer('Zones')?.byType('chest')[0]?.properties.loot === 'coins' &&
      assets.xmlDungeon.layers.map(layer => layer.name).join() === assets.dungeon.layers.map(layer => layer.name).join(),
    dungeonLayers: assets.dungeon.layers.map(layer => layer.name),
    dungeonTilesets: assets.dungeon.tilesets.length,
    splitDungeonTileset: assets.splitDungeon.getTileset('Tiny Dungeon')?.name ?? null,
    templatedChests: assets.splitDungeon.getObjectLayer('Zones')?.byType('chest').map(chest => chest.properties.loot) ?? [],
    heroTags: [...assets.hero.tags.keys()],
    harborLevels: assets.harbor.levels.length,
    splitLevels: assets.split.levels.map(level => level.layers.map(layer => layer.name)),
    projectWorlds: assets.project.worlds.length,
    dragonBones: assets.dragon.bones.length,
    coinFrames: [...assets.coins.frames.keys()],
    uiSprites: ['powerUp', 'laser'].filter(name => assets.ui.hasSprite(name)),
    quests: assets.act1.ids,
    plain: plain.answer,
    gridWidth: grid.width,
  };
  app.destroy();
};

run().catch((error: unknown) => {
  window.__error = error instanceof Error ? \`\${error.message}\\n\${error.stack ?? ''}\` : String(error);
});
`,
);

const exo = join(consumer, 'node_modules', '@codexo', 'exojs-cli', 'dist', 'exo.js');
const tsc = join(consumer, 'node_modules', 'typescript', 'bin', 'tsc');
const vite = join(consumer, 'node_modules', 'vite', 'bin', 'vite.js');

try {
  // ── 3. Clean checkout, declarations, type check ───────────────────────────
  const clean = run(process.execPath, [tsc, '-p', '.']);

  check(
    'clean checkout fails to type-check before declarations exist',
    clean.code !== 0 && /Cannot find module '\.\.\/public\/maps\/tiny-dungeon-map\.tmj'/.test(clean.output),
    clean.output,
  );

  succeed('exo assets types --declarations', process.execPath, [
    exo,
    'assets',
    'types',
    'public',
    '--declarations',
    '--formats',
    'asset-formats.ts',
  ]);
  check('declaration beside a compound .json asset', existsSync(join(consumer, 'public', 'sprites', 'hero.aseprite.d.json.ts')));
  results['tsc output'] = succeed('tsc after declarations', process.execPath, [tsc, '-p', '.']);
  check(
    'declarations are current',
    run(process.execPath, [exo, 'assets', 'types', 'public', '--declarations', '--formats', 'asset-formats.ts', '--check']).code === 0,
  );

  // ── 4. Vite build ─────────────────────────────────────────────────────────
  succeed('vite build', process.execPath, [vite, 'build']);

  const dist = join(consumer, 'dist');
  const bundle = readdirSync(join(dist, 'assets')).filter(file => file.endsWith('.js'));
  const code = bundle.map(file => readFileSync(join(dist, 'assets', file), 'utf8')).join('\n');

  check(
    'multi-file assets keep their layout in the output',
    [
      'maps/tiny-dungeon-map.tmj',
      'images/tiny-dungeon-tiles.png',
      'maps/harbor-world-project.ldtk',
      'images/map-pack-tilesheet.png',
      'sprites/hero.aseprite.json',
      'sprites/hero.png',
      'rigs/dragon.png',
      'audio/digital.ogg',
      'audio/digital.sprites.json',
    ].every(path => existsSync(join(dist, path))),
  );
  check('declarations are stripped from the output', !readdirSync(dist, { recursive: true }).some(file => String(file).includes('.d.')));
  // Strings that occur only inside the asset files, never in the application source.
  const inlined = ['Shrine', '0000-4000-8000-0000000000e4', '1.2016', 'escape-tower'].filter(text => code.includes(text));

  check('asset contents are not inlined into the bundle', inlined.length === 0, inlined);
  check(
    'the bundle holds root-relative descriptor sources',
    code.includes('maps/tiny-dungeon-map.tmj') && code.includes('quests/act1.quests.json'),
  );
  check('the bundle holds no machine path', !code.includes(consumer.replaceAll('\\', '/')) && !code.includes(consumer));

  // ── 5. Load the built app in Chromium under the base path ─────────────────
  const preview = spawn(process.execPath, [vite, 'preview', '--port', '4791', '--strictPort'], { cwd: consumer, stdio: 'pipe' });

  try {
    await new Promise<void>((settle, reject) => {
      const timer = setTimeout(() => reject(new Error('vite preview did not start')), 30_000);

      preview.stdout.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('4791')) {
          clearTimeout(timer);
          settle();
        }
      });
    });

    const browser = await chromium.launch();
    const page = await browser.newPage();
    const responses: Array<{ url: string; status: number }> = [];

    page.on('response', response => responses.push({ url: new URL(response.url()).pathname, status: response.status() }));
    await page.goto('http://localhost:4791/game/');
    await page.waitForFunction(
      () => (window as ConsumerWindow).__result !== undefined || (window as ConsumerWindow).__error !== undefined,
      undefined,
      { timeout: 30_000 },
    );

    const error = await page.evaluate(() => (window as ConsumerWindow).__error);
    const result = await page.evaluate(() => (window as ConsumerWindow).__result);

    await browser.close();
    results.browser = result;
    results.requests = responses.filter(response => !response.url.startsWith('/game/assets/'));
    check('the app loads every asset without error', error === undefined, error);
    check('native tags, XML properties and layer parity', (result as { nativeParity: boolean }).nativeParity, result);
    check(
      'every request succeeds under the base path',
      responses.every(response => response.status < 400 && response.url.startsWith('/game/')),
      responses,
    );
    check(
      'external Tiled tilesets and templates load relative to the map',
      ['/game/maps/tiny-dungeon.tsx', '/game/tilesets/tiny-dungeon.tsj', '/game/templates/chest.tj'].every(url =>
        responses.some(response => response.url === url),
      ),
      responses,
    );
    check(
      'external LDtk levels load relative to their project',
      responses.some(response => /^\/game\/maps\/split-world\/[^/]+\.ldtkl$/.test(response.url)),
      responses,
    );
  } finally {
    preview.kill();
  }

  // ── 6. Rollup build of the same imports ───────────────────────────────────
  write(
    'rollup-entry.js',
    "import dungeon from './public/maps/tiny-dungeon-map.tmj';\nimport harbor, { project } from './public/maps/harbor-world-project.ldtk';\nexport { dungeon, harbor, project };\n",
  );
  write(
    'rollup.config.mjs',
    "import { exojs } from '@codexo/exojs-build';\nimport { tileMapImport } from '@codexo/exojs-tiled/formats';\nimport { ldtkMapImport, ldtkProjectImport } from '@codexo/exojs-ldtk/formats';\n\nexport default { input: 'rollup-entry.js', external: [/^@codexo\\//], plugins: exojs({ assetTypes: [tileMapImport, ldtkMapImport, ldtkProjectImport], assetRoot: 'public' }), output: { file: 'rollup-dist/entry.js', format: 'es' } };\n",
  );
  succeed('rollup build', process.execPath, [join(consumer, 'node_modules', 'rollup', 'dist', 'bin', 'rollup'), '-c']);

  const rolled = readFileSync(join(consumer, 'rollup-dist', 'entry.js'), 'utf8');

  check(
    'rollup emits descriptors against the asset root',
    rolled.includes("source: 'maps/tiny-dungeon-map.tmj'") && rolled.includes('LdtkProject'),
    rolled,
  );

  // ── 7. Stale declarations ─────────────────────────────────────────────────
  write('public/quests/act1.quests.json', { quests: [{ id: 'rescue-smith' }] });

  const stale = run(process.execPath, [exo, 'assets', 'types', 'public', '--declarations', '--formats', 'asset-formats.ts', '--check']);

  check('a changed asset makes the declarations stale', stale.code !== 0 && stale.output.includes('act1.quests.d.json.ts'), stale.output);
} finally {
  const evidence = join(repo, '.workspace', 'qualification', 'asset-imports');

  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, 'latest.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));

  if (!keep) {
    rmSync(staging, { recursive: true, force: true });
  } else {
    console.log(`consumer kept at ${consumer}`);
  }
}
