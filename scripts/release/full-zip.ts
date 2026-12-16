/**
 * Full GitHub Release archive assembly: `exojs-v<version>-full.zip`.
 *
 * A self-contained, offline-servable snapshot of a coordinated release:
 *
 *   npm/      every lockstep tarball (Core + extensions)
 *   vendor/   every lockstep package's ESM tree, plus Core's single-file
 *             ESM bundles (exo.esm.js, exo.debug.esm.js)
 *   examples/ src/** (TS), js/** (transpiled), examples.json
 *   site/     the built static site (itself servable; references ./vendor + ./examples).
 *             The examples load their media through @codexo/exojs-assets,
 *             which the site serves with its catalog media under
 *             vendor/exojs-assets/; the authoring media under
 *             examples/assets/ are not shipped.
 *   README.md CHANGELOG.md LICENSE release-manifest.json checksums.sha256
 *
 * `assembleFullReleaseTree` is the testable core (pure fs assembly + a
 * forbidden-content scan); `compressTree` shells out to the platform zip tool.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { transpileNative } from '@codexo/exojs-config/typescript/transpile';

import type { CommandRunner } from './command-runner.ts';
import { isEngineExtension, LOCKSTEP_PACKAGES } from './lockstep-packages.ts';
import { type ReleaseManifest, renderChecksums, serializeManifest, sha256File } from './manifest.ts';

export interface AssembleOptions {
  version: string;
  rootDir: string;
  /** Directory holding the packed tarballs + manifest from `prepare`. */
  stagingDir: string;
  /** Built static site (`site/dist`). */
  siteDistDir: string;
  /** Directory the `exojs-v<ver>-full/` tree + zip are written into. */
  outDir: string;
  manifest: ReleaseManifest;
}

/**
 * Core's single-file bundles, shipped under `vendor/exojs/` beside the ESM
 * tree so the archive serves a script tag as well as an import map. The list
 * mirrors the bundle entries of the root `package.json#files`; the test suite
 * pins the two together.
 */
export const CORE_BUNDLE_FILES = ['exo.esm.js', 'exo.esm.js.map', 'exo.debug.esm.js', 'exo.debug.esm.js.map'] as const;

/** `vendor/<dir>` for a lockstep package: the npm name without its scope. */
export const vendorDirFor = (packageName: string): string => packageName.replace(/^@codexo\//, '');

const FORBIDDEN_PATTERNS: Array<{ label: string; test: (text: string) => boolean }> = [
  { label: 'workspace: specifier', test: t => t.includes('workspace:') },
  { label: '@assets alias', test: t => /['"`]@assets['"`/]/.test(t) },
  { label: '@/ alias import', test: t => /(from|import)\s*\(?\s*['"`]@\//.test(t) },
  { label: 'obsolete asset package reference', test: t => t.includes('@codexo/exojs-demo-assets') },
];

const walk = (dir: string): string[] => {
  const out: string[] = [];

  if (!existsSync(dir)) {
    return out;
  }

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);

    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }

  return out;
};

const copyFile = (from: string, toDir: string): void => {
  mkdirSync(toDir, { recursive: true });
  cpSync(from, join(toDir, basename(from)));
};

export interface ForbiddenHit {
  file: string;
  pattern: string;
}

/**
 * Scans the shipped runtime artifacts (vendor ESM, examples, npm tarball
 * manifests) for forbidden patterns and raw `.ts` runtime entrypoints. The
 * built `site/` bundle is intentionally excluded - minified third-party bundles
 * may contain arbitrary substrings; the contract is about the package
 * artifacts. `examples/src/**` is the only place `.ts` is allowed (example
 * lesson sources, not runtime entrypoints).
 */
export const scanForbiddenContent = (treeDir: string): ForbiddenHit[] => {
  const hits: ForbiddenHit[] = [];
  const scanRoots = [join(treeDir, 'vendor'), join(treeDir, 'examples')];
  const assetLibrary = join(treeDir, 'site/vendor/exojs-assets');
  const hasAssetLibrary = ['esm/index.js', 'manifest.json'].every(path => existsSync(join(assetLibrary, path)));

  for (const root of scanRoots) {
    for (const file of walk(root)) {
      const rel = relative(treeDir, file).split('\\').join('/');

      // No raw .ts runtime entrypoints in vendor/ (only .js/.d.ts/.map).
      if (rel.startsWith('vendor/') && file.endsWith('.ts') && !file.endsWith('.d.ts')) {
        hits.push({ file: rel, pattern: 'raw .ts runtime entrypoint' });
        continue;
      }

      if (!/\.(js|mjs|cjs|ts|json|map)$/.test(file)) {
        continue;
      }

      const text = readFileSync(file, 'utf8');

      if (text.includes('@codexo/exojs-assets') && (!rel.startsWith('examples/') || !hasAssetLibrary)) {
        hits.push({ file: rel, pattern: 'unresolved asset library reference' });
      }

      for (const { label, test } of FORBIDDEN_PATTERNS) {
        if (test(text)) {
          hits.push({ file: rel, pattern: label });
        }
      }
    }
  }

  return hits;
};

/**
 * Drops a static server next to the bundled site, plus a short note on why one
 * is needed at all.
 *
 * The site is built for a hosted base path, so every URL it references carries
 * that prefix while the directory itself is flat - opening the files directly
 * yields a page whose every asset 404s. `file://` is no alternative either: the
 * playground loads ES modules and an import map, which browsers refuse to fetch
 * from that scheme. The base path is read back out of the built entry page so
 * the server always matches the artifact it ships with.
 */
export const writeSiteServer = (siteDir: string): void => {
  const indexHtml = readFileSync(join(siteDir, 'index.html'), 'utf8');
  const baseMatch = /const baseUrl = "([^"]*)"/.exec(indexHtml);

  if (!baseMatch) {
    throw new Error('[full-zip] Could not read the site base path from the built index.html.');
  }

  // Stored without the trailing slash so the server can join paths uniformly.
  const base = baseMatch[1]!.replace(/\/$/, '');
  const template = readFileSync(resolve(import.meta.dirname, 'site-server-template.ts'), 'utf8');

  // Transpiled rather than copied: the template is TypeScript so it is linted
  // and type-checked with the rest of the tooling, while the file that ships
  // has to run on whatever Node the person unpacking the archive has, without a
  // type-stripping flag.
  const server = transpileNative(template.replace('__SITE_BASE__', base), { target: 'es2023' });

  writeFileSync(join(siteDir, 'serve.mjs'), server, 'utf8');
  writeFileSync(
    join(siteDir, 'README.md'),
    [
      '# ExoJS site',
      '',
      'Start it with Node:',
      '',
      '```sh',
      'node serve.mjs        # or: node serve.mjs 8080',
      '```',
      '',
      `Then open <http://127.0.0.1:4321${base}/>.`,
      '',
      'A server is required. These pages are built for the base path',
      `\`${base}/\`, so every URL inside them carries that prefix while this`,
      'directory holds the files flat - `serve.mjs` maps one onto the other.',
      'Opening the HTML files directly does not work either: the playground',
      'loads ES modules and an import map, which browsers refuse to fetch over',
      '`file://`.',
      '',
    ].join('\n'),
    'utf8',
  );
};

const assembleExamples = (rootDir: string, examplesOut: string): void => {
  const examplesSrc = resolve(rootDir, 'examples');
  const srcOut = join(examplesOut, 'src');
  const jsOut = join(examplesOut, 'js');

  for (const file of walk(examplesSrc)) {
    const rel = relative(examplesSrc, file).split('\\').join('/');

    // assets/ is the authoring source of the asset library, not shipped
    // media; shared/ ships with the site's examples snapshot.
    if (rel.startsWith('assets/') || rel.startsWith('shared/')) {
      continue;
    }

    if (file.endsWith('.ts') && !file.endsWith('.d.ts')) {
      const dest = join(srcOut, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(file, dest);
    } else if (file.endsWith('.js')) {
      const dest = join(jsOut, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(file, dest);
    }
  }

  cpSync(resolve(examplesSrc, 'examples.json'), join(examplesOut, 'examples.json'));
};

export interface AssembleResult {
  treeDir: string;
  treeName: string;
  forbidden: ForbiddenHit[];
}

/** Assembles the full-release directory tree (no compression yet). */
export const assembleFullReleaseTree = (options: AssembleOptions): AssembleResult => {
  const treeName = `exojs-v${options.version}-full`;
  const treeDir = resolve(options.outDir, treeName);
  rmSync(treeDir, { recursive: true, force: true });
  mkdirSync(treeDir, { recursive: true });

  // npm/ - the official tarballs (manifest-driven).
  const npmOut = join(treeDir, 'npm');

  for (const record of options.manifest.packages) {
    copyFile(resolve(options.stagingDir, record.file), npmOut);
  }

  // vendor/ - the ESM tree of every package that is part of a *running* engine:
  // Core and the extensions, read from the package's own dist so the set cannot
  // drift from the release matrix, plus Core's bundles.
  //
  // A lockstep package that is not an engine extension is deliberately skipped:
  // the offline tree ships what a consumer runs, and the app scaffolder is
  // something they run once to write a project. It has no `dist/esm` to vendor,
  // and requiring one would fail the release on a shape it never had.
  for (const pkg of LOCKSTEP_PACKAGES) {
    if (!isEngineExtension(pkg) && pkg.dir !== '.') {
      continue;
    }

    const distDir = resolve(options.rootDir, pkg.dir, 'dist');
    const from = join(distDir, 'esm');

    if (!existsSync(from)) {
      throw new Error(`[full-zip] Missing built ESM for ${pkg.name} at ${from}. Build every lockstep package first.`);
    }

    const vendorDir = join(treeDir, 'vendor', vendorDirFor(pkg.name));
    cpSync(from, join(vendorDir, 'esm'), { recursive: true });

    if (isEngineExtension(pkg)) {
      continue;
    }

    cpSync(join(distDir, 'basis'), join(vendorDir, 'basis'), { recursive: true });

    for (const file of CORE_BUNDLE_FILES) {
      const bundle = join(distDir, file);

      if (!existsSync(bundle)) {
        throw new Error(`[full-zip] Missing Core bundle ${file} at ${bundle}. Run a production "pnpm build" first.`);
      }

      copyFile(bundle, vendorDir);
    }
  }

  // examples/ - src/** (TS), js/** (transpiled), examples.json.
  assembleExamples(options.rootDir, join(treeDir, 'examples'));

  // site/ - the full built static site, plus the server that makes it usable.
  cpSync(options.siteDistDir, join(treeDir, 'site'), { recursive: true });
  writeSiteServer(join(treeDir, 'site'));

  // Top-level metadata.
  for (const meta of ['README.md', 'CHANGELOG.md', 'LICENSE']) {
    cpSync(resolve(options.rootDir, meta), join(treeDir, meta));
  }

  // Manifest + checksums (covering the npm tarballs at their in-tree `npm/`
  // location so `sha256sum -c checksums.sha256` resolves from the tree root).
  // The `fullZip` record is stripped - the archive cannot checksum itself.
  const { fullZip: _omit, ...inTreeManifest } = options.manifest;
  writeFileSync(join(treeDir, 'release-manifest.json'), serializeManifest(inTreeManifest), 'utf8');
  writeFileSync(join(treeDir, 'checksums.sha256'), renderChecksums(options.manifest, 'npm/'), 'utf8');

  const forbidden = scanForbiddenContent(treeDir);

  return { treeDir, treeName, forbidden };
};

/**
 * Compresses the assembled tree into a `.zip` (tree contents at the archive
 * root: `npm/`, `vendor/`, `site/`, ...). On Windows uses .NET `ZipFile` via
 * `pwsh` (fast + reliable for large trees, unlike `Compress-Archive`); on POSIX
 * uses `zip -r`.
 */
export const compressTree = (
  runner: CommandRunner,
  options: { treeDir: string; treeName: string; outDir: string },
): { zipPath: string; sha256: string; bytes: number } => {
  const zipPath = resolve(options.outDir, `${options.treeName}.zip`);
  rmSync(zipPath, { force: true });

  const result =
    process.platform === 'win32'
      ? runner.run({
          command: 'pwsh',
          args: [
            '-NoProfile',
            '-Command',
            `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${options.treeDir}','${zipPath}')`,
          ],
        })
      : runner.run({ command: 'zip', args: ['-r', '-q', zipPath, '.'], cwd: options.treeDir });

  if (result.code !== 0) {
    throw new Error(`[full-zip] Compression failed:\n${result.stderr || result.stdout}`);
  }

  if (!existsSync(zipPath)) {
    throw new Error(`[full-zip] Expected ${zipPath} after compression, but it is missing.`);
  }

  const { sha256, bytes } = sha256File(zipPath);
  writeFileSync(`${zipPath}.sha256`, `${sha256}  ${basename(zipPath)}\n`, 'utf8');

  return { zipPath, sha256, bytes };
};

/** Total byte size of a directory tree (for reporting). */
export const treeBytes = (dir: string): number => walk(dir).reduce((sum, file) => sum + statSync(file).size, 0);
