import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TwoBoneIk3D } from '@codexo/exojs/animation';
import { GltfAssetType, type GltfInstance, NativeMeshoptDecoder } from '@codexo/exojs/gltf';
import { Vector3 } from '@codexo/exojs/math';
import { expect, test } from 'vitest';

import { createGltfLoader } from './gltfTestData';

const bytes = (name: string) => readFileSync(resolve(import.meta.dirname, `../../../../examples/assets/models/${name}.glb`));

// Node has no Basis worker. Omit only the material/texture bindings and keep the original
// compressed binary, skin, node transforms and animation channels for the native importer.
const wanderer = () => {
  const file = bytes('meridian/wanderer');
  const end = 20 + file.readUInt32LE(12);
  const json = JSON.parse(file.toString('utf8', 20, end)) as {
    images?: unknown;
    textures?: unknown;
    samplers?: unknown;
    materials?: unknown;
    meshes: Array<{ primitives: Array<{ material?: number }> }>;
    extensionsRequired: string[];
    extensionsUsed: string[];
  };
  delete json.images;
  delete json.textures;
  delete json.samplers;
  delete json.materials;

  for (const mesh of json.meshes) {
    for (const primitive of mesh.primitives) {
      delete primitive.material;
    }
  }

  for (const key of ['extensionsRequired', 'extensionsUsed'] as const) {
    json[key] = json[key].filter(name => name !== 'KHR_texture_basisu');
  }

  return { json, buffers: [Uint8Array.from(file.subarray(end + 8)).buffer] };
};

const limb = (actor: GltfInstance, name: string) => {
  const end = actor.getNode(name);
  const middle = end.parent!;
  const root = middle.parent!;
  const target = end.transform.toWorld(new Vector3(), new Vector3());

  return { root, middle, end, target };
};

const checkRest = (actor: GltfInstance, names: string[]) => {
  for (const name of names) {
    const { root, middle, end, target } = limb(actor, name);
    expect(new TwoBoneIk3D(root, middle, end).solve({ target })).toBeLessThan(1e-8);
  }
};

test('accepts exported Wayfarer limbs and identifies the unsupported animated chest scale', async () => {
  const loader = createGltfLoader();

  try {
    const model = await loader.load({ type: GltfAssetType, source: Uint8Array.from(bytes('wayfarer')).buffer });
    const actor = model.instantiate();
    checkRest(actor, ['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']);
    actor.playAnimation('Idle');
    actor.animator!.seek(0.5).evaluate();
    const chest = actor.getNode('Chest');
    const scale = chest.scale.clone();
    const { root, middle, end, target } = limb(actor, 'LeftHand');
    expect(() => new TwoBoneIk3D(root, middle, end).solve({ target })).toThrow(/Chest.*1\.01.*exclude nonuniform scale animation/);
    expect(chest.scale.clone()).toEqual(scale);
    checkRest(actor, ['LeftFoot', 'RightFoot']);
    actor.destroy();
  } finally {
    loader.destroy();
  }
});

test('accepts unmodified Wanderer joint scales at rest and throughout every clip', async () => {
  const loader = createGltfLoader();

  try {
    const model = await loader.load({ type: new GltfAssetType(new NativeMeshoptDecoder()), source: wanderer() });
    const actor = model.instantiate();
    const tips = ['hand_l', 'hand_r', 'foot_l', 'foot_r'];
    checkRest(actor, tips);
    expect(model.animations).toHaveLength(49);

    for (const clip of model.animations) {
      actor.playAnimation(clip.name);

      for (const phase of [0, 0.25, 0.5, 0.75, 1]) {
        actor.animator!.seek(clip.duration * phase).evaluate();
        checkRest(actor, tips);
      }
    }

    actor.destroy();
  } finally {
    loader.destroy();
  }
});
