import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, posix, relative, resolve } from 'node:path';

import {
  assetPatterns,
  type AssetRuleConfig,
  normalizeAssetKey,
  type ResolvedAssetRoot,
  type ResolvedAssetsConfig,
} from './assetConfig.js';
import { type AssetDescription, describeAsset, isAssetProblem } from './assetImports/analyzeAsset.js';
import { isDeclarationOutput } from './assetImports/assetImportModule.js';
import type { AssetImportFormat } from './assetImports/contract.js';
import { createFormatTable, type FormatTable } from './assetImports/formatTable.js';
import { compareText } from './assetImports/schemaText.js';

/** Core formats whose ordinary imports can safely produce passive descriptors. */
export const nativeAssetImports: readonly AssetImportFormat[] = [
  {
    id: 'texture',
    extensions: ['png', 'apng', 'jpg', 'jpeg', 'jpe', 'jfif', 'webp', 'avif', 'avifs', 'jxl', 'gif', 'bmp', 'ico', 'ktx2'],
    runtime: { module: '@codexo/exojs/assets', name: 'TextureAssetType' },
  },
  { id: 'sound', extensions: ['ogg', 'mp3', 'wav', 'm4a', 'aac'], runtime: { module: '@codexo/exojs/assets', name: 'SoundAssetType' } },
];

/** Optional spatial descriptors use the existing native formats; no conversion or runtime import occurs here. */
export const spatialAssetImports: readonly AssetImportFormat[] = [
  {
    id: 'spatial-geometry',
    extensions: ['geometry3d.json'],
    runtime: { module: '@codexo/exojs/rendering/3d', name: 'SpatialGeometryAssetType' },
  },
  {
    id: 'spatial-material',
    extensions: ['material3d.json'],
    runtime: { module: '@codexo/exojs/rendering/3d', name: 'SpatialMaterialAssetType' },
  },
  { id: 'spatial-prefab', extensions: ['spatial.json'], runtime: { module: '@codexo/exojs/rendering/3d', name: 'SpatialPrefabAssetType' } },
];

export interface DiscoveredAsset {
  readonly key: string;
  readonly file: string;
  readonly root: ResolvedAssetRoot;
  readonly relativePath: string;
  readonly sourceBytes: number;
  readonly type: string;
  readonly format: string;
  readonly processor: string;
  readonly options: Readonly<Record<string, unknown>>;
  readonly compression: 'none' | 'deflate-raw' | 'auto';
  readonly encrypt?: boolean;
  readonly dependencies: readonly string[];
  readonly group: string;
  readonly description?: AssetDescription;
}

export interface AssetDiscovery {
  readonly assets: readonly DiscoveredAsset[];
  readonly groups: ReadonlyArray<{
    readonly name: string;
    readonly optional: boolean;
    readonly assets: readonly string[];
    readonly dependencies: readonly string[];
  }>;
}

export const matchesAssetPatterns = (path: string, patterns: readonly string[]): boolean =>
  patterns.some(pattern => posix.matchesGlob(path, pattern));

export const isInsideAssetDirectory = (directory: string, path: string): boolean => {
  const child = relative(directory, path);

  return child === '' || (!child.startsWith('..' + '/') && !child.startsWith('..' + '\\') && child !== '..' && !isAbsolute(child));
};

const remote = (value: string): boolean => /^(?:https?:|data:|blob:)/i.test(value);
const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const walkReferences = (data: unknown, fields: readonly string[], native: boolean, add: (value: unknown) => void): void => {
  const pending: unknown[] = [data];

  // Iterative traversal avoids call-stack exhaustion on deeply nested authored data.
  while (pending.length > 0) {
    const current = pending.pop();

    if (Array.isArray(current)) {
      for (const child of current) {
        pending.push(child);
      }

      continue;
    }

    const item = record(current);

    if (item === undefined) {
      continue;
    }

    for (const field of fields) {
      add(item[field]);
    }

    if (native && typeof item.$type === 'string') {
      add(item.source);
    }

    for (const child of Object.values(item)) {
      if (typeof child === 'object' && child !== null) {
        pending.push(child);
      }
    }
  }
};

const xmlEntities = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

const xmlAttribute = (value: string): string =>
  value.replaceAll(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (match, decimal: string | undefined, hex: string | undefined, named: string | undefined) => {
      if (named !== undefined) {
        return xmlEntities.get(named) ?? match;
      }

      const codePoint = decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16);
      const valid = Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);

      return valid ? String.fromCodePoint(codePoint) : match;
    },
  );

const xmlReferenceAttribute = new Map([
  ['image', 'source'],
  ['tileset', 'source'],
  ['object', 'template'],
]);

/** Tiled XML references live in `source` on images/tilesets and `template` on object instances. */
const xmlDependencies = (text: string): string[] => {
  const found = new Set<string>();
  const markup = text
    .replaceAll(/<!--[\s\S]*?-->/g, '')
    .replaceAll(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replaceAll(/<\?[\s\S]*?\?>/g, '')
    .replaceAll(/<!DOCTYPE[^>]*>/gi, '');

  for (let index = markup.indexOf('<'); index !== -1; index = markup.indexOf('<', index + 1)) {
    let quote: string | undefined;
    let end = index + 1;

    for (; end < markup.length; end++) {
      const character = markup[end];

      if (quote !== undefined) {
        if (character === quote) {
          quote = undefined;
        }
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        break;
      }
    }

    if (end >= markup.length) {
      break;
    }

    const tag = markup.slice(index + 1, end);
    const name = /^([A-Za-z_][\w.-]*)\b/.exec(tag)?.[1];
    const attribute = xmlReferenceAttribute.get(name ?? '');

    if (attribute === undefined) {
      index = end;
      continue;
    }

    const match = new RegExp(`(?:^|\\s)${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
    const value = xmlAttribute(match?.[1] ?? match?.[2] ?? '');

    if (value !== '' && !value.startsWith('data:')) {
      found.add(value);
    }

    index = end;
  }

  return [...found];
};

// Decode once without turning escapes into path structure.
export const localGltfPath = (uri: string, site: string): string => {
  const invalid = (): never => {
    throw new Error(`${site}: expected a relative local glTF URI with valid UTF-8 escapes and literal path separators.`);
  };

  const raw = uri.split('/');
  let segments: string[];

  try {
    segments = raw.map(decodeURIComponent);
  } catch {
    return invalid();
  }

  if (segments.some((value, index) => value !== raw[index] && (value === '.' || value === '..' || value.includes('/')))) {
    return invalid();
  }

  const decoded = segments.join('/');

  if (/^\/|[\\:?#%]|\p{Cc}/u.test(decoded)) {
    return invalid();
  }

  return decoded.normalize('NFC');
};

const structuredDependencies = (key: string, value: unknown): string[] => {
  const found = new Set<string>();

  const add = (path: unknown): void => {
    if (typeof path === 'string' && path !== '' && !path.startsWith('data:')) {
      found.add(path);
    }
  };

  const data = record(value);

  if (data === undefined) {
    return [];
  }

  const name = key.toLowerCase();

  if (/\.(?:gltf|glb)$/.test(name)) {
    for (const field of ['buffers', 'images']) {
      const items = Array.isArray(data[field]) ? (data[field] as unknown[]) : [];

      for (const [index, item] of items.entries()) {
        const uri = record(item)?.uri;

        if (typeof uri === 'string') {
          add(remote(uri) ? uri : localGltfPath(uri, `${key} ${field}[${index}].uri`));
        }
      }
    }
  }

  if (name.endsWith('.spritesheet.json') || name.endsWith('.aseprite.json')) {
    add(record(data.meta)?.image);
  }

  if (name.endsWith('.material3d.json')) {
    add(data.texture);
  }

  if (name.endsWith('.spatial.json')) {
    for (const material of Object.values(record(data.materials) ?? {})) {
      add(record(material)?.texture);
    }
  }

  const tiled = /\.(?:tmj|tsj|tj|world)$/.test(name);
  const ldtk = /\.(?:ldtk|ldtkl)$/.test(name);
  const native = /\.(?:scene|prefab|material|animation|vfx|skeleton)\.json$/.test(name);

  if (tiled) {
    walkReferences(data, ['source', 'image', 'template', 'fileName'], false, add);
  } else if (ldtk) {
    walkReferences(data, ['relPath', 'externalRelPath', 'bgRelPath'], false, add);
  } else if (native) {
    walkReferences(data, [], true, add);
  }

  return [...found];
};

const inferredType = (key: string): string => {
  const extension = key.split('.').pop()?.toLowerCase() ?? '';

  for (const format of nativeAssetImports) {
    if (format.extensions.includes(extension)) {
      return format.id;
    }
  }

  const types: Readonly<Record<string, string>> = {
    json: 'json',
    txt: 'text',
    csv: 'csv',
    xml: 'xml',
    wasm: 'wasm',
    vtt: 'subtitle',
    srt: 'subtitle',
  };

  return types[extension] ?? 'binary';
};

const ruleFor = (key: string, rules: readonly AssetRuleConfig[]): AssetRuleConfig => {
  let result: AssetRuleConfig = { include: '**/*' };

  for (const rule of rules) {
    if (matchesAssetPatterns(key, assetPatterns(rule.include)) && !matchesAssetPatterns(key, assetPatterns(rule.exclude))) {
      result = {
        ...result,
        ...rule,
        options: { ...result.options, ...rule.options },
        dependencies: [...(result.dependencies ?? []), ...(rule.dependencies ?? [])],
      };
    }
  }

  return result;
};

interface Candidate {
  readonly key: string;
  readonly file: string;
  readonly root: ResolvedAssetRoot;
  readonly relativePath: string;
  readonly included: boolean;
  readonly sourceBytes: number;
}

const CORE_RUNTIME_TYPES: Readonly<Record<string, string>> = {
  texture: 'TextureAssetType',
  sound: 'SoundAssetType',
  music: 'MusicAssetType',
  audioStream: 'AudioStreamAssetType',
  binary: 'BinaryAssetType',
  text: 'TextAssetType',
  json: 'JsonAssetType',
  xml: 'XmlAssetType',
  csv: 'CsvAssetType',
  wasm: 'WasmAssetType',
  subtitle: 'SubtitleAssetType',
  image: 'ImageAssetType',
  svg: 'SvgAssetType',
  video: 'VideoAssetType',
};

const describeExplicitType = (
  description: AssetDescription | undefined,
  type: string | undefined,
  table: FormatTable,
  path: string,
): AssetDescription | undefined => {
  const entry = description?.entries.find(value => value.exportName === undefined);

  if (description === undefined || type === undefined || entry === undefined || entry.format.id === type) {
    return description;
  }

  const nativeName = CORE_RUNTIME_TYPES[type];
  const supplied = table.formats.find(format => format.id === type && format.exportName === undefined);
  const format: AssetImportFormat | undefined =
    supplied ??
    (nativeName === undefined
      ? undefined
      : { id: type, extensions: entry.format.extensions, runtime: { module: '@codexo/exojs/assets', name: nativeName } });

  if (format === undefined) {
    throw new Error(
      `Typed asset "${path}" overrides its type with "${type}". Supply that type's AssetImportFormat so generated descriptors can identify it.`,
    );
  }

  return {
    ...description,
    entries: description.entries.map(value =>
      value.exportName === undefined ? { format, exportName: undefined, source: path, options: {}, schema: undefined } : value,
    ),
  };
};

const collectCandidates = (
  config: ResolvedAssetsConfig,
): { readonly candidates: ReadonlyMap<string, Candidate>; readonly physical: ReadonlyMap<string, Candidate> } => {
  const candidates = new Map<string, Candidate>();
  const physical = new Map<string, Candidate>();
  const portable = new Map<string, string>();
  const generated =
    config.types === false ? [] : [config.types.out, config.types.catalog].filter((path): path is string => path !== undefined);

  for (const root of config.roots) {
    if (!statSync(root.root).isDirectory()) {
      throw new Error(`Asset root "${root.root}" is not a directory.`);
    }

    const rootReal = realpathSync(root.root);

    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name))) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') {
          continue;
        }

        const file = resolve(directory, entry.name);

        if (
          generated.includes(file) ||
          isDeclarationOutput(file) ||
          isInsideAssetDirectory(config.output, file) ||
          (config.cache !== false && isInsideAssetDirectory(config.cache, file))
        ) {
          continue;
        }

        if (entry.isSymbolicLink() || lstatSync(file).isSymbolicLink()) {
          throw new Error(
            `Symbolic links are not traversed by asset discovery: "${file}". Configure the target as another explicit asset root.`,
          );
        }

        if (entry.isDirectory()) {
          visit(file);
          continue;
        }

        if (!entry.isFile()) {
          continue;
        }

        const relativePath = relative(root.root, file).replaceAll('\\', '/');
        const key = normalizeAssetKey(root.prefix === '' ? relativePath : `${root.prefix}/${relativePath}`);
        const caseKey = key.toLowerCase();
        const previous = portable.get(caseKey);

        if (previous !== undefined) {
          throw new Error(
            `Asset identity collision between "${previous}" and "${key}". Logical keys are case-sensitive but must also be portable across case-insensitive filesystems.`,
          );
        }

        portable.set(caseKey, key);

        const included =
          matchesAssetPatterns(relativePath, root.include) &&
          !matchesAssetPatterns(relativePath, root.exclude) &&
          matchesAssetPatterns(key, config.include) &&
          !matchesAssetPatterns(key, config.exclude);
        const candidate: Candidate = { key, file, root, relativePath, included, sourceBytes: statSync(file).size };
        const canonicalFile = resolve(rootReal, relativePath);

        if (physical.has(canonicalFile)) {
          throw new Error(`The same source file belongs to multiple roots: "${file}". Give each source one canonical logical identity.`);
        }

        candidates.set(key, candidate);
        physical.set(canonicalFile, candidate);
      }
    };

    visit(root.root);
  }

  return { candidates, physical };
};

const textDecoder = new TextDecoder('utf-8', { fatal: true });

const inspectDependencies = (candidate: Candidate, settings: AssetRuleConfig, config: ResolvedAssetsConfig): string[] => {
  const { key, file, sourceBytes } = candidate;

  if (/\.glb$/i.test(key) && settings.processor === 'gltf') {
    const fd = openSync(file, 'r');

    try {
      const header = Buffer.alloc(20);

      if (readSync(fd, header) !== 20 || header.readUInt32LE(0) !== 0x46546c67 || header.readUInt32LE(16) !== 0x4e4f534a) {
        throw new Error(`Invalid GLB header: ${key}`);
      }

      const size = header.readUInt32LE(12);

      if (size > Math.min(config.maxSourceBytes, 32 * 1024 * 1024, sourceBytes - 20)) {
        throw new Error(`Invalid or oversized GLB JSON chunk: ${key}`);
      }

      const bytes = Buffer.alloc(size);

      if (readSync(fd, bytes) !== size) {
        throw new Error(`Truncated GLB: ${key}`);
      }

      return structuredDependencies(key, JSON.parse(textDecoder.decode(bytes)) as unknown);
    } finally {
      closeSync(fd);
    }
  }

  const xmlMetadata = /\.(?:tmx|tsx|tx)$/i.test(key);
  const jsonMetadata =
    /\.(?:(?:spritesheet|aseprite|material3d|spatial|scene|prefab|material|animation|vfx|skeleton)\.json|gltf|tmj|tsj|tj|world|ldtk|ldtkl)$/i.test(
      key,
    );

  if (!jsonMetadata && !xmlMetadata) {
    return [];
  }

  if (sourceBytes > Math.min(config.maxSourceBytes, (settings.processor === 'gltf' ? 32 : 16) * 1024 * 1024)) {
    if (settings.dependencies === undefined) {
      throw new Error(
        `Asset "${key}" exceeds the 16 MiB dependency metadata limit. Supply explicit dependencies in its rule, or split the structured asset.`,
      );
    }

    return [];
  }

  if (xmlMetadata) {
    return xmlDependencies(readFileSync(file, 'utf8'));
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(textDecoder.decode(readFileSync(file))) as unknown;
  } catch (error: unknown) {
    throw new Error(`Cannot inspect JSON asset "${key}".`, { cause: error });
  }

  return structuredDependencies(key, parsed);
};

const describeCandidate = (
  candidate: Candidate,
  config: ResolvedAssetsConfig,
  table: FormatTable,
  candidates: ReadonlyMap<string, Candidate>,
  physical: ReadonlyMap<string, Candidate>,
): DiscoveredAsset => {
  const { key, root, relativePath } = candidate;
  const settings = ruleFor(key, config.rules);
  const dependencies = new Set<string>();

  const addLogicalDependency = (reference: string): void => {
    if (remote(reference)) {
      dependencies.add(reference);

      return;
    }

    const dependency = normalizeAssetKey(posix.normalize(posix.join(posix.dirname(key), reference)));
    const located = candidates.get(dependency);

    if (settings.processor === 'gltf' && ruleFor(dependency, config.rules).processor === 'ktx2') {
      throw new Error(`External glTF image ${dependency} must remain in its authored format. Exclude it from standalone KTX2 rules.`);
    }

    if (located?.included !== true) {
      throw new Error(
        `Asset "${key}" requires "${dependency}", which ${located === undefined ? 'is not in a configured root' : 'is excluded'}. Include the dependency explicitly.`,
      );
    }

    if (dependency !== key) {
      dependencies.add(dependency);
    }
  };

  for (const dependency of [...(settings.dependencies ?? []), ...inspectDependencies(candidate, settings, config)]) {
    addLogicalDependency(dependency);
  }

  const description = describeAsset(table, relativePath, {
    exists: path => {
      const found = physical.get(resolve(realpathSync(root.root), path));

      return found !== undefined;
    },
    read: path => {
      const target = resolve(root.root, path);

      if (statSync(target).size > Math.min(config.maxSourceBytes, 16 * 1024 * 1024)) {
        throw new Error(`Asset analysis exceeds the metadata size limit: "${target}".`);
      }

      return textDecoder.decode(readFileSync(target));
    },
    bytes: path => {
      const target = resolve(root.root, path);

      if (statSync(target).size > config.maxSourceBytes) {
        throw new Error(`Asset analysis exceeds maxSourceBytes: "${target}".`);
      }

      return readFileSync(target);
    },
  });

  if (description === undefined) {
    return representation(candidate, settings, undefined, dependencies, config);
  }

  if (isAssetProblem(description)) {
    throw new Error(`${key}: ${description.reason}`);
  }

  const analyzedPaths = [
    ...description.dependencies,
    ...description.entries.flatMap(entry => [entry.source, ...Object.values(entry.options)]),
  ];

  for (const path of analyzedPaths) {
    if (remote(path)) {
      continue;
    }

    const dependency = physical.get(resolve(realpathSync(root.root), path));

    if (dependency?.included !== true) {
      throw new Error(`Asset "${key}" references "${path}", which is outside the configured roots or excluded.`);
    }

    if (dependency.key !== key) {
      dependencies.add(dependency.key);
    }
  }

  return representation(candidate, settings, describeExplicitType(description, settings.type, table, relativePath), dependencies, config);
};

const representation = (
  candidate: Candidate,
  settings: AssetRuleConfig,
  description: AssetDescription | undefined,
  dependencies: ReadonlySet<string>,
  config: ResolvedAssetsConfig,
): DiscoveredAsset => {
  const { key, file, root, relativePath, sourceBytes } = candidate;
  const matches = config.groups.filter(
    group => matchesAssetPatterns(key, assetPatterns(group.include)) && !matchesAssetPatterns(key, assetPatterns(group.exclude)),
  );

  if (matches.length > 1) {
    throw new Error(`Asset "${key}" belongs to overlapping groups: ${matches.map(group => group.name).join(', ')}.`);
  }

  const defaultEntry = description?.entries.find(entry => entry.exportName === undefined && entry.source === relativePath);

  let processorDefaultType: string | undefined;

  if (settings.processor === 'gltf') {
    processorDefaultType = 'spatial-gltf';
  } else if (settings.processor === 'fbx') {
    processorDefaultType = 'spatial-fbx';
  }

  return {
    key,
    file,
    root,
    relativePath,
    sourceBytes,
    type: settings.type ?? defaultEntry?.format.id ?? processorDefaultType ?? inferredType(key),
    format: settings.format ?? (posix.extname(key).slice(1).toLowerCase() || 'bin'),
    processor: settings.processor ?? 'copy',
    options: settings.options ?? {},
    compression: settings.compression ?? 'auto',
    ...(settings.encrypt === undefined ? {} : { encrypt: settings.encrypt }),
    dependencies: [...dependencies].sort(compareText),
    group: matches[0]?.name ?? 'base',
    ...(description === undefined ? {} : { description }),
  };
};

/** Discover all configured roots conservatively, validate identities and known dependency inclusion. */
export const discoverAssets = (
  config: ResolvedAssetsConfig,
  formats: readonly AssetImportFormat[] = nativeAssetImports,
): AssetDiscovery => {
  const table = createFormatTable(formats);
  const { candidates, physical } = collectCandidates(config);
  const assets = [...candidates.values()]
    .filter(candidate => candidate.included)
    .sort((a, b) => compareText(a.key, b.key))
    .map(candidate => describeCandidate(candidate, config, table, candidates, physical));

  const groupOf = new Map(assets.map(asset => [asset.key, asset.group]));
  const groupNames = [...new Set([...config.groups.map(group => group.name), ...assets.map(asset => asset.group)])].sort(compareText);

  return {
    assets,
    groups: groupNames.map(name => {
      const members = assets.filter(asset => asset.group === name);
      const dependencies = new Set(
        members
          .flatMap(asset => asset.dependencies)
          .map(key => groupOf.get(key))
          .filter((group): group is string => group !== undefined && group !== name),
      );

      return {
        name,
        optional: config.groups.find(group => group.name === name)?.optional ?? false,
        assets: members.map(asset => asset.key),
        dependencies: [...dependencies].sort(compareText),
      };
    }),
  };
};
