import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import {
  comparePackageSurfaces,
  extractPackageDeclarations,
  readPackageSurface,
  recordClockMigration,
  recordExoARetirement,
  recordShaderMigration,
} from '../../scripts/ci/package-surface.ts';

const roots: string[] = [];

const surface = (source: string, extra: Record<string, unknown> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'exo-api-'));
  roots.push(root);
  mkdirSync(join(root, 'dist'));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: '@test/api',
      version: '1.0.0',
      type: 'module',
      exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
      ...extra,
    }),
  );
  writeFileSync(join(root, 'dist/index.d.ts'), source);

  return readPackageSurface(root);
};

const compare = (before: string, after: string) => comparePackageSurfaces(surface(before), surface(after));
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('compiler-resolved public package surface', () => {
  it('detects an erased class re-export even if its underlying class is unchanged', () => {
    const before = 'declare class Vector { x: number }; export { Vector }';
    const after = 'declare class Vector { x: number }; export type { Vector }';
    expect(compare(before, after)).toContainEqual(
      expect.objectContaining({ path: '.#Vector', classification: 'breaking', detail: 'Runtime value export became type-only.' }),
    );
  });

  it('only credits verified import moves and still checks the moved class members', () => {
    const archive = '6b82bf7fa0a93b01e257e6d6c706bba4e12d8600a335ea4cd36310fc38cfbd54';
    const before = surface('export declare class Vector { x: number; y: number }', { name: '@codexo/exojs' });
    const after = surface('export declare class Vector { x: number }', {
      name: '@codexo/exojs',
      exports: { './math': { types: './dist/index.d.ts', import: './dist/index.js' } },
    });
    const removals = (hash: string) => comparePackageSurfaces(before, after, hash).filter(change => change.classification === 'breaking');
    expect(removals('other').find(change => change.path === '.#Vector')?.approvedMigration).toBeUndefined();
    const moved = removals(archive);
    expect(moved.find(change => change.path === '.#Vector')?.approvedMigration).toContain('@codexo/exojs/math');
    expect(moved.filter(change => !change.approvedMigration).map(change => change.path)).toContain('.#Vector.y');
  });

  it('pins 0.24 moves to the released package and verifies inherited and protected members at their destination', () => {
    const archive = '17c671c1a5fb506d54a122c4202a022b95464ac7a3545991fe99957ae7bdf119';
    const entry = (path: string) => ({
      name: '@codexo/exojs',
      exports: { [path]: { types: './dist/index.d.ts', import: './dist/index.js' } },
    });
    const before = surface('export declare class SunLight { height: number; onEnable(): void }', entry('./lighting/2d'));
    const after = surface('export declare class DirectionalLight { elevationSlope: number; onEnable(): void }', entry('./lighting/2d'));
    const flags = (hash: string) =>
      comparePackageSurfaces(before, after, hash)
        .filter(item => item.classification === 'breaking' && !item.approvedMigration)
        .map(item => item.path);
    expect(flags('unverified')).toEqual(['./lighting/2d#SunLight']);
    expect(flags(archive)).toEqual([]);
    const target = after.symbols['./lighting/2d#DirectionalLight']!;
    target.members.elevationSlope = 'protected number';
    delete target.members.onEnable;
    expect(flags(archive)).toEqual(['./lighting/2d#SunLight.height', './lighting/2d#SunLight.onEnable']);
    target.value = false;
    expect(flags(archive)).toContain('./lighting/2d#SunLight');
    target.internal = true;
    expect(flags(archive)).toEqual(['./lighting/2d#SunLight']);
    const old = surface('export interface Pose { x: number }', entry('./animation/3d'));
    const next = surface('export interface Pose { x: number }', entry('./animation'));
    const missing = () =>
      comparePackageSurfaces(old, next, archive).filter(item => item.classification === 'breaking' && !item.approvedMigration);
    expect(missing()).toHaveLength(0);
    next.exports['./animation'] = ['types'];
    expect(missing()).toHaveLength(2);
  });

  it('rejects a navigation replacement without a way to bind the query', () => {
    const archive = '17c671c1a5fb506d54a122c4202a022b95464ac7a3545991fe99957ae7bdf119';
    const entry = (path: string) => ({
      name: '@codexo/exojs',
      exports: { [path]: { types: './dist/index.d.ts', import: './dist/index.js' } },
    });
    const old = surface('export interface NavigationAgentOptions { pathfinder?: object }', entry('./navigation/2d'));
    const next = surface(
      `
      export interface NavigationAgentOptions {}
      export declare class NavigationAgentComponent<S> {}
      export interface RouteQuery<S> { readonly findPathBetween: (space:S)=>unknown }
      export interface NavigationDomainOptions<S> { readonly query?: RouteQuery<S> }
      export declare class NavigationDomain<S> {
        constructor(space: S, options?: NavigationDomainOptions<S>);
        createAgent(): NavigationAgentComponent<S>;
      }
    `,
      entry('./navigation'),
    );
    const missing = () =>
      comparePackageSurfaces(old, next, archive).filter(item => item.classification === 'breaking' && !item.approvedMigration);
    expect(missing()).toHaveLength(0);
    delete next.symbols['./navigation#NavigationDomainOptions']!.members.query;
    expect(missing().map(item => item.path)).toEqual(['./navigation/2d#NavigationAgentOptions.pathfinder']);
  });

  it('retains shared properties of a union when the first type is a constructor', () => {
    const declarations = 'type Factory = abstract new (...args: never[]) => unknown; type Tag = string & {}; ';
    const a = surface(`${declarations}export type Reference = Factory | Tag`);
    const b = surface(`${declarations}export type Reference = Tag | Factory`);
    expect(Object.keys(a.symbols['.#Reference']!.members)).toContain('toString');
    expect(comparePackageSurfaces(b, a).filter(item => item.classification === 'breaking')).toEqual([]);
  });

  it.each([
    ['package/../escape.d.ts', '0'],
    ['package/index.d.ts', '2'],
  ])('rejects unsafe registry archive entries: %s (%s)', (name, type) => {
    const root = mkdtempSync(join(tmpdir(), 'exo-api-archive-'));
    roots.push(root);
    const header = Buffer.alloc(512);
    header.write(name);
    header.write('00000000000', 124);
    header.write(type, 156);
    expect(() => extractPackageDeclarations(gzipSync(Buffer.concat([header, Buffer.alloc(1024)])), root)).toThrow();
  });

  it.each([
    { name: '@test/unexpected', version: '1.0.0' },
    { name: '@test/api', version: '2.0.0' },
  ])('binds extracted package metadata to the requested release identity: %j', manifest => {
    const root = mkdtempSync(join(tmpdir(), 'exo-api-archive-'));
    roots.push(root);
    const body = Buffer.from(JSON.stringify(manifest));
    const header = Buffer.alloc(512);
    header.write('package/package.json');
    header.write(body.length.toString(8).padStart(11, '0'), 124);
    header.write('0', 156);
    const archive = gzipSync(Buffer.concat([header, body, Buffer.alloc(512 - body.length + 1024)]));
    expect(() => extractPackageDeclarations(archive, root, { name: '@test/api', version: '1.0.0' })).toThrow('does not match');
  });
  it('ignores formatting, comments and private class implementation', () => {
    expect(
      compare(
        'export declare class Value { private x; run(value: number): void; }',
        '/* formatted */ export declare class Value { private changed;\n run(value:number):void;\n}',
      ),
    ).toEqual([]);
  });

  it('records removed exports and public methods as proven breaking surfaces', () => {
    const results = compare('export interface A { run(): void; } export declare const value: number;', 'export interface A {}');
    expect(results.filter(finding => finding.classification === 'breaking').map(finding => finding.path)).toEqual(['.#A.run', '.#value']);
  });

  it('limits the clock migration to five members of the published Core archive', () => {
    const findings = compare(
      'export interface PhysicsWorldOptions { fixedDelta: number; maxSubSteps: number; frameAlphaSource(): number } export interface PhysicsWorld { timeStepper: object; frameAlphaSource(): number; step(): void }',
      'export interface PhysicsWorldOptions {} export interface PhysicsWorld {}',
    ).map(finding => ({ ...finding, path: finding.path.replace('.#', './physics#') }));
    recordClockMigration('another-archive', findings);
    expect(findings.some(finding => finding.approvedMigration)).toBe(false);
    recordClockMigration('6b82bf7fa0a93b01e257e6d6c706bba4e12d8600a335ea4cd36310fc38cfbd54', findings);
    const removals = findings.filter(finding => finding.classification === 'breaking');
    expect(removals).toHaveLength(6);
    expect(removals.filter(finding => !finding.approvedMigration).map(finding => finding.path)).toEqual(['./physics#PhysicsWorld.step']);
  });

  it('keeps the shader migration specific to the released declarations and their replacements', () => {
    const archive = '6b82bf7fa0a93b01e257e6d6c706bba4e12d8600a335ea4cd36310fc38cfbd54';
    const before = surface(`
      export interface UniformSchemaOptions { uniforms?: object; uniformBlocks?: object }
      export interface ShaderOptions extends UniformSchemaOptions { glsl?: string; wgsl?: string }
      export declare class Shader { uniforms: object; uniformBlocks: object; id: number }
      export type AnyShader = Shader;
      export interface ShaderFilterSourceOptions { glsl?: string }
      export interface ShaderFilterOptions { shader?: Shader }
      export declare class ShaderFilter { static from(shader: Shader): ShaderFilter; uniforms: object }
      export declare function createFilterShader(): Shader;
      export declare class UniformBlock {}
      export declare class UniformArray {}
    `);
    const after = surface(`
      export interface UniformSchemaOptions { uniformSchema?: object; uniformBlockSchema?: object }
      export interface ShaderOptions extends UniformSchemaOptions { glsl?: string; wgsl?: string; autoUpgrade?: boolean }
      export declare class Shader { constructor(options: ShaderOptions); uniformSchema: object; uniformBlockSchema: object; uniformLayout: object; id: number }
      export type AnyShader = Shader;
      export interface ShaderFilterOptions { shader?: Shader }
      export declare class ShaderFilter { constructor(options: ShaderFilterOptions) }
    `);
    const findings = comparePackageSurfaces(before, after);
    const candidate = { ...after, name: '@codexo/exojs' };
    const approved = () => findings.filter(finding => finding.approvedMigration);
    recordShaderMigration('other', candidate, findings);
    recordShaderMigration(archive, after, findings);
    const missingLayout = structuredClone(candidate);
    delete missingLayout.symbols['.#Shader']!.members.uniformLayout;
    recordShaderMigration(archive, missingLayout, findings);
    expect(approved()).toHaveLength(0);

    const protectedMember = {
      ...findings.find(finding => finding.path === '.#Shader.uniforms')!,
      detail: 'Public member became protected and is no longer accessible to ordinary consumers.',
    };
    recordShaderMigration(archive, candidate, [protectedMember]);
    expect(protectedMember.approvedMigration).toBeUndefined();

    recordShaderMigration(archive, candidate, findings);
    expect(approved()).toHaveLength(12);
    expect(
      findings
        .filter(finding => finding.classification === 'breaking' && !finding.approvedMigration)
        .map(finding => finding.path)
        .sort(),
    ).toEqual(['.#ShaderFilter.uniforms', '.#UniformArray']);
  });

  it('approves exactly the published ExoA removals only with the public ExoPack replacement', () => {
    const archive = '3e706f59ca6ef8bf936c231fb301db2214d92d8448aa9c5968204fe7eb8bb60b';
    const retired = surface(`
      export declare class AssetManifest {}
      export declare class ContainerReader {}
      export interface AssetManifestOptions {}
      export interface ManifestPack {}
      export interface ContainerBlock {}
      export type ContainerCodec = string;
      export interface ContainerEntry {}
      export interface ParsedContainer {}
      export interface ContainerReaderOptions {}
      export interface LoadContainerOptions {}
      export interface LoadManifestOptions {}
      export declare class Loader { loadContainer(): void; loadManifest(): void; unrelated(): void }
      export declare class LoaderScope { loadContainer(): void }
      export declare const unrelated: number;
    `);
    const replacement = surface(
      `
      export declare class AssetPack {
        constructor(source: string);
        open(): Promise<void>;
        entry(key: string): AssetPackEntry | undefined;
        read(key: string): Promise<Uint8Array>;
        stream(key: string): AsyncIterable<Uint8Array>;
        close(): Promise<void>;
      }
      export interface AssetPackOptions {}
      export interface AssetPackReadOptions {}
      export interface AssetPackSource {}
      export interface AssetPackBlock {}
      export type AssetPackCodec = string;
      export interface AssetPackEntry {}
      export interface AssetPackHeader {}
      export interface MountAssetPackOptions {}
      export declare class Loader {
        constructor();
        mount(pack: AssetPack): Promise<void>;
        unmount(pack: AssetPack): boolean;
        createScope(): LoaderScope;
        load(key: string): Promise<unknown>;
      }
      export declare class LoaderScope { load(key: string): Promise<unknown>; destroy(): void }
    `,
      {
        name: '@codexo/exojs',
        exports: {
          './assets': { types: './dist/index.d.ts', import: './dist/index.js' },
          './exopack': { types: './dist/index.d.ts', import: './dist/index.js' },
        },
      },
    );
    const findings = comparePackageSurfaces(
      retired,
      surface(`
      export declare class Loader {}
      export declare class LoaderScope {}
    `),
    ).map(finding => ({ ...finding, path: finding.path.replace('.#', './assets#') }));
    const wrongPath = { ...findings.find(finding => finding.path === './assets#ContainerReader')!, path: '.#ContainerReader' };
    const wrongClassification = {
      ...findings.find(finding => finding.path === './assets#Loader.loadContainer')!,
      classification: 'review' as const,
    };
    const wrongDetail = {
      ...findings.find(finding => finding.path === './assets#Loader.loadManifest')!,
      detail: 'Public member became protected and is no longer accessible to ordinary consumers.',
    };
    findings.push(wrongPath, wrongClassification, wrongDetail);
    const approved = () => findings.filter(finding => finding.approvedMigration);
    recordExoARetirement(undefined, replacement, findings);
    recordExoARetirement('another-archive', replacement, findings);
    recordExoARetirement(archive, { ...replacement, name: '@test/unexpected' }, findings);

    const missingEntry = structuredClone(replacement);
    delete missingEntry.exports['./exopack'];
    recordExoARetirement(archive, missingEntry, findings);
    const missingConstruct = structuredClone(replacement);
    missingConstruct.symbols['./exopack#AssetPack']!.constructs = [];
    recordExoARetirement(archive, missingConstruct, findings);
    const typeOnly = structuredClone(replacement);
    typeOnly.symbols['./exopack#AssetPack']!.value = false;
    recordExoARetirement(archive, typeOnly, findings);
    const missingMethod = structuredClone(replacement);
    delete missingMethod.symbols['./assets#Loader']!.members.mount;
    recordExoARetirement(archive, missingMethod, findings);
    const nonCallable = structuredClone(replacement);
    nonCallable.symbols['./assets#Loader']!.members.mount = 'string';
    recordExoARetirement(archive, nonCallable, findings);
    const protectedMethod = structuredClone(replacement);
    protectedMethod.symbols['./assets#LoaderScope']!.members.load = 'protected (key: string) => Promise<unknown>';
    recordExoARetirement(archive, protectedMethod, findings);
    const missingType = structuredClone(replacement);
    delete missingType.symbols['./exopack#AssetPackEntry'];
    recordExoARetirement(archive, missingType, findings);
    expect(approved()).toHaveLength(0);

    recordExoARetirement(archive, replacement, findings);
    expect(approved()).toHaveLength(14);
    expect(approved().every(finding => finding.classification === 'breaking')).toBe(true);
    expect(findings.filter(finding => !finding.approvedMigration)).toEqual([
      expect.objectContaining({ path: './assets#Loader.unrelated' }),
      expect.objectContaining({ path: './assets#unrelated' }),
      wrongPath,
      wrongClassification,
      wrongDetail,
    ]);
  });

  it('distinguishes declared members from the record prototype', () => {
    const results = compare('export interface A { toString(): string; valueOf(): number; __proto__: string }', 'export interface A {}');
    expect(
      results
        .filter(finding => finding.classification === 'breaking')
        .map(finding => finding.path)
        .sort(),
    ).toEqual(['.#A.__proto__', '.#A.toString', '.#A.valueOf']);
  });

  it('compares string enum instances with string aliases and checks runtime enum members', () => {
    const mode = 'export declare enum Mode { Idle = "idle", Active = "active" }';
    const results = compare('export type Mode = "idle" | "active";', mode);
    expect(results.some(finding => finding.classification === 'breaking')).toBe(false);
    expect(results).toContainEqual(expect.objectContaining({ path: '.#Mode', classification: 'review' }));
    expect(compare(mode, 'export declare enum Mode { Idle = "idle" }')).toContainEqual(
      expect.objectContaining({ path: '.#Mode.static Active', classification: 'breaking' }),
    );
  });

  it('retains protected subclass contracts and identifies lost public access', () => {
    expect(compare('export declare class Value { protected run(): void; }', 'export declare class Value {}')).toEqual([
      expect.objectContaining({ classification: 'breaking', path: '.#Value.run' }),
    ]);
    expect(compare('export declare class Value { run(): void; }', 'export declare class Value { protected run(): void; }')).toEqual([
      expect.objectContaining({ classification: 'breaking', path: '.#Value.run' }),
    ]);
  });

  it('resolves reexports rather than comparing declaration-file text', () => {
    expect(compare('declare class A { x: number; } export { A };', 'export declare class A { x: number; }')).toEqual([]);
  });

  it('does not call widened or narrowed signatures breaking from their text', () => {
    for (const [before, after] of [
      ['number', 'number | string'],
      ['number | string', 'number'],
    ]) {
      const results = compare(`export declare function f(value: ${before}): void;`, `export declare function f(value: ${after}): void;`);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every(finding => finding.classification === 'review')).toBe(true);
    }
  });

  it('detects changed generic constraints, union types, constructors and optional properties', () => {
    const results = compare(
      'export type Mode = "a" | "b"; export declare class Box<T extends string> { constructor(x: number); value?: T; }',
      'export type Mode = "a" | "c"; export declare class Box<T extends number> { constructor(x: string); value: T; }',
    );
    expect(results.map(finding => finding.path)).toEqual(expect.arrayContaining(['.#Mode', '.#Box', '.#Box.value']));
    expect(results.every(finding => finding.classification === 'review')).toBe(true);
  });

  it('identifies deprecation lifecycle and newly public internal symbols', () => {
    const results = compare(
      'export declare const value: number;',
      '/** @deprecated Use next. */ export declare const value: number;\n/** @internal */ export declare const next: number;',
    );
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ classification: 'deprecation', path: '.#value' }),
        expect.objectContaining({ classification: 'review', path: '.#next' }),
      ]),
    );
  });

  it('compares public subpaths and peer optionality without treating target-file relocation as a break', () => {
    const before = surface('export {};', {
      peerDependencies: { react: '^19' },
      exports: { '.': { types: './dist/index.d.ts' }, './extra': './dist/extra.js' },
    });
    const after = surface('export {};', { peerDependencies: { react: '^19 || ^20' }, peerDependenciesMeta: { react: { optional: true } } });
    const results = comparePackageSurfaces(before, after);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ classification: 'breaking', path: './extra' }),
        expect.objectContaining({ classification: 'review', path: 'peer:react' }),
      ]),
    );
  });

  it('rejects missing declaration inputs instead of treating them as empty APIs', () => {
    expect(() => surface('export {};', { exports: { '.': { types: './absent.d.ts' } } })).toThrow('missing declaration');
  });
});
