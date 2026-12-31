// @vitest-environment node
import type { AssetAnalysisContext } from '@codexo/exojs/assets/formats';
import { describe, expect, test } from 'vitest';

import { gltfFormat, gltfImport } from '#importers/gltf/formats';

import { glbBytes } from './gltfTestData';

const authored = {
  asset: { version: '2.0' },
  nodes: [{ name: 'Root' }, { name: 'RightHand' }, { name: 'Repeated' }, { name: 'Repeated' }, {}],
  meshes: [{ name: 'Body', extras: { targetNames: ['Smile', 'Blink'] } }],
  materials: [{ name: 'Canvas' }],
  animations: [{ name: 'Walk' }, { name: 'Idle' }, { name: 'Walk' }],
  scenes: [{ name: 'Main' }],
};

const context = (extension: 'glb' | 'gltf'): AssetAnalysisContext => ({
  path: `models/character.${extension}`,
  read: () => JSON.stringify(authored),
  json: () => authored,
  bytes: () => new Uint8Array(glbBytes(authored)),
  exists: () => true,
  resolve: reference => `models/${reference}`,
  fail: reason => {
    throw new Error(reason);
  },
});

describe('native glTF typed import analyzer', () => {
  test.each(['glb', 'gltf'] as const)('extracts unambiguous authored names from %s without importing browser resources', extension => {
    const analysis = gltfImport.analyze!(context(extension));
    expect(analysis.schema).toEqual({
      members: [
        { name: 'nodes', type: { literals: ['RightHand', 'Root'] } },
        { name: 'meshes', type: { literals: ['Body'] } },
        { name: 'materials', type: { literals: ['Canvas'] } },
        { name: 'animations', type: { literals: ['Idle'] } },
        { name: 'scenes', type: { literals: ['Main'] } },
        { name: 'morphTargets', type: { literals: ['Blink', 'Smile'] } },
      ],
    });
    expect(gltfImport.resource!.type('CharacterSchema')).toBe('GltfModel<CharacterSchema>');
    expect(gltfImport.runtime).toEqual({ module: '@codexo/exojs/gltf', name: 'GltfAssetType' });
    expect(gltfImport.id).toBe(gltfFormat.id);
    expect(gltfImport.extensions).toEqual(['gltf', 'glb']);
    expect(typeof document).toBe('undefined');
  });

  test('rejects invalid containers and unsupported required extensions with a build diagnostic', () => {
    expect(() => gltfImport.analyze!({ ...context('glb'), bytes: () => new Uint8Array([0xff]) })).toThrow('UTF-8');
    expect(() =>
      gltfImport.analyze!({
        ...context('gltf'),
        json: () => ({ ...authored, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'] }),
      }),
    ).toThrow('required extension');
  });
});
