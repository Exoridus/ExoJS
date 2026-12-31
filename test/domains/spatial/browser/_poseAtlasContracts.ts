import { Color } from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { DataTexture, RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { PoseAtlas3D } from '#rendering/3d/deformation/PoseAtlas3D';
import { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';
import { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';
import { SkinWeights3D } from '#rendering/3d/deformation/SkinWeights3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { Node3D } from '#rendering/3d/Node3D';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';

type Backend = WebGl2Backend | WebGpuBackend;

export const poseAtlasContracts = (name: string, create: (size: number) => Promise<Backend>, available = true): void => {
  for (const layout of ['shared', 'split', 'transmissive split']) {
    const layered = layout !== 'shared';
    const optical = layout === 'transmissive split';

    test.skipIf(!available)(
      `${name} ${layout} atlas matches independent shaded poses across growth, view order, shadows, recycling and recovery`,
      async () => {
        const size = 96;
        let backend = await create(size);
        let renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });
        const atlas = new PoseAtlas3D(1);
        const geometry = createQuad3D(0.52, 0.65, { centeredY: true });
        const mask = layered
          ? new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba8, data: new Uint8Array([255, 180, 255, 255]) })
          : null;
        const source = new PbrMaterial3D({
          ...(mask === null
            ? {}
            : {
                clearcoatFactor: 1,
                clearcoatRoughnessFactor: 0.6,
                clearcoatTexture: { texture: mask },
                clearcoatRoughnessTexture: { texture: mask },
                specularTexture: { texture: mask },
              }),
          ...(optical ? { transmissionFactor: 0, thicknessFactor: 0.4, castShadow: true } : {}),
          doubleSided: true,
          baseColorFactor: [0.85, 0.57, 0.21, 1],
          roughnessFactor: 0.6,
          metallicFactor: 0.1,
        });
        const definition = new SkeletonDefinition3D({ joints: [0, 1] });
        const skin = new SkinWeights3D({
          jointCount: 2,
          influences: 8,
          joints: Array.from({ length: geometry.vertexCount * 8 }, (_, i) => i % 2),
          weights: Array.from({ length: geometry.vertexCount * 8 }, (_, i) => (i % 8 === 0 || i % 8 === 5 ? 1 : 0)),
        });
        const targets = new MorphTargets3D(geometry.vertexCount, [
          { position: Array.from({ length: geometry.vertexCount * 3 }, (_, i) => (i % 3 === 1 ? 0.34 : 0)) },
        ]);
        const resources: Array<{ destroy(): void }> = [];

        const build = (shared: boolean) => {
          const root = new Node3D();
          const prepared = SpatialPreparation.acquire(root);

          const add = (x: number, weight: number) => {
            const a = new Node3D().setPosition(x, 0, 0);
            const b = new Node3D().setPosition(x, 0.1, 0).setRotationEuler(weight * 0.7);
            const pose = new SkeletonPose3D(definition, [a, b]);
            const weights = new MorphWeights3D(1);
            weights.set(0, weight);
            const mesh = new DeformedMesh3D(geometry, source, { skin: { pose, weights: skin }, morph: { targets, weights } });
            root.addChild(a, b, mesh);

            if (shared) {
              expect(atlas.tryAdd(mesh)).toBe(true);
            }

            resources.push(pose, weights);

            return { mesh, a, b, weights };
          };

          return { root, prepared, add };
        };

        const grouped = build(true);
        const individual = build(false);
        const camera = new Camera3D({
          projection: 'orthographic',
          orthoHeight: 2.6,
          position: { x: 0, y: 0, z: 5 },
          target: { x: 0, y: 0, z: 0 },
          near: 0.1,
          far: 20,
        });
        const target = new RenderTexture(size, size, { depth: true });
        const env = new SpatialEnvironment();
        const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: optical ? Color.white : Color.black };

        const render = async (scene: typeof grouped) => {
          scene.prepared.prepare();
          renderer.resetFrameMetrics();
          renderer.renderView(view, target, scene.prepared.layers, env);

          return Array.from(await backend.readPixels(target, 0, 0, size, size));
        };

        const compare = async () => {
          const expected = await render(individual);
          const actual = await render(grouped);
          expect(actual.some((v, i) => i % 4 !== 3 && v > 15)).toBe(true);
          expect(actual).toEqual(expected);
          expect(renderer.metrics.sceneColorPasses).toBe(source.transmissionFactor > 0 ? 1 : 0);
          expect(renderer.metrics.opaqueDrawCalls).toBe(1);
          expect(renderer.metrics.shadowDrawCalls).toBe(env.shadowEnabled ? 1 : 0);

          return actual;
        };

        try {
          env.shadowEnabled = true;
          const left = grouped.add(-0.8, -0.75);
          const reference = individual.add(-0.8, -0.75);
          expect(left.mesh.renderMaterial.textureBindings?.deformationTextures !== undefined).toBe(layered);
          await compare();
          grouped.add(0, 0.7);
          individual.add(0, 0.7);
          const right = grouped.add(0.8, -0.3);
          const other = individual.add(0.8, -0.3);

          if (optical) {
            const opaque = await compare();
            source.transmissionFactor = 0.9;
            expect(await compare()).not.toEqual(opaque);
          }

          const all = await compare();

          for (const actor of [right, other]) {
            actor.a.setPosition(0.65, 0.25, 0);
            actor.weights.set(0, 0.85);
          }

          expect(await compare()).not.toEqual(all);

          // Cull the left actor so visible draw order skips a packed slot.
          for (const actor of [left, reference]) {
            actor.a.setPosition(-5, 0, 0);
            actor.b.setPosition(-5, 0.1, 0);
          }

          await compare();
          expect(renderer.metrics.culledInstances).toBe(1);
          expect(renderer.metrics.visibleInstances).toBe(2);
          left.mesh.destroy();
          reference.mesh.destroy();
          grouped.add(-0.74, 0.55);
          individual.add(-0.74, 0.55);
          env.shadowEnabled = false;
          camera.setOrbit(0.2, 0.05, 5, 0.45, 0, 0);
          const before = await compare();

          if (backend instanceof WebGl2Backend) {
            const canvas = backend.context.canvas as HTMLCanvasElement;
            document.body.append(canvas);
            const restored = new Promise<void>(resolve => backend instanceof WebGl2Backend && backend.onContextRestored.once(resolve));
            backend.context.getExtension('WEBGL_lose_context')!.loseContext();
            await restored;
            canvas.remove();
          } else {
            // Explicit device destruction is terminal. Reuse the retained scene on a fresh device.
            const lost = new Promise<void>(resolve => backend instanceof WebGpuBackend && backend.onDeviceLost.once(() => resolve()));
            backend.device.destroy();
            await lost;
            renderer.destroy();
            backend.destroy();
            backend = await create(size);
            renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });
          }

          expect(await compare()).toEqual(before);
        } finally {
          grouped.prepared.release();
          individual.prepared.release();

          for (const resource of [
            renderer,
            atlas,
            grouped.root,
            individual.root,
            ...resources,
            skin,
            definition,
            targets,
            geometry,
            source,
            target,
            camera,
            backend,
          ]) {
            resource.destroy();
          }

          mask?.destroy();
        }
      },
      30000,
    );
  }
};
