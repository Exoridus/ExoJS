// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { AssetAnalysisContext } from '#assets/formats/contract';
import { createFbxAssetProcessor, fbxFormat, fbxImport, inspectFbxExternalTextures, parseFbxStructure } from '#importers/fbx/formats';

import { buildFbxBinary, connOO, fbxHeaderNodes, TINY_PNG_BYTES } from './fbxTestData';

const fixtureDir = resolve(process.cwd(), 'test/domains/spatial/fbx/fixtures');

const createContext = (
  path: string,
  files: Readonly<Record<string, Uint8Array>>,
): {
  readonly context: AssetAnalysisContext;
  readonly accessed: string[];
} => {
  const accessed: string[] = [];
  const context: AssetAnalysisContext = {
    path,
    read(target) {
      accessed.push(target);

      return new TextDecoder('utf-8', { fatal: true }).decode(files[target]!);
    },
    bytes(target = path) {
      accessed.push(target);

      return files[target]!;
    },
    json(target = path) {
      return JSON.parse(context.read(target)) as unknown;
    },
    exists(target) {
      return Object.hasOwn(files, target);
    },
    resolve(reference) {
      return reference;
    },
    fail(reason): never {
      throw new Error(reason);
    },
  };

  return { context, accessed };
};

describe('native FBX 7.4 typed import analyzer and cooking foundation', () => {
  test('extracts unambiguous authored names synchronously from binary Blender 7.4 without inflating arrays', () => {
    expect(fbxFormat).toEqual({ id: 'spatial-fbx', extensions: ['fbx'] });
    const bytes = readFileSync(resolve(fixtureDir, 'blender_279_sausage_7400_binary.fbx'));
    const { context } = createContext('sausage.fbx', { 'sausage.fbx': bytes });
    const analysis = fbxImport.analyze!(context);
    expect(analysis.schema).toEqual({
      members: [
        { name: 'nodes', type: { literals: ['Bottom', 'Middle', 'Skeleton', 'Skin', 'Top', 'Top_end'] } },
        { name: 'meshes', type: { literals: ['Cube.002'] } },
        { name: 'materials', type: { literals: [] } },
        { name: 'animations', type: { literals: ['Skeleton|Base', 'Skeleton|Spin', 'Skeleton|Wiggle'] } },
      ],
    });
  });

  test('extracts unambiguous authored names synchronously from ASCII Maya 7.4', () => {
    const bytes = readFileSync(resolve(fixtureDir, 'maya_cube_7400_ascii.fbx'));
    const { context } = createContext('cube.fbx', { 'cube.fbx': bytes });
    const analysis = fbxImport.analyze!(context);
    expect(analysis.schema).toEqual({
      members: [
        { name: 'nodes', type: { literals: ['pCube1'] } },
        { name: 'meshes', type: { literals: [] } },
        { name: 'materials', type: { literals: ['lambert1'] } },
        { name: 'animations', type: { literals: [] } },
      ],
    });
  });

  test('discovers external relative textures without touching unsafe paths and rejects invalid FBX files', () => {
    const fbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Texture',
            props: [
              { kind: 'L', value: 1n },
              { kind: 'S', value: 'Albedo\u0000\u0001Texture' },
              { kind: 'S', value: '' },
            ],
            children: [{ name: 'RelativeFilename', props: [{ kind: 'S', value: 'textures\\albedo.png' }] }],
          },
          {
            name: 'Texture',
            props: [
              { kind: 'L', value: 2n },
              { kind: 'S', value: 'Bad\u0000\u0001Texture' },
              { kind: 'S', value: '' },
            ],
            children: [{ name: 'RelativeFilename', props: [{ kind: 'S', value: '../secret.png' }] }],
          },
        ],
      },
      { name: 'Connections', children: [connOO(1n, 0n)] },
    ]);

    expect(inspectFbxExternalTextures(parseFbxStructure(fbx))).toEqual(['textures/albedo.png']);
    const { context, accessed } = createContext('prop.fbx', {
      'prop.fbx': fbx,
      'textures/albedo.png': TINY_PNG_BYTES,
    });
    fbxImport.analyze!(context);
    expect(accessed).toContain('textures/albedo.png');

    const bad = createContext('broken.fbx', { 'broken.fbx': new TextEncoder().encode('not-an-fbx') });
    expect(() => fbxImport.analyze!(bad.context)).toThrow();
  });

  test('standalone createFbxAssetProcessor validates options and produces deterministic identity', () => {
    const processor = createFbxAssetProcessor();
    expect(processor.id).toBe('fbx');
    expect(processor.identity()).toBe('exojs-fbx@7400;spatial-model@2;rate=auto');
    expect(processor.identity({ animationSampleRate: 60 })).toBe('exojs-fbx@7400;spatial-model@2;rate=60');
    expect(() => processor.identity({ animationSampleRate: 0 })).toThrow(TypeError);
    expect(() => processor.identity({ unknown: true })).toThrow(TypeError);
  });
});
