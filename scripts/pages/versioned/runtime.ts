import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isResourcePath, SHA256 } from '../../../site/src/lib/version-content.ts';
import { standaloneModel } from '../shared-models.ts';
import { computeContentHash, type SiteBuildFileEntry, type SiteBuildManifest } from '../site-manifest.ts';
import { digest } from './store.ts';

const standaloneMedia = /\.(?:glb|png|jpe?g|webp|avif|jxl|ktx2|ogg|mp3|wav|webm|mp4)$/;
const libraryResolver =
  /^export const assetUrl = \(path\) => new URL\(path, (new URL\((?:\/\* @vite-ignore \*\/ )?'\.\.\/media\/', import\.meta\.url\))\)\.href;\r?$/m;

interface AssetManifest {
  schemaVersion: number;
  package: string;
  entries: Array<{ path: string; transitive?: string[] }>;
  files: Array<{ path: string; role: string; profile?: string; sha256: string; bytes: number }>;
}

const isRuntimeFile = (path: string): boolean =>
  path === 'preview.html' ||
  path === 'favicon.ico' ||
  (/^(examples|assets|vendor)\//.test(path) &&
    !/^vendor\/(monaco|project-packages|exojs-build)(\/|\.json$)/.test(path) &&
    !/\.(?:ts|tsx|map)$/.test(path));

const readVerified = (root: string, file: SiteBuildFileEntry): Buffer => {
  const bytes = readFileSync(join(root, file.path));

  if (bytes.length !== file.size || digest(bytes) !== file.sha256) {
    throw new Error(`Runtime artifact changed after verification: ${file.path}`);
  }

  return bytes;
};

const parseAssetManifest = (contents: Buffer): AssetManifest | undefined => {
  let value: Partial<AssetManifest> | null;

  try {
    value = JSON.parse(contents.toString()) as Partial<AssetManifest> | null;
  } catch {
    return undefined;
  }

  if (
    !value ||
    !Array.isArray(value.entries) ||
    !Array.isArray(value.files) ||
    !value.entries.every(
      entry =>
        typeof entry?.path === 'string' &&
        (entry.transitive === undefined ||
          (Array.isArray(entry.transitive) && entry.transitive.every(path => typeof path === 'string' && isResourcePath(path)))),
    ) ||
    !value.files.every(
      file =>
        typeof file?.path === 'string' &&
        typeof file.role === 'string' &&
        typeof file.sha256 === 'string' &&
        SHA256.test(file.sha256) &&
        Number.isSafeInteger(file.bytes) &&
        file.bytes >= 0,
    )
  ) {
    return undefined;
  }

  return value as AssetManifest;
};

const shareArchiveMedia = (
  root: string,
  files: readonly SiteBuildFileEntry[],
  liveMedia: ReadonlyMap<string, string>,
): { modulePath: string; moduleBytes: Buffer; shared: ReadonlyMap<string, string> } | undefined => {
  const inventory = new Map(files.map(file => [file.path, file]));
  const library = inventory.has('vendor/exojs-assets/esm/assetUrl.js');
  const name = library ? 'exojs-assets' : 'exojs-demo-assets';
  const vendor = `vendor/${name}`;
  const modulePath = `${vendor}/esm/${library ? 'assetUrl.js' : 'standard.generated.js'}`;
  const module = inventory.get(modulePath);
  const manifest = inventory.get(`${vendor}/manifest.json`);

  if (!module || !manifest) {
    return undefined;
  }

  const metadata = parseAssetManifest(readVerified(root, manifest));
  const source = readVerified(root, module).toString();

  if (
    metadata?.schemaVersion !== (library ? 2 : 1) ||
    metadata.package !== `@codexo/${name}` ||
    (library && !libraryResolver.test(source))
  ) {
    return undefined;
  }

  // Keep the entire relative URL closure of structured assets in the runner.
  const local = new Set(metadata.entries.flatMap(entry => (entry.transitive?.length ? [entry.path, ...entry.transitive] : [])));
  const entries = new Map(metadata.files.map(file => [file.path, file]));
  const shared = new Map<string, string>();
  const mediaPrefix = `${vendor}/media/`;

  const sharedUrl = (path: string): string | undefined => {
    const extension = standaloneMedia.exec(path)?.[0];
    const entry = entries.get(path);

    if (!extension || !isResourcePath(path) || entry?.role !== 'entry' || (!library && entry.profile !== 'standard') || local.has(path)) {
      return undefined;
    }

    const logical = mediaPrefix + path;
    const file = inventory.get(logical);

    if (!file || entry.sha256 !== file.sha256 || entry.bytes !== file.size) {
      throw new Error(`Archived asset catalog does not match the verified site: ${logical}`);
    }

    if (extension === '.glb' && (!/^models\/meridian\/[\w.-]+\.glb$/.test(path) || !standaloneModel(readVerified(root, file)))) {
      return undefined;
    }

    const sharedPath = liveMedia.get(`${file.sha256}${extension}`) ?? `_versions/media/${file.sha256}${extension}`;
    shared.set(logical, sharedPath);

    // Keep distinct loader keys and names while serving one physical file.
    return `/ExoJS/${sharedPath}?asset=/${path.split('/').map(encodeURIComponent).join('/')}`;
  };

  let rewritten: string;

  if (library) {
    const urls = metadata.files.flatMap(file => {
      const url = sharedUrl(file.path);

      return url ? [[file.path, url]] : [];
    });
    rewritten = `const sharedMedia = new Map(${JSON.stringify(urls)});\n${source.replace(
      libraryResolver,
      'export const assetUrl = (path) => new URL(sharedMedia.get(path) ?? path, $1).href;',
    )}`;
  } else {
    rewritten = source.replace(/new URL\('\.\.\/media\/([^'\\]+)', import\.meta\.url\)/g, (original, path: string) => {
      const url = sharedUrl(path);

      return url ? `new URL(${JSON.stringify(url)}, import.meta.url)` : original;
    });
  }

  return shared.size ? { modulePath, moduleBytes: Buffer.from(rewritten), shared } : undefined;
};

/** Only simple, same-format standalone files can be reused by an archive runner. */
export const liveMediaIndex = (manifests: SiteBuildManifest[]): Map<string, string> => {
  const index = new Map<string, string>();

  for (const manifest of manifests) {
    for (const file of manifest.files) {
      const extension = standaloneMedia.exec(file.path)?.[0];

      if (extension && /^vendor\/exojs-(?:demo-)?assets\/media\/[\w./-]+$/.test(file.path) && isResourcePath(file.path)) {
        const key = file.sha256 + extension;

        if (!index.has(key)) {
          index.set(key, (manifest.channel === 'next' ? 'next/' : '') + file.path);
        }
      }
    }
  }

  return index;
};

/** Project a verified runner with shared standalone media and intact path-dependent assets. */
export const publishArchiveRuntime = (
  output: string,
  root: string,
  manifest: SiteBuildManifest,
  liveMedia: ReadonlyMap<string, string> = new Map(),
) => {
  const files = manifest.files.filter(file => isRuntimeFile(file.path));

  if (!['preview.html', 'vendor/exojs/esm/index.js'].every(path => files.some(file => file.path === path))) {
    return null;
  }

  const media = shareArchiveMedia(root, files, liveMedia);
  const delivered = files.map(file => {
    if (media && file.path === media.modulePath) {
      return { path: file.path, size: media.moduleBytes.length, sha256: digest(media.moduleBytes) };
    }

    const sharedPath = media?.shared.get(file.path);

    return sharedPath ? { ...file, sharedPath } : file;
  });
  const identity = computeContentHash(delivered);

  for (const file of files) {
    const sharedPath = media?.shared.get(file.path);
    const path = sharedPath ? join(output, sharedPath) : join(output, '_versions', 'runtimes', identity, file.path);
    const bytes = file.path === media?.modulePath ? media.moduleBytes : readVerified(root, file);

    if (existsSync(path)) {
      if (!bytes.equals(readFileSync(path))) {
        throw new Error(`Runtime identity collision: ${file.path}`);
      }
    } else {
      if (sharedPath && !sharedPath.startsWith('_versions/media/')) {
        throw new Error(`Missing live asset: ${sharedPath}`);
      }

      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes, { flag: 'wx' });
    }
  }

  return {
    identity,
    sourceSha: manifest.sourceSha,
    packageVersion: manifest.packageVersion,
    artifactContentHash: manifest.contentHash,
    files: delivered,
  };
};
