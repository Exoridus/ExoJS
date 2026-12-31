import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import ts from 'typescript';

import { packageMigration024 } from './package-migration-024.ts';

interface PackageManifest {
  name: string;
  version: string;
  types?: string;
  exports?: string | Record<string, unknown>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

interface SymbolSurface {
  kind: string;
  value: boolean;
  shape: string;
  generics: string[];
  calls: string[];
  constructs: string[];
  members: Record<string, string>;
  deprecated: boolean;
  internal: boolean;
}

export interface PackageSurface {
  schemaVersion: 1;
  name: string;
  version: string;
  fingerprint: string;
  exports: Record<string, string[]>;
  peers: Record<string, { range: string; optional: boolean }>;
  symbols: Record<string, SymbolSurface>;
}

export interface SurfaceFinding {
  classification: 'breaking' | 'review' | 'addition' | 'deprecation';
  path: string;
  detail: string;
  approvedMigration?: string;
  before?: string;
  after?: string;
}

const removedMember = 'Public member removed or made inaccessible.';
const removedExport = 'Public export removed without a recorded deprecation.';
const core022Archive = '6b82bf7fa0a93b01e257e6d6c706bba4e12d8600a335ea4cd36310fc38cfbd54';

/** Only the published @codexo/exojs 0.22.0 tarball qualifies for the standalone clock migration. */
export const recordClockMigration = (tarballSha256: string | undefined, findings: SurfaceFinding[]): void => {
  if (tarballSha256 !== core022Archive) {
    return;
  }

  const removed = new Set([
    './physics#PhysicsWorldOptions.fixedDelta',
    './physics#PhysicsWorldOptions.maxSubSteps',
    './physics#PhysicsWorldOptions.frameAlphaSource',
    './physics#PhysicsWorld.timeStepper',
    './physics#PhysicsWorld.frameAlphaSource',
  ]);

  for (const finding of findings) {
    if (finding.classification === 'breaking' && finding.detail === removedMember && removed.has(finding.path)) {
      finding.approvedMigration = 'Use the host clock or a standalone TimeStepper and PhysicsWorld.interpolate().';
    }
  }
};

/** The 0.22.0 shader migration only applies while the replacement API is present. */
export const recordShaderMigration = (tarballSha256: string | undefined, candidate: PackageSurface, findings: SurfaceFinding[]): void => {
  if (tarballSha256 !== core022Archive || candidate.name !== '@codexo/exojs') {
    return;
  }

  const symbols = { ...candidate.symbols };

  for (const [path, symbol] of Object.entries(candidate.symbols)) {
    if (path.startsWith('./rendering#')) {
      symbols[path.replace('./rendering#', '.#')] ??= symbol;
    }
  }

  const has = (name: string, member: string): boolean => {
    const signature = symbols[`.#${name}`]?.members[member];

    return signature !== undefined && !signature.startsWith('protected ');
  };

  const owners = ['Shader', 'AnyShader', 'ShaderOptions', 'UniformSchemaOptions'];

  if (
    !symbols['.#Shader']?.constructs.length ||
    !symbols['.#ShaderFilter']?.constructs.length ||
    !has('ShaderFilterOptions', 'shader') ||
    !has('Shader', 'uniformLayout') ||
    !['glsl', 'wgsl', 'autoUpgrade'].every(key => has('ShaderOptions', key)) ||
    !owners.every(owner => has(owner, 'uniformSchema') && has(owner, 'uniformBlockSchema'))
  ) {
    return;
  }

  const exports = new Map([
    ['.#ShaderFilterSourceOptions', 'Use ShaderOptions for a source definition.'],
    ['.#createFilterShader', 'Use new Shader(options) or pass the definition directly to new ShaderFilter(options).'],
    ['.#UniformBlock', 'Pass plain field records in uniformBlockSchema. Keep UniformStruct and UniformArray for nested fields.'],
  ]);
  const members = new Map([['.#ShaderFilter.static from', 'Use new ShaderFilter({ shader, ...values }).']]);

  for (const owner of owners) {
    members.set(`.#${owner}.uniforms`, 'Declare fields in uniformSchema. Read the computed layout from shader.uniformLayout.');
    members.set(`.#${owner}.uniformBlocks`, 'Declare named blocks in uniformBlockSchema. Instance values still use uniformBlocks.');
  }

  for (const finding of findings) {
    if (finding.classification !== 'breaking') {
      continue;
    }

    const migration =
      finding.detail === removedExport
        ? exports.get(finding.path)
        : finding.detail === removedMember
          ? members.get(finding.path)
          : undefined;

    if (migration !== undefined) {
      finding.approvedMigration = migration;
    }
  }
};

/** The deliberate ExoA retirement is limited to the integrity-checked 0.23.0 Core archive and its ExoPack replacement. */
export const recordExoARetirement = (tarballSha256: string | undefined, candidate: PackageSurface, findings: SurfaceFinding[]): void => {
  const core023Archive = '3e706f59ca6ef8bf936c231fb301db2214d92d8448aa9c5968204fe7eb8bb60b';

  if (tarballSha256 !== core023Archive || candidate.name !== '@codexo/exojs') {
    return;
  }

  const publicSymbol = (path: string): SymbolSurface | undefined => {
    const symbol = candidate.symbols[path];

    return symbol?.internal === false ? symbol : undefined;
  };

  const constructor = (path: string): boolean => {
    const symbol = publicSymbol(path);

    return symbol?.value === true && symbol.constructs.length > 0;
  };

  const hasMethods = (path: string, names: readonly string[]): boolean =>
    names.every(name => {
      const signature = publicSymbol(path)?.members[name];

      // The compiler emits a function, generic function or object with overload signatures.
      // Protected, optional, and non-callable replacements do not qualify.
      return signature !== undefined && /^(?:\{\s*)?[<(]/u.test(signature);
    });

  if (
    !['./assets', './exopack'].every(path => candidate.exports[path]?.includes('types') && candidate.exports[path].includes('import')) ||
    !constructor('./exopack#AssetPack') ||
    !constructor('./assets#Loader') ||
    !publicSymbol('./assets#LoaderScope')?.value ||
    !hasMethods('./exopack#AssetPack', ['open', 'entry', 'read', 'stream', 'close']) ||
    !hasMethods('./assets#Loader', ['mount', 'unmount', 'createScope', 'load']) ||
    !hasMethods('./assets#LoaderScope', ['load', 'destroy']) ||
    ![
      'AssetPackOptions',
      'AssetPackReadOptions',
      'AssetPackSource',
      'AssetPackBlock',
      'AssetPackCodec',
      'AssetPackEntry',
      'AssetPackHeader',
    ].every(name => publicSymbol(`./exopack#${name}`) !== undefined) ||
    !publicSymbol('./assets#MountAssetPackOptions')
  ) {
    return;
  }

  const exports = new Set([
    './assets#ContainerBlock',
    './assets#ContainerCodec',
    './assets#ContainerEntry',
    './assets#ParsedContainer',
    './assets#AssetManifestOptions',
    './assets#ManifestPack',
    './assets#AssetManifest',
    './assets#ContainerReaderOptions',
    './assets#ContainerReader',
    './assets#LoadContainerOptions',
    './assets#LoadManifestOptions',
  ]);
  const members = new Set(['./assets#Loader.loadContainer', './assets#Loader.loadManifest', './assets#LoaderScope.loadContainer']);

  for (const finding of findings) {
    if (
      finding.classification === 'breaking' &&
      ((finding.detail === removedExport && exports.has(finding.path)) || (finding.detail === removedMember && members.has(finding.path)))
    ) {
      finding.approvedMigration =
        'ExoA retired: use ExoPack project packaging and the deployment manifest; mount AssetPack through Loader.mount() and load assets through Loader or LoaderScope.';
    }
  }
};

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const readManifest = (root: string): PackageManifest => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageManifest;

const exportEntries = (manifest: PackageManifest): Record<string, unknown> => {
  if (!manifest.exports) {
    return manifest.types ? { '.': { types: manifest.types } } : {};
  }

  if (typeof manifest.exports === 'string') {
    return { '.': manifest.exports };
  }

  return Object.keys(manifest.exports).some(key => key.startsWith('.')) ? manifest.exports : { '.': manifest.exports };
};

const exportLeaves = (value: unknown, conditions: string[] = []): Array<{ conditions: string[]; target: string }> => {
  if (typeof value === 'string') {
    return [{ conditions, target: value }];
  }

  if (Array.isArray(value)) {
    return value.flatMap(item => exportLeaves(item, conditions));
  }

  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([condition, target]) => exportLeaves(target, [...conditions, condition]));
  }

  return [];
};

const publicMember = (symbol: ts.Symbol): boolean =>
  !(symbol.declarations ?? []).some(declaration => {
    const flags = ts.getCombinedModifierFlags(declaration);

    return (
      (flags & ts.ModifierFlags.Private) !== 0 ||
      ('name' in declaration && declaration.name !== undefined && ts.isPrivateIdentifier(declaration.name as ts.Node))
    );
  });

const typeFlags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope | ts.TypeFormatFlags.InTypeAlias;

/** Compiler-resolved exports: formatting and private members do not become API changes. */
export const readPackageSurface = (root: string, dependencyRoot = root): PackageSurface => {
  const manifest = readManifest(root);
  const entries = exportEntries(manifest);
  const typed = Object.entries(entries).flatMap(([subpath, target]) => {
    const leaves = exportLeaves(target).filter(leaf => leaf.conditions.includes('types') || /\.d\.[cm]?ts$/.test(leaf.target));

    return leaves.map(leaf => ({ subpath, path: resolve(root, leaf.target) }));
  });

  for (const entry of typed) {
    if (!existsSync(entry.path) || relative(root, entry.path).startsWith('..') || entry.subpath.includes('*')) {
      throw new Error(`Unsupported or missing declaration entry ${manifest.name}${entry.subpath}: ${entry.path}`);
    }
  }

  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const unresolved = new Set<string>();
  host.resolveModuleNames = (names, containingFile) =>
    names.map(name => {
      const resolved = ts.resolveModuleName(name, containingFile, options, host).resolvedModule;

      const result =
        resolved ||
        (!name.startsWith('.') && !name.startsWith('#') && !name.startsWith('@codexo/')
          ? ts.resolveModuleName(name, join(dependencyRoot, 'index.ts'), options, host).resolvedModule
          : undefined);

      if (!result) {
        unresolved.add(`${name} from ${containingFile}`);
      }

      return result;
    });
  const program = ts.createProgram([...new Set(typed.map(entry => entry.path))], options, host);
  const checker = program.getTypeChecker();

  if (unresolved.size) {
    throw new Error(`Unresolved declaration dependencies: ${[...unresolved].slice(0, 5).join('; ')}`);
  }

  const typeText = (type: ts.Type): string => checker.typeToString(type, undefined, typeFlags);
  const signatures = (type: ts.Type, kind: ts.SignatureKind): string[] =>
    checker
      .getSignaturesOfType(type, kind)
      .map(signature => checker.signatureToString(signature, undefined, typeFlags))
      .sort();

  // TypeScript enumerates a union starting with its first constituent. A
  // callable or constructor first can hide shared members such as length, even though
  // getPropertyOfType resolves them. Import order must not affect removals.
  const publicProperties = (type: ts.Type): ts.Symbol[] => {
    const properties = checker.getPropertiesOfType(type);

    if (!type.isUnion() || !type.types.some(part => part.getCallSignatures().length > 0 || part.getConstructSignatures().length > 0)) {
      return properties.filter(publicMember);
    }

    const shared = new Map(properties.map(property => [property.name, property]));

    for (const part of type.types) {
      for (const property of checker.getPropertiesOfType(part)) {
        const member = checker.getPropertyOfType(type, property.name);

        if (member) {
          shared.set(member.name, member);
        }
      }
    }

    return [...shared.values()].filter(publicMember);
  };

  const symbols: PackageSurface['symbols'] = {};

  for (const entry of typed) {
    const source = program.getSourceFile(entry.path);
    const module = source && checker.getSymbolAtLocation(source);

    if (!source || !module) {
      throw new Error(`Declaration entry is not a module: ${entry.path}`);
    }

    const syntax = program.getSyntacticDiagnostics(source);

    if (syntax.length) {
      throw new Error(`Invalid declaration entry: ${entry.path}`);
    }

    const values = new Set(checker.getPropertiesOfType(checker.getTypeOfSymbolAtLocation(module, source)).map(symbol => symbol.name));

    for (const exported of checker.getExportsOfModule(module)) {
      const symbol = (exported.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(exported) : exported;
      const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];

      if (!declaration) {
        throw new Error(`Unresolved public export: ${manifest.name}${entry.subpath}#${exported.name}`);
      }

      const valueType = checker.getTypeOfSymbolAtLocation(symbol, declaration);
      const hasInstance =
        (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Enum)) !== 0;
      const type = hasInstance ? checker.getDeclaredTypeOfSymbol(symbol) : valueType;
      const kind = ts.SyntaxKind[declaration.kind];
      const members: Record<string, string> = Object.create(null);

      for (const [prefix, owner] of [
        ['', type],
        ['static ', valueType],
      ] as const) {
        if (prefix && (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Enum)) === 0) {
          continue;
        }

        if (!prefix && !hasInstance) {
          continue;
        }

        for (const member of publicProperties(owner)) {
          if (member.name === 'prototype') {
            continue;
          }

          const memberDeclaration = member.valueDeclaration ?? member.declarations?.[0] ?? declaration;
          const protectedMember = (ts.getCombinedModifierFlags(memberDeclaration) & ts.ModifierFlags.Protected) !== 0;
          const readonly = (ts.getCombinedModifierFlags(memberDeclaration) & ts.ModifierFlags.Readonly) !== 0;
          const optional = (member.flags & ts.SymbolFlags.Optional) !== 0;
          const nameNode = (member.declarations?.[0] as ts.NamedDeclaration | undefined)?.name;
          const memberName =
            nameNode && ts.isComputedPropertyName(nameNode)
              ? ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Unspecified, nameNode, nameNode.getSourceFile())
              : member.name;
          members[`${prefix}${memberName}`] =
            `${protectedMember ? 'protected ' : ''}${readonly ? 'readonly ' : ''}${optional ? 'optional ' : ''}${typeText(checker.getTypeOfSymbolAtLocation(member, memberDeclaration))}`;
        }
      }

      const generics =
        'typeParameters' in declaration
          ? ((declaration.typeParameters ?? []) as readonly ts.TypeParameterDeclaration[]).map(
              parameter =>
                `${parameter.name.text}${parameter.constraint ? ` extends ${typeText(checker.getTypeFromTypeNode(parameter.constraint))}` : ''}${parameter.default ? ` = ${typeText(checker.getTypeFromTypeNode(parameter.default))}` : ''}`,
            )
          : [];
      const tags = symbol.getJsDocTags(checker);
      symbols[`${entry.subpath}#${exported.name}`] = {
        kind,
        value: values.has(exported.name),
        shape: (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) !== 0 ? '' : typeText(type),
        generics,
        calls: signatures(type, ts.SignatureKind.Call),
        constructs: signatures(valueType, ts.SignatureKind.Construct),
        members,
        deprecated: tags.some(tag => tag.name === 'deprecated'),
        internal: tags.some(tag => tag.name === 'internal'),
      };
    }
  }

  const exports = Object.fromEntries(
    Object.entries(entries).map(([name, value]) => [
      name,
      [...new Set(exportLeaves(value).map(leaf => leaf.conditions.join('/') || 'default'))].sort(),
    ]),
  );
  const peers = Object.fromEntries(
    Object.entries(manifest.peerDependencies ?? {}).map(([name, range]) => [
      name,
      { range, optional: manifest.peerDependenciesMeta?.[name]?.optional === true },
    ]),
  );
  const content = { exports, peers, symbols };

  return { schemaVersion: 1, name: manifest.name, version: manifest.version, fingerprint: sha256(JSON.stringify(content)), ...content };
};

// Only the integrity-checked 0.22 archive may use these moves. A moved
// declaration still goes through every member, visibility and value check.
const importDomains: Record<string, readonly string[]> = {
  '.': ['./extensions', './jsx', './animation', './assets', './audio', './math', './input', './platform', './rendering', './ui'],
  './renderer-sdk': ['./rendering'],
  './debug': ['./debug/physics/2d'],
  './physics': ['./physics/2d'],
  './physics/3d': ['./physics'],
  './lighting': ['./lighting/2d'],
  './formats': ['./assets/formats'],
  './streaming': ['./assets/streaming'],
  './tilemap': ['./extensions'],
  './particles': ['./vfx', './extensions'],
  './audio-fx/formats': ['./audio/formats'],
  './audio-fx': ['./audio/dsp', './audio/music'],
  './tilemap-physics': ['./tilemap/physics'],
  './pathfinding': ['./navigation/2d', './navigation/3d'],
  './vfx': ['./extensions'],
  './spatial': ['./lighting/3d', './animation/3d', './math'],
  './spatial/gpu': ['./spatial'],
  './spatial/gltf': ['./gltf', './lighting/3d'],
  './spatial/gltf/formats': ['./gltf/formats'],
  './spatial/animation': ['./animation/3d'],
  './spatial/lighting': ['./lighting/3d'],
};

const renamedImports: Record<string, string> = {
  '.#Node2D': './rendering#Container',
  '.#RetainedGroup': './rendering#RetainedContainer',
  './physics#MaterialOptions': './physics/2d#ContactMaterialOptions',
  './tilemap#TextStyle': './tilemap#TileTextStyle',
};

const movedImport = (path: string, candidate: PackageSurface): string | undefined => {
  const [entry, name] = path.split('#');
  const renamed = renamedImports[path];
  const targets = renamed ? [renamed] : (importDomains[entry] ?? []).map(domain => `${domain}#${name}`);
  const matches = targets.filter(target => candidate.symbols[target]);

  return matches.length === 1 ? matches[0] : undefined;
};

/** Only provable removals are labelled breaking. Changed signatures/bounds need semantic review. */
export const comparePackageSurfaces = (baseline: PackageSurface, candidate: PackageSurface, tarballSha256?: string): SurfaceFinding[] => {
  if (baseline.name !== candidate.name) {
    throw new Error('Cannot compare different packages.');
  }

  const migration = packageMigration024(tarballSha256, baseline, candidate);
  const migrate = tarballSha256 === core022Archive && candidate.name === '@codexo/exojs';
  const move = (path: string) => (migrate ? movedImport(path, candidate) : migration?.destination(path));
  const findings: SurfaceFinding[] = [];

  const add = (classification: SurfaceFinding['classification'], path: string, detail: string, before?: string, after?: string): void => {
    findings.push({ classification, path, detail, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) });
  };

  for (const [path, conditions] of Object.entries(baseline.exports)) {
    if (!(path in candidate.exports)) {
      const symbols = Object.keys(baseline.symbols).filter(symbol => symbol.startsWith(`${path}#`));
      const moved = symbols.length > 0 && symbols.every(symbol => move(symbol));
      findings.push({
        classification: 'breaking',
        path,
        detail: 'Public package subpath removed.',
        ...(moved ? { approvedMigration: 'Use the individual import destinations listed for this subpath.' } : {}),
      });
    } else {
      for (const condition of conditions) {
        if (!candidate.exports[path].includes(condition)) {
          add('review', path, `Export condition removed: ${condition}. Check fallback resolution.`);
        }
      }
    }
  }

  for (const path of Object.keys(candidate.exports)) {
    if (!(path in baseline.exports)) {
      add('addition', path, 'Public package subpath added.');
    }
  }

  for (const [path, before] of Object.entries(baseline.symbols)) {
    const destination = !candidate.symbols[path] ? move(path) : undefined;
    const after = candidate.symbols[destination ?? path];

    if (destination) {
      const [domain, name] = destination.split('#');
      findings.push({
        classification: 'breaking',
        path,
        detail: 'Public export moved.',
        approvedMigration: `Import ${name} from ${candidate.name}${domain.slice(1)}.`,
      });
    }

    if (!after) {
      add('breaking', path, before.deprecated ? 'Public export removed after deprecation.' : removedExport);
      continue;
    }

    if (before.value && !after.value) {
      add('breaking', path, 'Runtime value export became type-only.');
    }

    for (const member of Object.keys(before.members)) {
      const replacement = !Object.hasOwn(after.members, member) ? migration?.member(path, member) : undefined;
      const key = replacement ?? member;

      if (!Object.hasOwn(after.members, key)) {
        const retired = migration?.retired(path, member);
        findings.push({
          classification: 'breaking',
          path: `${path}.${member}`,
          detail: removedMember,
          ...(retired ? { approvedMigration: retired } : {}),
        });
        continue;
      }

      if (!before.members[member].startsWith('protected ') && after.members[key].startsWith('protected ')) {
        add('breaking', `${path}.${member}`, 'Public member became protected and is no longer accessible to ordinary consumers.');
        continue;
      }

      if (replacement) {
        findings.push({
          classification: 'breaking',
          path: `${path}.${member}`,
          detail: 'Public member renamed.',
          approvedMigration: `Use ${destination ?? path}.${replacement}.`,
        });
      }

      if (before.members[member] !== after.members[key]) {
        add('review', `${path}.${member}`, 'Public member type or modifiers changed.', before.members[member], after.members[key]);
      }
    }

    for (const member of Object.keys(after.members)) {
      if (!Object.hasOwn(before.members, member)) {
        add('review', `${path}.${member}`, 'Public member added; check implementing/subclassing consumers.');
      }
    }

    for (const key of ['kind', 'shape', 'generics', 'calls', 'constructs'] as const) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
        add(
          'review',
          path,
          `${key} changed; not classified as breaking from text alone.`,
          JSON.stringify(before[key]),
          JSON.stringify(after[key]),
        );
      }
    }

    if (before.deprecated !== after.deprecated) {
      add('deprecation', path, after.deprecated ? 'Deprecation added.' : 'Deprecation removed.');
    }
  }

  for (const [path, symbol] of Object.entries(candidate.symbols)) {
    if (!(path in baseline.symbols)) {
      add(
        symbol.internal ? 'review' : 'addition',
        path,
        symbol.internal ? 'An @internal symbol became public; verify export intent.' : 'Public export added.',
      );
    }
  }

  for (const name of new Set([...Object.keys(baseline.peers), ...Object.keys(candidate.peers)])) {
    if (JSON.stringify(baseline.peers[name]) !== JSON.stringify(candidate.peers[name])) {
      add(
        'review',
        `peer:${name}`,
        'Peer range or optionality changed; validate supported consumer installations.',
        JSON.stringify(baseline.peers[name]),
        JSON.stringify(candidate.peers[name]),
      );
    }
  }

  return findings;
};

/** Extract only declarations and the manifest; never execute or install baseline code. */
export const extractPackageDeclarations = (
  archive: Uint8Array,
  output: string,
  expected?: Pick<PackageManifest, 'name' | 'version'>,
): void => {
  const tar = gunzipSync(archive, { maxOutputLength: 256 * 1024 * 1024 });

  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);

    if (header.every(byte => byte === 0)) {
      break;
    }

    const string = (start: number, length: number): string =>
      header
        .subarray(start, start + length)
        .toString('utf8')
        .replace(/\0.*$/s, '');
    const name = [string(345, 155), string(0, 100)].filter(Boolean).join('/');
    const size = Number.parseInt(string(124, 12).trim(), 8);

    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) {
      throw new Error('Malformed baseline tarball.');
    }

    const file = name.replace(/^package\//, '');

    if (!name.startsWith('package/') || isAbsolute(file) || file.includes('\\') || file.split('/').includes('..')) {
      throw new Error('Unsafe baseline tarball path.');
    }

    if (file === 'package.json' || /\.d\.[cm]?ts$/.test(file)) {
      if (![0, 48].includes(header[156])) {
        throw new Error('Baseline declaration is not a regular file.');
      }

      const path = resolve(output, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, tar.subarray(offset + 512, offset + 512 + size), { flag: 'wx' });
    }

    offset += 512 + Math.ceil(size / 512) * 512;
  }

  if (!existsSync(join(output, 'package.json'))) {
    throw new Error('Baseline tarball has no package manifest.');
  }

  const manifest = readManifest(output);

  if (expected && (manifest.name !== expected.name || manifest.version !== expected.version)) {
    throw new Error('Baseline tarball manifest does not match the requested release package and version.');
  }
};
