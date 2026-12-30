import { ProjectError } from './project-errors';
import {
  createProject,
  deleteProjectFile,
  duplicateProject,
  projectTextFiles,
  validateProject,
  validateProjectPath,
} from './project-files';
import { type PlaygroundProject, PROJECT_LIMITS, type ProjectEngine, type ProjectFile, type ProjectLimits } from './project-types';

const MANIFEST_PATH = 'exo-playground.json';
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const PACKAGE_ARCHIVE_PATH = /^vendor\/codexo-[a-z0-9-]+\.tgz$/;
const LOCKSTEP_PACKAGES = new Set([
  '@codexo/exojs',
  '@codexo/exojs-tiled',
  '@codexo/exojs-aseprite',
  '@codexo/exojs-ldtk',
  '@codexo/exojs-react',
  '@codexo/exojs-tilemap',
  '@codexo/exojs-particles',
  '@codexo/exojs-audio-fx',
  '@codexo/exojs-physics',
  '@codexo/exojs-tilemap-physics',
  '@codexo/exojs-lighting',
  '@codexo/exojs-pathfinding',
]);
const PUBLISHED_VERSION = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/;
const TEXT_EXTENSION =
  /\.(?:[cm]?tsx?|[cm]?jsx?|json|html|css|scss|md|txt|svg|wgsl|glsl|vert|frag|fnt|tmj|tsj|tj|world|ldtk|ldtkl|csv|yaml|yml)$/i;

interface ArchiveFile {
  kind: 'text' | 'asset';
  size: number;
  sha256?: string;
  mimeType?: string;
  ownership?: 'editable' | 'generated' | 'version';
}

interface ProjectArchiveManifest {
  format: 'exojs-playground';
  version: 1;
  integrity?: 'sha256';
  runnable: boolean;
  project: Omit<PlaygroundProject, 'files'> & { files: Record<string, ArchiveFile> };
}

export interface ProjectExportOptions {
  /** Exact-build tarballs, supplied by the site's build manifest for Current projects. */
  packageArchives?: Readonly<Record<string, Blob>>;
  /** Verified catalog media to place alongside the thin asset package. */
  assetMedia?: Readonly<Record<string, Uint8Array>>;
  /** Verified release versions for content and tooling packages outside the engine's release line. */
  packageVersions?: Readonly<Record<string, string>>;
  /** Preserve source when exact-build packages or assets are unavailable; this archive makes no runnable claim. */
  recoveryOnly?: boolean;
}

const failure: (message: string) => never = message => {
  throw new ProjectError('archive', message);
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;

  for (let bit = 0; bit < 8; bit++) {
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }

  return crc >>> 0;
});

interface ZipIntegrity {
  crc: number;
  size: number;
  compression: number;
}

/** Streaming ZIP extraction does not verify CRCs; the central directory also covers data-descriptor entries. */
const readZipIntegrity = async (archive: Blob, maxEntries: number): Promise<Map<string, ZipIntegrity>> => {
  const tail = new Uint8Array(await archive.slice(-65_557).arrayBuffer());
  const endView = new DataView(tail.buffer);
  let end = -1;

  for (let offset = tail.length - 22; offset >= 0; offset--) {
    if (endView.getUint32(offset, true) === 0x06054b50 && offset + 22 + endView.getUint16(offset + 20, true) === tail.length) {
      end = offset;
      break;
    }
  }

  if (end < 0) {
    failure('The ZIP archive has no complete central directory.');
  }

  const count = endView.getUint16(end + 10, true);
  const size = endView.getUint32(end + 12, true);
  const start = endView.getUint32(end + 16, true);

  if (
    endView.getUint16(end + 4, true) !== 0 ||
    endView.getUint16(end + 6, true) !== 0 ||
    endView.getUint16(end + 8, true) !== count ||
    count === 0 ||
    count > maxEntries ||
    size > 8 * 1024 * 1024 ||
    start + size > archive.size - tail.length + end
  ) {
    failure('The ZIP directory is damaged, too large, or uses an unsupported multi-volume format.');
  }

  const directory = new Uint8Array(await archive.slice(start, start + size).arrayBuffer());
  const view = new DataView(directory.buffer);
  const { strFromU8 } = await import('fflate');
  const entries = new Map<string, ZipIntegrity>();
  let offset = 0;

  for (let index = 0; index < count; index++) {
    if (offset + 46 > directory.length || view.getUint32(offset, true) !== 0x02014b50) {
      failure('The ZIP central directory is incomplete.');
    }

    const flags = view.getUint16(offset + 8, true);
    const nameLength = view.getUint16(offset + 28, true);
    const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);

    if (next > directory.length || flags & 1 || view.getUint16(offset + 34, true) !== 0) {
      failure('The ZIP directory is damaged or encrypted.');
    }

    const name = strFromU8(directory.subarray(offset + 46, offset + 46 + nameLength), !(flags & 2048));

    if (entries.has(name)) {
      failure('The ZIP central directory contains duplicate paths.');
    }

    entries.set(name, {
      crc: view.getUint32(offset + 16, true),
      size: view.getUint32(offset + 24, true),
      compression: view.getUint16(offset + 10, true),
    });
    offset = next;
  }

  if (offset !== directory.length) {
    failure('The ZIP central directory has inconsistent metadata.');
  }

  return entries;
};

const packagePath = (name: string): string => `vendor/${name.replace('@codexo/', 'codexo-')}.tgz`;

/** Official package names referenced by project sources, with Core subpaths folded into Core. */
export const getProjectPackageDependencies = (project: PlaygroundProject): string[] => {
  const packages = new Set(['@codexo/exojs']);

  for (const { source } of projectTextFiles(project)) {
    for (const [, , name] of source.matchAll(/(['"`])(@codexo\/exojs(?:-[a-z0-9-]+)?)(?:\/[^'"`\s]*)?\1/g)) {
      packages.add(name);
    }

    if (/['"][^'"\n]+(?:\?(?:worker|worklet)|\.(?:wgsl|glsl|vert|frag))['"]/.test(source)) {
      packages.add('@codexo/exojs-build');
    }
  }

  return [...packages].sort();
};

const html = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const WORKER_BOUNDARY_CHECK = `${String.raw`import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const compiler = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')));
const graph = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--listFilesOnly', '--pretty', 'false'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  maxBuffer: 8 * 1024 * 1024,
});
if (graph.error) throw graph.error;
if (graph.status !== 0) {
  process.stdout.write(graph.stdout);
  process.stderr.write(graph.stderr);
  process.exit(graph.status ?? 1);
}
const workers = graph.stdout.split(/\r?\n/).map(file => file.trim()).filter(file => /\.worker\.(?:ts|js)$/.test(file));
if (workers.length) {
  console.error('Worker files cannot be imported as ordinary modules by main-thread sources, including import type:\n' + workers.join('\n') + '\nUse ?worker source-string imports or Worker URLs. Move shared types and helpers into a separate environment-neutral module.');
  process.exit(1);
}`}
`;

const scaffold = (
  project: PlaygroundProject,
  dependencies: Record<string, string>,
  recoveryOnly: boolean,
  unreadable: readonly string[],
): Record<string, string> => {
  const source = project.engine.sourceSha || 'not recorded';
  const version = project.engine.packageVersion || project.engine.versionId;
  const heading = `# ${project.name}\n\nExoJS ${version}; source revision ${source}.\n\n`;

  if (recoveryOnly) {
    const missing = unreadable.length
      ? `\nThe browser could not read these files any more, so they are missing here:\n\n${unreadable.map(path => `- \`${path}\``).join('\n')}\n`
      : '';

    return {
      'PLAYGROUND-README.md': `${heading}This is a source recovery archive. Exact-build dependencies were unavailable, so this archive is not claimed to install or run independently. Import exo-playground.json and its files through the Playground ZIP importer, or obtain the ExoJS packages built from the source revision above before configuring a local application.\n${missing}`,
    };
  }

  const usesBuild = Object.hasOwn(dependencies, '@codexo/exojs-build');
  const usesAssets = Object.hasOwn(dependencies, '@codexo/exojs-assets');
  const plugins = [...(usesBuild ? ['...exojs()'] : []), ...(usesAssets ? ["assetLibrary({ mediaRoot: 'vendor/asset-media' })"] : [])];
  const workerPaths = projectTextFiles(project)
    .map(file => file.path)
    .filter(path => /\.worker\.(?:ts|js)$/.test(path));
  const hasWorkers = workerPaths.length > 0;
  const workerFiles = hasWorkers ? ['**/*.worker.ts', '**/*.worker.js', ...workerPaths] : [];
  const excluded = ['node_modules', 'dist', 'vendor', 'vite.config.ts'];
  const runtimeDependencies = { ...dependencies };
  const developmentDependencies: Record<string, string> = { typescript: '^7.0.2', vite: '^8.3.1' };

  // The one decoder examples use that is not an ExoJS package; the version matches the one vendored for the Playground.
  if (projectTextFiles(project).some(file => /from\s+['"]meshoptimizer['"/]/.test(file.source))) {
    runtimeDependencies.meshoptimizer = '1.1.1';
  }

  if (usesBuild) {
    developmentDependencies['@codexo/exojs-build'] = runtimeDependencies['@codexo/exojs-build'];
    delete runtimeDependencies['@codexo/exojs-build'];
  }

  return {
    'package.json': `${JSON.stringify(
      {
        name:
          project.name
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'exo-playground-project',
        version: '0.0.1',
        private: true,
        type: 'module',
        engines: { node: '>=24' },
        scripts: {
          dev: 'vite',
          build: hasWorkers
            ? 'node check-worker-boundaries.mjs && tsc -p tsconfig.json && tsc -p tsconfig.workers.json && vite build'
            : 'tsc && vite build',
          preview: 'vite preview',
        },
        dependencies: runtimeDependencies,
        devDependencies: developmentDependencies,
      },
      null,
      2,
    )}\n`,
    'tsconfig.json': `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          allowJs: true,
          resolveJsonModule: true,
          jsx: 'react-jsx',
          jsxImportSource: '@codexo/exojs',
          paths: { '@examples/*': ['./shared/*'] },
          // The ExoJS plugin's ?worker source-string contract takes precedence
          // over Vite's Worker-constructor declaration for the same query.
          types: [...(usesBuild ? ['@codexo/exojs-build/client'] : []), 'vite/client'],
        },
        include: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
        exclude: [...excluded, ...workerFiles],
      },
      null,
      2,
    )}\n`,
    ...(hasWorkers
      ? {
          'tsconfig.workers.json': `${JSON.stringify(
            {
              extends: './tsconfig.json',
              compilerOptions: { lib: ['ES2022', 'WebWorker'] },
              include: [...workerFiles, '**/*.d.ts'],
              exclude: excluded,
            },
            null,
            2,
          )}\n`,
          'check-worker-boundaries.mjs': WORKER_BOUNDARY_CHECK,
        }
      : {}),
    'vite.config.ts': `import { fileURLToPath } from 'node:url';\nimport { defineConfig } from 'vite';\n${usesBuild ? "import { exojs } from '@codexo/exojs-build';\n" : ''}${usesAssets ? "import { assetLibrary } from '@codexo/exojs-assets/vite';\n" : ''}\nexport default defineConfig({\n  base: './',\n  resolve: { alias: { '@examples': fileURLToPath(new URL('./shared', import.meta.url)) } },\n${plugins.length ? `  plugins: [${plugins.join(', ')}],\n` : ''}});\n`,
    'index.html': `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${html(project.name)}</title>\n    <style>*{box-sizing:border-box}body{margin:0;background:#101319;color:#eee;font-family:system-ui;min-height:100vh}canvas{display:block;max-width:100%}</style>\n  </head>\n  <body>\n    <script type="module" src="/${html(encodeURI(project.entryPath))}"></script>\n  </body>\n</html>\n`,
    '.gitignore': 'node_modules/\ndist/\n',
    'PLAYGROUND-README.md': `${heading}Requires Node.js 24 or newer.\n\n\`\`\`sh\nnpm install\nnpm run dev\n\`\`\`\n\nRun \`npm run build\` for a production build and \`npm run preview\` to serve it. The project uses the same Vite and TypeScript setup as create-exo-app. The entry is \`${project.entryPath}\`; files under \`public/\` are served from the application root.\n\n${hasWorkers ? 'Files named *.worker.ts or *.worker.js (lowercase suffix) are checked separately against WebWorker globals through tsconfig.workers.json, including project .d.ts declarations. Main-thread sources keep DOM globals. The build rejects ordinary imports, re-exports, or import type references that pull a Worker file into the main-thread program; use ?worker source-string imports or Worker URLs and keep shared types/helpers in environment-neutral modules. JavaScript checking remains opt-in through // @ts-check in either context.\n\n' : ''}${project.engine.versionId === 'current' ? 'The vendor directory contains the exact ExoJS package builds used by this Playground. Keep these tarballs with the project: the recorded source revision may include APIs that are not yet published to npm.\n\n' : 'Engine packages are pinned to the selected published release. Independent content and build tools use their recorded package versions or bundled tarballs.\n\n'}The exo-playground.json manifest preserves source ownership and editor state for reimport. Generated configuration files are outside that manifest; editing them locally does not alter the Playground source snapshot.\n`,
  };
};

const readAsset = async (blob: Blob): Promise<Uint8Array<ArrayBuffer> | null> => {
  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
};

/** Export unchanged source files together with the dependencies required to run them locally. */
export const exportProjectArchive = async (project: PlaygroundProject, options: ProjectExportOptions = {}): Promise<Blob> => {
  validateProject(project);
  let snapshot = structuredClone(project);
  const packages = getProjectPackageDependencies(snapshot);
  const current = snapshot.engine.versionId === 'current';
  const recoveryOnly = options.recoveryOnly === true;
  const version = snapshot.engine.packageVersion || snapshot.engine.versionId;

  if (!recoveryOnly && !current && !PUBLISHED_VERSION.test(version)) {
    failure('The project has no valid published ExoJS version. Preserve it as a recovery archive or select an engine version first.');
  }

  if (Object.hasOwn(snapshot.files, MANIFEST_PATH)) {
    failure(`Rename ${MANIFEST_PATH} before exporting; that path is reserved for the project manifest.`);
  }

  const bytes: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  const descriptors: Record<string, ArchiveFile> = {};
  const encoder = new TextEncoder();
  const dependencies: Record<string, string> = {};
  const archivePaths = new Set<string>();
  let total = 0;

  const add = (path: string, content: Uint8Array): void => {
    const canonical = path.toLowerCase();

    if (
      [...archivePaths].some(
        existing => existing === canonical || existing.startsWith(`${canonical}/`) || canonical.startsWith(`${existing}/`),
      )
    ) {
      failure(`Export would overwrite ${path}. Rename that file first.`);
    }

    total += content.byteLength;

    if (total > MAX_ARCHIVE_BYTES) {
      failure('The project and its package archives exceed the supported export size.');
    }

    bytes[path] = content;
    archivePaths.add(canonical);
  };

  const unreadable: string[] = [];

  for (const [path, file] of Object.entries(project.files)) {
    const content = file.kind === 'text' ? encoder.encode(file.content) : await readAsset(file.blob);

    if (!content) {
      if (!recoveryOnly) {
        failure(`The browser can no longer read ${path}. Replace or delete that file, or export a source recovery archive without it.`);
      }

      unreadable.push(path);
      snapshot = deleteProjectFile(snapshot, path);
      continue;
    }

    const checksum = await sha256(content);
    descriptors[path] =
      file.kind === 'text'
        ? { kind: 'text', size: content.byteLength, sha256: checksum, ...(file.ownership ? { ownership: file.ownership } : {}) }
        : { kind: 'asset', size: content.byteLength, sha256: checksum, mimeType: file.blob.type };
    add(path, content);
  }

  if (!recoveryOnly) {
    for (const name of packages) {
      const archive = options.packageArchives?.[name];

      if (current && !archive) {
        failure(`The exact-build package ${name} is unavailable. Retry export when it is available, or export a source recovery archive.`);
      }

      if (archive) {
        if (archive.size === 0 || archive.size > MAX_PACKAGE_BYTES) {
          failure(`The package archive for ${name} is empty or exceeds the supported size.`);
        }

        const path = packagePath(name);
        add(path, new Uint8Array(await archive.arrayBuffer()));
        dependencies[name] = `file:./${path}`;
      } else {
        const packageVersion = options.packageVersions?.[name] ?? (LOCKSTEP_PACKAGES.has(name) ? version : undefined);

        if (!packageVersion || !PUBLISHED_VERSION.test(packageVersion)) {
          failure(
            `The published version of ${name} is unknown. Supply its matching package archive or verified version, or export a source recovery archive.`,
          );
        }

        dependencies[name] = packageVersion;
      }
    }
  }

  if (!recoveryOnly && Object.hasOwn(dependencies, '@codexo/exojs-assets')) {
    for (const [path, content] of Object.entries(options.assetMedia ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      validateProjectPath(path, PROJECT_LIMITS.maxPathLength);
      add(`vendor/asset-media/${path}`, content);
    }
  }

  const generated = scaffold(snapshot, dependencies, recoveryOnly, unreadable);

  for (const [path, content] of Object.entries(generated)) {
    if (Object.hasOwn(bytes, path)) {
      failure(`The project already contains ${path}. Rename it before exporting so its contents are preserved.`);
    }

    add(path, encoder.encode(content));
  }

  const manifest: ProjectArchiveManifest = {
    format: 'exojs-playground',
    version: 1,
    integrity: 'sha256',
    runnable: !recoveryOnly,
    project: { ...snapshot, files: descriptors },
  };
  add(MANIFEST_PATH, encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`));
  const { zip } = await import('fflate');
  const archive = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    zip(bytes, { level: 0 }, (error, data) => (error ? reject(error) : resolve(data)));
  });

  return new Blob([archive], { type: 'application/zip' });
};

const extract = async (archive: Blob, limits: ProjectLimits): Promise<Map<string, Uint8Array<ArrayBuffer>>> => {
  if (archive.size > MAX_ARCHIVE_BYTES) {
    failure('The ZIP archive exceeds the supported size.');
  }

  const { Unzip, UnzipInflate } = await import('fflate');
  const integrity = await readZipIntegrity(archive, limits.maxFiles + limits.maxFolders + 32);
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const names = new Set<string>();
  let pending = 0;
  let extracted = 0;
  const unzip = new Unzip(file => {
    const directory = file.name.endsWith('/');
    const path = directory ? file.name.slice(0, -1) : file.name;
    validateProjectPath(path, limits.maxPathLength);

    if (names.has(path) || names.size >= limits.maxFiles + limits.maxFolders + 32) {
      failure('The ZIP archive has duplicate paths or too many entries.');
    }

    names.add(path);
    const expected = integrity.get(file.name);
    const limit = PACKAGE_ARCHIVE_PATH.test(path) ? MAX_PACKAGE_BYTES : limits.maxFileBytes;

    if (expected?.compression !== file.compression) {
      failure(`The ZIP entry ${path} is inconsistent with its central directory.`);
    }

    if (expected.size > limit || (file.originalSize ?? 0) > limit || (directory && expected.size > 0)) {
      failure(`The ZIP entry ${path} exceeds the supported size.`);
    }

    pending++;
    let size = 0;
    let crc = 0xffffffff;
    const chunks: Uint8Array[] = [];

    file.ondata = (error, chunk, final) => {
      if (error) {
        throw error;
      }

      size += chunk.byteLength;
      extracted += chunk.byteLength;

      for (const byte of chunk) {
        crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
      }

      if (size > limit || extracted > MAX_ARCHIVE_BYTES || (directory && size !== 0)) {
        file.terminate();
        failure('The extracted ZIP data exceeds the supported size.');
      }

      chunks.push(chunk);

      if (final) {
        pending--;

        if (
          expected.size !== size ||
          (crc ^ 0xffffffff) >>> 0 !== expected.crc ||
          (file.originalSize !== undefined && file.originalSize !== size)
        ) {
          failure(`The ZIP entry ${path} failed its integrity check. Keep the original archive and export a fresh copy.`);
        }

        integrity.delete(file.name);

        if (!directory) {
          const data = new Uint8Array(size);
          let offset = 0;

          for (const part of chunks) {
            data.set(part, offset);
            offset += part.length;
          }

          files.set(path, data);
        }
      }
    };

    file.start();
  });
  unzip.register(UnzipInflate);

  try {
    const reader = archive.stream().getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        for (let offset = 0; offset < value.length; offset += 16_384) {
          unzip.push(value.subarray(offset, offset + 16_384));
        }
      }

      unzip.push(new Uint8Array(), true);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } catch (error) {
    if (error instanceof ProjectError) {
      throw error;
    }

    throw new ProjectError('archive', 'The ZIP archive is damaged or uses an unsupported compression format.', { cause: error });
  }

  if (pending !== 0 || files.size === 0 || integrity.size !== 0) {
    failure('The ZIP archive is incomplete or empty.');
  }

  return files;
};

/** Import only manifest-declared files, after validating every archive entry and byte count. */
export const importProjectArchive = async (
  archive: Blob,
  options: { limits?: Partial<ProjectLimits> } = {},
): Promise<PlaygroundProject> => {
  const limits = { ...PROJECT_LIMITS, ...options.limits };
  const extracted = await extract(archive, limits);
  const serialized = extracted.get(MANIFEST_PATH);

  if (!serialized || serialized.byteLength > 2_000_000) {
    failure('This archive has no supported Playground manifest. Import a Playground ZIP or select the source folder instead.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parsed: unknown;

  try {
    parsed = JSON.parse(decoder.decode(serialized));
  } catch (error) {
    throw new ProjectError('archive', 'The project manifest is not valid UTF-8 JSON.', { cause: error });
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('format' in parsed) ||
    parsed.format !== 'exojs-playground' ||
    !('version' in parsed) ||
    parsed.version !== 1
  ) {
    throw new ProjectError(
      'schema',
      'This archive uses an unsupported project format. Keep the original archive for a compatible Playground.',
    );
  }

  const manifest = parsed as ProjectArchiveManifest;

  if (manifest.integrity !== undefined && manifest.integrity !== 'sha256') {
    throw new ProjectError('schema', 'This archive uses an unsupported integrity format. Keep it for a compatible Playground.');
  }

  if (
    !manifest.project ||
    typeof manifest.project !== 'object' ||
    !manifest.project.files ||
    typeof manifest.project.files !== 'object' ||
    Array.isArray(manifest.project.files)
  ) {
    failure('The project manifest is missing its file list.');
  }

  const files: Record<string, ProjectFile> = {};

  for (const [path, descriptor] of Object.entries(manifest.project.files)) {
    validateProjectPath(path, limits.maxPathLength);
    const content = extracted.get(path);

    if (
      !content ||
      !descriptor ||
      typeof descriptor !== 'object' ||
      !['text', 'asset'].includes(descriptor.kind) ||
      descriptor.size !== content.byteLength
    ) {
      failure(`The project file ${path} is missing or inconsistent with its manifest.`);
    }

    if (
      (manifest.integrity === 'sha256' || descriptor.sha256 !== undefined) &&
      (typeof descriptor.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(descriptor.sha256) ||
        descriptor.sha256.toLowerCase() !== (await sha256(content)))
    ) {
      failure(`The project file ${path} does not match its saved digest. Keep the original archive and export a fresh copy.`);
    }

    if (descriptor.kind === 'text') {
      try {
        files[path] = {
          kind: 'text',
          content: decoder.decode(content),
          ...(descriptor.ownership ? { ownership: descriptor.ownership } : {}),
        };
      } catch (error) {
        throw new ProjectError('archive', `The source file ${path} is not valid UTF-8.`, { cause: error });
      }
    } else {
      if (descriptor.mimeType !== undefined && typeof descriptor.mimeType !== 'string') {
        failure(`The project file ${path} has an invalid media type.`);
      }

      files[path] = { kind: 'asset', blob: new Blob([content], { type: descriptor.mimeType ?? 'application/octet-stream' }) };
    }
  }

  const project = { ...manifest.project, files };
  validateProject(project, limits);

  return duplicateProject(project, project.name);
};

/** Import a selected source folder without dropping relative paths or converting binary assets to text. */
export const importProjectFiles = async (
  selected: readonly File[],
  engine: ProjectEngine,
  name = 'Imported project',
): Promise<PlaygroundProject> => {
  if (selected.length === 0 || selected.length > PROJECT_LIMITS.maxFiles) {
    failure('Select a source folder containing at least one entry file and no more than the supported file limit.');
  }

  const paths = selected.map(file => file.webkitRelativePath || file.name);

  for (const path of paths) {
    validateProjectPath(path);
  }

  const root =
    selected.every(file => Boolean(file.webkitRelativePath)) && new Set(paths.map(path => path.split('/')[0])).size === 1
      ? `${paths[0].split('/')[0]}/`
      : '';
  const files: Record<string, ProjectFile> = {};
  let total = 0;

  for (let index = 0; index < selected.length; index++) {
    const file = selected[index];
    const path = root ? paths[index].slice(root.length) : paths[index];
    validateProjectPath(path);
    total += file.size;

    if (file.size > PROJECT_LIMITS.maxFileBytes || total > PROJECT_LIMITS.maxBytes || Object.hasOwn(files, path)) {
      failure('Selected files exceed the size limit or contain duplicate paths.');
    }

    files[path] = TEXT_EXTENSION.test(path)
      ? { kind: 'text', content: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
      : { kind: 'asset', blob: file.slice(0, file.size, file.type) };
  }

  const sourcePaths = Object.keys(files).filter(path => /\.(?:ts|tsx|js|jsx)$/.test(path) && !path.endsWith('.d.ts'));
  const entryPath =
    [
      'src/main.ts',
      'src/main.tsx',
      'src/main.js',
      'src/main.jsx',
      'main.ts',
      'main.tsx',
      'main.js',
      'main.jsx',
      'index.ts',
      'index.tsx',
      'index.js',
      'index.jsx',
    ].find(path => sourcePaths.includes(path)) ?? (sourcePaths.length === 1 ? sourcePaths[0] : undefined);

  if (!entryPath) {
    failure('The selected files have no unambiguous entry. Name the entry main.ts, main.tsx, main.js or main.jsx and import again.');
  }

  return createProject({ name, engine, entryPath, files });
};
