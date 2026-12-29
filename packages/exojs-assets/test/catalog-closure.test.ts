import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { bytesOf, packageRoot, resolveCatalog, sha256Of } from '../scripts/catalog.ts';
import { renderAll, renderNotices } from '../scripts/generate.ts';
import { type ContentManifest, selectContent } from '../src/content.ts';

const catalog = resolveCatalog();

describe('closure: every published file exists under examples/assets and hashes match', () => {
  test.each(catalog.files.map(file => [file.path, file] as const))('%s', (_path, file) => {
    const absolute = resolve(catalog.sourceRoot, file.path);

    expect(existsSync(absolute)).toBe(true);
    expect(sha256Of(absolute)).toBe(file.sha256);
    expect(statSync(absolute).size).toBe(file.bytes);
  });
});

// Only the two content-addressed, on-demand Browser exhibits join the
// existing showcase pool. Ordinary packs still count against standard media.
const browserPacks = new Set(
  catalog.entries.filter(entry => entry.category === 'packs' && ['nightGate', 'alloy'].includes(entry.key)).map(entry => entry.path),
);

test('the two Browser exhibits stay content-addressed and below their measured allocation', () => {
  expect(browserPacks.size).toBe(2);
  const files = catalog.files.filter(file => browserPacks.has(file.path));
  expect(files).toHaveLength(2);

  for (const file of files) {
    expect(file.path).toMatch(new RegExp(`^packs/(night-gate|alloy)[.]${file.sha256}[.]exopack$`));
  }

  expect(bytesOf(files)).toBeLessThan(2_200_000);
});
const showcase = (path: string): boolean => path.startsWith('models/meridian/') || path === 'models/radio.glb' || browserPacks.has(path);

test('the catalog stays below the original standard media budget', () => {
  expect(bytesOf(catalog.files.filter(file => !showcase(file.path)))).toBeLessThan(36_000_000);
});

test('Meridian, Duet and the Browser share the existing showcase budget', () => {
  expect(bytesOf(catalog.files.filter(file => showcase(file.path)))).toBeLessThan(125_000_000);
  expect(bytesOf(catalog.files.filter(file => file.path === 'models/radio.glb'))).toBeLessThan(150_000);
});

test('selection includes external dependencies and applicable notices without copying the library', () => {
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'manifest.json'), 'utf8')) as ContentManifest;

  expect(selectContent(manifest, ['maps/tiny-dungeon-map.tmx', 'models/hexagon-ship.glb']).map(file => file.path)).toEqual([
    'images/tiny-dungeon-tiles.png',
    'licenses/kenney-hexagon-kit.txt',
    'licenses/kenney-tiny-dungeon.txt',
    'maps/tiny-dungeon-map.tmx',
    'maps/tiny-dungeon.tsx',
    'models/Textures/colormap.png',
    'models/hexagon-ship.glb',
  ]);
});

describe('source layout', () => {
  test('the authoring tree contains one copy of each catalog path', () => {
    const paths = readdirSync(catalog.sourceRoot, { recursive: true, withFileTypes: true })
      .filter(file => file.isFile())
      .map(file =>
        resolve(file.parentPath, file.name)
          .slice(catalog.sourceRoot.length + 1)
          .replaceAll('\\', '/'),
      );

    expect(paths.sort()).toEqual(catalog.files.map(file => file.path).sort());
  });

  test('isometric map images retain their upstream license', () => {
    const images = catalog.files.filter(file => file.path.startsWith('images/isometric-landscape-tile-'));

    expect(images).toHaveLength(6);
    expect(images.every(file => file.provenance === 'kenney-isometric-tiles-landscape')).toBe(true);
    expect(catalog.files.some(file => file.path === 'licenses/kenney-isometric-tiles-landscape.txt')).toBe(true);
  });

  test('independent glTF examples retain complete external buffer closure and provenance', () => {
    const skin = catalog.entries.find(entry => entry.key === 'simpleSkin');
    const morph = catalog.entries.find(entry => entry.key === 'simpleMorph');
    const triangle = catalog.entries.find(entry => entry.key === 'triangle');
    const textured = catalog.entries.find(entry => entry.key === 'boxTextured');
    expect(skin?.transitive).toEqual([
      'models/SimpleSkin_geometry.bin',
      'models/SimpleSkin_skinningData.bin',
      'models/SimpleSkin_inverseBindMatrices.bin',
      'models/SimpleSkin_animation.bin',
    ]);
    expect(morph?.transitive).toEqual(['models/SimpleMorph_geometry.bin', 'models/SimpleMorph_animation.bin']);
    expect(triangle?.transitive).toEqual(['models/Triangle.bin']);
    expect(textured?.transitive).toEqual(['models/BoxTextured0.bin', 'models/CesiumLogoFlat.png']);
    expect(catalog.files.filter(file => file.path.startsWith('models/Simple')).every(file => file.provenance === 'khronos-gltf-cc0')).toBe(
      true,
    );
    expect(catalog.entries.find(entry => entry.key === 'wayfarer')?.transitive).toEqual([]);
  });

  test('unknown provenance for a transitive image is rejected', () => {
    expect(() =>
      resolveCatalog({
        ...catalog.source,
        fileProvenance: { ...catalog.source.fileProvenance, 'images/isometric-landscape-tile-000.png': 'missing-owner' },
      }),
    ).toThrow(/unknown provenance/);
  });

  test('atlas image names resolve beside their JSON files', () => {
    const atlases = catalog.entries.filter(entry => entry.valueType === 'SpritesheetData');

    expect(atlases.length).toBeGreaterThan(0);

    for (const entry of atlases) {
      const atlas = JSON.parse(readFileSync(resolve(catalog.sourceRoot, entry.path), 'utf8')) as { meta: { image: string } };

      expect(atlas.meta.image).not.toContain('/');
      expect(existsSync(resolve(catalog.sourceRoot, 'images', atlas.meta.image))).toBe(true);
    }
  });

  test('the native dungeon and Cinder reference sheet retain their relative dependencies', () => {
    const map = catalog.entries.find(entry => entry.key === 'tinyDungeonXml')!;
    const sheet = catalog.entries.find(entry => entry.key === 'cinderAtlas')!;
    const data = JSON.parse(readFileSync(resolve(catalog.sourceRoot, sheet.path), 'utf8')) as { meta: { image: string } };

    expect(map.transitive).toEqual(['maps/tiny-dungeon.tsx', 'images/tiny-dungeon-tiles.png']);
    expect(catalog.entries.find(entry => entry.key === 'cinderImage')?.path).toBe(`images/${data.meta.image}`);
  });
});

describe('blocked sources: unrecorded-provenance files stay unpublished', () => {
  test('no entry or transitive file under blocked paths is published', () => {
    const blocked = new Set(catalog.source.blocked.map(item => item.path));

    for (const file of catalog.files) {
      expect(blocked.has(file.path)).toBe(false);
    }
  });
});

describe('sound sprite sidecars: the format the sound loader reads', () => {
  const sidecars = catalog.entries.flatMap(entry =>
    Object.entries(entry.options ?? {}).flatMap(([option, value]) =>
      option === 'sprites' && typeof value === 'object' && '$path' in value ? [[entry.key, value.$path] as const] : [],
    ),
  );

  test('the catalog has sound sprite sidecars to check', () => {
    expect(sidecars.length).toBeGreaterThan(0);
  });

  test.each(sidecars)('%s: %s maps each clip name to finite start and end seconds', (_key, path) => {
    const sheet: unknown = JSON.parse(readFileSync(resolve(catalog.sourceRoot, path), 'utf8'));

    expect(sheet).toBeTypeOf('object');
    expect(Array.isArray(sheet)).toBe(false);
    expect(Object.keys(sheet as object).length).toBeGreaterThan(0);

    for (const clip of Object.values(sheet as Record<string, unknown>)) {
      const { start, end } = clip as { start?: unknown; end?: unknown };

      expect(Number.isFinite(start)).toBe(true);
      expect(Number.isFinite(end)).toBe(true);
      expect(end as number).toBeGreaterThan(start as number);
    }
  });
});

describe('generated artifacts: no drift against the authored catalog', () => {
  test.each(Object.entries(renderAll(catalog)))('%s', (path, rendered) => {
    expect(readFileSync(resolve(packageRoot, path), 'utf8')).toBe(rendered);
  });

  test('every generated descriptor names a shipped file', () => {
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'manifest.json'), 'utf8')) as {
      readonly files: ReadonlyArray<{ readonly path: string }>;
    };
    const shipped = new Set(manifest.files.map(file => file.path));

    for (const entry of catalog.entries) {
      expect(shipped.has(entry.path)).toBe(true);
    }
  });

  test('loader documentation describes the actual descriptor contract', () => {
    const rendered = renderAll(catalog);
    const claimable = new Set(['texture', 'sound', 'json', 'text', 'binary']);

    for (const entry of catalog.entries) {
      const module = rendered[`src/generated/${entry.category}.ts`]!;
      const documentation = module.split('export const ').find(part => part.includes(`\`${entry.path}\``))!;

      expect(documentation.includes('`loader.get()`')).toBe(claimable.has(entry.type));
      expect(documentation.includes('Also fetches')).toBe(['sound', 'bmFont'].includes(entry.type) && entry.transitive.length > 0);
    }
  });
});

describe('collected license texts', () => {
  test('notices include each original license text once', () => {
    const notices = renderNotices(catalog);

    for (const file of catalog.files.filter(file => file.role === 'license')) {
      const text = readFileSync(resolve(catalog.sourceRoot, file.path), 'utf8')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n*$/, '');

      expect(notices.split(`### ${file.path}`).length - 1).toBe(1);
      expect(notices).toContain(`\`\`\`text\n${text}\n\`\`\``);
    }
  });

  test('license sources use LF so byte hashes are reproducible across checkouts', () => {
    for (const file of catalog.files.filter(file => file.role === 'license')) {
      expect(readFileSync(resolve(catalog.sourceRoot, file.path), 'utf8')).not.toContain('\r');
    }
  });
});
