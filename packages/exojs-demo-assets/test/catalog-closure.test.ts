/**
 * The authored catalog and everything generated from it: file closure against
 * the real content tree, hash correctness, profile budgets and generated-file
 * drift. These run without Core so the content package can be verified before
 * the engine is built.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { bytesOf, filesFor, packageRoot, resolveCatalog, sha256Of } from '../scripts/catalog.ts';
import { renderAll, renderNotices } from '../scripts/generate.ts';
import { resolveBaseUrl, urlResolver } from '../src/baseUrl.ts';

const catalog = resolveCatalog();

describe('media base URL', () => {
  test('normalizes absolute directory URLs and rejects relative bases', () => {
    expect(urlResolver(resolveBaseUrl('https://example.com/media', 'test'))('images/a.png')).toBe('https://example.com/media/images/a.png');
    expect(urlResolver(resolveBaseUrl(new URL('https://example.com/media/'), 'test'))('images/a.png')).toBe(
      'https://example.com/media/images/a.png',
    );
    expect(() => resolveBaseUrl('./media', 'test')).toThrow(/not an absolute URL/);
  });
});

describe('closure: every published file exists under examples/assets and hashes match', () => {
  test.each(catalog.files.map(file => [file.path, file] as const))('%s', (_path, file) => {
    const absolute = resolve(catalog.sourceRoot, file.path);

    expect(existsSync(absolute)).toBe(true);
    expect(sha256Of(absolute)).toBe(file.sha256);
    expect(statSync(absolute).size).toBe(file.bytes);
  });
});

describe('profiles: standard and extended are separate deliveries', () => {
  const standard = filesFor(catalog, 'standard');
  const extended = filesFor(catalog, 'extended');

  test('the standard profile with full-length music stays under the 36 MB media budget', () => {
    expect(bytesOf(standard)).toBeLessThan(36_000_000);
  });

  test('the extended profile contains only the HDR candidate and is not smuggled into standard', () => {
    expect(extended.map(file => file.path)).toEqual(['video/hdr10.webm']);
    expect(standard.some(file => file.path.includes('hdr10'))).toBe(false);
    expect(bytesOf(standard) + bytesOf(extended)).toBeGreaterThan(34_000_000);
  });

  test('no file ships in both profiles at once', () => {
    const standardPaths = new Set(standard.map(file => file.path));

    for (const file of extended) {
      expect(standardPaths.has(file.path)).toBe(false);
    }
  });
});

describe('source layout', () => {
  test('the authoring tree contains exactly the catalog files in eight flat directories', () => {
    const directories = readdirSync(catalog.sourceRoot);

    expect(directories.sort()).toEqual(['audio', 'fonts', 'images', 'licenses', 'maps', 'models', 'vfx', 'video']);

    const paths = directories.flatMap(directory =>
      readdirSync(resolve(catalog.sourceRoot, directory), { withFileTypes: true }).map(file => {
        expect(file.isFile()).toBe(true);

        return `${directory}/${file.name}`;
      }),
    );

    expect(paths.sort()).toEqual(catalog.files.map(file => file.path).sort());
  });

  test('published files use one directory level by media type', () => {
    for (const file of catalog.files) {
      expect(file.path).toMatch(/^(?:images|audio|fonts|maps|models|video|licenses|vfx)\/[^/]+$/);
    }
  });

  test('isometric map images retain their upstream license', () => {
    const images = catalog.files.filter(file => file.path.startsWith('images/isometric-landscape-tile-'));

    expect(images).toHaveLength(6);
    expect(images.every(file => file.provenance === 'kenney-isometric-tiles-landscape')).toBe(true);
    expect(catalog.files.some(file => file.path === 'licenses/kenney-isometric-tiles-landscape.txt')).toBe(true);
  });

  test('independent glTF examples retain complete external buffer closure and provenance', () => {
    const skin = catalog.entries.find(entry => entry.key === 'gltfSimpleSkin');
    const morph = catalog.entries.find(entry => entry.key === 'gltfSimpleMorph');
    const triangle = catalog.entries.find(entry => entry.key === 'gltfTriangle');
    const textured = catalog.entries.find(entry => entry.key === 'gltfBoxTextured');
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
    expect(catalog.entries.find(entry => entry.key === 'spatialWayfarer')?.transitive).toEqual([]);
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
    const sheet = catalog.entries.find(entry => entry.key === 'cinderSheet')!;
    const data = JSON.parse(readFileSync(resolve(catalog.sourceRoot, sheet.path), 'utf8')) as { meta: { image: string } };

    expect(map.transitive).toEqual(['maps/tiny-dungeon.tsx', 'images/tiny-dungeon-tiles.png']);
    expect(catalog.entries.find(entry => entry.key === 'cinderSheetImage')?.path).toBe(`images/${data.meta.image}`);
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
      option === 'sprites' && typeof value === 'object' ? [[entry.key, value.$path] as const] : [],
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

  test('"loader.get()" is advertised exactly for the types whose descriptor loader.get() accepts', () => {
    const module = renderAll(catalog)['src/catalog.generated.ts']!;
    const docLine = (path: string): string => module.split('\n').find(line => line.startsWith(`  /** \`${path}\` (`))!;
    const claimable = new Set(['texture', 'sound', 'json', 'text', 'binary']);

    for (const entry of catalog.entries) {
      const line = docLine(entry.path);

      expect(line.includes('`loader.get()`')).toBe(claimable.has(entry.type));
    }
  });

  test('"Also fetches" is claimed only by types whose loader loads those files', () => {
    const module = renderAll(catalog)['src/catalog.generated.ts']!;
    const docLine = (path: string): string | undefined =>
      module.split('\n').find(line => line.startsWith('  /**') && line.includes(`\`${path}\``));

    for (const entry of catalog.entries.filter(item => item.transitive.length > 0)) {
      const line = docLine(entry.path);

      expect(line).toBeDefined();

      if (entry.type === 'sound' || entry.type === 'bmFont') {
        expect(line).toContain(`Also fetches \`${entry.transitive[0]}\``);
      } else {
        // A json map references its tileset images, but loading the json asset
        // fetches only the document.
        expect(line).not.toContain('Also fetches');
      }
    }
  });
});
describe('collected license texts', () => {
  test('standard notices include each original license text once', () => {
    const notices = renderNotices(catalog, ['standard']);

    for (const file of filesFor(catalog, 'standard').filter(file => file.role === 'license')) {
      const text = readFileSync(resolve(catalog.sourceRoot, file.path), 'utf8')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n*$/, '');

      expect(notices.split(`### ${file.path}`).length - 1).toBe(1);
      expect(notices).toContain(`\`\`\`text\n${text}\n\`\`\``);
    }
  });

  test('extended notices exclude standard license texts', () => {
    const notices = renderNotices(catalog, ['extended']);

    for (const file of filesFor(catalog, 'standard').filter(file => file.role === 'license')) {
      expect(notices).not.toContain(`### ${file.path}`);
    }
  });

  test('license sources use LF so byte hashes are reproducible across checkouts', () => {
    for (const file of catalog.files.filter(file => file.role === 'license')) {
      expect(readFileSync(resolve(catalog.sourceRoot, file.path), 'utf8')).not.toContain('\r');
    }
  });
});
