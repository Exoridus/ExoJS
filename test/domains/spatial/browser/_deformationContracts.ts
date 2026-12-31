import { Color } from '@codexo/exojs';
import { DataTexture, RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { SkinWeights3D } from '#rendering/3d/deformation/SkinWeights3D';
import { Geometry3D } from '#rendering/3d/Geometry3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { SpatialShader } from '#rendering/3d/SpatialShader';
import { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';
import { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';

type Backend = WebGl2Backend | WebGpuBackend;
const size = 96;

// Scalar test reference: authored position deltas, then weighted world joint matrices.
// It neither reads the production palette nor calls its deformation implementation.
const referenceGeometry = (
  base: Geometry3D,
  joints: readonly Node3D[],
  skin: SkinWeights3D,
  targets: MorphTargets3D,
  weights: MorphWeights3D,
): Geometry3D => {
  const vertices = base.vertices.slice();
  const stride = base.stride / 4;

  for (let vertex = 0; vertex < base.vertexCount; vertex++) {
    const position = Array.from(base.vertices.subarray(vertex * stride, vertex * stride + 3));

    for (let target = 0; target < targets.targetCount; target++) {
      const delta = targets.targets[target]!.position;

      if (delta !== null) {
        for (let axis = 0; axis < 3; axis++) {
          position[axis]! += delta[vertex * 3 + axis]! * weights.values[target]!;
        }
      }
    }

    const result = [0, 0, 0];
    let total = 0;

    for (let influence = 0; influence < skin.influences; influence++) {
      const index = vertex * skin.influences + influence;
      const weight = skin.weights[index]!;
      const m = joints[skin.joints[index]!]!.getWorldMatrix().elements;
      total += weight;

      for (let axis = 0; axis < 3; axis++) {
        result[axis]! += weight * (m[axis]! * position[0]! + m[axis + 4]! * position[1]! + m[axis + 8]! * position[2]! + m[axis + 12]!);
      }
    }

    vertices.set(
      result.map(value => value / total),
      vertex * stride,
    );
  }

  return new Geometry3D(vertices, base.indices.slice());
};

export const deformationContracts = (name: string, create: (size: number) => Promise<Backend>, available = true): void => {
  describe.skipIf(!available)(`${name} native GPU deformation`, () => {
    for (const [influences, layered, optical] of [
      [4, false],
      [8, false],
      [8, true],
      [8, true, true],
    ] as const) {
      test(`${influences} influences${layered ? ' with textured clearcoat' : ''}${optical ? ' and transmission' : ''}, signed morphs, singular mesh transform and native shadows match an independent CPU reference`, async () => {
        const backend = await create(size);
        const root = new Node3D();
        const referenceRoot = new Node3D();
        const geometry = createQuad3D(1, 1, { centeredY: true });
        const mask = layered
          ? new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba8, data: new Uint8Array([255, 180, 255, 255]) })
          : null;
        const pbr =
          influences === 8
            ? new PbrMaterial3D({
                ...(mask === null
                  ? {}
                  : {
                      ...(optical
                        ? { transmissionFactor: 0.35, transmissionTexture: { texture: mask }, thicknessFactor: 0.25, castShadow: true }
                        : {}),
                      clearcoatFactor: 1,
                      clearcoatRoughnessFactor: 0.6,
                      clearcoatTexture: { texture: mask },
                      clearcoatRoughnessTexture: { texture: mask },
                      specularTexture: { texture: mask },
                    }),
                baseColorFactor: [0.2, 0.6, 0.8, 1],
                metallicFactor: 0.2,
                roughnessFactor: 0.65,
                doubleSided: true,
              })
            : null;
        const sources =
          pbr === null
            ? createSpatialShaderSources()
            : { vertex: pbr.shader!.vertexSource, fragment: pbr.shader!.fragmentSource, gpu: pbr.shader!.gpuSource };
        const shader = new SpatialShader({
          vertex: stripShaderSource(sources.vertex),
          fragment: stripShaderSource(sources.fragment),
          gpu: stripShaderSource(sources.gpu),
          castShadow: true,
          weighted: true,
          attributes: pbr?.shader?.attributes ?? [],
        });
        const material = pbr ?? new Material3D({ color: 0x40b8d0, unlit: true, cullMode: 'none', shader });
        material.shader = shader;
        const joints = Array.from({ length: influences }, (_, index) =>
          new Node3D(`joint${index}`).setPosition(index * 0.045, index * 0.012, 0),
        );
        root.addChild(...joints);
        const definition = new SkeletonDefinition3D({ joints: joints.map((_, index) => index) });
        const pose = new SkeletonPose3D(definition, joints);
        const skin = new SkinWeights3D({
          influences,
          jointCount: influences,
          joints: Array.from({ length: geometry.vertexCount * influences }, (_, index) => index % influences),
          weights: Array.from({ length: geometry.vertexCount * influences }, (_, index) => 1 + (index % influences)),
        });
        const targets = new MorphTargets3D(geometry.vertexCount, [
          { position: Array.from({ length: geometry.vertexCount * 3 }, (_, index) => (index % 3 === 0 ? 0.15 : 0)) },
          { position: Array.from({ length: geometry.vertexCount * 3 }, (_, index) => (index % 3 === 1 ? 0.06 : 0)) },
        ]);
        const weights = new MorphWeights3D(2);
        weights.setValues([0.75, -0.5]);
        const mesh = new DeformedMesh3D(geometry, material, { skin: { pose, weights: skin }, morph: { targets, weights } });
        mesh.setPosition(100, 100, 100).setScale(0, -2, 0);
        root.addChild(mesh);
        const reference = referenceGeometry(geometry, joints, skin, targets, weights);
        referenceRoot.addChild(new Mesh3D(reference, material));
        const prepared = SpatialPreparation.acquire(root);
        const preparedReference = SpatialPreparation.acquire(referenceRoot);
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });
        const camera = new Camera3D({
          projection: 'orthographic',
          orthoHeight: 2,
          position: { x: 0, y: 0, z: 5 },
          target: { x: 0, y: 0, z: 0 },
          near: 0.1,
          far: 20,
        });
        const target = new RenderTexture(size, size, { depth: true });
        const env = new SpatialEnvironment();
        env.shadowEnabled = true;
        const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

        if (backend instanceof WebGpuBackend) {
          backend.device.pushErrorScope('validation');
        }

        try {
          prepared.prepare();
          preparedReference.prepare();
          renderer.renderView(view, target, prepared.layers, env);
          const actual = await backend.readPixels(target, 0, 0, size, size);
          expect(actual.some((value, index) => index % 4 < 3 && value > 20)).toBe(true);
          expect(renderer.metrics.shadowDrawCalls).toBe(1);
          expect(renderer.metrics.sceneColorPasses).toBe(optical ? 1 : 0);
          renderer.renderView(view, target, preparedReference.layers, env);
          const expected = await backend.readPixels(target, 0, 0, size, size);
          expect(Array.from(actual)).toEqual(Array.from(expected));
          const bindings = mesh.renderMaterial.textureBindings!;
          const poseTexture = layered ? bindings.deformationTextures![2] : bindings.textures[11]!;

          if (layered) {
            expect(bindings.textures[11]).toBe(mask);
          }

          const unchangedVersion = poseTexture.version;
          prepared.prepare();
          expect(poseTexture.version).toBe(unchangedVersion);
          joints[0]!.setPosition(-0.2, 0.15, 0);
          weights.set(0, 0.3);
          prepared.prepare();
          renderer.renderView(view, target, prepared.layers, env);
          const animated = await backend.readPixels(target, 0, 0, size, size);
          expect(Array.from(animated)).not.toEqual(Array.from(actual));
          expect(poseTexture.version).toBeGreaterThan(unchangedVersion);

          if (backend instanceof WebGl2Backend) {
            expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
          } else {
            expect(await backend.device.popErrorScope()).toBeNull();
          }
        } finally {
          prepared.release();
          preparedReference.release();
          mask?.destroy();

          for (const resource of [
            renderer,
            root,
            referenceRoot,
            geometry,
            reference,
            material,
            shader,
            pose,
            skin,
            targets,
            weights,
            definition,
            target,
            camera,
            backend,
          ]) {
            resource.destroy();
          }
        }
      });
    }

    test('morph-only vertices outside bind bounds survive culling in two views and share immutable resources', async () => {
      const backend = await create(size);
      const geometry = createQuad3D(1, 1, { centeredY: true });
      const material = new Material3D({ unlit: true, cullMode: 'none', color: 0xff8040 });
      const targets = new MorphTargets3D(geometry.vertexCount, [
        { position: Array.from({ length: geometry.vertexCount * 3 }, (_, index) => (index % 3 === 0 ? 10 : 0)) },
      ]);
      const a = new MorphWeights3D(1);
      a.set(0, 1);
      const b = new MorphWeights3D(1);
      b.set(0, 0.9);
      const meshA = new DeformedMesh3D(geometry, material, { morph: { targets, weights: a } });
      const meshB = new DeformedMesh3D(geometry, material, { morph: { targets, weights: b } });
      const shared = meshA.renderMaterial.textureBindings!.textures[10]!;
      expect(meshB.renderMaterial.textureBindings!.textures[10]).toBe(shared);
      expect(meshB.renderMaterial.shader).toBe(meshA.renderMaterial.shader);
      expect(meshB.renderMaterial.textureBindings!.textures[11]).not.toBe(meshA.renderMaterial.textureBindings!.textures[11]);
      meshB.destroy();
      expect(shared.destroyed).toBe(false);
      const root = new Node3D();
      root.addChild(meshA);
      const prepared = SpatialPreparation.acquire(root);
      const renderer = new SpatialRenderer(backend);
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 10, y: 0, z: 5 },
        target: { x: 10, y: 0, z: 0 },
        near: 0.1,
        far: 20,
      });
      const target = new RenderTexture(size, size, { depth: true });
      const env = new SpatialEnvironment();
      env.shadowEnabled = false;

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      try {
        prepared.prepare();
        const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };
        renderer.renderView(view, target, prepared.layers, env);
        const first = await backend.readPixels(target, 0, 0, size, size);
        expect(first.some((value, index) => index % 4 === 0 && value > 100)).toBe(true);
        renderer.renderView(view, target, prepared.layers, env);
        expect(Array.from(await backend.readPixels(target, 0, 0, size, size))).toEqual(Array.from(first));

        if (backend instanceof WebGl2Backend) {
          const canvas = backend.context.canvas as HTMLCanvasElement;
          document.body.append(canvas);
          const restored = new Promise<void>(resolve => backend.onContextRestored.once(resolve));
          backend.context.getExtension('WEBGL_lose_context')!.loseContext();
          await restored;
          renderer.renderView(view, target, prepared.layers, env);
          expect(Array.from(await backend.readPixels(target, 0, 0, size, size))).toEqual(Array.from(first));
          canvas.remove();
        }

        if (backend instanceof WebGl2Backend) {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        } else {
          expect(await backend.device.popErrorScope()).toBeNull();
        }
      } finally {
        prepared.release();

        for (const resource of [renderer, root, geometry, material, targets, a, b, camera, target, backend]) {
          resource.destroy();
        }
      }

      expect(shared.destroyed).toBe(true);
    });
  });
};
