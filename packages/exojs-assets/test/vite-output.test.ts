// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

import { type ContentManifest, selectContent } from '../src/content';
import { assetLibrary } from '../src/vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const mediaRoot = fileURLToPath(new URL('../../../examples/assets/', import.meta.url));
const input = '\0catalog-consumer';
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')) as ContentManifest;
const fixturePaths = manifest.entries.filter(entry => typeof entry.media?.fixture === 'string').map(entry => entry.path);

test.each([
  ["import { assets } from './exojs-assets/src/index.ts'; console.log(assets.textures.ship.source);", ['images/ship.png']],
  [
    "import { tinyDungeonXml } from './exojs-assets/src/generated/tilemaps.ts'; console.log(tinyDungeonXml);",
    ['images/tiny-dungeon-tiles.png', 'licenses/kenney-tiny-dungeon.txt', 'maps/tiny-dungeon-map.tmx', 'maps/tiny-dungeon.tsx'],
  ],
  [
    "const { fixtures } = await import('./exojs-assets/src/generated/fixtures.ts'); console.log(fixtures);",
    selectContent(manifest, fixturePaths).map(file => file.path),
  ],
])('emits only retained paths and their closure in a production build', async (entry, expected) => {
  const built = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    base: './',
    plugins: [
      assetLibrary({ mediaRoot }),
      {
        name: 'catalog-consumer',
        resolveId(id) {
          return id === input ? id : null;
        },
        load(id) {
          return id === input ? entry : null;
        },
      },
    ],
    resolve: { alias: { './exojs-assets': fileURLToPath(new URL('..', import.meta.url)) } },
    build: { write: false, rollupOptions: { input } },
  });
  const result = Array.isArray(built) ? built[0] : built;

  if (!('output' in result)) {
    throw new Error('Expected production output');
  }

  const paths = result.output
    .filter(file => file.type === 'asset')
    .map(file => file.fileName.split('/').slice(2).join('/'))
    .sort();
  expect(paths).toEqual(['ATTRIBUTION.txt', ...expected].sort());
  expect(result.output.find(file => file.type === 'chunk')?.code).not.toContain('__exojs_asset__:');
});
