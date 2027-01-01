import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { initSync, parse } from 'es-module-lexer';
import ts from 'typescript';

import { INDEPENDENT_PACKAGES, LOCKSTEP_PACKAGES } from '../../../scripts/release/lockstep-packages';

interface PackageManifest {
  name: string;
  version: string;
  types?: string;
  exports?: Record<string, string | { types?: string; import?: string; default?: string }>;
}

const options: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ESNext,
  types: [],
  skipLibCheck: true,
};

// The compiler can name an exported default value _default in the .d.ts.
// Apply the naming convention to its public name, but check tags on both declarations.
const hidden = (symbol: ts.Symbol, publicName = symbol.name): boolean =>
  publicName.startsWith('_') ||
  (symbol.declarations ?? []).some(
    declaration =>
      ts.getJSDocTags(declaration).some(tag => ['internal', 'private', 'protected'].includes(tag.tagName.text)) ||
      (ts.canHaveModifiers(declaration) &&
        (ts.getModifiers(declaration) ?? []).some(
          modifier => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword,
        )),
  );

const typeFlags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

// Import types pointing at a declaration file are contextual, not a consumer import path.
// Leave the type to the installed declaration in this case.
const portable = (text: string): boolean =>
  !/\bimport\(["'](?:[./#]|[A-Za-z]:)|\btypeof __|\b[A-Z]:\\|\/(?:Users|home|private|var\/folders)\//.test(text);

const signatures = (checker: ts.TypeChecker, type: ts.Type, node: ts.Node, kind: ts.SignatureKind): string[] =>
  checker
    .getSignaturesOfType(type, kind)
    .filter(signature => {
      const declaration = signature.declaration;

      return (
        !declaration ||
        !ts.isConstructorDeclaration(declaration) ||
        !(ts.getModifiers(declaration) ?? []).some(
          modifier => modifier.kind === ts.SyntaxKind.ProtectedKeyword || modifier.kind === ts.SyntaxKind.PrivateKeyword,
        )
      );
    })
    .map(signature => checker.signatureToString(signature, node, typeFlags, kind))
    .filter(portable);

const propertyList = (checker: ts.TypeChecker, type: ts.Type, location: ts.Node) =>
  checker
    .getPropertiesOfType(type)
    .filter(property => !hidden(property) && /^[A-Za-z$][\w$-]*$/.test(property.name))
    .map(property => {
      const memberType = checker.getTypeOfSymbolAtLocation(property, location);
      const calls = signatures(checker, memberType, location, ts.SignatureKind.Call);
      const annotation = checker.typeToString(memberType, location, typeFlags);

      return {
        name: property.name,
        optional: Boolean(property.flags & ts.SymbolFlags.Optional),
        signatures: calls.length > 0 ? calls : portable(annotation) ? [annotation] : [],
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name === b.name ? 0 : 1));

const describe = (checker: ts.TypeChecker, entry: ts.Symbol, symbol: ts.Symbol, value: boolean) => {
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const flags = symbol.flags;
  const kind =
    flags & ts.SymbolFlags.Class
      ? 'class'
      : flags & ts.SymbolFlags.Interface
        ? 'interface'
        : flags & ts.SymbolFlags.Enum
          ? 'enum'
          : flags & ts.SymbolFlags.TypeAlias
            ? 'type'
            : flags & ts.SymbolFlags.Function
              ? 'function'
              : flags & ts.SymbolFlags.Namespace
                ? 'namespace'
                : 'variable';
  const base = { name: entry.name, kind, value };

  if (!declaration) {
    return base;
  }

  const abstract =
    ts.isClassDeclaration(declaration) &&
    Boolean(ts.getModifiers(declaration)?.some(modifier => modifier.kind === ts.SyntaxKind.AbstractKeyword));
  const details: {
    abstract?: true;
    signatures?: string[];
    members?: ReturnType<typeof propertyList>;
    staticMembers?: ReturnType<typeof propertyList>;
  } = {};

  if (abstract) {
    details.abstract = true;
  }

  if (kind === 'class' || kind === 'interface') {
    details.members = propertyList(checker, checker.getDeclaredTypeOfSymbol(symbol), declaration);
  }

  if (kind === 'type' && ts.isTypeAliasDeclaration(declaration)) {
    const parameters = declaration.typeParameters?.map(parameter => parameter.getText()).join(', ');
    const signature = `type ${entry.name}${parameters ? `<${parameters}>` : ''} = ${declaration.type.getText()}`;

    if (portable(signature)) {
      details.signatures = [signature];
    }
  }

  if (value) {
    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);

    if (kind === 'class') {
      if (!abstract) {
        details.signatures = signatures(checker, type, declaration, ts.SignatureKind.Construct);
      }

      details.staticMembers = propertyList(checker, type, declaration).filter(member => member.name !== 'prototype');
    } else if (kind === 'enum') {
      details.members = propertyList(checker, type, declaration);
    } else if (kind === 'function' || kind === 'variable') {
      const calls = signatures(checker, type, declaration, ts.SignatureKind.Call);
      const annotation = checker.typeToString(type, declaration, typeFlags);
      details.signatures = calls.length > 0 ? calls : portable(annotation) ? [annotation] : [];
    }
  }

  return { ...base, ...details };
};

const runtimeExports = (file: string, visited = new Set<string>()): Set<string> => {
  if (visited.has(file)) {
    return new Set();
  }

  visited.add(file);
  const source = readFileSync(file, 'utf8');
  const [imports, exports] = parse(source, file);
  const names = new Set(exports.map(symbol => symbol.n));

  for (const specifier of imports) {
    if (!/^export\s*\*\s*from\b/.test(source.slice(specifier.ss, specifier.se))) {
      continue;
    }

    if (!specifier.n?.startsWith('.')) {
      throw new Error(`Cannot enumerate external star export in ${file}`);
    }

    for (const name of runtimeExports(resolve(dirname(file), specifier.n), visited)) {
      if (name !== 'default') {
        names.add(name);
      }
    }
  }

  return names;
};

export const readPublicApi = (repo: string) => {
  initSync();
  const packages = [...LOCKSTEP_PACKAGES, ...INDEPENDENT_PACKAGES].map(pkg => {
    const manifest = JSON.parse(readFileSync(join(repo, pkg.dir, 'package.json'), 'utf8')) as PackageManifest;
    const exports = manifest.exports ?? (manifest.types ? { '.': { types: manifest.types } } : {});
    const entries = Object.entries(exports).flatMap(([key, target]) => {
      if (typeof target === 'string' || !target.types) {
        return [];
      }

      if (key !== '.' && !/^\.\/[\w-]+(?:\/[\w-]+)*$/.test(key)) {
        throw new Error(`Unsupported public export pattern: ${key}`);
      }

      return [
        {
          importPath: key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`,
          file: join(repo, pkg.dir, target.types),
          runtime: target.import ?? target.default,
        },
      ];
    });

    return { name: manifest.name, version: manifest.version, entries, dir: pkg.dir };
  });
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);

  // The checker can preserve declaration line endings inside template literal types.
  host.readFile = file => readFile(file)?.replaceAll('\r\n', '\n');

  const program = ts.createProgram(
    packages.flatMap(pkg => pkg.entries.map(entry => entry.file)),
    options,
    host,
  );
  const checker = program.getTypeChecker();

  return packages.map(pkg => ({
    name: pkg.name,
    version: pkg.version,
    entryPoints: pkg.entries.map(entry => {
      const source = program.getSourceFile(entry.file);

      if (!source) {
        throw new Error(`Missing built declaration for ${entry.importPath}. Run pnpm build:all.`);
      }

      const module = checker.getSymbolAtLocation(source);

      if (!module && !entry.runtime) {
        return { importPath: entry.importPath, runtime: false, symbols: [] };
      }

      if (!module) {
        throw new Error(`Expected a declaration module for runtime entry ${entry.importPath}.`);
      }

      const values = entry.runtime ? runtimeExports(join(repo, pkg.dir, entry.runtime)) : new Set<string>();
      const symbols = checker
        .getExportsOfModule(module)
        .flatMap(alias => {
          const symbol = alias.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(alias) : alias;

          if (hidden(alias) || hidden(symbol, alias.name)) {
            return [];
          }

          if (!symbol.declarations?.length) {
            throw new Error(`Cannot resolve ${entry.importPath}#${alias.name} in its built declarations.`);
          }

          const value = values.has(alias.name);

          return [describe(checker, alias, symbol, value)];
        })
        .sort((a, b) => (a.name < b.name ? -1 : a.name === b.name ? 0 : 1));

      return { importPath: entry.importPath, runtime: Boolean(entry.runtime), symbols };
    }),
  }));
};
