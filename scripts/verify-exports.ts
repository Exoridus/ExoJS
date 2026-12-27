import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

import { runtimeEntries } from './lib/runtime-entries.ts';

interface PackageJson {
  name: string;
  main?: string;
  module?: string;
  browser?: string;
  types?: string;
  exports?: unknown;
  files?: readonly string[];
}

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '..');
const packageJsonPath = resolve(rootDir, 'package.json');
const packageJson: PackageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));

const normalizePath = (value: string): string => value.replace(/\\/g, '/').replace(/^\.\//, '');

const collectExportTargets = (value: unknown, targets: Set<string>): void => {
  if (typeof value === 'string') {
    targets.add(value);

    return;
  }

  if (!value || typeof value !== 'object') {
    return;
  }

  for (const nested of Object.values(value as Record<string, unknown>)) {
    collectExportTargets(nested, targets);
  }
};

const targets = new Set<string>();
const entryPointKeys: ReadonlyArray<keyof PackageJson> = ['main', 'module', 'browser', 'types'];

for (const key of entryPointKeys) {
  const value = packageJson[key];

  if (typeof value === 'string') {
    targets.add(value);
  }
}

collectExportTargets(packageJson.exports, targets);

const filesAllowList: readonly string[] = Array.isArray(packageJson.files)
  ? packageJson.files.map(value => normalizePath(String(value)))
  : [];

const missingTargets: string[] = [];
const filesCoverageIssues: string[] = [];

for (const target of targets) {
  if (typeof target !== 'string' || !target.startsWith('./')) {
    filesCoverageIssues.push(`Unsupported entry target format: ${String(target)}`);
    continue;
  }

  const absoluteTarget = resolve(rootDir, target);
  const normalizedTarget = normalizePath(target);

  if (!existsSync(absoluteTarget)) {
    missingTargets.push(normalizedTarget);
  }

  if (normalizedTarget === 'package.json') {
    continue;
  }

  const coveredByFiles = filesAllowList.some(entry => {
    if (entry.endsWith('/')) {
      return normalizedTarget.startsWith(entry);
    }

    return normalizedTarget === entry;
  });

  if (!coveredByFiles) {
    filesCoverageIssues.push(`Target "${normalizedTarget}" is not covered by package.json files[] allow-list.`);
  }
}

if (missingTargets.length > 0) {
  console.error('Missing package entry targets:');

  for (const target of missingTargets) {
    console.error(`- ${target}`);
  }
}

if (filesCoverageIssues.length > 0) {
  console.error('Package allow-list coverage issues:');

  for (const issue of filesCoverageIssues) {
    console.error(`- ${issue}`);
  }
}

if (missingTargets.length > 0 || filesCoverageIssues.length > 0) {
  process.exit(1);
}

// Compare the runtime namespace itself, including re-exports. Looking at the
// aliased class symbol alone would count a type-only class as a JS value.
const program = ts.createProgram(
  runtimeEntries.map(entry => resolve(rootDir, entry.types)),
  {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    noEmit: true,
  },
);
const checker = program.getTypeChecker();
const owners = new Map<string, string[]>();

for (const entry of runtimeEntries) {
  const declaration = program.getSourceFile(resolve(rootDir, entry.types));
  const namespace = declaration && checker.getSymbolAtLocation(declaration);

  if (!declaration || !namespace) {
    throw new Error(`Missing module declaration for ${entry.name}`);
  }

  const declared = checker
    .getPropertiesOfType(checker.getTypeOfSymbolAtLocation(namespace, declaration))
    .map(value => value.name)
    .sort();
  const actual = entry.import ? Object.keys(await import(pathToFileURL(resolve(rootDir, entry.import)).href)).sort() : [];

  if (declared.join() !== actual.join()) {
    throw new Error(
      `${entry.name} has JS-only exports [${actual.filter(name => !declared.includes(name)).join()}] and missing values [${declared.filter(name => !actual.includes(name)).join()}]`,
    );
  }

  for (const symbol of checker.getExportsOfModule(namespace)) {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

    // Ambient const enums cannot be imported as values with verbatimModuleSyntax.
    if (declared.includes(symbol.name) && (target.flags & ts.SymbolFlags.ConstEnum) !== 0) {
      throw new Error(`${entry.name} exposes ambient const enum ${symbol.name} as a runtime value`);
    }

    const paths = owners.get(symbol.name) ?? [];
    paths.push(entry.name.slice(packageJson.name.length));
    owners.set(symbol.name, paths);
  }
}

// JSX transforms require the compiler entries. Both independent solvers
// accept the same body and fracture contracts without loading the other one.
const shared = new Map([
  ...['Fragment', 'JSX'].map(name => [name, '/jsx,/jsx-dev-runtime,/jsx-runtime'] as const),
  ...['BodyType', 'MaterialCombine', 'FragmentGroup', 'FractureCut', 'FractureImpact'].map(name => [name, '/physics,/physics/3d'] as const),
]);

for (const [name, paths] of owners) {
  if (paths.length > 1 && paths.sort().join() !== shared.get(name)) {
    throw new Error(`Ambiguous public export ${name} from ${paths.join(', ')}`);
  }
}

console.log(`verify-exports: checked ${targets.size} package entry targets and ${owners.size} public names.`);
