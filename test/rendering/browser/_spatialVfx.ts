import { Color } from '@codexo/exojs';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { DataTexture, MultiRenderTarget, RenderTexture, Texture, TextureFormat, TextureRegion } from '@codexo/exojs/rendering';
import { Camera3D, createQuad3D, InstancedMesh3D, Material3D, SpatialRenderer } from '@codexo/exojs/rendering/3d';
import { type WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { DistortionSource3D, ParticleSystem3D } from '@codexo/exojs/vfx/3d';

type Backend = WebGl2Backend | WebGpuBackend;

export const spatialVfxRenderingContracts = (name: string, create: (size: number) => Promise<Backend>): void => {
  describe(`${name} native spatial VFX`, () => {
    test('retires native bindings on backend destruction and preserves host-owned state', async () => {
      const first = await create(32);
      const second = await create(32);
      const gpu = first instanceof WebGpuBackend;
      const particles = new ParticleSystem3D({ capacity: 8, execution: gpu ? 'gpu' : 'cpu', seed: 7 });
      const distortion = new DistortionSource3D({ strength: 10 });
      const resets: string[] = [];
      particles.onReset.add(reason => resets.push(reason));

      try {
        particles.initialize(first);
        distortion.prepareSpatial(first);
        particles.emit(1);
        particles.update(0);
        const before = await particles.readParticles();
        expect(before).toHaveLength(1);
        expect(() => particles.initialize(second)).toThrow('one native backend');
        expect(() => distortion.prepareSpatial(second)).toThrow('one native backend');

        first.destroy();
        expect(() => particles.initialize(first)).toThrow('destroyed');
        expect(() => distortion.prepareSpatial(first)).toThrow('destroyed');
        particles.initialize(second);
        distortion.prepareSpatial(second);
        expect(await particles.readParticles()).toEqual(gpu ? [] : before);
        expect(resets).toEqual(gpu ? ['device-loss'] : []);
        expect(distortion.strength).toBe(10);
      } finally {
        particles.destroy();
        distortion.destroy();
        first.destroy();
        second.destroy();
      }
    });

    test('native depth excludes foreground geometry and weighted soft intersections fade in view distance', async () => {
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
      const quad = createQuad3D(2, 2, { centeredY: true });
      const material = new Material3D({ color: 0xff0000, unlit: true, cullMode: 'none' });
      const wall = new InstancedMesh3D(quad, material);
      wall.add({ position: { x: 0, y: 0, z: 0 } });
      const particles = new ParticleSystem3D({
        capacity: 8,
        execution: 'cpu',
        size: 1,
        color: 0x00ff00,
        lifetime: 5,
        transparency: 'weighted',
        softDistance: 1,
        fadeOut: 0,
      });

      try {
        particles.emit(1, { position: { x: 0, y: 0, z: -0.2 } });
        particles.update(0);
        renderer.renderView(view, target, [wall], environment, undefined, { procedural: [particles] });
        const behind = Array.from(await backend.readPixels(target, 32, 32, 1, 1));
        expect(behind.slice(0, 3)).toEqual([255, 0, 0]);
        particles.clearParticles();
        particles.emit(1, { position: { x: 0, y: 0, z: 0.15 } });
        particles.update(0);
        renderer.renderView(view, target, [wall], environment, undefined, { procedural: [particles] });
        const soft = Array.from(await backend.readPixels(target, 32, 32, 1, 1));
        expect(soft[0]).toBeGreaterThan(150);
        expect(soft[1]).toBeGreaterThan(10);
        expect(soft[1]).toBeLessThan(150);
        particles.softDistance = 0;
        renderer.renderView(view, target, [wall], environment, undefined, { procedural: [particles] });
        const hard = Array.from(await backend.readPixels(target, 32, 32, 1, 1));
        expect(hard[1]).toBeGreaterThan(soft[1]! + 80);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
        } else {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        particles.destroy();
        wall.destroy();
        quad.destroy();
        material.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });
    test('camera-only redraws and multiple views reuse the population without simulation or state uploads', async () => {
      const backend = await create(48);
      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(48, 48, { depth: true });
      const particles = new ParticleSystem3D({
        capacity: 16,
        execution: backend instanceof WebGpuBackend ? 'gpu' : 'cpu',
        size: 1,
        lifetime: 5,
        color: 0x40bfff,
        fadeOut: 0,
      });
      const camera = new Camera3D({ position: { x: 0, y: 0, z: 4 }, target: { x: 0, y: 0, z: 0 } });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

      try {
        particles.emit(1);
        particles.update(0);
        renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] });
        const first = Array.from(await backend.readPixels(target, 24, 24, 1, 1));
        expect(first[2]).toBeGreaterThan(50);
        const before = await particles.readParticles();
        camera.position.x = 0.1;
        camera.lookAt({ x: 0, y: 0, z: 0 });
        renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] });
        await backend.readPixels(target, 24, 24, 1, 1);
        expect(await particles.readParticles()).toEqual(before);
      } finally {
        particles.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });
    test('mesh particles refresh borrowed topology and release their geometry copies', async () => {
      const backend = await create(48);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(48, 48, { depth: true });
      const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
      const particles = new ParticleSystem3D({
        capacity: 8,
        execution: backend instanceof WebGpuBackend ? 'gpu' : 'cpu',
        geometry,
        size: 1,
        color: 0x00ff00,
        fadeOut: 0,
      });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 0, y: 0, z: 4 },
        target: { x: 0, y: 0, z: 0 },
      });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

      try {
        particles.emit(1);
        particles.update(0);
        renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] });
        const before = await backend.readPixels(target, 24, 24, 1, 1);
        expect(before[1]).toBeGreaterThan(220);
        const checkpoint = particles.captureCheckpoint();
        const vertices = geometry.vertices.slice();

        for (let index = 0; index < vertices.length; index += geometry.stride / 4) {
          vertices[index] += 3;
        }

        geometry.update(vertices, new Uint32Array(geometry.indices.slice(0, 3)));
        renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] });
        expect(Array.from(await backend.readPixels(target, 24, 24, 1, 1)).slice(0, 3)).toEqual([0, 0, 0]);
        particles.restoreCheckpoint(checkpoint);

        if (particles.gpuPopulation !== null) {
          expect((await particles.gpuPopulation.readState()).arena[16]).toBe(3);
        }

        checkpoint.destroy();
        particles.destroy();
        expect(geometry.destroyed).toBe(false);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
        } else {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        particles.destroy();
        geometry.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });

    test('weighted particles and native transparent geometry share order-independent accumulation', async () => {
      const backend = await create(48);
      const renderer = new SpatialRenderer(backend, { webglWboit: 'two-pass' });
      const target = new RenderTexture(48, 48, { depth: true });
      const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
      const material = new Material3D({ color: 0x0000ff, opacity: 0.4, transparency: 'wboit', unlit: true, cullMode: 'none' });
      const mesh = new InstancedMesh3D(geometry, material);
      mesh.add({ position: { x: 0, y: 0, z: 0 } });
      const first = new ParticleSystem3D({
        capacity: 8,
        execution: 'cpu',
        size: 1.5,
        color: 0xff0000,
        opacity: 0.5,
        transparency: 'weighted',
        fadeOut: 0,
      });
      const second = new ParticleSystem3D({
        capacity: 8,
        execution: 'cpu',
        size: 1.5,
        color: 0x00ff00,
        opacity: 0.5,
        transparency: 'weighted',
        fadeOut: 0,
      });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 0, y: 0, z: 4 },
        target: { x: 0, y: 0, z: 0 },
      });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

      try {
        first.emit(1, { position: { x: 0, y: 0, z: 0.2 } });
        second.emit(1, { position: { x: 0, y: 0, z: -0.2 } });
        first.update(0);
        second.update(0);
        renderer.renderView(view, target, [mesh], environment, undefined, { procedural: [first, second] });
        const original = await backend.readPixels(target, 24, 24, 1, 1);
        renderer.renderView(view, target, [mesh], environment, undefined, { procedural: [second, first] });
        const reversed = await backend.readPixels(target, 24, 24, 1, 1);

        for (let channel = 0; channel < 3; channel++) {
          expect(original[channel]).toBeGreaterThan(30);
          expect(Math.abs(original[channel]! - reversed[channel]!)).toBeLessThanOrEqual(2);
        }

        expect(renderer.metrics.transparencyFallback).toBe('none');
      } finally {
        first.destroy();
        second.destroy();
        mesh.destroy();
        geometry.destroy();
        material.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });

    test('weighted effects require explicit native depth capabilities', async () => {
      const backend = await create(16);
      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(16, 16);
      const camera = new Camera3D();
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const particles = new ParticleSystem3D({ capacity: 1, transparency: 'weighted' });

      try {
        expect(() =>
          renderer.renderView(
            { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black },
            target,
            [],
            environment,
            undefined,
            { procedural: [particles] },
          ),
        ).toThrow();
      } finally {
        particles.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });
    test('fractional alpha remains linear for managed, straight and borrowed render textures', async () => {
      const backend = await create(32);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(32, 32, { depth: true });
      const captured = new RenderTexture(2, 2);
      const numeric = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba32F, data: new Float32Array([1, 0, 0, 0.5]) });
      const managed = Texture.fromColor('rgba(255,0,0,0.5)', 2);
      const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 0, y: 0, z: 4 },
        target: { x: 0, y: 0, z: 0 },
      });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

      try {
        backend.setRenderTarget(captured);
        // Native clears copy channel values; RenderTexture storage is already premultiplied.
        backend.clear(new Color(128, 0, 0, 0.5));
        backend.flush();

        for (const transparency of ['additive', 'weighted'] as const) {
          const particles = new ParticleSystem3D({
            capacity: 2,
            execution: 'cpu',
            geometry,
            size: 1,
            opacity: 0.5,
            transparency,
            fadeOut: 0,
          });

          try {
            particles.emit(1);
            particles.update(0);

            for (const texture of [numeric, managed, captured, new TextureRegion(managed, { x: 0, y: 0, width: 1, height: 1 })]) {
              particles.texture = texture;
              renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] });
              const pixel = await backend.readPixels(target, 16, 16, 1, 1);
              expect(
                Math.abs(pixel[0]! - 64),
                `${transparency} ${texture.constructor.name}: ${Array.from(pixel).join(',')}`,
              ).toBeLessThanOrEqual(3);
              expect(pixel[1]).toBe(0);
              expect(pixel[2]).toBe(0);
            }
          } finally {
            particles.destroy();
          }
        }

        expect(managed.destroyed).toBe(false);
        expect(captured.destroyed).toBe(false);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
        } else {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        numeric.destroy();
        managed.destroy();
        captured.destroy();
        geometry.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });

    test('rejects color attachment feedback and depth-as-color while allowing resolved scene color in weighted output', async () => {
      const backend = await create(16);
      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(16, 16, { depth: true });
      const attachments = new MultiRenderTarget(16, 16, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba8] });
      const camera = new Camera3D({ position: { x: 0, y: 0, z: 4 }, target: { x: 0, y: 0, z: 0 } });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };
      const particles = new ParticleSystem3D({ capacity: 1, execution: 'cpu', fadeOut: 0 });
      const weighted = new ParticleSystem3D({ capacity: 1, execution: 'cpu', transparency: 'weighted', texture: target, fadeOut: 0 });

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      try {
        particles.emit(1);
        particles.update(0);

        // @ts-expect-error Exercise the alias guard for untyped callers; typed regions require Texture.
        for (const texture of [target, new TextureRegion(target)]) {
          particles.texture = texture;
          expect(() => renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] })).toThrow(
            'cannot sample their own color target',
          );
        }

        particles.texture = target.depthTexture!;
        expect(() => renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] })).toThrow(
          'require a color texture',
        );
        particles.texture = attachments.attachment(1);
        expect(() =>
          particles.drawSpatial({
            backend,
            camera,
            environment,
            target: attachments,
            sceneDepth: target.depthTexture,
            sceneColor: target,
            weighted: true,
            viewport: { x: 0, y: 0, width: 16, height: 16 },
          }),
        ).toThrow('cannot sample their own color target');

        // The resolved scene color is a distinct texture from native weighted attachments.
        weighted.emit(1);
        weighted.update(0);
        renderer.renderView(view, target, [], environment, undefined, { procedural: [weighted] });
        await backend.readPixels(target, 0, 0, 1, 1);

        if (backend instanceof WebGpuBackend) {
          expect(await backend.device.popErrorScope()).toBeNull();
        } else {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        }
      } finally {
        weighted.destroy();
        particles.destroy();
        attachments.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });

    test('non-square billboards rotate their extent before camera-facing placement', async () => {
      const backend = await create(64);
      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(64, 64, { depth: true });
      const texture = Texture.white;
      const particles = new ParticleSystem3D({ capacity: 1, execution: 'cpu', texture, size: 1, color: 0x00ff00, fadeOut: 0 });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 4,
        position: { x: 0, y: 0, z: 4 },
        target: { x: 0, y: 0, z: 0 },
      });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = false;
      const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

      try {
        particles.emit(1, { scale: { x: 2, y: 0.5 }, rotation: Math.PI / 2 });
        particles.update(0);
        renderer.renderView(view, target, [], environment, undefined, { procedural: [particles] });
        expect((await backend.readPixels(target, 32, 43, 1, 1))[1]).toBeGreaterThan(200);
        expect((await backend.readPixels(target, 43, 32, 1, 1))[1]).toBe(0);
        expect(renderer.metrics.transparentDrawCalls).toBe(1);
        expect(renderer.metrics.proceduralUploadedBytes).toBeGreaterThanOrEqual(384);
      } finally {
        particles.destroy();
        renderer.destroy();
        target.destroy();
        camera.destroy();
        backend.destroy();
      }
    });
  });
};
