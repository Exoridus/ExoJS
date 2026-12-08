import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { comparePackageSurfaces, extractPackageDeclarations, readPackageSurface } from '../../scripts/ci/package-surface.ts';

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
