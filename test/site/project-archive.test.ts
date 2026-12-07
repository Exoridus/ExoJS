// @vitest-environment node
import { readFileSync } from 'node:fs';

import { expect, it, vi } from 'vitest';

import {
  exportProjectArchive,
  getProjectPackageDependencies,
  importProjectArchive,
  importProjectFiles,
} from '../../site/src/lib/project-archive';
import { downloadProject } from '../../site/src/lib/project-export';
import { createProject } from '../../site/src/lib/project-files';
import { configureUrls } from '../../site/src/lib/url-builder';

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

it('collects module dependencies including runtime subpaths, adapters and inline-source tooling', () => {
  const project = fixture();
  project.files['src/value.ts'] = {
    kind: 'text',
    content:
      'import { world } from "@codexo/exojs/physics";\nimport { map } from "@codexo/exojs-tiled";\nimport source from "./task.ts?worker";\nexport { demoAssets } from "@codexo/exojs-demo-assets";',
  };
  expect(getProjectPackageDependencies(project)).toEqual([
    '@codexo/exojs',
    '@codexo/exojs-build',
    '@codexo/exojs-demo-assets',
    '@codexo/exojs-tiled',
  ]);
});

it('requires independent package provenance instead of assigning the engine version to content and tooling', async () => {
  const project = fixture();
  project.files['src/value.ts'] = { kind: 'text', content: 'export { demoAssets } from "@codexo/exojs-demo-assets";' };
  await expect(exportProjectArchive(project)).rejects.toMatchObject({ code: 'archive' });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const archive = await exportProjectArchive(project, { packageVersions: { '@codexo/exojs-demo-assets': '0.1.0' } });
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(files['package.json']));
  expect(manifest.dependencies['@codexo/exojs']).toBe('0.20.0');
  expect(manifest.dependencies['@codexo/exojs-demo-assets']).toBe('0.1.0');
});

it.each([
  ['0.20.0', true],
  ['0.21.0', true],
  ['0.19.0', false],
])('checks the bundled demo assets against a pinned ExoJS %s project', async (version, compatible) => {
  const project = fixture(version);
  project.engine.packageVersion = version;
  project.files['src/value.ts'] = { kind: 'text', content: 'export { demoAssets } from "@codexo/exojs-demo-assets";' };
  const manifest = JSON.parse(readFileSync(new URL('../../packages/exojs-demo-assets/package.json', import.meta.url), 'utf8'));
  const path = 'vendor/project-packages/codexo-exojs-demo-assets.tgz';
  const download = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ packages: { '@codexo/exojs-demo-assets': { path, engineRange: manifest.peerDependencies['@codexo/exojs'] } } }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  configureUrls({ baseUrl: 'https://example.test/ExoJS/' });
  vi.stubGlobal('fetch', download);

  try {
    await expect(downloadProject(project)).rejects.toThrow(compatible ? 'Could not download @codexo/exojs-demo-assets' : 'requires ExoJS');
    expect(download).toHaveBeenCalledTimes(compatible ? 2 : 1);
  } finally {
    vi.unstubAllGlobals();
    configureUrls({ baseUrl: '' });
  }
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
