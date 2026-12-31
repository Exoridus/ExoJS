import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Loader } from '@codexo/exojs/assets';
import { DataTexture } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import type { GltfInstance } from '#importers/gltf/GltfInstance';
import type { GltfModel } from '#importers/gltf/GltfModel';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import type { Material3D } from '#rendering/3d/Material3D';

interface Observation {
  readonly name: string;
  readonly ref: WeakRef<object>;
}

const observe = (name: string, value: object): Observation => ({ name, ref: new WeakRef(value) });

/** Real major collections and macrotask hops, matching the native Loader retention tests. */
const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('globalThis.gc is unavailable - the test project must pass --expose-gc to the fork pool');
  }

  for (let pass = 0; pass < 10; pass++) {
    gc();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

const expectCollected = (observations: readonly Observation[]): void => {
  const retained = observations.filter(observation => observation.ref.deref() !== undefined).map(observation => observation.name);
  expect(retained).toEqual([]);
};

const dataTexture = (material: Material3D, slot: number): DataTexture => {
  const texture = material.textureBindings?.textures[slot];

  if (!(texture instanceof DataTexture)) {
    throw new Error(`The real deformed material must expose a DataTexture at slot ${slot}.`);
  }

  return texture;
};

const deformedMeshes = (instance: GltfInstance): DeformedMesh3D[] =>
  instance.meshes.map(mesh => {
    if (!(mesh instanceof DeformedMesh3D)) {
      throw new Error('The authored Wayfarer fixture must bind every primitive as a deformed mesh.');
    }

    return mesh;
  });

/** A separate synchronous frame prevents the test's own locals from retaining the retired borrower. */
const prepareBorrowers = (
  model: GltfModel,
): {
  survivor: GltfInstance;
  retired: Observation[];
  retained: Observation[];
} => {
  const first = model.instantiate({ name: 'retired borrower', loop: true });
  const second = model.instantiate({ name: 'surviving borrower', loop: true });

  try {
    const firstController = first.animator;
    const secondController = second.animator;

    if (firstController === undefined || secondController === undefined) {
      throw new Error('The real character must have native animation controllers.');
    }

    first.playAnimation('Action');
    second.playAnimation('Walk');
    firstController.update(0.2);
    secondController.update(0.35);
    const retired = [
      observe('retired instance', first),
      observe('retired controller', firstController),
      observe('retired target', first.animationTarget),
    ];
    const retained = [
      observe('model', model),
      observe('surviving instance', second),
      observe('surviving controller', secondController),
      observe('surviving target', second.animationTarget),
    ];
    const firstMeshes = deformedMeshes(first);
    const secondMeshes = deformedMeshes(second);
    expect(firstMeshes).toHaveLength(5);
    expect(secondMeshes).toHaveLength(5);

    for (const [index, firstMesh] of firstMeshes.entries()) {
      const secondMesh = secondMeshes[index]!;
      // These getters instantiate the real static skin/morph cache entries,
      // per-instance palettes, and shared deformation shader leases.
      const firstMaterial = firstMesh.renderMaterial;
      const secondMaterial = secondMesh.renderMaterial;
      const skin = dataTexture(firstMaterial, 9);
      const morph = dataTexture(firstMaterial, 10);
      const firstPalette = dataTexture(firstMaterial, 11);
      const secondPalette = dataTexture(secondMaterial, 11);
      expect(secondMesh.geometry).toBe(firstMesh.geometry);
      expect(secondMesh.material).toBe(firstMesh.material);
      expect(dataTexture(secondMaterial, 9)).toBe(skin);
      expect(dataTexture(secondMaterial, 10)).toBe(morph);
      expect(secondPalette).not.toBe(firstPalette);
      expect(firstMaterial.shader).toBe(secondMaterial.shader);
      retired.push(
        observe(`retired primitive ${index}`, firstMesh),
        observe(`retired material proxy ${index}`, firstMaterial),
        observe(`retired palette ${index}`, firstPalette),
      );
      retained.push(
        observe(`geometry ${index}`, firstMesh.geometry),
        observe(`material ${index}`, firstMesh.material),
        observe(`shared skin texture ${index}`, skin),
        observe(`shared morph texture ${index}`, morph),
        observe(`surviving primitive ${index}`, secondMesh),
        observe(`surviving material proxy ${index}`, secondMaterial),
        observe(`surviving palette ${index}`, secondPalette),
        observe(`deformation shader ${index}`, firstMaterial.shader!),
        observe(`skin weights ${index}`, firstMesh.deformation.skin!.weights),
        observe(`morph targets ${index}`, firstMesh.deformation.morph!.targets),
      );
    }

    for (const [index, pose] of first.skeletons.entries()) {
      retired.push(observe(`retired pose ${index}`, pose));
    }

    for (const [index, pose] of second.skeletons.entries()) {
      retained.push(observe(`surviving pose ${index}`, pose));
    }

    first.destroy();
    expect(first.destroyed).toBe(true);
    expect(model.destroyed).toBe(false);

    for (const [index, mesh] of secondMeshes.entries()) {
      const material = mesh.renderMaterial;
      expect(firstMeshes[index]!.destroyed).toBe(true);
      expect(mesh.geometry.destroyed).toBe(false);
      expect(mesh.material.destroyed).toBe(false);
      expect(material.destroyed).toBe(false);
      expect(dataTexture(material, 9).destroyed).toBe(false);
      expect(dataTexture(material, 10).destroyed).toBe(false);
      expect(dataTexture(material, 11).destroyed).toBe(false);
      expect(material.shader!.destroyed).toBe(false);
    }

    return { survivor: second, retired, retained };
  } catch (error) {
    first.destroy();
    second.destroy();

    throw error;
  }
};

const loadAndRelease = async (loader: Loader): Promise<Observation[]> => {
  const scope = loader.createScope({ name: 'wayfarer retention qualification' });
  const path = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../examples/assets/models/wayfarer.glb');
  const bytes = Uint8Array.from(readFileSync(path)).buffer;
  let survivor: GltfInstance | undefined;

  try {
    const model = await scope.load({ type: GltfAssetType, source: bytes });
    const borrowers = prepareBorrowers(model);
    survivor = borrowers.survivor;
    await forceGc();
    // Shared model resources and another live borrower must not pin the
    // destroyed instance through signals, caches, or component bindings.
    expectCollected(borrowers.retired);

    survivor.playAnimation('Run', { fade: 0.1 });
    survivor.animator!.update(0.25);
    survivor.setMorphWeight('Wayfarer', 'Smile', 0.75);

    for (const mesh of deformedMeshes(survivor)) {
      const palette = dataTexture(mesh.renderMaterial, 11);
      const version = palette.version;
      survivor.animator!.update(0.1);
      expect(dataTexture(mesh.renderMaterial, 11)).toBe(palette);
      expect(palette.version).toBeGreaterThan(version);
      expect(Array.from(palette.buffer).every(Number.isFinite)).toBe(true);
    }

    survivor.destroy();
    scope.destroy();
    expect(model.destroyed).toBe(true);

    return [...borrowers.retired, ...borrowers.retained, observe('released Loader scope', scope)];
  } finally {
    survivor?.destroy();
    scope.destroy();
  }
};

describe('native deformation resource retention', () => {
  test('real character borrowers and their cached deformation resources collect after scoped release', async () => {
    const loader = new Loader();

    try {
      const observations = await loadAndRelease(loader);
      await forceGc();
      // Keep the root Loader alive while proving that releasing its scope and
      // the last borrowers removes every global cache's content retention.
      expectCollected(observations);
    } finally {
      loader.destroy();
    }
  });
});
