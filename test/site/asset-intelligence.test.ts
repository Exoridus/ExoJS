import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { catalogMediaUrl } from '../../examples/shared/asset-browser/media';
import {
  assetCatalogAliases,
  assetMediaKind,
  assetReferenceInsertion,
  assetStringContext,
  type AssetSuggestion,
  escapeAssetPath,
  localAssetReference,
  suggestedAssetType,
} from '../../site/src/lib/asset-intelligence';
import { prepareExampleAssets } from '../../site/src/lib/project-example-assets';

describe('project asset assistance', () => {
  it('recognizes catalog aliases without suggesting keys for unrelated objects', () => {
    expect(assetCatalogAliases("import { assets as media } from '@codexo/exojs-assets';")).toEqual(['media']);
    expect(assetCatalogAliases("import { ship } from '@codexo/exojs-assets/textures';")).toEqual([]);
    expect(assetCatalogAliases("const assets = {}; import { assets } from 'unrelated';")).toEqual([]);
  });

  it('offers context-specific media types and leaves uncertain calls unfiltered', () => {
    expect(suggestedAssetType('const texture = this.loader.get(')).toBe('image');
    expect(suggestedAssetType('const sound = this.loader.get(')).toBe('audio');
    expect(suggestedAssetType('const video = this.loader.get(')).toBe('video');
    expect(suggestedAssetType('this.loader.get(')).toBeNull();
    expect(assetMediaKind('sprites/ship.svg')).toBe('image');
    expect(assetMediaKind('sprites/ship.jxl')).toBe('image');
    expect(assetMediaKind('sounds/laser.ogg')).toBe('audio');
    expect(assetMediaKind('maps/cave.tmj')).toBe('file');
  });

  it('inserts portable paths from nested modules and Vite public assets', () => {
    expect(localAssetReference('public/assets/ship.png', 'src/scenes/Main.ts')).toBe('/assets/ship.png');
    expect(localAssetReference('src/assets/ship.png', 'src/scenes/Main.ts')).toBe('../assets/ship.png');
    expect(localAssetReference('src/scenes/ship.png', 'src/scenes/Main.ts')).toBe('./ship.png');
    expect(localAssetReference('ship.png', 'main.ts')).toBe('./ship.png');
  });

  it('replaces a quoted path with a real catalog expression and preserves existing imports', () => {
    const asset: AssetSuggestion = {
      key: 'spaceShipBlue',
      path: 'ship.png',
      type: 'image',
      category: 'textures',
      bytes: 100,
      local: false,
    };
    const source = "import { assets as media } from '@codexo/exojs-assets';\nconst ship = loader.load('old.png');";
    const caret = source.indexOf('old.png') + 3;
    const edit = assetReferenceInsertion(source, caret, caret, 'src/main.ts', asset);
    const result = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    expect(result).toContain('loader.load(media.textures.spaceShipBlue)');
    expect(edit.importText).toBeUndefined();
    const jsx = '<Sprite\n  source="old.png" />';
    const jsxCaret = jsx.indexOf('old.png') + 3;
    const jsxEdit = assetReferenceInsertion(jsx, jsxCaret, jsxCaret, 'src/Scene.tsx', asset);
    expect(jsx.slice(0, jsxEdit.start) + jsxEdit.text + jsx.slice(jsxEdit.end)).toContain('source={assets.textures.spaceShipBlue}');
  });

  it('escapes apostrophes and avoids conflicting catalog import names', () => {
    const local: AssetSuggestion = {
      key: 'ship',
      path: "public/assets/pilot's-ship.png",
      type: 'image',
      category: 'Local files',
      bytes: 100,
      local: true,
    };
    const source = 'const image = ';
    const edit = assetReferenceInsertion(source, source.length, source.length, 'src/main.ts', local);
    expect(edit.text).toBe('new URL("/assets/pilot\'s-ship.png", import.meta.url).href');
    expect(escapeAssetPath("/assets/pilot's-ship.png", "'")).toBe("/assets/pilot\\'s-ship.png");
    const catalog = { ...local, key: 'spaceShipBlue', category: 'textures', local: false };
    const conflict = 'const assets = {};\nconst image = ';
    const catalogEdit = assetReferenceInsertion(conflict, conflict.length, conflict.length, 'src/main.ts', catalog);
    expect(catalogEdit.text).toBe('assetLibrary.textures.spaceShipBlue');
    expect(catalogEdit.importText).toContain('assets as assetLibrary');
    const completed = "const image = '/old.png'";
    const afterString = assetReferenceInsertion(completed, completed.length, completed.length, 'src/main.ts', local);
    expect(afterString.start).toBe(completed.length);
  });

  it('preserves static imports, ternaries, and paths containing the opposite quote', () => {
    const asset: AssetSuggestion = {
      key: 'ship',
      path: "src/assets/pilot's-ship.png",
      type: 'image',
      category: 'Local files',
      bytes: 100,
      local: true,
    };

    for (const source of [
      'import image from "./old.png";',
      "const image = enabled ? 'old.png' : other;",
      'const image = "pilot\'s-ship.png";',
    ]) {
      const caret = source.indexOf('.png');
      const edit = assetReferenceInsertion(source, caret, caret, 'src/main.ts', asset);
      const result = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
      expect(result).toContain('"./assets/pilot\'s-ship.png"');
      expect(result).not.toContain('new URL');

      if (source.startsWith('import')) {
        expect(result).toBe('import image from "./assets/pilot\'s-ship.png";');
      }
    }

    const prefix = 'new URL("/assets/pilot\'s';
    expect(assetStringContext(prefix)).toEqual({ quote: '"', opening: 8 });
    expect(assetStringContext("const image = '/finished.png';")).toBeNull();
    expect(assetStringContext('// "not a source string')).toBeNull();
    const source = 'import image from "old.png";';
    expect(() =>
      assetReferenceInsertion(source, source.indexOf('.png'), source.indexOf('.png'), 'src/main.ts', { ...asset, local: false }),
    ).toThrow('Catalog entries are values');
  });
});

describe('portable example resources', () => {
  it('ships both textures loaded by URL in the standalone sensor lesson', () => {
    const path = 'guide-fixtures/enemy-sensors.ts';
    const source = readFileSync(`examples/${path}`, 'utf8');
    const prepared = prepareExampleAssets(path, source);
    expect(prepared.assets).toEqual([
      'vendor/exojs-assets/media/images/physics-wood-ball.png',
      'vendor/exojs-assets/media/images/physics-metal-ball.png',
    ]);
    expect(prepareExampleAssets('src/custom.ts', source).assets).toEqual([]);
  });

  it('resolves the Asset Browser manifest without the site import map in an exported project', () => {
    const path = 'debug-layer/asset-browser.ts';
    const source = readFileSync(`examples/${path}`, 'utf8');
    const prepared = prepareExampleAssets(path, source);

    expect(prepared.assets).toEqual(['vendor/exojs-assets/manifest.json']);
    expect(prepared.source).toContain("new URL('/vendor/exojs-assets/manifest.json', import.meta.url).href");
    expect(prepared.source).not.toContain('import.meta.resolve(');
    expect(prepareExampleAssets(path, prepared.source)).toEqual({ source: prepared.source, assets: [] });
  });

  it('copies the known demo-bar fonts and their licenses with complete static URLs', () => {
    const original =
      "const fontRoot = new URL('../../vendor/fonts/', import.meta.url);\nconst css = `${fontRoot}space-grotesk-latin-400-normal.woff2`;";
    const result = prepareExampleAssets('shared/runtime.ts', original);
    expect(result.source).toContain("new URL('/vendor/fonts/space-grotesk-latin-400-normal.woff2', import.meta.url)");
    expect(result.source).toContain('`${spaceRegular}`');
    expect(result.source).not.toContain('fontRoot');
    expect(result.assets).toHaveLength(5);
    expect(result.assets).toContain('vendor/fonts/space-grotesk-LICENSE.txt');
  });

  it('preserves custom helpers and historical helpers without the known resource declaration', () => {
    const source = "const fontRoot = new URL('./custom/', import.meta.url);";
    expect(prepareExampleAssets('shared/runtime.ts', source)).toEqual({ source, assets: [] });
    expect(prepareExampleAssets('src/custom.ts', source)).toEqual({ source, assets: [] });
  });
});

it('resolves catalog media from the package descriptor when the manifest is a copied blob', () => {
  const manifestUrl = 'blob:https://example.invalid/receipt';
  expect(() => new URL('media/previews/night-gate.webp', manifestUrl)).toThrow();
  const path = 'packs/night-gate.exopack';
  const browserSource = `https://example.invalid/ExoJS/next/vendor/exojs-assets/media/${path}`;
  const workspaceSource = `https://example.invalid/node_modules/@codexo/exojs-assets/media/${path}`;

  expect(catalogMediaUrl(browserSource, path, 'previews/night-gate.webp')).toBe(
    'https://example.invalid/ExoJS/next/vendor/exojs-assets/media/previews/night-gate.webp',
  );
  expect(catalogMediaUrl(workspaceSource, path, 'effects/ion-drift.vfx.json')).toBe(
    'https://example.invalid/node_modules/@codexo/exojs-assets/media/effects/ion-drift.vfx.json',
  );
  expect(catalogMediaUrl('https://example.invalid/media/models/rig/character.glb', 'models/rig/character.glb', 'previews/rig.webp')).toBe(
    'https://example.invalid/media/previews/rig.webp',
  );
});
