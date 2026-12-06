import {
  type AssetDescription,
  type AssetDescriptorEntry,
  type AssetFileSystem,
  type AssetProblem,
  describeAsset,
  isAssetProblem,
} from './analyzeAsset.js';
import type { AssetImportFormat } from './contract.js';
import { descriptorFields, descriptorType, descriptorValue } from './descriptorText.js';
import { createFormatTable } from './formatTable.js';
import { compareText, ImportSet, renderSchemaDeclaration } from './schemaText.js';

/** What {@link generateAssetModule} reads. */
export interface AssetModuleInput {
  /** Every file under the asset root, root-relative with `/` separators. Order does not matter. */
  readonly files: readonly string[];
  readonly formats: readonly AssetImportFormat[];
  readonly fileSystem: AssetFileSystem;
  /** How the header names the asset root; keep it machine-independent. */
  readonly rootLabel: string;
}

/** The generated module, the problems that kept files from being typed, and every file it was derived from. */
export interface AssetModuleResult {
  /** The module text. Only meaningful when {@link problems} is empty. */
  readonly code: string;
  readonly problems: readonly AssetProblem[];
  /** Root-relative files read besides the listed ones, such as external tilesets. */
  readonly dependencies: readonly string[];
}

const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in ' +
    'instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface ' +
    'package private protected public await arguments eval undefined'
  ).split(' '),
);

const words = (text: string): string[] => {
  const parts = text.split(/[^\p{L}\p{N}]+/u).filter(part => part !== '');
  const [first] = parts;

  return first !== undefined && /^\p{N}/u.test(first) ? ['asset', ...parts] : parts;
};

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const camelCase = (parts: readonly string[]): string =>
  parts.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : capitalize(part))).join('');

/** `tileMap` -> `TileMap`, `com.example.quests` -> `Quests`: the last segment of a format id, for name suffixes. */
const formatSuffix = (format: AssetImportFormat): string => capitalize(camelCase(words(format.id.split('.').pop() ?? format.id)));

interface NamedEntry {
  readonly entry: AssetDescriptorEntry;
  readonly path: string;
  readonly constName: string;
  readonly schemaName: string;
}

/**
 * Names are the camelCase root-relative path without its claimed suffix, plus
 * the export name for a named interpretation (`levelsDungeonProject`). Files
 * that share a name get their format appended (`heroAsepriteSheet`,
 * `heroSkeleton`); a name that still collides is a problem, because silently
 * numbering it would rename the export whenever a file is added.
 */
const assignNames = (
  described: readonly AssetDescription[],
  taken: ReadonlySet<string>,
): { named: NamedEntry[]; problems: AssetProblem[] } => {
  const problems: AssetProblem[] = [];
  const base = described.flatMap(description =>
    description.entries.map(entry => {
      let parts = [...words(description.stem), ...(entry.exportName === undefined ? [] : [entry.exportName])];

      if (parts.length > 0 && RESERVED.has(camelCase(parts))) {
        parts = ['asset', ...parts];
      }

      return { description, entry, parts, id: camelCase(parts) };
    }),
  );
  const counts = new Map<string, number>();

  for (const { id } of base) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const owners = new Map<string, string>();
  const named: NamedEntry[] = [];

  for (const { description, entry, parts, id } of base) {
    if (words(description.stem).length === 0) {
      problems.push({
        path: description.path,
        reason: 'cannot derive an identifier from this file name; rename it to contain a letter or digit',
      });
      continue;
    }

    const suffix = formatSuffix(entry.format);
    const constName = (counts.get(id) ?? 0) > 1 ? `${id}${suffix}` : id;
    const schemaName = `${capitalize(camelCase(parts))}${suffix}`;
    let clash = false;

    // A script without letter case derives the same text for both; a value and a type may share it.
    for (const name of new Set([constName, schemaName])) {
      const owner = owners.get(name) ?? (taken.has(name) ? 'a generated import' : undefined);

      if (owner === undefined) {
        owners.set(name, description.path);
      } else if (owner !== description.path || name === constName) {
        problems.push({
          path: description.path,
          reason: `its identifier "${name}" is also derived from ${owner}; rename one of the files`,
        });
        clash = true;
      }
    }

    if (!clash) {
      named.push({ entry, path: description.path, constName, schemaName });
    }
  }

  return { named, problems };
};

const MAX_LINE = 140;

/** `export const name: Type = value;`, broken over lines as the formatter would when it is too long. */
const renderConstant = (name: string, entry: AssetDescriptorEntry, schemaName: string | undefined, imports: ImportSet): string => {
  const type = descriptorType(entry, schemaName, imports);
  const value = descriptorValue(entry, entry.format.runtime.name);
  const line = `export const ${name}: ${type} = ${value};`;

  if (line.length <= MAX_LINE) {
    return line;
  }

  const plain = descriptorType(entry, undefined, imports);
  const resource = schemaName === undefined ? undefined : entry.format.resource?.type(schemaName);

  if (resource === undefined) {
    return `export const ${name}: {\n${descriptorFields(entry)
      .map(field => `  ${field};`)
      .join('\n')}\n} = ${value};`;
  }

  return `export const ${name}: TypedAssetDescriptor<\n  ${plain},\n  ${resource}\n> = ${value};`;
};

/**
 * Generates one TypeScript module of schema types and typed descriptor
 * constants for every file under an asset root that a format claims.
 *
 * Output is byte-stable: files and names are sorted by code unit, formatting is
 * fixed, lines end in LF and nothing machine-specific is written. Every file
 * that cannot be typed is reported; the code is only usable when there are none.
 */
export const generateAssetModule = (input: AssetModuleInput): AssetModuleResult => {
  const table = createFormatTable(input.formats);
  const problems: AssetProblem[] = [];
  const described: AssetDescription[] = [];
  const dependencies = new Set<string>();

  for (const path of [...input.files].sort(compareText)) {
    const result = describeAsset(table, path, input.fileSystem);

    if (result === undefined) {
      continue;
    }

    if (isAssetProblem(result)) {
      problems.push(result);
      continue;
    }

    described.push(result);

    for (const dependency of result.dependencies) {
      dependencies.add(dependency);
    }
  }

  // Render once to learn every imported name, so generated names avoid them.
  const probe = new ImportSet();

  for (const description of described) {
    for (const entry of description.entries) {
      probe.add(entry.format.runtime, false);

      if (entry.schema !== undefined) {
        renderSchemaDeclaration('Probe', entry.schema, probe);
        descriptorType(entry, 'Probe', probe);
      }
    }
  }

  const { named, problems: nameProblems } = assignNames(described, probe.names());

  problems.push(...nameProblems);

  const imports = new ImportSet();
  // A second interpretation of one file (an LDtk project beside its map) reuses the schema already declared for it.
  const schemasByPath = new Map<string, Map<string, string>>();
  const blocks = named.map(({ entry, path, constName, schemaName }) => {
    imports.add(entry.format.runtime, false);

    let schema: string | undefined;
    let typeSchemaName: string | undefined;

    if (entry.schema !== undefined) {
      const text = renderSchemaDeclaration(schemaName, entry.schema, imports);
      const body = text.slice(text.indexOf(schemaName) + schemaName.length);
      const declared = schemasByPath.get(path) ?? new Map<string, string>();
      const existing = declared.get(body);

      schemasByPath.set(path, declared);

      if (existing === undefined) {
        declared.set(body, schemaName);
        schema = text;
      }

      typeSchemaName = existing ?? schemaName;
    }

    const constant = renderConstant(constName, entry, typeSchemaName, imports);

    return schema === undefined ? constant : `${schema}\n\n${constant}`;
  });

  for (const name of imports.names()) {
    const modules = imports.modulesOf(name);

    if (modules.length > 1) {
      problems.push({ path: input.rootLabel, reason: `"${name}" would be imported from both ${modules.join(' and ')}` });
    }
  }

  const header = [
    `// Generated by \`exo assets types\` from ${input.rootLabel} (relative to this file).`,
    '// Do not edit: rerun `exo assets types <asset-root> --out <this file>` when the assets change.',
  ];
  const importLines = imports.render();
  const code =
    blocks.length === 0
      ? `${header.join('\n')}\n\nexport {};\n`
      : [...header, '', ...importLines, '', ...blocks.flatMap(block => [block, ''])].join('\n');

  return { code, problems, dependencies: [...dependencies].sort(compareText) };
};
