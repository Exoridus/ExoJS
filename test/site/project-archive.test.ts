// @vitest-environment node
import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { type ContentManifest, selectContent } from '../../packages/exojs-assets/src/content';
import {
  exportProjectArchive,
  getProjectPackageDependencies,
  importProjectArchive,
  importProjectFiles,
} from '../../site/src/lib/project-archive';
import { referencedCatalogPaths } from '../../site/src/lib/project-catalog-assets';
import { createProject, projectTextFiles } from '../../site/src/lib/project-files';

const fixture = (versionId = '0.20.0') =>
  createProject({
    name: 'Portable scene',
    engine: { versionId, packageVersion: '0.20.0', sourceSha: 'exact-sha' },
    entryPath: 'src/main.tsx',
    files: {
      'src/main.tsx': {
        kind: 'text',
        content: 'import { Scene } from "@codexo/exojs";\nimport { value } from "./value";\nconsole.log(Scene, value);',
      },
      'src/value.ts': { kind: 'text', content: 'export const value = "one";' },
      'public/assets/pixel.bin': { kind: 'asset', blob: new Blob([new Uint8Array([0, 255, 4])], { type: 'application/octet-stream' }) },
    },
    folders: ['src/empty'],
  });

it('round-trips sources, binary assets and workspace state into an independent project', async () => {
  const original = fixture();
  original.openFiles.push('src/value.ts');
  original.activeFile = 'src/value.ts';
  original.viewStates['src/value.ts'] = { cursor: 3 };
  original.preferences = { autoRun: true, layout: 'split' };
  original.revision = 8;
  const imported = await importProjectArchive(await exportProjectArchive(original));
  expect(imported.id).not.toBe(original.id);
  expect(imported.revision).toBe(0);
  expect(imported.files['src/main.tsx']).toEqual(original.files['src/main.tsx']);
  expect(imported.folders).toEqual(['src/empty']);
  expect(imported.openFiles).toEqual(['src/main.tsx', 'src/value.ts']);
  expect(imported.activeFile).toBe('src/value.ts');
  expect(imported.preferences).toEqual({ autoRun: true, layout: 'split' });
  expect(imported.viewStates).toEqual({ 'src/value.ts': { cursor: 3 } });
  const asset = imported.files['public/assets/pixel.bin'];
  expect(asset.kind).toBe('asset');

  if (asset.kind === 'asset') {
    expect([...new Uint8Array(await asset.blob.arrayBuffer())]).toEqual([0, 255, 4]);
  }
});

it('exports a Vite package with a selected release pin and preserves the source layout', async () => {
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const archive = unzipSync(new Uint8Array(await (await exportProjectArchive(fixture())).arrayBuffer()));
  const manifest = JSON.parse(strFromU8(archive['package.json']));
  expect(manifest.dependencies['@codexo/exojs']).toBe('0.20.0');
  expect(manifest.engines.node).toBe('>=24');
  expect(manifest.scripts).toEqual({ dev: 'vite', build: 'tsc && vite build', preview: 'vite preview' });
  expect(JSON.parse(strFromU8(archive['tsconfig.json'])).compilerOptions).toMatchObject({
    strict: true,
    jsx: 'react-jsx',
    jsxImportSource: '@codexo/exojs',
    moduleResolution: 'bundler',
    types: ['vite/client'],
  });
  expect(strFromU8(archive['index.html'])).toContain('/src/main.tsx');
  expect(strFromU8(archive['src/value.ts'])).toBe('export const value = "one";');
});

it('requires exact current-build tarballs and embeds supplied bytes instead of claiming an npm release is equivalent', async () => {
  const project = fixture('current');
  await expect(exportProjectArchive(project)).rejects.toMatchObject({ code: 'archive' });
  const archive = await exportProjectArchive(project, { packageArchives: { '@codexo/exojs': new Blob(['exact packaged build']) } });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  expect(JSON.parse(strFromU8(files['package.json'])).dependencies['@codexo/exojs']).toBe('file:./vendor/codexo-exojs.tgz');
  expect(strFromU8(files['vendor/codexo-exojs.tgz'])).toBe('exact packaged build');
  expect(JSON.parse(strFromU8(files['exo-playground.json'])).project.engine.sourceSha).toBe('exact-sha');
  await expect(importProjectArchive(await exportProjectArchive(project, { recoveryOnly: true }))).resolves.toMatchObject({
    engine: project.engine,
  });
});

it('preserves recovery source even when a historical package version can no longer be resolved', async () => {
  const project = fixture('unavailable-release');
  project.engine.packageVersion = '';
  await expect(exportProjectArchive(project)).rejects.toMatchObject({ code: 'archive' });
  const archive = await exportProjectArchive(project, { recoveryOnly: true });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  expect(files['package.json']).toBeUndefined();
  expect(JSON.parse(strFromU8(files['exo-playground.json'])).runnable).toBe(false);
  await expect(importProjectArchive(archive)).resolves.toMatchObject({ engine: project.engine, files: project.files });
});

it('exports the sources of a project whose asset can no longer be read, and names the missing file', async () => {
  const project = fixture();
  const asset = project.files['public/assets/pixel.bin'];

  if (asset?.kind !== 'asset') {
    throw new Error('The test project needs an asset.');
  }

  asset.blob.arrayBuffer = () => Promise.reject(new DOMException('The object can not be found here.', 'NotFoundError'));
  await expect(exportProjectArchive(project)).rejects.toMatchObject({
    code: 'archive',
    message: expect.stringContaining('public/assets/pixel.bin'),
  });
  const archive = await exportProjectArchive(project, { recoveryOnly: true });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  expect(strFromU8(files['PLAYGROUND-README.md'])).toContain('- `public/assets/pixel.bin`');
  const imported = await importProjectArchive(archive);
  expect(Object.keys(imported.files)).toEqual(['src/main.tsx', 'src/value.ts']);
  expect(imported.files['src/main.tsx']).toEqual(project.files['src/main.tsx']);
});

it('collects module dependencies including runtime subpaths, adapters and inline-source tooling', () => {
  const project = fixture();
  project.files['src/value.ts'] = {
    kind: 'text',
    content:
      'import { world } from "@codexo/exojs/physics/2d";\nimport { map } from "@codexo/exojs-tiled";\nimport source from "./task.ts?worker";\nexport { assets } from "@codexo/exojs-assets";',
  };
  expect(getProjectPackageDependencies(project)).toEqual([
    '@codexo/exojs',
    '@codexo/exojs-assets',
    '@codexo/exojs-build',
    '@codexo/exojs-tiled',
  ]);
});

it('requires independent package provenance instead of assigning the engine version to content and tooling', async () => {
  const project = fixture();
  project.files['src/value.ts'] = { kind: 'text', content: 'export { exojs } from "@codexo/exojs-build";' };
  await expect(exportProjectArchive(project)).rejects.toMatchObject({ code: 'archive' });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const archive = await exportProjectArchive(project, { packageVersions: { '@codexo/exojs-build': '0.1.0' } });
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(files['package.json']));
  expect(manifest.dependencies['@codexo/exojs']).toBe('0.20.0');
  expect(manifest.devDependencies['@codexo/exojs-build']).toBe('0.1.0');
});

it('packages a pinned engine project with only the referenced catalog files and their dependency closure', async () => {
  const project = fixture('0.23.0');
  project.engine.packageVersion = '0.23.0';
  project.files['src/value.ts'] = {
    kind: 'text',
    content:
      'import { assets as media } from "@codexo/exojs-assets"; import { boxTextured } from "@codexo/exojs-assets/models"; console.log(media.tilemaps["tinyDungeonXml"], boxTextured);',
  };
  const manifest = JSON.parse(
    readFileSync(new URL('../../packages/exojs-assets/manifest.json', import.meta.url), 'utf8'),
  ) as ContentManifest;
  const paths = await referencedCatalogPaths(projectTextFiles(project), manifest);
  const selected = selectContent(manifest, paths);
  const media = Object.fromEntries(
    selected.map(file => [file.path, readFileSync(new URL(`../../examples/assets/${file.path}`, import.meta.url))]),
  );
  const archive = await exportProjectArchive(project, {
    packageArchives: { '@codexo/exojs-assets': new Blob(['thin package']) },
    assetMedia: media,
  });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  expect(
    Object.keys(files)
      .filter(path => path.startsWith('vendor/asset-media/'))
      .sort(),
  ).toEqual([
    'vendor/asset-media/images/tiny-dungeon-tiles.png',
    'vendor/asset-media/licenses/kenney-tiny-dungeon.txt',
    'vendor/asset-media/licenses/khronos-box-textured.txt',
    'vendor/asset-media/maps/tiny-dungeon-map.tmx',
    'vendor/asset-media/maps/tiny-dungeon.tsx',
    'vendor/asset-media/models/BoxTextured.gltf',
    'vendor/asset-media/models/BoxTextured0.bin',
    'vendor/asset-media/models/CesiumLogoFlat.png',
  ]);
  expect(strFromU8(files['vite.config.ts'])).toContain("assetLibrary({ mediaRoot: 'vendor/asset-media' })");
  await expect(importProjectArchive(archive)).resolves.toMatchObject({ files: project.files });
});

it('limits computed keys to their category and ignores loader properties with the same name', async () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../packages/exojs-assets/manifest.json', import.meta.url), 'utf8'),
  ) as ContentManifest;
  const selected = await referencedCatalogPaths(
    [
      {
        path: 'example.ts',
        source:
          'import { assets } from "@codexo/exojs-assets"; class Example { run(key: string) { this.assets.load(assets.models[key]); } }',
      },
    ],
    manifest,
  );
  expect([...selected]).toEqual(manifest.entries.filter(entry => entry.category === 'models').map(entry => entry.path));
});

it.each([
  'import { fixtures } from "@codexo/exojs-assets/fixtures";',
  'const { fixtures } = await import("@codexo/exojs-assets/fixtures");',
  'const { fixtures } = await import(`@codexo/exojs-assets/fixtures`);',
])('selects only fixture media and its dependencies for %s', async source => {
  const project = fixture();
  project.files['src/value.ts'] = { kind: 'text', content: source };
  expect(getProjectPackageDependencies(project)).toContain('@codexo/exojs-assets');

  const manifest = JSON.parse(
    readFileSync(new URL('../../packages/exojs-assets/manifest.json', import.meta.url), 'utf8'),
  ) as ContentManifest;
  const paths = await referencedCatalogPaths([{ path: 'example.ts', source }], manifest);

  expect([...paths]).toEqual(manifest.entries.filter(entry => typeof entry.media?.fixture === 'string').map(entry => entry.path));
  expect(selectContent(manifest, paths).map(file => file.path)).toEqual(
    expect.arrayContaining(['maps/tiny-dungeon-map.tmx', 'maps/tiny-dungeon.tsx', 'images/tiny-dungeon-tiles.png']),
  );
});

it('rejects traversal and oversized extraction before importing any project', async () => {
  const { zipSync, strToU8 } = await import('../../site/node_modules/fflate');
  await expect(importProjectArchive(new Blob([zipSync({ '../outside.ts': strToU8('bad') })]))).rejects.toThrow();
  const archive = await exportProjectArchive(fixture());
  await expect(importProjectArchive(archive, { limits: { maxFileBytes: 2 } })).rejects.toThrow();
  await expect(importProjectArchive(new Blob(['not a zip']))).rejects.toThrow();
});

it('rejects same-length byte corruption in both current and legacy archives', async () => {
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import('../../site/node_modules/fflate');
  const exported = new Uint8Array(await (await exportProjectArchive(fixture())).arrayBuffer());
  const files = unzipSync(exported);
  const manifest = JSON.parse(strFromU8(files['exo-playground.json']));
  delete manifest.integrity;

  for (const descriptor of Object.values(manifest.project.files) as Array<{ sha256?: string }>) {
    delete descriptor.sha256;
  }

  files['exo-playground.json'] = strToU8(JSON.stringify(manifest));
  const legacy = zipSync(files, { level: 0 });
  await expect(importProjectArchive(new Blob([legacy]))).resolves.toMatchObject({ entryPath: 'src/main.tsx' });

  for (const bytes of [exported, legacy]) {
    const marker = strToU8('export const value = "one";');
    const offset = bytes.findIndex((byte, index) => byte === marker[0] && marker.every((value, at) => bytes[index + at] === value));
    expect(offset).toBeGreaterThan(-1);
    bytes[offset + marker.length - 3] = 'x'.charCodeAt(0);
    await expect(importProjectArchive(new Blob([bytes]))).rejects.toMatchObject({ code: 'archive' });
  }
});

it('checks source digests even when altered file contents are repacked with valid ZIP checksums', async () => {
  const { unzipSync, zipSync, strToU8 } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await (await exportProjectArchive(fixture())).arrayBuffer()));
  files['src/value.ts'] = strToU8('export const value = "two";');
  await expect(importProjectArchive(new Blob([zipSync(files)]))).rejects.toMatchObject({ code: 'archive' });
});

it('accepts valid streaming ZIP data descriptors while checking their central-directory integrity', async () => {
  const { unzipSync, Zip, ZipDeflate } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await (await exportProjectArchive(fixture())).arrayBuffer()));
  const archive = await new Promise<Blob>((resolve, reject) => {
    const chunks: Array<Uint8Array<ArrayBuffer>> = [];
    const zip = new Zip((error, chunk, final) => {
      if (error) {
        reject(error);

        return;
      }

      chunks.push(chunk);

      if (final) {
        resolve(new Blob(chunks));
      }
    });

    for (const [path, content] of Object.entries(files)) {
      const entry = new ZipDeflate(path);
      zip.add(entry);
      entry.push(content, true);
    }

    zip.end();
  });
  await expect(importProjectArchive(archive)).resolves.toMatchObject({ entryPath: 'src/main.tsx' });
});

it('refuses scaffold collisions on case-insensitive filesystems without overwriting the source', async () => {
  const project = fixture();
  project.files['Index.html'] = { kind: 'text', content: 'keep my custom page' };
  await expect(exportProjectArchive(project)).rejects.toMatchObject({ code: 'archive' });
  expect(project.files['Index.html']).toEqual({ kind: 'text', content: 'keep my custom page' });
});

it('rejects missing manifest files and unsupported schemas without mutating the original archive', async () => {
  const { zipSync, unzipSync, strFromU8, strToU8 } = await import('../../site/node_modules/fflate');
  const archive = unzipSync(new Uint8Array(await (await exportProjectArchive(fixture())).arrayBuffer()));
  delete archive['src/value.ts'];
  await expect(importProjectArchive(new Blob([zipSync(archive)]))).rejects.toThrow();
  const manifest = JSON.parse(strFromU8(archive['exo-playground.json']));
  manifest.version = 99;
  archive['exo-playground.json'] = strToU8(JSON.stringify(manifest));
  await expect(importProjectArchive(new Blob([zipSync(archive)]))).rejects.toMatchObject({ code: 'schema' });
});

it('imports a folder preserving sibling files and assets, with one selected project entry', async () => {
  const source = new File(['import "./value";'], 'main.ts', { type: 'text/plain' });
  const helper = new File(['export const value = 3;'], 'value.ts', { type: 'text/plain' });
  const asset = new File([new Uint8Array([9, 8])], 'icon.png', { type: 'image/png' });
  Object.defineProperty(source, 'webkitRelativePath', { value: 'my-app/src/main.ts' });
  Object.defineProperty(helper, 'webkitRelativePath', { value: 'my-app/src/value.ts' });
  Object.defineProperty(asset, 'webkitRelativePath', { value: 'my-app/public/icon.png' });
  const imported = await importProjectFiles([source, helper, asset], fixture().engine);
  expect(imported.entryPath).toBe('src/main.ts');
  expect(Object.keys(imported.files).sort()).toEqual(['public/icon.png', 'src/main.ts', 'src/value.ts']);
});

it('rejects a traversal folder prefix before removing the selected folder name', async () => {
  const file = new File(['export {};'], 'main.ts');
  Object.defineProperty(file, 'webkitRelativePath', { value: '../main.ts' });
  await expect(importProjectFiles([file], fixture().engine)).rejects.toThrow();
});

it('lists the mesh decoder of a project that imports it', async () => {
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const project = fixture();
  project.files['src/value.ts'] = {
    kind: 'text',
    content: "import { MeshoptDecoder } from 'meshoptimizer';\nexport const value = MeshoptDecoder;",
  };
  const archive = unzipSync(new Uint8Array(await (await exportProjectArchive(project)).arrayBuffer()));
  expect(JSON.parse(strFromU8(archive['package.json'])).dependencies.meshoptimizer).toBe('1.1.1');
});
