import { Component } from '@codexo/exojs';
import { Box3 } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MeshDeformation3D } from '#rendering/3d/deformation/MeshDeformation3D';
import { MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';
import { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';
import { SkinWeights3D } from '#rendering/3d/deformation/SkinWeights3D';
import { Geometry3D } from '#rendering/3d/Geometry3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';

const makeGeometry = (points: readonly number[]): Geometry3D => {
  const vertices = new Float32Array((points.length / 3) * 12);

  for (let vertex = 0; vertex < points.length / 3; vertex++) {
    vertices.set(points.slice(vertex * 3, vertex * 3 + 3), vertex * 12);
    vertices[vertex * 12 + 5] = 1;
    vertices.fill(1, vertex * 12 + 8, vertex * 12 + 12);
  }

  return new Geometry3D(vertices, new Uint16Array([0, 1, 2]));
};

const identity = (): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Independent scalar reference, used only in tests. Production rendering never transforms vertex arrays on the CPU.
const referenceVertex = (deformation: MeshDeformation3D, vertex: number, mesh: Matrix4): { x: number; y: number; z: number } => {
  const stride = deformation.geometry.stride / 4;
  const positions = deformation.geometry.vertices;
  const p = [positions[vertex * stride]!, positions[vertex * stride + 1]!, positions[vertex * stride + 2]!];

  if (deformation.morph !== null) {
    for (let target = 0; target < deformation.morph.targets.targetCount; target++) {
      const delta = deformation.morph.targets.targets[target]!.position;

      if (delta !== null) {
        for (let axis = 0; axis < 3; axis++) {
          p[axis]! += delta[vertex * 3 + axis]! * deformation.morph.weights.values[target]!;
        }
      }
    }
  }

  const skinned = [0, 0, 0];
  const skin = deformation.skin;

  if (skin === null) {
    skinned.splice(0, 3, ...p);
  } else {
    let sum = 0;

    for (let influence = 0; influence < skin.weights.influences; influence++) {
      const index = vertex * skin.weights.influences + influence;
      const weight = skin.weights.weights[index]!;
      const joint = skin.weights.joints[index]! * 16;
      sum += weight;

      for (let axis = 0; axis < 3; axis++) {
        skinned[axis]! +=
          weight *
          (deformation.palette[joint + axis]! * p[0]! +
            deformation.palette[joint + axis + 4]! * p[1]! +
            deformation.palette[joint + axis + 8]! * p[2]! +
            deformation.palette[joint + axis + 12]!);
      }
    }

    for (let axis = 0; axis < 3; axis++) {
      skinned[axis]! /= sum;
    }
  }

  const m = mesh.elements;

  return {
    x: m[0]! * skinned[0]! + m[4]! * skinned[1]! + m[8]! * skinned[2]! + m[12]!,
    y: m[1]! * skinned[0]! + m[5]! * skinned[1]! + m[9]! * skinned[2]! + m[13]!,
    z: m[2]! * skinned[0]! + m[6]! * skinned[1]! + m[10]! * skinned[2]! + m[14]!,
  };
};

describe('native spatial skeleton and morph resources', () => {
  test('shared-root epochs skip repeated joint scans and invalidate on reparenting and teardown callbacks', () => {
    class CountedNode extends Node3D {
      public reads = 0;

      public override getWorldVersion(): number {
        this.reads++;

        return super.getWorldVersion();
      }
    }

    const root = new Node3D().setPosition(2, 0, 0);
    const external = new Node3D().setPosition(10, 0, 0);
    const first = new CountedNode();
    const second = new CountedNode();
    root.addChild(first, second);
    const definition = new SkeletonDefinition3D({ joints: [0, 1] });
    const pose = new SkeletonPose3D(definition, [first, second]);
    expect(pose.update()).toBe(true);
    expect(pose.update()).toBe(false);
    expect(pose.getHandedness()).toBe(1);
    expect([first.reads, second.reads]).toEqual([1, 1]);
    external.addChild(second);
    expect(pose.update()).toBe(true);
    expect(pose.worldSkinningMatrices[28]).toBe(10);
    external.position.x = 20;
    expect(pose.update()).toBe(true);
    expect(pose.worldSkinningMatrices[28]).toBe(20);
    root.addChild(second);
    expect(pose.update()).toBe(true);
    expect(pose.worldSkinningMatrices[28]).toBe(2);
    const reads = first.reads;
    expect(pose.update()).toBe(false);
    expect(first.reads).toBe(reads);
    let teardownChecked = false;

    class TeardownProbe extends Component<Node3D> {
      protected override onDestroy(): void {
        expect(() => pose.update()).toThrow(/joint was destroyed/);
        teardownChecked = true;
      }
    }

    second.addComponent(new TeardownProbe());
    pose.update();
    second.destroy();
    expect(teardownChecked).toBe(true);
    expect(() => pose.update()).toThrow(/joint was destroyed/);
    root.destroy();
    external.destroy();
    pose.destroy();
    definition.destroy();
  });

  test.each([false, true])('joint-only handedness changes refresh retained preparation (nested view: %s)', nested => {
    const root = new Node3D();
    const joint = new Node3D('joint');
    const definition = new SkeletonDefinition3D({ joints: [0] });
    const pose = new SkeletonPose3D(definition, [joint]);
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const weights = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      influences: 4,
      jointCount: 1,
    });
    const mesh = new DeformedMesh3D(geometry, undefined, { skin: { pose, weights } });
    const viewRoot = nested ? new Node3D() : root;
    root.addChild(joint);

    if (nested) {
      root.addChild(viewRoot);
    }

    viewRoot.addChild(mesh);
    const preparation = SpatialPreparation.acquire(viewRoot);
    preparation.prepare();
    const worldVersion = mesh.getWorldVersion();
    const layer = preparation.layers[0]!;
    expect(layer.getInstanceWorldMatrix(0, new Matrix4()).elements[0]).toBe(1);
    joint.setScale(-1, 1, 1);
    preparation.prepare();
    expect(mesh.getWorldVersion()).toBe(worldVersion);
    expect(layer.getInstanceWorldMatrix(0, new Matrix4()).elements[0]).toBe(-1);
    expect(mesh.deformation.palette[0]).toBe(1);
    preparation.release();
    root.destroy();
    weights.destroy();
    pose.destroy();
    definition.destroy();
    geometry.destroy();
  });

  test('conservative bounds include float32 matrix and morph cancellation before small final positions', () => {
    const root = new Node3D().setPosition(100_000_001, 0, 0);
    const definition = new SkeletonDefinition3D({ joints: [0] });
    const pose = new SkeletonPose3D(definition, [root]);
    const geometry = makeGeometry([-100_000_000, 0, 0, -100_000_000, 1, 0, -100_000_000, 0, 1]);
    const weights = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      influences: 4,
      jointCount: 1,
    });
    const mesh = new DeformedMesh3D(geometry, undefined, { skin: { pose, weights } });
    const gpuX = Math.fround(Math.fround(-100_000_000) + Math.fround(100_000_001));
    expect(gpuX).toBe(0);
    expect(mesh.getWorldBounds(new Box3()).containsPoint({ x: gpuX, y: 0, z: 0 })).toBe(true);
    expect(mesh.getWorldBounds(new Box3()).containsPoint({ x: 1, y: 0, z: 0 })).toBe(true);
    const targets = new MorphTargets3D(3, [
      { position: [1, 0, 0, 1, 0, 0, 1, 0, 0] },
      { position: [100_000_000, 0, 0, 100_000_000, 0, 0, 100_000_000, 0, 0] },
    ]);
    const morphWeights = new MorphWeights3D(2, [1, 1]);
    const morph = new MeshDeformation3D(geometry, { morph: { targets, weights: morphWeights } });
    const morphedGpuX = Math.fround(Math.fround(Math.fround(-100_000_000) + 1) + 100_000_000);
    expect(morphedGpuX).toBe(0);
    expect(morph.getWorldBounds(new Matrix4(), new Box3()).containsPoint({ x: morphedGpuX, y: 0, z: 0 })).toBe(true);
    morph.destroy();
    targets.destroy();
    morphWeights.destroy();
    mesh.destroy();
    weights.destroy();
    pose.destroy();
    definition.destroy();
    geometry.destroy();
    root.destroy();
  });

  test('native skinned meshes ignore mesh-only zero/negative scales and retain coherent skeleton reflection winding', () => {
    const root = new Node3D('Root').setPosition(4, 0, 0);
    const definition = new SkeletonDefinition3D({ joints: [0] });
    const pose = new SkeletonPose3D(definition, [root]);
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const weights = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      influences: 4,
      jointCount: 1,
    });
    const mesh = new DeformedMesh3D(geometry, undefined, { skin: { pose, weights } });
    root.addChild(mesh);
    mesh.setPosition(100, 200, 300).setScale(0, -2, 3);
    const effective = mesh.getRenderMatrix(new Matrix4());
    expect(Array.from(effective.elements)).toEqual(identity());
    mesh.deformation.update(effective);
    expect(referenceVertex(mesh.deformation, 1, effective).x).toBe(5);
    expect(mesh.hasDeformedBounds).toBe(true);
    expect(mesh.getWorldBounds(new Box3()).containsPoint({ x: 5, y: 0, z: 0 })).toBe(true);
    root.setScale(-1, 1, 1);
    mesh.getRenderMatrix(effective);
    expect(effective.elements[0]).toBe(-1);
    expect(pose.getHandedness()).toBe(-1);
    mesh.deformation.update(effective);
    expect(referenceVertex(mesh.deformation, 1, effective).x).toBe(3);
    root.destroy();
    pose.destroy();
    weights.destroy();
    definition.destroy();
    geometry.destroy();
  });

  test('external joint refresh invalidates retained preparation and GPU resources share static data with independent pose storage', () => {
    const definition = new SkeletonDefinition3D({ joints: [0] });
    const first = new Node3D();
    const second = new Node3D();
    const firstPose = new SkeletonPose3D(definition, [first]);
    const secondPose = new SkeletonPose3D(definition, [second]);
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const skin = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      influences: 4,
      jointCount: 1,
    });
    const targets = new MorphTargets3D(3, [{ position: [1, 0, 0, 1, 0, 0, 1, 0, 0] }]);
    const weightsA = new MorphWeights3D(1);
    const weightsB = new MorphWeights3D(1);
    const material = new Material3D();
    const a = new DeformedMesh3D(geometry, material, { skin: { pose: firstPose, weights: skin }, morph: { targets, weights: weightsA } });
    const b = new DeformedMesh3D(geometry, material, { skin: { pose: secondPose, weights: skin }, morph: { targets, weights: weightsB } });
    a.refreshDeformation();
    const epoch = a.contentVersion;
    first.position.x = 2;
    expect(a.contentVersion).toBe(epoch);
    a.refreshDeformation();
    expect(a.contentVersion).not.toBe(epoch);
    const tableA = a.renderMaterial.textureBindings!.textures!;
    const tableB = b.renderMaterial.textureBindings!.textures!;
    expect(tableA[9]).toBe(tableB[9]);
    expect(tableA[10]).toBe(tableB[10]);
    expect(tableA[11]).not.toBe(tableB[11]);
    expect(a.renderMaterial.shader).toBe(b.renderMaterial.shader);
    const paletteTextureA = tableA[11]!;
    const sharedSkinTexture = tableB[9]!;
    const sharedMorphTexture = tableB[10]!;
    a.destroy();
    expect(paletteTextureA.destroyed).toBe(true);
    expect(sharedSkinTexture.destroyed).toBe(false);
    expect(sharedMorphTexture.destroyed).toBe(false);
    expect(material.destroyed).toBe(false);
    expect(() => b.renderMaterial).not.toThrow();
    b.destroy();
    expect(sharedSkinTexture.destroyed).toBe(true);
    expect(sharedMorphTexture.destroyed).toBe(true);
    expect(skin.destroyed).toBe(false);
    expect(targets.destroyed).toBe(false);
    first.destroy();
    second.destroy();
    firstPose.destroy();
    secondPose.destroy();
    definition.destroy();
    skin.destroy();
    targets.destroy();
    weightsA.destroy();
    weightsB.destroy();
    geometry.destroy();
    material.destroy();
  });

  test('mesh-local palettes cancel the mesh transform and retain non-joint ancestors and inverse binds', () => {
    const root = new Node3D().setPosition(10, 0, 0);
    const joint0 = new Node3D('hip');
    const spacer = new Node3D().setPosition(0, 1, 0);
    const joint1 = new Node3D('hand').setPosition(0, 1, 0);
    const mesh = new Node3D().setPosition(5, 0, 0).setScale(2, 3, 1);
    root.addChild(joint0, mesh);
    joint0.addChild(spacer);
    spacer.addChild(joint1);
    const inverseBind = [...identity(), ...identity()];
    inverseBind[29] = -2;
    const definition = new SkeletonDefinition3D({ joints: [1, 3], inverseBindMatrices: inverseBind });
    const pose = new SkeletonPose3D(definition, [root, joint0, spacer, joint1, mesh]);
    const geometry = makeGeometry([0, 3, 0, 1, 3, 0, 0, 4, 0]);
    const weights = new SkinWeights3D({
      joints: [0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0],
      weights: [0.25, 0.75, 0, 0, 0.25, 0.75, 0, 0, 0.25, 0.75, 0, 0],
      influences: 4,
      jointCount: 2,
    });
    const targets = new MorphTargets3D(3, [{ position: [1, 0, 0, 1, 0, 0, 1, 0, 0] }]);
    const morph = new MorphWeights3D(1, [1]);
    const deformation = new MeshDeformation3D(geometry, { skin: { pose, weights }, morph: { targets, weights: morph } });

    expect(deformation.update(mesh.getWorldMatrix())).toBe(true);
    expect(deformation.palette[0]).toBe(0.5);
    expect(deformation.palette[5]).toBeCloseTo(1 / 3, 7);
    expect(deformation.palette[12]).toBe(-2.5);
    expect(Array.from(deformation.palette.slice(0, 16))).toEqual(Array.from(deformation.palette.slice(16)));
    expect(deformation.update(mesh.getWorldMatrix())).toBe(false);
    const initialVersion = deformation.version;
    joint1.rotation.setFromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 2);
    expect(deformation.update(mesh.getWorldMatrix())).toBe(true);
    expect(deformation.version).toBe(initialVersion + 1);
    const actual = referenceVertex(deformation, 0, mesh.getWorldMatrix());
    // Morphed p=(1,3,0): joint 0 gives (11,3,0), joint 1 gives (9,3,0), weighted 1:3.
    expect(actual.x).toBeCloseTo(9.5, 7);
    expect(actual.y).toBeCloseTo(3, 6);
    expect(actual.z).toBe(0);

    const attachment = new Node3D('sword').setPosition(1, 0, 0);
    expect(pose.attach('hand', attachment)).toBe(attachment);
    expect(attachment.parent).toBe(joint1);
    expect(attachment.getWorldMatrix().elements[12]).toBeCloseTo(10, 12);
    expect(attachment.getWorldMatrix().elements[13]).toBeCloseTo(3, 12);
    expect(geometry.vertices[0]).toBe(0);
    expect(geometry.vertices[1]).toBe(3);
    deformation.destroy();
    pose.destroy();
    expect(joint1.destroyed).toBe(false);
    expect(attachment.destroyed).toBe(false);
    root.destroy();
    expect(attachment.destroyed).toBe(true);
    definition.destroy();
    weights.destroy();
    targets.destroy();
    morph.destroy();
    geometry.destroy();
  });

  test('eight influences contribute and independent instances share only immutable skin definitions', () => {
    const definition = new SkeletonDefinition3D({ joints: Array.from({ length: 8 }, (_, index) => index) });
    const first = Array.from({ length: 8 }, (_, index) => new Node3D(`j${index}`).setPosition(index, 0, 0));
    const second = Array.from({ length: 8 }, (_, index) => new Node3D(`j${index}`).setPosition(index + 10, 0, 0));
    const firstPose = new SkeletonPose3D(definition, first);
    const secondPose = new SkeletonPose3D(definition, second);
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const joints = Array.from({ length: 24 }, (_, index) => index % 8);
    const weights = new SkinWeights3D({ joints, weights: new Float32Array(24).fill(1), influences: 8, jointCount: 8 });
    const a = new MeshDeformation3D(geometry, { skin: { pose: firstPose, weights } });
    const b = new MeshDeformation3D(geometry, { skin: { pose: secondPose, weights } });
    const mesh = new Matrix4();
    a.update(mesh);
    b.update(mesh);
    expect(referenceVertex(a, 0, mesh).x).toBe(3.5);
    expect(referenceVertex(b, 0, mesh).x).toBe(13.5);
    first[7]!.position.x = 15;
    a.update(mesh);
    expect(referenceVertex(a, 0, mesh).x).toBe(4.5);
    expect(referenceVertex(b, 0, mesh).x).toBe(13.5);
    expect(firstPose.definition).toBe(secondPose.definition);
    expect(a.palette).not.toBe(b.palette);
    expect(a.skin!.weights).toBe(b.skin!.weights);
    a.destroy();
    expect(weights.destroyed).toBe(false);
    expect(firstPose.destroyed).toBe(false);
    b.destroy();
    firstPose.destroy();
    secondPose.destroy();
    first.forEach(node => node.destroy());
    second.forEach(node => node.destroy());
    weights.destroy();
    definition.destroy();
    geometry.destroy();
  });

  test('signed morph ranges and joint boxes conservatively contain independent deformed vertices', () => {
    const root = new Node3D().setPosition(-3, 4, 2).setScale(2, 0.5, -1);
    const first = new Node3D('root');
    const second = new Node3D('tip').setPosition(0, 1, 0);
    root.addChild(first);
    first.addChild(second);
    const geometry = makeGeometry([-1, 0, 0, 2, 0, 1, 0, 3, -1]);
    const weights = new SkinWeights3D({
      joints: [0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0],
      weights: [0.2, 0.8, 0, 0, 0.7, 0.3, 0, 0, 0.1, 0.9, 0, 0],
      influences: 4,
      jointCount: 2,
    });
    const definition = new SkeletonDefinition3D({ joints: [0, 1] });
    const pose = new SkeletonPose3D(definition, [first, second]);
    const targets = new MorphTargets3D(3, [
      { position: [-2, 1, 0, 0.5, -1, 2, 1, 0.25, -2] },
      { position: [0.1, -0.2, 1, 0.4, 2, 0.2, -1, 1, 3], normal: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    ]);
    const morph = new MorphWeights3D(2, [-1.5, 2.25]);
    const deformation = new MeshDeformation3D(geometry, { skin: { pose, weights }, morph: { targets, weights: morph } });
    const mesh = new Node3D().setPosition(7, -3, 1).setScale(0.7, 2, 3);

    for (const angle of [0, 0.5, Math.PI / 2, Math.PI, 5]) {
      second.rotation.setFromAxisAngle({ x: 0, y: 0, z: 1 }, angle);
      deformation.update(mesh.getWorldMatrix());
      const bounds = deformation.getWorldBounds(mesh.getWorldMatrix(), new Box3());

      for (let vertex = 0; vertex < 3; vertex++) {
        expect(bounds.containsPoint(referenceVertex(deformation, vertex, mesh.getWorldMatrix()))).toBe(true);
      }
    }

    const cached = weights.getJointBounds(geometry);
    expect(weights.getJointBounds(geometry)).toBe(cached);
    const changed = geometry.vertices.slice();
    changed[0] = -20;
    geometry.update(changed);
    expect(weights.getJointBounds(geometry)).toBe(cached);
    expect(cached[0]).toBe(-20);
    const bounds = deformation.getWorldBounds(mesh.getWorldMatrix(), new Box3());
    deformation.update(mesh.getWorldMatrix());
    expect(bounds.containsPoint(referenceVertex(deformation, 0, mesh.getWorldMatrix()))).toBe(true);
    deformation.destroy();
    root.destroy();
    mesh.destroy();
    pose.destroy();
    definition.destroy();
    targets.destroy();
    morph.destroy();
    weights.destroy();
    geometry.destroy();
  });

  test('morph-only state snapshots inputs, preserves tangent handedness, and invalidates only actual changes', () => {
    const delta = new Float32Array([1, 0, 0, 2, 0, 0, -1, 0, 0]);
    const targets = new MorphTargets3D(3, [{ position: delta, tangent: delta }]);
    delta.fill(100);
    expect(targets.targets[0]!.position![0]).toBe(1);
    expect(targets.targets[0]!.tangent).toHaveLength(9);
    expect(targets.targets[0]!.normal).toBeNull();
    const weights = new MorphWeights3D(1, [-2]);
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const deformation = new MeshDeformation3D(geometry, { morph: { targets, weights } });
    const world = new Matrix4();
    let changes = 0;
    deformation.onChanged.add(() => {
      changes++;
    });
    deformation.update(world);
    const revision = deformation.version;
    weights.set(0, -2);
    expect(deformation.update(world)).toBe(false);
    expect(deformation.version).toBe(revision);
    expect(changes).toBe(0);
    weights.setValues([3]);
    expect(changes).toBe(1);
    expect(deformation.update(world)).toBe(true);
    const bounds = deformation.getWorldBounds(world, new Box3());
    expect(bounds.containsPoint({ x: 7, y: 0, z: 0 })).toBe(true);
    expect(bounds.containsPoint({ x: -3, y: 1, z: 0 })).toBe(true);
    expect(() => weights.setValues([Infinity])).toThrow('finite');
    expect(weights.values[0]).toBe(3);
    targets.destroy();
    expect(() => deformation.update(world)).toThrow('destroyed');
    deformation.destroy();
    weights.destroy();
    geometry.destroy();
  });

  test('meshes sharing a pose keep their own palettes for equal, different and failing mesh matrices', () => {
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const weights = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      influences: 4,
      jointCount: 1,
    });
    const joint = new Node3D().setPosition(5, 0, 0);
    const pose = new SkeletonPose3D(new SkeletonDefinition3D({ joints: [0] }), [joint]);
    const meshes = [0, 1, 2].map(() => new MeshDeformation3D(geometry, { skin: { pose, weights } }));
    const at = (x: number): Matrix4 => new Node3D().setPosition(x, 0, 0).getWorldMatrix();
    const translations = (...matrices: Matrix4[]): number[] =>
      meshes.map((mesh, index) => {
        mesh.update(matrices[index]!);

        return mesh.palette[12]!;
      });

    expect(translations(at(1), at(1), at(2))).toEqual([4, 4, 3]);
    joint.setPosition(7, 0, 0);
    expect(translations(at(1), at(2), at(1))).toEqual([6, 5, 6]);

    const singular = new Node3D().setScale(0, 1, 1).getWorldMatrix();
    expect(() => meshes[0]!.update(singular)).toThrow(RangeError);
    expect(() => meshes[1]!.update(singular)).toThrow(RangeError);
    expect(meshes[0]!.palette[12]).toBe(6);
    expect(translations(at(3), at(3), at(3))).toEqual([4, 4, 4]);
  });

  test('skinned bounds contain positions that a GPU flushes to zero', () => {
    const geometry = makeGeometry([1e-40, 0, 0, 1e-40, 1, 0, 1e-40, 0, 1]);
    const weights = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      influences: 4,
      jointCount: 1,
    });
    const pose = new SkeletonPose3D(new SkeletonDefinition3D({ joints: [0] }), [new Node3D().setScale(1e38, 1, 1)]);
    const bounds = new MeshDeformation3D(geometry, { skin: { pose, weights } }).getWorldBounds(new Matrix4(), new Box3());
    expect(bounds.min.x).toBeLessThanOrEqual(0);
    expect(bounds.max.x).toBeGreaterThanOrEqual(0.01);
  });

  test('rejects invalid counts, non-affine binds, invalid weights, ambiguous names, and singular mesh palettes', () => {
    expect(() => new SkeletonDefinition3D({ joints: [0, 0] })).toThrow('unique');
    const projective = identity();
    projective[3] = 1;
    expect(() => new SkeletonDefinition3D({ joints: [0], inverseBindMatrices: projective })).toThrow('affine');
    expect(() => new SkinWeights3D({ joints: [0, 0, 0, 0], weights: [0, 0, 0, 0], influences: 4, jointCount: 1 })).toThrow('positive');
    expect(() => new SkinWeights3D({ joints: [0, 0, 0, 0], weights: [0.5, 0.5, 0, 0], influences: 4, jointCount: 1 })).toThrow('multiple');
    expect(() => new SkinWeights3D({ joints: [4, 0, 0, 0], weights: [1, 0, 0, 0], influences: 4, jointCount: 1 })).toThrow('indices');
    expect(() => new MorphTargets3D(3, [{ position: [1, 2, 3] }])).toThrow('components');
    const definition = new SkeletonDefinition3D({ joints: [0, 1] });
    const nodes = [new Node3D('same'), new Node3D('same')];
    const pose = new SkeletonPose3D(definition, nodes);
    expect(() => pose.getJoint('same')).toThrow('ambiguous');
    const geometry = makeGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const weights = new SkinWeights3D({
      joints: new Uint16Array(12),
      weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      influences: 4,
      jointCount: 2,
    });
    const deformation = new MeshDeformation3D(geometry, { skin: { pose, weights } });
    deformation.update(new Matrix4());
    const previous = deformation.palette.slice();
    const version = deformation.version;
    const singular = new Matrix4();
    singular.elements[0] = 0;
    expect(() => deformation.update(singular)).toThrow();
    expect(deformation.palette).toEqual(previous);
    expect(deformation.version).toBe(version);
    nodes[0]!.destroy();
    expect(() => pose.update()).toThrow('destroyed');
    deformation.destroy();
    pose.destroy();
    nodes[1]!.destroy();
    definition.destroy();
    weights.destroy();
    geometry.destroy();
  });
});
