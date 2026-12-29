import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LOCAL_RESOLVER, MODEL_RESOLVER, NEXT_RESOLVER } from '../../scripts/pages/shared-models.ts';
import { resolveSiteChannel } from '../../scripts/pages/site-channel.ts';
import { syncProjectPackages } from './sync-project-packages.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const requireFromSite = createRequire(import.meta.url);

const resolvePackageRoot = (): string => {
  const candidates: string[] = [];

  if (process.env.EXOJS_PACKAGE_PATH) {
    candidates.push(path.resolve(projectRoot, process.env.EXOJS_PACKAGE_PATH));
  }

  // Prefer Node's module resolver so both classic installs and npm workspace
  // hoisting layouts are handled without hard-coded node_modules assumptions.
  try {
    const packageJsonPath = requireFromSite.resolve('@codexo/exojs/package.json');
    candidates.push(path.dirname(packageJsonPath));
  } catch {
    // Fall through to explicit path candidates.
  }

  candidates.push(
    path.resolve(projectRoot, 'node_modules', '@codexo', 'exojs'),
    path.resolve(projectRoot, 'node_modules', 'exojs'),
    path.resolve(projectRoot, '..', 'node_modules', '@codexo', 'exojs'),
    // Workspace fallback: root package folder itself.
    path.resolve(projectRoot, '..'),
  );

  const uniqueCandidates = [...new Set(candidates)];
  const hasPackageJson = (candidate: string): boolean => fs.existsSync(path.resolve(candidate, 'package.json'));
  const hasDist = (candidate: string): boolean => fs.existsSync(path.resolve(candidate, 'dist'));

  // `file:` dependencies can resolve to a virtual-store snapshot that does not
  // contain `dist` if install happened before the library build. Prefer a
  // candidate with both package.json and dist to avoid stale snapshots.
  for (const candidate of uniqueCandidates) {
    if (hasPackageJson(candidate) && hasDist(candidate)) {
      return candidate;
    }
  }

  for (const candidate of uniqueCandidates) {
    if (hasPackageJson(candidate)) {
      return candidate;
    }
  }

  return uniqueCandidates[0] ?? path.resolve(projectRoot, '..');
};

const packageRoot = resolvePackageRoot();
const sourceDistDir = path.resolve(packageRoot, 'dist');

const flatTargetDir = path.resolve(projectRoot, 'public', 'vendor', 'exojs');

// Required artifacts - abort on missing. If a required file is unavailable,
// the iframe runtime can't load the library, so failing loud is correct.
const requiredArtifacts = ['exo.esm.js', 'exo.esm.js.map'];

// Names of flat-level files this script writes (not source-derived). The
// `exo.d.ts` is generated from whatever declaration source the library
// ships - sometimes a bundled top-level file, sometimes derived from the
// dist/esm tree. `esm-typings.json` is the manifest of declaration files
// that Monaco walks at runtime. `monaco-registry.json` provides a virtual
// package.json and subpath shim entries for proper node_modules resolution
// in Monaco's TypeScript worker.
const generatedTypingsFiles = ['exo.d.ts', 'module-shims.d.ts', 'esm-typings.json', 'monaco-registry.json'];

// Top-level entries this script owns under `public/vendor/exojs/`. The
// `esm/` directory is included so subsequent syncs can clean it up before
// re-populating. Historical versioned subdirectories are no longer produced
// (released versions load via jsDelivr at runtime); leftovers from prior
// syncs may remain on disk and are harmless - they're gitignored.
const flatManagedEntries: ReadonlyArray<{ name: string; type: 'file' | 'dir' }> = [
  ...requiredArtifacts.map(name => ({ name, type: 'file' as const })),
  ...generatedTypingsFiles.map(name => ({ name, type: 'file' as const })),
  { name: 'esm', type: 'dir' as const },
  { name: 'basis', type: 'dir' as const },
];

// module-shims declares the public package module re-exporting from the
// declaration tree's index. The relative path resolves against the
// virtual filesystem path Monaco gets when EditorCode registers this
// file as an extra lib.
const moduleShims = `declare module "@codexo/exojs" {
    export * from "./esm/index";
}
`;

// Virtual node_modules layout emitted for Monaco's TypeScript worker. Monaco
// uses classic `node` resolution (no exports-field support), so we supply a
// virtual package.json at the package root whose `types` field guides
// root-import resolution to `dist/esm/index.d.ts`. If the library ever adds
// public subpath exports, this function will also generate shim `.d.ts` files
// for each subpath so they resolve correctly under node resolution.
interface MonacoShimEntry {
  virtualPath: string;
  content: string;
}

interface MonacoRegistry {
  packageJson: string;
  subpathShims: readonly MonacoShimEntry[];
}

const buildMonacoRegistry = (packageName: string, pkgRootDir: string, version: string): MonacoRegistry => {
  const sourcePackageJsonPath = path.resolve(pkgRootDir, 'package.json');
  const sourcePackageJson = JSON.parse(fs.readFileSync(sourcePackageJsonPath, 'utf8')) as {
    exports?: Record<string, Record<string, string | undefined> | string>;
  };

  const packageJson = JSON.stringify({
    name: packageName,
    version,
    types: './dist/esm/index.d.ts',
  });

  const subpathShims: MonacoShimEntry[] = [];
  const pkgVirtualRoot = `/node_modules/${packageName}`;

  for (const [subpathKey, conditions] of Object.entries(sourcePackageJson.exports ?? {})) {
    if (subpathKey === '.' || subpathKey === './package.json') {
      continue;
    }

    const typesPath = typeof conditions === 'object' && conditions !== null ? conditions['types'] : undefined;

    if (typeof typesPath !== 'string' || !typesPath.startsWith('./dist/esm/')) {
      continue;
    }

    // './dist/esm/input/gamepad-mappings.d.ts' → 'dist/esm/input/gamepad-mappings'
    const targetRelToRoot = typesPath.slice(2).replace(/\.d\.ts$/, '');
    // './backend/webgl2' → 'backend/webgl2'
    const subpath = subpathKey.slice(2);

    const shimVirtualPath = `file://${pkgVirtualRoot}/${subpath}.d.ts`;

    // Compute relative path from the shim's virtual dir to the target.
    // E.g. shim at /backend/webgl2.d.ts, dir=/backend, target=dist/esm/backend/webgl2
    // → '../dist/esm/backend/webgl2'
    const shimDir = path.posix.dirname(`${pkgVirtualRoot}/${subpath}.d.ts`);
    const targetAbs = `${pkgVirtualRoot}/${targetRelToRoot}`;
    let relPath = path.posix.relative(shimDir, targetAbs);

    if (!relPath.startsWith('.')) {
      relPath = `./${relPath}`;
    }

    subpathShims.push({
      virtualPath: shimVirtualPath,
      content: `export * from '${relPath}';\n`,
    });
  }

  return { packageJson, subpathShims };
};

const ensureSourcePackage = (): void => {
  if (!fs.existsSync(sourceDistDir)) {
    throw new Error(
      `[vendor:sync] Missing ExoJS package dist at ${sourceDistDir}. Install dependencies and ensure the local @codexo/exojs package is built.`,
    );
  }
};

const readRootPackageVersion = (): string => {
  const rootPackageJsonPath = path.resolve(projectRoot, '..', 'package.json');

  if (!fs.existsSync(rootPackageJsonPath)) {
    throw new Error(`[vendor:sync] Root package.json missing at ${rootPackageJsonPath}.`);
  }

  const rootPackageJson = JSON.parse(fs.readFileSync(rootPackageJsonPath, 'utf8')) as { version?: unknown };

  if (typeof rootPackageJson.version !== 'string' || rootPackageJson.version.length === 0) {
    throw new Error(`[vendor:sync] Root package.json at ${rootPackageJsonPath} has no usable "version" field.`);
  }

  return rootPackageJson.version;
};

const patchExoDeclarations = (declarationsPath: string): void => {
  if (!fs.existsSync(declarationsPath)) {
    return;
  }

  const original = fs.readFileSync(declarationsPath, 'utf8');
  const patched = original
    .replace('        init?: (resources: ResourceContainer) => void;', '        init?: (loader: Loader) => Promise<void> | void;')
    .replace('        unload?: () => Promise<void> | void;', '        unload?: (loader: Loader) => Promise<void> | void;')
    .replace('        init(resources: ResourceContainer): void;', '        init(loader: Loader): Promise<void> | void;')
    .replace('        unload(): Promise<void> | void;', '        unload(loader: Loader): Promise<void> | void;');

  if (patched !== original) {
    fs.writeFileSync(declarationsPath, patched, 'utf8');
  }
};

const copyArtifact = (fileName: string, targetDir: string, options: { required: boolean }): boolean => {
  const sourcePath = path.resolve(sourceDistDir, fileName);
  const targetPath = path.resolve(targetDir, fileName);

  if (!fs.existsSync(sourcePath)) {
    if (options.required) {
      throw new Error(`[vendor:sync] Missing required ExoJS package file at ${sourcePath}.`);
    }

    console.warn(`[vendor:sync] Optional file ${fileName} not present at ${sourcePath} — skipping.`);

    return false;
  }

  fs.copyFileSync(sourcePath, targetPath);

  return true;
};

// Walks a directory and returns every file path relative to the passed root,
// using forward slashes.
const collectFiles = (rootDir: string): string[] => {
  const results: string[] = [];

  const walk = (relDir: string): void => {
    const absDir = path.resolve(rootDir, relDir);

    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const relEntry = relDir ? path.join(relDir, entry.name) : entry.name;

      if (entry.isDirectory()) {
        walk(relEntry);
      } else if (entry.isFile()) {
        results.push(relEntry.split(path.sep).join('/'));
      }
    }
  };

  walk('');

  return results.sort();
};

// Enumerate only declaration files from a root path.
const collectDeclarationFiles = (rootDir: string): string[] => collectFiles(rootDir).filter(rel => rel.endsWith('.d.ts'));

const copyEsmTree = (sourceEsmDir: string, destEsmDir: string): { allFiles: string[]; dtsFiles: string[] } => {
  fs.rmSync(destEsmDir, { recursive: true, force: true });
  fs.mkdirSync(destEsmDir, { recursive: true });

  const allFiles = collectFiles(sourceEsmDir);

  for (const rel of allFiles) {
    const src = path.resolve(sourceEsmDir, rel);
    const dst = path.resolve(destEsmDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  return {
    allFiles,
    dtsFiles: collectDeclarationFiles(sourceEsmDir),
  };
};

// Monaco (the in-browser TypeScript worker) cannot resolve Node `#`-subpath
// imports - those rely on the package.json `imports` map, which the browser TS
// worker does not apply. The shipped npm types are fine (Node/tsc resolve `#`
// natively), but in the playground every `#`-imported symbol reads as
// "has no exported member" (e.g. `Application`). Per the root `imports` map,
// `#<path>` resolves to `dist/esm/<path>` - i.e. `<path>` within this copied
// esm tree - so rewrite each `#<path>` to a path relative to its declaration
// file. Then assert none survived: a stray one silently breaks the playground.
const rewriteSubpathImports = (esmDir: string, dtsRelFiles: readonly string[]): number => {
  const importRe = /(\bfrom\s*|\bimport\s*\(\s*)(['"])#([^'"]+)\2/g;
  let rewritten = 0;

  for (const rel of dtsRelFiles) {
    const abs = path.resolve(esmDir, rel);
    const fromDir = path.posix.dirname(rel);
    const original = fs.readFileSync(abs, 'utf8');
    const updated = original.replace(importRe, (_match, prefix: string, quote: string, target: string) => {
      let relPath = path.posix.relative(fromDir, target);

      if (!relPath.startsWith('.')) {
        relPath = `./${relPath}`;
      }

      return `${prefix}${quote}${relPath}${quote}`;
    });

    if (updated !== original) {
      fs.writeFileSync(abs, updated, 'utf8');
      rewritten += 1;
    }
  }

  // Only flag `#` in import position - not GLSL `"#version ..."` strings, hex
  // colours like `'#6495ed'`, or `//# sourceMappingURL` comments.
  const leakRe = /(?:\bfrom\s*|\bimport\s*\(\s*)['"]#[^'"]+['"]/;
  const leaked = dtsRelFiles.filter(rel => leakRe.test(fs.readFileSync(path.resolve(esmDir, rel), 'utf8')));

  if (leaked.length > 0) {
    throw new Error(
      `[vendor:sync] ${leaked.length} declaration file(s) still contain unresolved '#' subpath imports after rewrite ` +
        `(Monaco cannot resolve them — the playground would report missing exports): ${leaked.slice(0, 5).join(', ')}${leaked.length > 5 ? ', …' : ''}`,
    );
  }

  return rewritten;
};

// Copy the ESM runtime tree and normalize declarations into a layout Monaco
// can resolve. Two declaration paths are supported, in order of preference:
//
//   1. The library ships a single bundled `dist/exo.d.ts`. We copy it
//      verbatim and apply the existing inline patch.
//   2. The library ships the declaration tree under `dist/esm/`. We copy
//      the whole tree to `vendor/exojs/esm/`, write an `exo.d.ts` stub
//      that re-exports from `./esm/index`, and emit `esm-typings.json`
//      so the editor can enumerate every `.d.ts` at runtime.
//
// `preview.html` imports both `@codexo/exojs` and `@codexo/exojs/debug` from
// the ESM tree. Missing `dist/esm/` is therefore a hard error.
const syncTypings = (): void => {
  const sourceFlatDts = path.resolve(sourceDistDir, 'exo.d.ts');
  const sourceEsmDir = path.resolve(sourceDistDir, 'esm');
  const destFlatDts = path.resolve(flatTargetDir, 'exo.d.ts');
  const destEsmDir = path.resolve(flatTargetDir, 'esm');
  const destManifest = path.resolve(flatTargetDir, 'esm-typings.json');

  // Clear any prior sync's outputs so re-syncs are deterministic.
  fs.rmSync(destFlatDts, { force: true });
  fs.rmSync(destManifest, { force: true });
  fs.rmSync(destEsmDir, { recursive: true, force: true });

  if (!fs.existsSync(sourceEsmDir)) {
    throw new Error(
      `[vendor:sync] Missing required ExoJS package ESM runtime at ${sourceEsmDir}. preview.html imports @codexo/exojs from dist/esm/.`,
    );
  }

  const { allFiles, dtsFiles } = copyEsmTree(sourceEsmDir, destEsmDir);
  const rewritten = rewriteSubpathImports(destEsmDir, dtsFiles);
  console.log(
    `[vendor:sync] rewrote '#'-subpath imports to relative paths in ${rewritten} declaration file(s) (Monaco cannot resolve '#').`,
  );

  if (fs.existsSync(sourceFlatDts)) {
    fs.copyFileSync(sourceFlatDts, destFlatDts);
    patchExoDeclarations(destFlatDts);
    console.log(`[vendor:sync] exo.d.ts: copied bundled declarations from ${sourceFlatDts}.`);
  } else {
    fs.writeFileSync(
      destFlatDts,
      [
        '// Auto-generated by sync-exo-vendor.ts.',
        '//',
        '// The library does not ship a single bundled exo.d.ts at the dist root,',
        '// so this stub re-exports from the per-module declaration tree under',
        "// ./esm. Monaco resolves the relative path against this file's virtual",
        '// path (file:///node_modules/@codexo/exojs/dist/exo.d.ts) and lands in the tree',
        '// shipped to ./esm by the same sync run.',
        "export * from './esm/index';",
        '',
      ].join('\n'),
      'utf8',
    );
    console.log(`[vendor:sync] exo.d.ts: shim re-exporting ${dtsFiles.length} declarations from ${sourceEsmDir}.`);
  }

  fs.writeFileSync(destManifest, `${JSON.stringify(dtsFiles, null, 2)}\n`, 'utf8');
  console.log(`[vendor:sync] esm runtime: copied ${allFiles.length} files (${dtsFiles.length} declarations) from ${sourceEsmDir}.`);
};

/**
 * Ships the ambient WebGPU declarations to the playground. Examples with a
 * custom WebGPU renderer annotate `GPUDevice`/`GPUBuffer`, which the engine's
 * own declarations reference but never define - Monaco has no `types`
 * resolution, so without this copy those examples show ts2304 for names that
 * compile fine everywhere else.
 */
const syncWebGpuTypes = (): void => {
  const source = requireFromSite.resolve('@webgpu/types/dist/index.d.ts');
  const targetDir = path.resolve(projectRoot, 'public', 'vendor', 'webgpu');

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(source, path.resolve(targetDir, 'index.d.ts'));

  console.log('[vendor:sync] Copied @webgpu/types ambient declarations -> vendor/webgpu/index.d.ts');
};

/**
 * Ships the bundler-specifier declarations (`*.vert`, `*.frag`, `*.wgsl`,
 * `*?worker`, `*?worklet`) the examples import. These resolve through the
 * build plugin at compile time; the editor has no bundler, so an example
 * importing a shader or a worker reports ts2307 without them. Copying the
 * package's own `client.d.ts` keeps one source of truth with the typecheck.
 */
const syncBundlerClientTypes = (): void => {
  const packageJsonPath = requireFromSite.resolve('@codexo/exojs-build/package.json');
  const source = path.resolve(path.dirname(packageJsonPath), 'client.d.ts');
  const targetDir = path.resolve(projectRoot, 'public', 'vendor', 'exojs-build');

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(source, path.resolve(targetDir, 'client.d.ts'));

  console.log('[vendor:sync] Copied @codexo/exojs-build client declarations -> vendor/exojs-build/client.d.ts');
};

/**
 * Ships the meshopt decoder for examples that load compressed glTF. Only the
 * decoder is copied: the package's other modules are authoring tools.
 */
const syncMeshoptDecoder = (): void => {
  const sourceDir = path.dirname(requireFromSite.resolve('meshoptimizer/decoder'));
  const targetDir = path.resolve(projectRoot, 'public', 'vendor', 'meshoptimizer');

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  for (const file of ['meshopt_decoder.mjs', 'meshopt_decoder.d.ts', 'LICENSE.md']) {
    fs.copyFileSync(path.resolve(sourceDir, file), path.resolve(targetDir, file));
  }

  fs.writeFileSync(path.resolve(targetDir, 'index.js'), "export { MeshoptDecoder } from './meshopt_decoder.mjs';\n", 'utf8');
  fs.writeFileSync(path.resolve(targetDir, 'index.d.ts'), "export * from './meshopt_decoder';\n", 'utf8');

  console.log('[vendor:sync] Copied the meshoptimizer decoder -> vendor/meshoptimizer/');
};

const syncAssetLibrary = (): void => {
  const packageRoot = path.resolve(projectRoot, '..', 'packages', 'exojs-assets');
  const distDir = path.resolve(packageRoot, 'dist');
  const mediaDir = path.resolve(packageRoot, 'media');

  for (const required of [distDir, mediaDir]) {
    if (!fs.existsSync(required)) {
      throw new Error(
        `[vendor:sync] @codexo/exojs-assets is not built: ${required} is missing. ` +
          'Build it first: pnpm --filter @codexo/exojs-assets build',
      );
    }
  }

  const vendorDir = path.resolve(projectRoot, 'public', 'vendor', 'exojs-assets');
  fs.rmSync(vendorDir, { recursive: true, force: true });
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.cpSync(distDir, path.resolve(vendorDir, 'esm'), { recursive: true });
  fs.cpSync(mediaDir, path.resolve(vendorDir, 'media'), { recursive: true });
  // The package exports its manifest (sizes, hashes, media metadata) as
  // `@codexo/exojs-assets/manifest.json`; the preview's import map
  // resolves that specifier here.
  fs.copyFileSync(path.resolve(packageRoot, 'manifest.json'), path.resolve(vendorDir, 'manifest.json'));

  const resolver = path.resolve(projectRoot, 'public', MODEL_RESOLVER);

  if (resolveSiteChannel(process.env).channel === 'next' && fs.readFileSync(resolver, 'utf8') === LOCAL_RESOLVER) {
    fs.writeFileSync(resolver, NEXT_RESOLVER);
  }

  const dtsFiles = collectDeclarationFiles(distDir);
  fs.writeFileSync(path.resolve(vendorDir, 'esm-typings.json'), `${JSON.stringify(dtsFiles, null, 2)}\n`, 'utf8');

  const packageJson = JSON.parse(fs.readFileSync(path.resolve(packageRoot, 'package.json'), 'utf8')) as {
    version: string;
    exports: Record<string, { types?: string } | string>;
  };
  const registry: MonacoRegistry = {
    packageJson: JSON.stringify({ name: '@codexo/exojs-assets', version: packageJson.version, types: './dist/esm/index.d.ts' }),
    subpathShims: Object.entries(packageJson.exports).flatMap(([name, entry]) =>
      name === '.' || name === './vite' || typeof entry === 'string' || !entry.types
        ? []
        : [
            {
              virtualPath: `file:///node_modules/@codexo/exojs-assets/${name.slice(2)}.d.ts`,
              content: `export * from './dist/esm/${entry.types.slice(7, -5)}';\n`,
            },
          ],
    ),
  };
  fs.writeFileSync(path.resolve(vendorDir, 'monaco-registry.json'), `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

  console.log(`[vendor:sync] Copied @codexo/exojs-assets (${dtsFiles.length} declarations and media) -> vendor/exojs-assets/`);
};

const syncVendor = (): void => {
  ensureSourcePackage();
  syncWebGpuTypes();
  syncBundlerClientTypes();
  syncMeshoptDecoder();

  const versionId = readRootPackageVersion();

  fs.mkdirSync(flatTargetDir, { recursive: true });

  // Clear only the entries we manage; any leftover versioned subdirectories
  // from older syncs are left in place - they're gitignored and harmless.
  for (const entry of flatManagedEntries) {
    const target = path.resolve(flatTargetDir, entry.name);

    if (entry.type === 'dir') {
      fs.rmSync(target, { recursive: true, force: true });
    } else {
      fs.rmSync(target, { force: true });
    }
  }

  for (const fileName of requiredArtifacts) {
    copyArtifact(fileName, flatTargetDir, { required: true });
  }

  const basisSource = path.resolve(sourceDistDir, 'basis');
  const bundleUsesBasis = fs.readFileSync(path.resolve(sourceDistDir, 'exo.esm.js'), 'utf8').includes('basis/ktx2.worker.js');

  if (bundleUsesBasis && !fs.existsSync(path.resolve(basisSource, 'ktx2.worker.js'))) {
    throw new Error(`[vendor:sync] The ExoJS bundle requires its missing Basis worker at ${basisSource}.`);
  }

  // Older engine packages do not have a Basis runtime. Managed cleanup still
  // removes a previous package's worker before selecting such a package.
  if (fs.existsSync(basisSource)) {
    fs.cpSync(basisSource, path.resolve(flatTargetDir, 'basis'), { recursive: true });
  }

  syncTypings();

  fs.writeFileSync(path.resolve(flatTargetDir, 'module-shims.d.ts'), moduleShims, 'utf8');

  const registry = buildMonacoRegistry('@codexo/exojs', packageRoot, versionId);
  fs.writeFileSync(path.resolve(flatTargetDir, 'monaco-registry.json'), `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

  console.log(`[vendor:sync] Copied ExoJS ESM runtime + declarations from ${sourceDistDir} -> ${flatTargetDir}`);

  // Sync the adapter packages; the runtime modules ship inside the Core tree
  // copied above. Each adapter gets the same Monaco-resolvable treatment as
  // core: copy the ESM tree, rewrite '#'-subpath imports to relative paths
  // (Monaco can't resolve '#'), emit an `esm-typings.json` manifest, and emit a
  // `monaco-registry.json` (virtual package.json + subpath shims for e.g.
  // `/debug`). Without this the playground's TypeScript worker
  // can't resolve `@codexo/exojs-tiled` & co. and every adapter example
  // shows a ts2307 "Cannot find module" error.
  const extensionPackages = ['exojs-tiled', 'exojs-ldtk', 'exojs-aseprite'] as const;

  for (const pkgName of extensionPackages) {
    let pkgRoot: string;

    try {
      const pkgJsonPath = requireFromSite.resolve(`@codexo/${pkgName}/package.json`);
      pkgRoot = path.dirname(pkgJsonPath);
    } catch {
      // Fall back to workspace path.
      pkgRoot = path.resolve(projectRoot, '..', 'packages', pkgName);
    }

    const pkgDist = path.resolve(pkgRoot, 'dist', 'esm');

    if (!fs.existsSync(pkgDist)) {
      // Hard error on purpose. This used to warn-and-skip, which shipped a
      // playground where every extension example failed at runtime with
      // "Cannot find module '@codexo/exojs-...'" - and nobody saw the warning.
      throw new Error(
        `[vendor:sync] Extension package @codexo/${pkgName} dist not found at ${pkgDist}. ` +
          `Build the adapter packages first: pnpm --filter "./packages/*" build`,
      );
    }

    const vendorDir = path.resolve(projectRoot, 'public', 'vendor', pkgName);
    const destDir = path.resolve(vendorDir, 'esm');
    fs.rmSync(vendorDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    const files = collectFiles(pkgDist);

    for (const rel of files) {
      const src = path.resolve(pkgDist, rel);
      const dst = path.resolve(destDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }

    const dtsFiles = collectDeclarationFiles(pkgDist);
    const rewritten = rewriteSubpathImports(destDir, dtsFiles);
    fs.writeFileSync(path.resolve(vendorDir, 'esm-typings.json'), `${JSON.stringify(dtsFiles, null, 2)}\n`, 'utf8');
    const extRegistry = buildMonacoRegistry(`@codexo/${pkgName}`, pkgRoot, versionId);
    fs.writeFileSync(path.resolve(vendorDir, 'monaco-registry.json'), `${JSON.stringify(extRegistry, null, 2)}\n`, 'utf8');

    console.log(
      `[vendor:sync] Copied @codexo/${pkgName} ESM (${files.length} files, ${dtsFiles.length} declarations, ${rewritten} '#'-rewritten) -> vendor/${pkgName}/`,
    );
  }

  syncAssetLibrary();

  const fontDir = path.resolve(projectRoot, 'public', 'vendor', 'fonts');

  fs.mkdirSync(fontDir, { recursive: true });

  for (const [family, weights] of [
    ['space-grotesk', [400, 600]],
    ['jetbrains-mono', [400]],
  ] as const) {
    const packageRoot = path.dirname(requireFromSite.resolve(`@fontsource/${family}/package.json`));

    for (const weight of weights) {
      const name = `${family}-latin-${weight}-normal.woff2`;

      fs.copyFileSync(path.join(packageRoot, 'files', name), path.join(fontDir, name));
    }

    fs.copyFileSync(path.join(packageRoot, 'LICENSE'), path.join(fontDir, `${family}-LICENSE.txt`));
  }
};

syncVendor();
syncProjectPackages(packageRoot);
