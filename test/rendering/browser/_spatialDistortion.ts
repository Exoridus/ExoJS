import { Color } from '@codexo/exojs';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { type WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, createQuad3D, InstancedMesh3D, Material3D, SpatialRenderer } from '@codexo/exojs/spatial';

import { DistortionSource3D } from '../../../packages/exojs-vfx/src/spatial/optical/DistortionSource3D';

type Backend = WebGl2Backend | WebGpuBackend;

const restoreGlContext = async (backend: WebGl2Backend): Promise<void> => {
  const extension = backend.context.getExtension('WEBGL_lose_context');

  if (extension === null) {
    throw new Error('WEBGL_lose_context is required for native distortion recovery qualification.');
  }

  const restored = new Promise<void>((resolve, reject) => {
    const release = backend.onContextRestored.subscribe(
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );
    const timeout = setTimeout(() => {
      release();
      reject(new Error('Native distortion context restoration was not delivered within 5 seconds.'));
    }, 5000);
  });
  extension.loseContext();
  await restored;
};

export const spatialDistortionContracts = (name: string, create: (size: number) => Promise<Backend>): void => {
  describe(`${name} native spatial distortion`, () => {
    test('excludes both the original foreground pixel and displaced bilinear foreground samples', async () => {
      const backend = await create(64);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(64, 64, { depth: true });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 0, y: 0, z: 5 },
        target: { x: 0, y: 0, z: 0 },
        near: 0.1,
        far: 20,
      });
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const backgroundGeometry = createQuad3D(2, 2, { centeredY: true });
      const foregroundGeometry = createQuad3D(0.4, 2, { centeredY: true });
      const blue = new Material3D({ color: 0x0000ff, unlit: true, cullMode: 'none' });
      const red = new Material3D({ color: 0xff0000, unlit: true, cullMode: 'none' });
      const background = new InstancedMesh3D(backgroundGeometry, blue);
      const foreground = new InstancedMesh3D(foregroundGeometry, red);
      background.add({ position: { x: 0, y: 0, z: -1 } });
      foreground.add({ position: { x: 0.8, y: 0, z: 1 } });
      const source = new DistortionSource3D({ radius: 1, strength: 32, mode: 'lens' });
      const layers = [background, foreground];

      const render = async (): Promise<number[]> => {
        renderer.renderView(view, target, layers, environment, undefined, { procedural: [source] });

        return Array.from(await backend.readPixels(target, 48, 32, 1, 1));
      };

      try {
        const blocked = await render();
        expect(blocked.slice(0, 3)).toEqual([0, 0, 255]);
        expect(Array.from(await backend.readPixels(target, 56, 32, 1, 1)).slice(0, 3)).toEqual([255, 0, 0]);
        source.position.z = 2;
        const permitted = await render();
        expect(permitted[0]).toBeGreaterThan(240);
        expect(permitted[2]).toBeLessThan(15);
        source.position.z = -2;
        expect((await render()).slice(0, 3)).toEqual([0, 0, 255]);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
          const lost = new Promise<void>(resolve => backend.onDeviceLost.subscribe(() => resolve(), { once: true }));
          backend.device.destroy();
          await lost;
          expect(backend.deviceLost).toBe(true);
          const draws = backend.stats.drawCalls;
          renderer.renderView(view, target, layers, environment, undefined, { procedural: [source] });
          expect(backend.stats.drawCalls).toBe(draws);
          const listeners = backend.onDeviceLost.count;
          source.destroy();
          expect(backend.onDeviceLost.count).toBe(listeners - 1);
        } else {
          source.position.z = 2;
          await restoreGlContext(backend);
          expect((await render())[0]).toBeGreaterThan(240);
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        source.destroy();
        background.destroy();
        foreground.destroy();
        backgroundGeometry.destroy();
        foregroundGeometry.destroy();
        blue.destroy();
        red.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });

    test('heat and shockwave phases render through shared resources, resize and preserve borrowed ownership', async () => {
      const backend = await create(48);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(48, 48, { depth: true });
      const camera = new Camera3D({ position: { x: 0, y: 0, z: 4 }, target: { x: 0, y: 0, z: 0 } });
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color(51, 102, 153, 1) };
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const heat = new DistortionSource3D({ radius: 1, strength: 12, mode: 'heat', opacity: 0.5 });
      const shockwave = new DistortionSource3D({ radius: 0.8, strength: 20, mode: 'shockwave' });

      try {
        heat.update(0.2);
        shockwave.update(0.4);
        renderer.renderView(view, target, [], environment, undefined, { procedural: [heat, shockwave] });
        const first = Array.from(await backend.readPixels(target, 24, 24, 1, 1));
        expect(first[3]).toBe(255);
        target.resize(64, 40);
        camera.position.x = 0.3;
        camera.lookAt({ x: 0, y: 0, z: 0 });
        renderer.renderView(view, target, [], environment, undefined, { procedural: [heat, shockwave] });
        const resized = Array.from(await backend.readPixels(target, 32, 20, 1, 1));

        for (let channel = 0; channel < 4; channel++) {
          expect(Math.abs(resized[channel]! - first[channel]!)).toBeLessThanOrEqual(2);
        }

        const live = backend.resourceAccounting.liveBytes;
        heat.destroy();
        shockwave.destroy();
        expect(backend.resourceAccounting.liveBytes).toBe(live - 352);
        expect(target.destroyed).toBe(false);
        expect(target.depthTexture?.destroyed).toBe(false);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
        } else {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        heat.destroy();
        shockwave.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });

    test('keeps HDR scene values and confines extreme displacement to the current view', async () => {
      const backend = await create(64);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(64, 32, { depth: true, format: TextureFormat.Rgba16F });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 0, y: 0, z: 5 },
        target: { x: 0, y: 0, z: 0 },
      });
      const left = { camera, viewport: { x: 0, y: 0, width: 0.5, height: 1 }, clear: Color.black };
      const right = { camera, viewport: { x: 0.5, y: 0, width: 0.5, height: 1 }, clear: Color.red };
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const geometry = createQuad3D(3, 3, { centeredY: true });
      const material = new Material3D({ color: 0x0000ff, emissive: 3, unlit: true, cullMode: 'none' });
      const background = new InstancedMesh3D(geometry, material);
      background.add({ position: { x: 0, y: 0, z: -1 } });
      const source = new DistortionSource3D({ radius: 1, strength: 4096, mode: 'lens' });

      try {
        renderer.renderView(right, target, [], environment);
        renderer.renderView(left, target, [background], environment, undefined, { procedural: [source] });
        const pixel = Array.from(await backend.readPixels(target, 24, 16, 1, 1, 'float32'));
        expect(pixel[0]).toBeCloseTo(0, 4);
        expect(pixel[1]).toBeCloseTo(0, 4);
        expect(pixel[2]).toBeCloseTo(4, 2);
        expect(pixel[3]).toBeCloseTo(1, 3);
        expect(Array.from(await backend.readPixels(target, 48, 16, 1, 1, 'float32'))).toEqual([1, 0, 0, 1]);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
        } else {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        source.destroy();
        background.destroy();
        material.destroy();
        geometry.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });
  });
};
