// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { expect, it, vi } from 'vitest';

import { isEditableSharedFile, serializePreviewModules } from '../../site/src/lib/preview-modules';

const headScript = /<script>([\s\S]*?)<\/script>/.exec(readFileSync('site/public/preview.html', 'utf8'))![1]!;

it('snapshots only supported editable helpers without retaining the caller record', () => {
  const modules = { 'shared/runtime.ts': 'export const value = 1;', 'other.ts': 'throw new Error();' };
  const snapshot = serializePreviewModules(modules);
  modules['shared/runtime.ts'] = 'export const value = 2;';
  expect(JSON.parse(snapshot!)).toEqual({ 'shared/runtime.ts': 'export const value = 1;' });
  expect(serializePreviewModules({})).toBeNull();
  expect(serializePreviewModules({ 'shared/terrain-noise.ts': 'export const value = 1;' })).toBeNull();
  expect(isEditableSharedFile('shared/runtime.js')).toBe(false);
  expect(isEditableSharedFile(null)).toBe(false);
  expect(isEditableSharedFile('shared/graphics-lab.ts')).toBe(true);
  expect(isEditableSharedFile('shared/vfx-scene.ts')).toBe(true);
  expect(isEditableSharedFile('shared/spatial-showcase.ts')).toBe(true);
  expect(isEditableSharedFile('shared/wayfarer-animation.ts')).toBe(true);
});

const loadPreview = (snapshot: string | null) => {
  const blobs = new Map<string, Blob>();
  const events = new Map<string, () => void>();
  const dataset: Record<string, string> = {};
  const storage = { getItem: vi.fn(() => snapshot), removeItem: vi.fn() };
  let imports: Record<string, string> = {};
  class PreviewURL extends URL {
    static override createObjectURL(blob: Blob): string {
      const url = `blob:preview-${blobs.size}`;
      blobs.set(url, blob);

      return url;
    }

    static override revokeObjectURL(url: string): void {
      blobs.delete(url);
    }
  }

  runInNewContext(headScript, {
    URLSearchParams,
    URL: PreviewURL,
    Blob,
    window: {
      location: new URL('https://example.test/ExoJS/preview.html?modules-key=edited&no-cache=1'),
      sessionStorage: storage,
      addEventListener: (name: string, listener: () => void) => events.set(name, listener),
    },
    document: {
      documentElement: { dataset },
      createElement: () => ({}),
      currentScript: { after: (script: { textContent: string }) => (imports = JSON.parse(script.textContent).imports) },
    },
  });

  return { blobs, events, dataset, storage, imports };
};

it('resolves Tiled, sprite and level imports through Core', () => {
  const { imports } = loadPreview('{}');

  expect(imports['@codexo/exojs/tiled']).toBe('./vendor/exojs/esm/importers/tiled/index.js?no-cache=1');
  expect(imports['@codexo/exojs/tiled/xml']).toBe('./vendor/exojs/esm/importers/tiled/xml.js?no-cache=1');
  expect(imports['@codexo/exojs/tiled/formats']).toBe('./vendor/exojs/esm/importers/tiled/formats.js?no-cache=1');
  expect(imports['@codexo/exojs/aseprite']).toBe('./vendor/exojs/esm/importers/aseprite/index.js?no-cache=1');
  expect(imports['@codexo/exojs/ldtk']).toBe('./vendor/exojs/esm/importers/ldtk/index.js?no-cache=1');
});

it('resolves Crystal Dunes imports through the deployed public entries', () => {
  const { imports } = loadPreview('{}');
  const example = readFileSync('examples/spatial/gpu-crystal-dunes.ts', 'utf8');
  const metadata = JSON.parse(readFileSync('package.json', 'utf8')) as {
    exports: Record<string, { import: string }>;
  };
  const specifiers = [...example.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(match => match[1]!);
  expect(specifiers).toContain('@codexo/exojs/rendering/3d');

  for (const specifier of specifiers) {
    expect(imports[specifier], `Unresolved example import: ${specifier}`).toBeDefined();

    if (specifier === '@codexo/exojs' || specifier.startsWith('@codexo/exojs/')) {
      const entry = specifier === '@codexo/exojs' ? '.' : `.${specifier.slice('@codexo/exojs'.length)}`;
      const expected = metadata.exports[entry]!.import.replace('./dist/', '/ExoJS/vendor/exojs/');
      const resolved = new URL(imports[specifier]!, 'https://example.test/ExoJS/preview.html');
      expect(resolved.pathname).toBe(expected);
    }
  }
});

it('maps exactly the runtime exports of the deployed Core package', () => {
  const { imports } = loadPreview('{}');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { exports: Record<string, { import?: string }> };
  const expected = Object.fromEntries(
    Object.entries(pkg.exports).flatMap(([key, entry]) =>
      entry.import ? [[`@codexo/exojs${key.slice(1)}`, `${entry.import.replace('./dist/', './vendor/exojs/')}?no-cache=1`]] : [],
    ),
  );
  expect(
    Object.fromEntries(Object.entries(imports).filter(([name]) => name === '@codexo/exojs' || name.startsWith('@codexo/exojs/'))),
  ).toEqual(expected);
});

it('maps edited shared helpers to preview-owned modules and releases their URLs on pagehide', async () => {
  const preview = loadPreview(
    JSON.stringify({
      'shared/runtime.ts': 'export const edited = true;',
      'shared/terrain-noise.ts': 'export const noise = 7;',
      'shared/gallery-transitions.ts': 'export const transition = "edited";',
      'shared/graphics-lab.ts': 'export const lab = "edited";',
      'shared/vfx-scene.ts': 'export const effect = "edited";',
      'shared/spatial-showcase.ts': 'export const world = "edited";',
      'shared/wayfarer-animation.ts': 'export const action = "edited";',
      'tilemap/worker-streamed-terrain.worker.ts': 'throw new Error("read only");',
    }),
  );

  expect(preview.imports['@examples/runtime']).toMatch(/^blob:/);
  expect(preview.imports['@examples/terrain-noise']).toContain('./examples/shared/terrain-noise.js');
  expect(preview.imports['@examples/gallery-transitions']).toMatch(/^blob:/);
  expect(preview.imports['@examples/graphics-lab']).toMatch(/^blob:/);
  expect(preview.imports['@examples/vfx-scene']).toMatch(/^blob:/);
  expect(preview.imports['@examples/spatial-showcase']).toMatch(/^blob:/);
  expect(preview.imports['@examples/wayfarer-animation']).toMatch(/^blob:/);
  expect(preview.blobs.size).toBe(6);
  const runtime = await preview.blobs.get(preview.imports['@examples/runtime']!)!.text();
  expect(runtime).toContain('import.meta.url = "https://example.test/ExoJS/examples/shared/runtime.js?no-cache=1";');
  expect(runtime).toContain('export const edited = true;');
  const spatial = await preview.blobs.get(preview.imports['@examples/spatial-showcase']!)!.text();
  expect(spatial).toContain('import.meta.url = "https://example.test/ExoJS/examples/shared/spatial-showcase.js?no-cache=1";');
  expect(spatial).toContain('export const world = "edited";');
  const wayfarer = await preview.blobs.get(preview.imports['@examples/wayfarer-animation']!)!.text();
  expect(wayfarer).toContain('import.meta.url = "https://example.test/ExoJS/examples/shared/wayfarer-animation.js?no-cache=1";');
  expect(wayfarer).toContain('export const action = "edited";');
  expect(preview.imports['./worker-streamed-terrain.worker.ts?worker']).toContain('./examples/tilemap/worker-streamed-terrain.worker.js');
  expect(preview.storage.removeItem).toHaveBeenCalledExactlyOnceWith('edited');
  preview.events.get('pagehide')!();
  expect(preview.blobs.size).toBe(0);
});

it.each([null, '{bad json', '[]'])('reports an unavailable or malformed edited-helper snapshot: %s', snapshot => {
  const preview = loadPreview(snapshot);
  expect(preview.dataset.previewModulesError).toContain('Could not load edited helper modules');
  expect(preview.blobs.size).toBe(0);
});
