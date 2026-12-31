import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Time } from '@codexo/exojs';
import { AnimationSystem } from '@codexo/exojs/animation';
import { describe, expect, test } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { Node3D } from '#rendering/3d/Node3D';

import { createGltfLoader } from './gltfTestData';

describe('real Blender-exported Wayfarer character', () => {
  test('loads its GLB, shares all five primitives, and independently animates 24-joint poses and facial morphs', async () => {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../examples/assets/models/wayfarer.glb');
    const bytes = Uint8Array.from(readFileSync(path)).buffer;
    const loader = createGltfLoader();
    const animationSystem = new AnimationSystem();

    try {
      const model = await loader.load({ type: GltfAssetType, source: bytes });
      expect(model.generator).toContain('Khronos glTF Blender I/O');
      expect(model.skins[0]!.jointCount).toBe(24);
      expect(model.skinDefinitions[0]).not.toHaveProperty('inverseBindMatrices');
      expect(model.animations.map(clip => clip.name).sort()).toEqual(['Action', 'Idle', 'Run', 'Walk']);
      expect(model.getMesh('WayfarerGeometry').targetNames).toEqual(['Smile', 'Blink']);
      const first = model.instantiate();
      const second = model.instantiate();
      expect(first.meshes).toHaveLength(5);
      expect(second.meshes).toHaveLength(5);

      for (let primitive = 0; primitive < 5; primitive++) {
        expect(first.getMesh('Wayfarer', primitive)).toBeInstanceOf(DeformedMesh3D);
        expect(first.meshes[primitive]!.geometry).toBe(second.meshes[primitive]!.geometry);
        expect(first.meshes[primitive]!.material).toBe(second.meshes[primitive]!.material);
      }

      const nodeIndex = first.nodes.indexOf(first.getNode('Wayfarer'));
      first.setMorphWeight('Wayfarer', 'Smile', 0.75).setMorphWeight('Wayfarer', 'Blink', 0.2);
      expect(first.morphWeights.get(nodeIndex)!.values[0]).toBe(0.75);
      expect(second.morphWeights.get(nodeIndex)!.values[0]).toBe(0);
      expect(first.getMaterial('Brushed brass')).toBe(second.getMaterial('Brushed brass'));
      const socket = first.getNode('RightHandSocket');
      const attachment = first.attach('RightHandSocket', new Node3D('parcel'));
      expect(attachment.parent).toBe(socket);
      const before = socket.getWorldMatrix().elements.slice();
      first.playAnimation('Action');
      second.playAnimation('Idle');
      animationSystem.add(first.animator!);
      animationSystem.add(second.animator!);
      animationSystem.preFrame(Time.seconds(0.35));
      first.skeletons[0]!.update();
      second.skeletons[0]!.update();
      expect(first.skeletons[0]!.worldSkinningMatrices).not.toEqual(second.skeletons[0]!.worldSkinningMatrices);
      expect(Array.from(socket.getWorldMatrix().elements)).not.toEqual(Array.from(before));
      expect(Array.from(first.skeletons[0]!.worldSkinningMatrices).every(Number.isFinite)).toBe(true);
      first.playAnimation('Run', { fade: 0.25 });
      animationSystem.preFrame(Time.seconds(0.125));
      first.destroy();
      expect(attachment.destroyed).toBe(true);
      expect(model.meshes[0]!.primitives.every(primitive => !primitive.geometry.destroyed)).toBe(true);
      expect(second.getNode('RightHandSocket').destroyed).toBe(false);
      second.destroy();
    } finally {
      animationSystem.destroy();
      loader.destroy();
    }
  });
});
