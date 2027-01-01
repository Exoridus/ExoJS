import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { MultiLimbIk3D, PoseModifierStack3D, TwoBoneIk3D } from '@codexo/exojs/animation';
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

const checkSample = (actor: GltfInstance, names: string[]) => {
  for (const name of names) {
    const { root, middle, end, target } = limb(actor, name);
    const upper = root.rotation.clone();
    const lower = middle.rotation.clone();
    expect(new TwoBoneIk3D(root, middle, end).solve({ target })).toBeLessThan(1e-8);
    root.rotation.copy(upper);
    middle.rotation.copy(lower);
  }
};

test('accepts exported Wayfarer limbs and identifies the unsupported animated chest scale', async () => {
  const loader = createGltfLoader();

  try {
    const model = await loader.load({ type: GltfAssetType, source: Uint8Array.from(bytes('wayfarer')).buffer });
    const actor = model.instantiate();
    checkSample(actor, ['LeftHand', 'RightHand', 'LeftFoot', 'RightFoot']);
    const goals = ['LeftFoot', 'RightFoot', 'LeftHand', 'RightHand'].map(name => limb(actor, name));
    const solver = new MultiLimbIk3D(actor.getNode('Hips'), goals, { maxShift: 0.1 });
    solver.apply(0);
    expect(solver.residual).toBeLessThan(1e-8);
    actor.playAnimation('Idle');
    actor.animator!.seek(0.5).evaluate();
    const chest = actor.getNode('Chest');
    const scale = chest.scale.clone();
    const { root, middle, end, target } = limb(actor, 'LeftHand');
    expect(() => new TwoBoneIk3D(root, middle, end).solve({ target })).toThrow(/Chest.*1\.01.*exclude nonuniform scale animation/);
    expect(() => solver.apply(0.5)).toThrow(/Chest.*1\.01/);
    expect(chest.scale.clone()).toEqual(scale);
    checkSample(actor, ['LeftFoot', 'RightFoot']);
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
    checkSample(actor, tips);
    expect(model.animations).toHaveLength(49);

    const goals = tips.map(name => limb(actor, name));
    const solver = new MultiLimbIk3D(actor.getNode('pelvis'), goals, { maxShift: 0.1 });
    const stack = new PoseModifierStack3D(solver.joints, [{ stage: 'pose', modifier: solver }]);
    const origin = new Vector3();

    const sample = () => {
      actor.animator!.evaluate();
      checkSample(actor, tips);

      for (const { root, end, target } of goals) {
        end.transform.toWorld(origin, target).lerp(root.transform.toWorld(origin, new Vector3()), 0.05);
      }
    };

    for (const clip of model.animations) {
      actor.playAnimation(clip.name);

      for (const phase of [0, 0.25, 0.5, 0.75, 1]) {
        const time = clip.duration * phase;
        actor.animator!.seek(time);
        stack.evaluate(time, 0, sample);
        expect(solver.residual).toBeLessThan(0.00002);
      }
    }

    actor.destroy();
  } finally {
    loader.destroy();
  }
});
