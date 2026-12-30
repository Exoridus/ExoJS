import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A glob or a list of globs. Matching is case-sensitive, with `/` separators. */
export type AssetPatterns = string | readonly string[];

/** A filesystem root and its independent logical namespace. */
export interface AssetRootConfig {
  readonly root: string;
  readonly prefix?: string;
  /** Root-relative patterns. Everything is included by default. */
  readonly include?: AssetPatterns;
  readonly exclude?: AssetPatterns;
}

/** Settings applied in declaration order to matching logical keys. */
export interface AssetRuleConfig {
  readonly include: AssetPatterns;
  readonly exclude?: AssetPatterns;
  /** `copy` (default), `json`, `gltf`, `ktx2`, or an explicitly supplied processor id. */
  readonly processor?: string;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly type?: string;
  readonly format?: string;
  /** Logical dependencies relative to this asset, or absolute HTTP(S) URLs. */
  readonly dependencies?: readonly string[];
  readonly compression?: 'none' | 'deflate-raw' | 'auto';
  /** Override payload protection for this asset when a build supplies an encryption key. */
  readonly encrypt?: boolean;
}

/** One independently mountable content group. Overlapping groups are rejected. */
export interface AssetGroupConfig {
  readonly name: string;
  readonly include: AssetPatterns;
  readonly exclude?: AssetPatterns;
  readonly optional?: boolean;
}

/** Public packaging decisions; keys and other secrets are supplied separately. */
export interface AssetPackagingConfig {
  readonly compression?: 'none' | 'deflate-raw' | 'auto';
  readonly layout?: 'compact' | 'patch';
  readonly blockSize?: number;
  readonly alignment?: number;
  readonly domain?: string;
}

/** Generated project path definitions and optional import declarations/catalog. */
export interface AssetTypesConfig {
  /** Project-relative path, default `.exo/assets.d.ts`. Include it in tsconfig. */
  readonly out?: string;
  readonly strict?: boolean;
  /** Write declarations beside assets for ordinary relative imports. Default true. */
  readonly declarations?: boolean;
  /** Optional project-relative module of passive descriptors and dependencies. */
  readonly catalog?: string;
}

export interface AssetBudgets {
  readonly cookedBytes?: number;
  readonly estimatedGpuBytes?: number;
  readonly triangles?: number;
}

const resolveBudgets = (value: AssetBudgets | undefined): AssetBudgets => {
  if (value === undefined) {
    return {};
  }

  const record = object(value, 'assets.budgets');
  keys(record, ['cookedBytes', 'estimatedGpuBytes', 'triangles'], 'assets.budgets');

  for (const [key, limit] of Object.entries(record)) {
    integer(limit, 0, 0, Number.MAX_SAFE_INTEGER, `assets.budgets.${key}`);
  }

  return value;
};

/** A target changes representations while preserving logical identity. */
export interface AssetTargetConfig {
  readonly budgets?: AssetBudgets;
  /** Appended after common rules, so target rules take precedence. */
  readonly rules?: readonly AssetRuleConfig[];
  readonly output?: string;
  readonly pack?: boolean | AssetPackagingConfig;
}

/** The canonical asset configuration shared by build tools and the CLI. */
export interface AssetsConfig {
  readonly budgets?: AssetBudgets;
  /** Shorthand for one root. Defaults to `./assets`. Mutually exclusive with roots. */
  readonly root?: string;
  readonly roots?: readonly AssetRootConfig[];
  /** Logical-key patterns, after applying each root's prefix. */
  readonly include?: AssetPatterns;
  readonly exclude?: AssetPatterns;
  readonly rules?: readonly AssetRuleConfig[];
  readonly groups?: readonly AssetGroupConfig[];
  /** Defaults to `./dist/assets`; named targets default to a subdirectory. */
  readonly output?: string;
  /** One `base.exopack` by default, plus any explicitly configured groups. */
  readonly pack?: boolean | AssetPackagingConfig;
  readonly types?: boolean | AssetTypesConfig;
  /** Content-verified cooking cache; default `.exo/cache/assets`. */
  readonly cache?: boolean | string;
  readonly targets?: Readonly<Record<string, AssetTargetConfig>>;
  /** Bounded parallel hashing/cooking. Default 4, range 1..64. */
  readonly concurrency?: number;
  /** Limit on a processor's in-memory source read. Default 256 MiB. Copying streams. */
  readonly maxSourceBytes?: number;
}

export interface ExoProjectConfig {
  readonly assets?: AssetsConfig;
}

/** Preserve inference while checking project configuration at its declaration. */
export const defineConfig = <const T extends ExoProjectConfig>(config: T): T => config;

export interface ResolvedAssetRoot {
  readonly root: string;
  readonly prefix: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export interface ResolvedAssetsConfig {
  readonly budgets: AssetBudgets;
  readonly projectRoot: string;
  readonly roots: readonly ResolvedAssetRoot[];
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly rules: readonly AssetRuleConfig[];
  readonly groups: readonly AssetGroupConfig[];
  readonly output: string;
  readonly pack: false | AssetPackagingConfig;
  readonly types: false | (Required<Pick<AssetTypesConfig, 'out' | 'strict' | 'declarations'>> & Pick<AssetTypesConfig, 'catalog'>);
  readonly cache: false | string;
  readonly target: string;
  readonly concurrency: number;
  readonly maxSourceBytes: number;
}

const object = (value: unknown, label: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }

  return value as Record<string, unknown>;
};

const keys = (value: Record<string, unknown>, allowed: readonly string[], label: string): void => {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`Unknown ${label} option "${key}".`);
    }
  }
};

const string = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new TypeError(`${label} must be a non-empty string without NUL characters.`);
  }

  return value;
};

const isList = (value: unknown): boolean => Array.isArray(value);

export const assetPatterns = (value: AssetPatterns | undefined, fallback: readonly string[] = []): readonly string[] => {
  const resolved = value ?? fallback;
  const patterns = typeof resolved === 'string' ? [resolved] : resolved;

  if (!isList(patterns) || patterns.some(pattern => typeof pattern !== 'string' || pattern === '' || pattern.includes('\\'))) {
    throw new TypeError('Asset patterns must be non-empty strings using / separators.');
  }

  return patterns;
};

/** A portable, case-sensitive logical key, normalized to NFC with no traversal. */
export const normalizeAssetKey = (value: string): string => {
  if (typeof value !== 'string' || value === '' || value.startsWith('/') || /^[A-Za-z]:/.test(value) || /[\0\\?#]/.test(value)) {
    throw new TypeError(`Invalid logical asset key "${String(value)}".`);
  }

  const normalized = value.normalize('NFC');
  const segments = normalized.split('/');

  if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || /\p{Cc}/u.test(segment))) {
    throw new TypeError(`Logical asset key "${value}" contains an empty segment, traversal, or control character.`);
  }

  return normalized;
};

const integer = (value: unknown, fallback: number, min: number, max: number, label: string): number => {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`${label} must be an integer from ${min} to ${max}.`);
  }

  return value;
};

const packaging = (value: boolean | AssetPackagingConfig | undefined): false | AssetPackagingConfig => {
  if (value === false) {
    return false;
  }

  const settings = value === undefined || value === true ? {} : object(value, 'assets.pack');

  keys(settings, ['compression', 'layout', 'blockSize', 'alignment', 'domain'], 'assets.pack');

  if (
    settings.compression !== undefined &&
    (typeof settings.compression !== 'string' || !['none', 'deflate-raw', 'auto'].includes(settings.compression))
  ) {
    throw new TypeError('assets.pack.compression must be none, deflate-raw, or auto.');
  }

  if (settings.layout !== undefined && (typeof settings.layout !== 'string' || !['compact', 'patch'].includes(settings.layout))) {
    throw new TypeError('assets.pack.layout must be compact or patch.');
  }

  if (settings.blockSize !== undefined) {
    integer(settings.blockSize, 0, 4096, 64 * 1024 * 1024, 'assets.pack.blockSize');
  }

  if (settings.alignment !== undefined) {
    const alignment = integer(settings.alignment, 0, 1, 16 * 1024 * 1024, 'assets.pack.alignment');

    if ((alignment & (alignment - 1)) !== 0) {
      throw new TypeError('assets.pack.alignment must be a power of two.');
    }
  }

  if (settings.domain !== undefined) {
    string(settings.domain, 'assets.pack.domain');
  }

  return settings;
};

const rules = (value: readonly AssetRuleConfig[] | undefined): readonly AssetRuleConfig[] => {
  if (value === undefined) {
    return [];
  }

  if (!isList(value)) {
    throw new TypeError('assets.rules must be an array.');
  }

  return value.map((rule, index) => {
    const label = `assets.rules[${index}]`;
    const record = object(rule, label);

    keys(record, ['include', 'exclude', 'processor', 'options', 'type', 'format', 'dependencies', 'compression', 'encrypt'], label);

    if (assetPatterns(rule.include).length === 0) {
      throw new TypeError(`${label}.include needs at least one pattern.`);
    }

    assetPatterns(rule.exclude);

    for (const field of ['processor', 'type', 'format'] as const) {
      if (rule[field] !== undefined) {
        string(rule[field], `${label}.${field}`);
      }
    }

    if (rule.options !== undefined) {
      object(rule.options, `${label}.options`);
    }

    if (
      rule.dependencies !== undefined &&
      (!Array.isArray(rule.dependencies) || rule.dependencies.some((path: unknown) => typeof path !== 'string'))
    ) {
      throw new TypeError(`${label}.dependencies must be an array of paths.`);
    }

    if (rule.compression !== undefined) {
      packaging({ compression: rule.compression });
    }

    if (rule.encrypt !== undefined && typeof rule.encrypt !== 'boolean') {
      throw new TypeError(`${label}.encrypt must be a boolean.`);
    }

    return rule;
  });
};

const resolveRoots = (assets: AssetsConfig, projectRoot: string): ResolvedAssetRoot[] => {
  if (assets.root !== undefined && assets.roots !== undefined) {
    throw new TypeError('Configure assets.root or assets.roots, not both.');
  }

  const roots = assets.roots ?? [{ root: assets.root ?? './assets' }];

  if (!isList(roots) || roots.length === 0) {
    throw new TypeError('assets.roots must be a non-empty array.');
  }

  return roots.map((root, index): ResolvedAssetRoot => {
    const label = `assets.roots[${index}]`;

    keys(object(root, label), ['root', 'prefix', 'include', 'exclude'], label);

    return {
      root: resolve(projectRoot, string(root.root, `${label}.root`)),
      prefix: root.prefix === undefined || root.prefix === '' ? '' : normalizeAssetKey(root.prefix),
      include: assetPatterns(root.include, ['**/*']),
      exclude: assetPatterns(root.exclude),
    };
  });
};

const resolveGroups = (value: readonly AssetGroupConfig[] | undefined): readonly AssetGroupConfig[] => {
  const groups = value ?? [];
  const names = new Set<string>();

  if (!isList(groups)) {
    throw new TypeError('assets.groups must be an array.');
  }

  for (const group of groups) {
    keys(object(group, 'asset group'), ['name', 'include', 'exclude', 'optional'], 'asset group');

    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(group.name) || names.has(group.name)) {
      throw new TypeError(`Asset group "${group.name}" needs a unique portable name (letters, digits, _ and -).`);
    }

    names.add(group.name);

    if (assetPatterns(group.include).length === 0) {
      throw new TypeError(`Asset group "${group.name}" needs at least one include pattern.`);
    }

    if (group.optional !== undefined && typeof group.optional !== 'boolean') {
      throw new TypeError(`Asset group "${group.name}" optional must be a boolean.`);
    }

    assetPatterns(group.exclude);
  }

  return groups;
};

const resolveTypes = (value: boolean | AssetTypesConfig | undefined, projectRoot: string): ResolvedAssetsConfig['types'] => {
  if (value === false) {
    return false;
  }

  const settings = value === undefined || value === true ? {} : (object(value, 'assets.types') as AssetTypesConfig);

  keys(settings as Record<string, unknown>, ['out', 'strict', 'declarations', 'catalog'], 'assets.types');

  for (const field of ['strict', 'declarations'] as const) {
    if (settings[field] !== undefined && typeof settings[field] !== 'boolean') {
      throw new TypeError(`assets.types.${field} must be a boolean.`);
    }
  }

  return {
    out: resolve(projectRoot, settings.out === undefined ? '.exo/assets.d.ts' : string(settings.out, 'assets.types.out')),
    strict: settings.strict ?? false,
    declarations: settings.declarations ?? true,
    ...(settings.catalog === undefined ? {} : { catalog: resolve(projectRoot, string(settings.catalog, 'assets.types.catalog')) }),
  };
};

const resolveTarget = (assets: AssetsConfig, target: string): AssetTargetConfig | undefined => {
  if (assets.targets !== undefined) {
    object(assets.targets, 'assets.targets');

    for (const [name, settings] of Object.entries(assets.targets)) {
      normalizeAssetKey(name);
      keys(object(settings, `assets.targets.${name}`), ['rules', 'output', 'pack', 'budgets'], `assets.targets.${name}`);
    }
  }

  const selected = target === 'default' ? undefined : assets.targets?.[target];

  if (target !== 'default' && selected === undefined) {
    throw new TypeError(`Unknown asset build target "${target}".`);
  }

  return selected;
};

const resolveCache = (value: boolean | string | undefined, projectRoot: string): string | false => {
  if (value === false) {
    return false;
  }

  if (value !== undefined && value !== true && typeof value !== 'string') {
    throw new TypeError('assets.cache must be a path or a boolean.');
  }

  return resolve(projectRoot, typeof value === 'string' ? string(value, 'assets.cache') : '.exo/cache/assets');
};

/** Validate once and resolve filesystem paths independently from logical namespaces. */
export const resolveAssetConfig = (config: ExoProjectConfig, projectRoot = process.cwd(), target = 'default'): ResolvedAssetsConfig => {
  const project = object(config, 'project config');
  const assets = object(project.assets ?? {}, 'assets') as AssetsConfig;

  keys(
    assets as Record<string, unknown>,
    [
      'root',
      'roots',
      'include',
      'exclude',
      'rules',
      'groups',
      'output',
      'pack',
      'types',
      'cache',
      'targets',
      'budgets',
      'concurrency',
      'maxSourceBytes',
    ],
    'assets',
  );

  const projectDirectory = resolve(projectRoot);
  const targetConfig = resolveTarget(assets, target);
  const output = targetConfig?.output ?? assets.output ?? './dist/assets';
  const namedOutput = target !== 'default' && targetConfig?.output === undefined ? `${output}/${normalizeAssetKey(target)}` : output;

  return {
    projectRoot: projectDirectory,
    budgets: { ...resolveBudgets(assets.budgets), ...resolveBudgets(targetConfig?.budgets) },
    roots: resolveRoots(assets, projectDirectory),
    include: assetPatterns(assets.include, ['**/*']),
    exclude: assetPatterns(assets.exclude),
    rules: [...rules(assets.rules), ...rules(targetConfig?.rules)],
    groups: resolveGroups(assets.groups),
    output: resolve(projectDirectory, string(namedOutput, 'assets.output')),
    pack: packaging(targetConfig?.pack ?? assets.pack),
    types: resolveTypes(assets.types, projectDirectory),
    cache: resolveCache(assets.cache, projectDirectory),
    target,
    concurrency: integer(assets.concurrency, 4, 1, 64, 'assets.concurrency'),
    maxSourceBytes: integer(assets.maxSourceBytes, 256 * 1024 * 1024, 1, 2 ** 32, 'assets.maxSourceBytes'),
  };
};

export interface LoadedProjectConfig {
  readonly config: ExoProjectConfig;
  readonly path: string;
  readonly projectRoot: string;
}

const CONFIG_NAMES = [
  'exo.config.ts',
  'exo.config.mts',
  'exo.config.js',
  'exo.config.mjs',
  'exo.config.json',
  'exopack.config.ts',
  'exopack.config.json',
];

/** Load the same canonical model from an explicit file or one unambiguous project config. */
export const loadProjectConfig = async (directory = process.cwd(), explicitPath?: string): Promise<LoadedProjectConfig> => {
  const projectRoot = resolve(directory);
  const candidates =
    explicitPath === undefined
      ? CONFIG_NAMES.map(name => resolve(projectRoot, name)).filter(existsSync)
      : [resolve(projectRoot, explicitPath)];

  if (candidates.length !== 1) {
    throw new Error(
      candidates.length === 0
        ? 'No asset configuration found. Run `exo assets init` or pass --config <file>.'
        : `Multiple project configurations found: ${candidates.map(path => path.slice(projectRoot.length + 1)).join(', ')}. Pass --config explicitly.`,
    );
  }

  const path = candidates[0];

  if (path === undefined) {
    throw new Error('No project configuration selected.');
  }

  let config: unknown;

  if (path.endsWith('.json')) {
    config = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } else {
    const imported = (await import(`${pathToFileURL(path).href}?version=${statSync(path).mtimeMs}`)) as { default?: unknown };

    config = imported.default;
  }

  const result = object(config, 'project configuration');

  if (!('assets' in result)) {
    throw new TypeError('Project configuration must export { assets: { ... } }. Standalone ExoPack configurations use the same model.');
  }

  const configRoot = isAbsolute(path) ? dirname(path) : projectRoot;

  resolveAssetConfig(result, configRoot);

  return { config: result, path, projectRoot: configRoot };
};
