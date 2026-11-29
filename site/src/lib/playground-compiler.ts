import { type ImportSpecifier, init, parse } from 'es-module-lexer';

import { PlaygroundCompileError } from './PlaygroundCompileError';
import { validateProjectPath } from './project-files';

export interface PlaygroundSourceFile {
  path: string;
  source: string;
}

/** A complete run snapshot. Source paths stay stable across TypeScript emission. */
export interface PlaygroundExecutionProject {
  entryPath: string;
  modules: Readonly<Record<string, string>>;
  assets: Readonly<Record<string, Blob>>;
  /** Example helpers retain the deployed module location for their bundled resources. */
  sourceBaseUrl?: string;
  /** Self-contained classic Worker / AudioWorklet source strings. */
  workers?: Readonly<Record<string, string>>;
}

export const isProjectSourcePath = (path: string): boolean => /\.(?:tsx?|jsx?)$/i.test(path) && !/\.d\.ts$/i.test(path);

export const projectModuleSpecifier = (path: string): string => `@playground/${encodeURIComponent(path)}`;

export const projectAssetSpecifier = (path: string): string => `@playground-assets/${encodeURIComponent(path)}`;

export const projectWorkerSpecifier = (path: string): string => `@playground-workers/${encodeURIComponent(path)}`;

const normalizeRelativePath = (specifier: string, importer: string): string => {
  const segments = specifier.startsWith('/') ? ['public'] : importer.split('/').slice(0, -1);

  for (const segment of specifier.split('/')) {
    if (!segment || segment === '.') {
      continue;
    }

    if (segment === '..') {
      if (segments.length === 0 || (specifier.startsWith('/') && segments.length === 1)) {
        throw new PlaygroundCompileError(importer, `${specifier} escapes the project.`);
      }

      segments.pop();
    } else {
      segments.push(segment);
    }
  }

  const path = segments.join('/');
  validateProjectPath(path);

  return path;
};

/** Mirrors TypeScript's extension substitution and the project's Vite export aliases. */
export const resolveProjectImport = (specifier: string, importer: string, paths: ReadonlySet<string>): string | null => {
  const alias = specifier.startsWith('@examples/') ? `shared/${specifier.slice('@examples/'.length)}` : null;

  if (alias === null && !specifier.startsWith('.') && !specifier.startsWith('/')) {
    return null;
  }

  if (/[?#]/.test(specifier) || specifier.includes('\\')) {
    throw new PlaygroundCompileError(
      importer,
      `${specifier} is not a supported project import. Use a source module or an asset import with ?url.`,
    );
  }

  const path = alias ?? normalizeRelativePath(specifier, importer);
  const substituted = /\.jsx?$/.test(path) ? [path.replace(/\.jsx?$/, '.ts'), path.replace(/\.jsx?$/, '.tsx')] : [];
  const candidates = [...substituted, path, ...['.ts', '.tsx', '.js', '.jsx'].map(extension => path + extension)];

  for (const extension of ['.ts', '.tsx', '.js', '.jsx']) {
    candidates.push(`${path}/index${extension}`);
  }

  const resolved = candidates.find(candidate => paths.has(candidate));

  if (!resolved) {
    throw new PlaygroundCompileError(importer, `Cannot find project file ${specifier}.`);
  }

  return resolved;
};

interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

const rewriteAssetUrl = (
  source: string,
  reference: ImportSpecifier,
  path: string,
  assets: ReadonlySet<string>,
  sourceBaseUrl?: string,
): SourceEdit | null => {
  // The lexer identifies real import.meta expressions, including ones inside template
  // expressions, so comments and ordinary strings cannot masquerade as URL calls.
  const prefix = /\bnew\s+URL\(\s*((?:"(?:[^"\\]|\\.)*")|(?:'(?:[^'\\]|\\.)*'))\s*,\s*$/.exec(source.slice(0, reference.s));
  const suffix = /^\.url\s*\)/.exec(source.slice(reference.e));

  if (!prefix || !suffix) {
    return null;
  }

  const [literal] = parse(`import ${prefix[1]}`)[0];
  const specifier = literal?.n;

  if (!specifier || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(specifier)) {
    return null;
  }

  let asset: string | null;

  try {
    asset = resolveProjectImport(specifier, path, assets);
  } catch (error) {
    if (sourceBaseUrl) {
      return null;
    }

    throw error;
  }

  if (!asset) {
    throw new PlaygroundCompileError(path, 'Asset URLs must be relative paths or paths below public/.');
  }

  return {
    start: prefix.index,
    end: reference.e + suffix[0].length,
    text: `new URL(import.meta.playgroundAssets[${JSON.stringify(asset)}])`,
  };
};

const rewriteProjectModule = (
  source: string,
  path: string,
  modules: ReadonlySet<string>,
  assets: ReadonlySet<string>,
  sourceBaseUrl?: string,
  workers: ReadonlySet<string> = new Set(),
): string => {
  const [imports] = parse(source, path);
  const edits: SourceEdit[] = [];
  const files = new Set([...modules, ...assets]);

  for (const reference of imports) {
    if (reference.d === -2) {
      const edit = rewriteAssetUrl(source, reference, path, assets, sourceBaseUrl);

      if (edit) {
        edits.push(edit);
      }

      continue;
    }

    if (reference.n === undefined) {
      throw new PlaygroundCompileError(
        path,
        "Dynamic imports need a literal file path in the Playground. Use import('./file') or export to Vite.",
      );
    }

    const urlImport = reference.n.endsWith('?url');
    const workerImport = /\?(?:worker|worklet)$/.test(reference.n);
    let specifier = reference.n;

    if (workerImport) {
      specifier = reference.n.replace(/\?(?:worker|worklet)$/, '');
    } else if (urlImport) {
      specifier = reference.n.slice(0, -4);
    }

    const resolved = resolveProjectImport(specifier, path, files);

    if (resolved === null) {
      continue;
    }

    if (workerImport) {
      if (!workers.has(resolved)) {
        throw new PlaygroundCompileError(path, `The worker module ${reference.n} could not be bundled.`);
      }

      const target = projectWorkerSpecifier(resolved);
      edits.push({ start: reference.s, end: reference.e, text: reference.d >= 0 ? JSON.stringify(target) : target });

      continue;
    }

    if (urlImport && !assets.has(resolved)) {
      throw new PlaygroundCompileError(path, '?url imports must refer to an asset file.');
    }

    const target = assets.has(resolved) ? projectAssetSpecifier(resolved) + (urlImport ? '?url' : '') : projectModuleSpecifier(resolved);
    edits.push({ start: reference.s, end: reference.e, text: reference.d >= 0 ? JSON.stringify(target) : target });
  }

  let output = source;

  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }

  return output;
};

export const prepareProjectExecution = async (
  entryPath: string,
  modules: Readonly<Record<string, string>>,
  assets: Readonly<Record<string, Blob>> = {},
  sourceBaseUrl?: string,
  workers?: Readonly<Record<string, string>>,
): Promise<PlaygroundExecutionProject> => {
  const paths = Object.keys(modules);

  if (!Object.hasOwn(modules, entryPath)) {
    throw new PlaygroundCompileError(entryPath, 'The project entry has no compiled JavaScript.', 'compile');
  }

  for (const path of [...paths, ...Object.keys(assets)]) {
    validateProjectPath(path);
  }

  await init;
  const sourcePaths = new Set(paths);
  const assetPaths = new Set(Object.keys(assets));
  const workerPaths = new Set(Object.keys(workers ?? {}));
  const rewritten = Object.fromEntries(
    paths.map(path => [path, rewriteProjectModule(modules[path], path, sourcePaths, assetPaths, sourceBaseUrl, workerPaths)]),
  );

  return { entryPath, modules: rewritten, assets: { ...assets }, sourceBaseUrl, workers };
};

/** Classic workers have no import map. CommonJS emission lets their local graph share one loader. */
export const bundleProjectWorker = async (
  entryPath: string,
  modules: Readonly<Record<string, string>>,
  emitCommonJs: (path: string) => Promise<string | null>,
): Promise<string> => {
  await init;
  const paths = new Set(Object.keys(modules));
  const dependencies = new Map<string, Record<string, string>>();

  const visit = (path: string): void => {
    if (dependencies.has(path)) {
      return;
    }

    const imports: Record<string, string> = {};
    dependencies.set(path, imports);

    for (const reference of parse(modules[path], path)[0]) {
      if (reference.d === -2 || reference.n === undefined) {
        throw new PlaygroundCompileError(path, 'Classic worker modules need literal imports and cannot use import.meta.');
      }

      const dependency = resolveProjectImport(reference.n, path, paths);

      if (!dependency) {
        throw new PlaygroundCompileError(path, `Worker imports must refer to project source files; ${reference.n} is an external module.`);
      }

      imports[reference.n] = dependency;
      visit(dependency);
    }
  };

  visit(entryPath);
  const factories = await Promise.all(
    [...dependencies].map(async ([path, imports]) => {
      const source = await emitCommonJs(path);

      if (source === null) {
        throw new PlaygroundCompileError(path, 'The compiler could not emit the worker module.', 'compile');
      }

      return `${JSON.stringify(path)}: [function(module, exports, require) {\n${source}\n}, ${JSON.stringify(imports)}]`;
    }),
  );

  return `(function () {\nconst modules = {${factories.join(',\n')}};\nconst cache = Object.create(null);\nconst load = function (id) {\nif (Object.prototype.hasOwnProperty.call(cache, id)) return cache[id].exports;\nconst unit = modules[id];\nif (!unit) throw new Error('Unknown project worker module: ' + id);\nconst module = { exports: {} };\ncache[id] = module;\nunit[0](module, module.exports, function (specifier) {\nif (!Object.prototype.hasOwnProperty.call(unit[1], specifier)) throw new Error('Unknown project worker import: ' + specifier);\nreturn load(unit[1][specifier]);\n});\nreturn module.exports;\n};\nload(${JSON.stringify(entryPath)});\n})();\n`;
};

/** Emits every source before publishing anything; callers also verify their model versions. */
export const compileProjectSources = async (
  entryPath: string,
  files: readonly PlaygroundSourceFile[],
  assets: Readonly<Record<string, Blob>>,
  emit: (file: PlaygroundSourceFile) => Promise<string | null>,
  sourceBaseUrl?: string,
  emitCommonJs?: (file: PlaygroundSourceFile) => Promise<string | null>,
): Promise<PlaygroundExecutionProject> => {
  const sources = files.filter(file => isProjectSourcePath(file.path));
  const modules = await Promise.all(
    sources.map(async file => {
      const output = await emit(file);

      if (output === null) {
        throw new PlaygroundCompileError(file.path, 'The TypeScript compiler could not emit this file. Run again to retry.', 'compile');
      }

      return [file.path, output] as const;
    }),
  );

  const emitted = Object.fromEntries(modules);
  const paths = new Set(Object.keys(emitted));
  const workerEntries = new Set<string>();
  await init;

  for (const [path, source] of modules) {
    for (const reference of parse(source, path)[0]) {
      if (reference.n && /\?(?:worker|worklet)$/.test(reference.n)) {
        const target = resolveProjectImport(reference.n.replace(/\?(?:worker|worklet)$/, ''), path, paths);

        if (!target || !emitCommonJs) {
          throw new PlaygroundCompileError(path, `A compiler for the project worker ${reference.n} is not available.`, 'compile');
        }

        workerEntries.add(target);
      }
    }
  }

  const workers = workerEntries.size
    ? Object.fromEntries(
        await Promise.all(
          [...workerEntries].map(async path => [
            path,
            await bundleProjectWorker(path, emitted, file => emitCommonJs!(sources.find(source => source.path === file)!)),
          ]),
        ),
      )
    : undefined;

  return prepareProjectExecution(entryPath, emitted, assets, sourceBaseUrl, workers);
};
