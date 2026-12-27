import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

import type { ResolvedAssetsConfig } from '../assetConfig.js';
import type { AssetDiscovery, DiscoveredAsset } from '../assetDiscovery.js';
import type { AssetDescription, AssetDescriptorEntry } from './analyzeAsset.js';
import { assetPathForDeclaration, DECLARATION_HEADER, declarationPathFor, renderAssetDeclaration } from './assetImportModule.js';
import { descriptorType, descriptorValue } from './descriptorText.js';
import { ImportSet, quote, renderSchemaDeclaration } from './schemaText.js';

/** Remap analyzer filesystem-relative references into canonical logical keys. */
export const logicalAssetDescription = (
  asset: DiscoveredAsset,
  assets: readonly DiscoveredAsset[],
  knownKeys?: ReadonlyMap<string, string>,
): AssetDescription | undefined => {
  if (asset.description === undefined) {
    return undefined;
  }

  const keys = knownKeys ?? new Map(assets.map(entry => [entry.file, entry.key]));
  const keyFor = (path: string): string => keys.get(resolve(asset.root.root, path)) ?? path;

  return {
    ...asset.description,
    path: asset.key,
    dependencies: asset.dependencies,
    entries: asset.description.entries.map(entry => ({
      ...entry,
      source: keyFor(entry.source),
      options: Object.fromEntries(Object.entries(entry.options).map(([name, path]) => [name, keyFor(path)])),
    })),
  };
};

export interface ProjectAssetDefinitions {
  readonly declarations: string;
  readonly catalog: string;
  readonly imports: ReadonlyMap<string, string>;
}

const catalogEntry = (key: string, entry: AssetDescriptorEntry, index: number, imports: ImportSet, schemas: string[]): string => {
  imports.add(entry.format.runtime, false);

  let schema: string | undefined;

  if (entry.schema !== undefined && entry.format.resource !== undefined) {
    schema = `AssetSchema${index}`;
    schemas.push(renderSchemaDeclaration(schema, entry.schema, imports));
  }

  const value = `Object.freeze(${descriptorValue(entry, entry.format.runtime.name)} as const)`;
  const typed = schema === undefined ? value : `${value} as ${descriptorType(entry, schema, imports)}`;

  return `  ${quote(key)}: ${typed},`;
};

/** Flat mapped declarations grow linearly in asset count; ordinary imports stay passive. */
export const renderProjectAssetDefinitions = (discovery: AssetDiscovery, strict = false): ProjectAssetDefinitions => {
  const imports = new ImportSet();
  const catalogImports = new ImportSet();
  const types: string[] = [];
  const paths: string[] = [];
  const catalog: string[] = [];
  const schemas: string[] = [];
  const catalogSchemas: string[] = [];
  const declarations = new Map<string, string>();
  const resources = new Map<string, string>();
  const fileKeys = new Map(discovery.assets.map(asset => [asset.file, asset.key]));

  imports.add({ module: '@codexo/exojs/assets', name: 'AssetDescriptorResource' }, true);

  for (const [index, asset] of discovery.assets.entries()) {
    const description =
      asset.description === undefined
        ? undefined
        : {
            ...asset.description,
            path: asset.key,
            dependencies: asset.dependencies,
            entries: asset.description.entries.map(entry => ({
              ...entry,
              source: fileKeys.get(resolve(asset.root.root, entry.source)) ?? entry.source,
              options: Object.fromEntries(
                Object.entries(entry.options).map(([name, path]) => [name, fileKeys.get(resolve(asset.root.root, path)) ?? path]),
              ),
            })),
          };

    if (description !== undefined) {
      declarations.set(declarationPathFor(asset.file), renderAssetDeclaration(description));
    }

    const defaultEntry = description?.entries.find(entry => entry.exportName === undefined);
    const pathEntry = defaultEntry?.source === asset.key ? defaultEntry : undefined;
    let resource: string;

    if (pathEntry !== undefined) {
      imports.add(pathEntry.format.runtime, true);

      let schema: string | undefined;

      if (pathEntry.schema !== undefined && pathEntry.format.resource !== undefined) {
        schema = `AssetSchema${index}`;
        schemas.push(renderSchemaDeclaration(schema, pathEntry.schema, imports));
      }

      resource =
        schema === undefined
          ? `AssetDescriptorResource<{ type: typeof ${pathEntry.format.runtime.name} }>`
          : `AssetDescriptorResource<${descriptorType(pathEntry, schema, imports)}>`;
    } else {
      resource = `AssetDescriptorResource<{ type: ${quote(asset.type)} }>`;
    }

    let alias = resources.get(resource);

    if (alias === undefined) {
      alias = `AssetResource${resources.size}`;
      resources.set(resource, alias);
      types.push(`type ${alias} = ${resource};`);
    }

    paths.push(`    ${quote(asset.key)}: ${alias};`);

    if (defaultEntry === undefined) {
      catalog.push(`  ${quote(asset.key)}: Object.freeze({ type: ${quote(asset.type)}, source: ${quote(asset.key)} } as const),`);
    } else {
      catalog.push(catalogEntry(asset.key, defaultEntry, index, catalogImports, catalogSchemas));
    }
  }

  const dependencies = discovery.assets
    .filter(asset => asset.dependencies.length > 0)
    .map(asset => `  ${quote(asset.key)}: ${JSON.stringify(asset.dependencies)} as const,`);

  return {
    declarations: [
      DECLARATION_HEADER,
      ...imports.render(),
      '',
      ...schemas,
      ...types,
      '',
      "declare module '@codexo/exojs/assets' {",
      '  interface ProjectAssetMap {',
      ...paths,
      '  }',
      ...(strict ? ['  interface ProjectAssetOptions {', '    strictPaths: true;', '  }'] : []),
      '}',
      '',
      'export {};',
      '',
    ].join('\n'),
    catalog: [
      DECLARATION_HEADER,
      ...catalogImports.render(),
      '',
      ...catalogSchemas,
      'export const assets = Object.freeze({',
      ...catalog,
      '} as const);',
      '',
      'export const assetDependencies = Object.freeze({',
      ...dependencies,
      '} as const);',
      '',
    ].join('\n'),
    imports: declarations,
  };
};

export interface AssetDefinitionsReport {
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly assets: number;
  readonly bytes: number;
  readonly stale: boolean;
}

/** Atomic write, preserving file times when generated bytes have not changed. */
export const writeAssetFileIfChanged = (path: string, value: string | Uint8Array): boolean => {
  if (existsSync(path)) {
    const current = readFileSync(path);

    if (typeof value === 'string' ? current.toString('utf8').replaceAll('\r\n', '\n') === value : current.equals(value)) {
      return false;
    }
  }

  mkdirSync(dirname(path), { recursive: true });

  const temporary = `${path}.${randomUUID()}.tmp`;

  try {
    writeFileSync(temporary, value, { flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) {
      unlinkSync(temporary);
    }
  }

  return true;
};

/** Generate path typings without cooking or constructing a container; check mode is read-only. */
export const generateProjectAssetDefinitions = (
  config: ResolvedAssetsConfig,
  discovery: AssetDiscovery,
  check = false,
): AssetDefinitionsReport => {
  if (config.types === false) {
    throw new Error('Asset definitions are disabled by assets.types. Enable them before running the generator.');
  }

  const generated = renderProjectAssetDefinitions(discovery, config.types.strict);
  const outputs = new Map<string, string>([[config.types.out, generated.declarations]]);

  if (config.types.catalog !== undefined) {
    outputs.set(config.types.catalog, generated.catalog);
  }

  if (config.types.declarations) {
    for (const [path, code] of generated.imports) {
      outputs.set(path, code);
    }
  }

  const changed: string[] = [];
  const removed: string[] = [];

  for (const [path, code] of outputs) {
    const current = existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : undefined;

    if (current !== undefined && !current.startsWith(DECLARATION_HEADER)) {
      throw new Error(`Refusing to overwrite authored file "${path}". Choose a generated output path.`);
    }

    if (current !== code) {
      changed.push(relative(config.projectRoot, path).replaceAll('\\', '/'));

      if (!check) {
        writeAssetFileIfChanged(path, code);
      }
    }
  }

  if (config.types.declarations) {
    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name);

        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          visit(path);
        } else if (
          entry.isFile() &&
          assetPathForDeclaration(path) !== undefined &&
          !outputs.has(path) &&
          readFileSync(path, 'utf8').startsWith(DECLARATION_HEADER)
        ) {
          removed.push(relative(config.projectRoot, path).replaceAll('\\', '/'));

          if (!check) {
            unlinkSync(path);
          }
        }
      }
    };

    for (const root of config.roots) {
      visit(root.root);
    }
  }

  return {
    changed: changed.sort(),
    removed: removed.sort(),
    assets: discovery.assets.length,
    bytes: Buffer.byteLength(generated.declarations),
    stale: changed.length > 0 || removed.length > 0,
  };
};
