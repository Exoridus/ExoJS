import { Application, Color, Scene } from '@codexo/exojs';
import { BrowserPlatform } from '@codexo/exojs/platform';
import { type RenderingContext, ScaleModes, Texture } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, InstancedMesh3D, Material3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';

import { createGraph, instanceOperations } from '../graph';
import type { CreateAdapter } from '../types';
import {
  alternateEdge,
  appearance,
  baseY,
  cameraZ,
  geometry,
  layout,
  materialColor,
  materialCount,
  objectX,
  palette,
  type Population,
  scenarios,
  textureCanvas,
  usesTextures,
  viewCount,
  viewShift,
} from '../workload';

declare const __SPATIAL_GPU_VISIBILITY__: boolean;

export const create: CreateAdapter = async (canvas, workload, backend) => {
  class BenchmarkPlatform extends BrowserPlatform {
    public next: ((timestamp: number) => void) | null = null;

    public override requestFrame(callback: (timestamp: number) => void): number {
      this.next = callback;

      return 1;
    }

    public override cancelFrame(): void {
      this.next = null;
    }
  }

  const platform = new BenchmarkPlatform(canvas);
  const app = new Application({
    platform,
    canvas: { element: canvas, width: workload.width, height: workload.height, pixelRatio: 1 },
    backend: { type: backend },
    hello: false,
    clearColor: new Color(appearance.clear),
    rendering: { color: { workingFormat: 'sdr', toneMapping: 'none' }, webglAttributes: { antialias: false } },
  });
  const errors: unknown[] = [];
  app.onError.add(error => errors.push(error));
  app.onBackendLost.add(() => errors.push(new Error('ExoJS lost the active backend.')));
  const grid = layout(workload);
  let population: Population | undefined;
  let currentView: SpatialView | undefined;
  const gpu = __SPATIAL_GPU_VISIBILITY__
    ? await import('@codexo/exojs/rendering/3d').then(module => module.gpuSpatialVisibility)
    : undefined;

  class BenchmarkScene extends Scene {
    private views: SpatialView[] = [];

    public override init(): void {
      const root = this.track(new Node3D());
      const box = this.track(createBox3D(geometry.edge, geometry.edge, geometry.edge, { aoBottom: 1 }));
      const small =
        workload.scenario === 'graph-resource'
          ? this.track(createBox3D(alternateEdge, alternateEdge, alternateEdge, { aoBottom: 1 }))
          : box;
      const textured = usesTextures(workload.scenario);
      const cutout = workload.scenario === 'graph-alpha-test';
      const sorted = workload.scenario === 'graph-sorted';
      const opaqueOrSorted = sorted ? 'sorted' : 'opaque';
      const materials = Array.from({ length: materialCount(workload.scenario) }, (_, id) => {
        const color = materialColor(workload.scenario, id);
        const material = this.track(
          new Material3D({
            color: textured ? appearance.mesh : color,
            unlit: true,
            transparency: cutout ? 'cutout' : opaqueOrSorted,
            opacity: sorted ? 0.5 : 1,
          }),
        );

        if (textured) {
          material.texture = this.track(
            new Texture(textureCanvas(color, cutout && id % 2 === 1), { scaleMode: ScaleModes.Nearest, generateMipMap: false }),
          );
        }

        return material;
      });
      const count = viewCount(workload.scenario);
      const width = workload.width / count;

      for (let i = 0; i < count; i++) {
        const camera = this.track(
          new Camera3D({ projection: 'orthographic', orthoHeight: grid.viewHeight, near: appearance.near, far: appearance.far }),
        );
        camera.setPosition(i * viewShift, 0, cameraZ);
        const view = this.track(
          new SpatialView(root, camera, {
            width,
            height: workload.height,
            clear: new Color(appearance.clear),
            ...(gpu !== undefined && { gpuVisibility: gpu, gpuVisibilityThreshold: 1 }),
          }),
        );
        view.display.position.x = width * i;
        this.views.push(view);
      }

      currentView = this.views[0]!;
      const camera = currentView.camera;

      if (scenarios[workload.scenario] === 'instances') {
        const batch = new InstancedMesh3D(box, materials[0]!, {
          initialCapacity: workload.count,
          frustumCulling: workload.scenario === 'instance-culling',
        });
        root.addChild(batch);
        const slots = new Uint32Array(workload.count);

        for (let id = 0; id < workload.count; id++) {
          slots[id] = batch.add({ position: { x: objectX(workload, id, grid), y: baseY(id, grid), z: 0 } });
        }

        population = {
          ...instanceOperations(),
          move: (id, x, y) => batch.setPositionFast(slots[id]!, x, y, 0),
          commit: () => undefined,
          appearance: (id, index) => {
            const color = palette[index]!;
            batch.setColor(slots[id]!, (color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
          },
          moveCamera: x => {
            camera.setPosition(x, 0, cameraZ);
          },
        };
      } else {
        const nodes = createGraph(workload, root, {
          group: parent => {
            const node = new Node3D();
            parent.addChild(node);

            return node;
          },
          mesh: (parent, material) => {
            const mesh = new Mesh3D(box, materials[material]!);
            parent.addChild(mesh);

            return mesh;
          },
          appearance: (node, material, alternate) => {
            if (!(node instanceof Mesh3D)) {
              throw new Error('Resource replacement requires a mesh.');
            }

            node.geometry = alternate ? small : box;
            node.material = materials[material]!;
          },
          move: (node, x, y, z) => {
            node.setPosition(x, y, z);
          },
          attach: (node, parent) => {
            node.removeFromParent();
            parent.addChild(node);
          },
          destroy: node => node.destroy(),
          show: (node, visible) => {
            node.visible = visible;
          },
        });
        population = {
          ...nodes,
          moveCamera: x => {
            camera.setPosition(x, 0, cameraZ);
          },
        };
      }
    }

    public override draw(context: RenderingContext): void {
      for (const view of this.views) {
        view.execute(context);
      }
    }
  }

  await app.start(BenchmarkScene);

  if (!population || errors.length > 0) {
    throw new Error('ExoJS scene did not start.', { cause: errors[0] });
  }

  return {
    canvas,
    backend: app.backend.backendType,
    population,
    render: timestamp => {
      const next = platform.next;

      if (next === null) {
        throw new Error('ExoJS stopped scheduling frames.', { cause: errors[0] });
      }

      platform.next = null;
      next(timestamp);

      if (errors.length > 0) {
        throw new Error(String(errors[0]));
      }
    },
    indirectDraws: () => {
      const metrics = currentView?.metrics;

      return metrics && 'gpuIndirectDrawCalls' in metrics ? Number(metrics.gpuIndirectDrawCalls) : null;
    },
    nativeResources: () => ({ storageBytes: app.backend.stats.gpuMemoryBytes, preparations: currentView?.preparationCount ?? null }),
    destroy: async () => {
      try {
        await app.destroy();

        if (app.destroyOutcome?.status !== 'completed') {
          throw new Error('ExoJS reported incomplete application destruction.');
        }
      } finally {
        platform.destroy();
      }
    },
  };
};
