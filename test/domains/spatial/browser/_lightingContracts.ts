import { Color } from '@codexo/exojs';
import { Quaternion } from '@codexo/exojs/math';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { RenderingContext, RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';
import { commands, server } from 'vitest/browser';

import { Camera3D } from '#rendering/3d/Camera3D';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { ScreenSpaceLighting, type ScreenSpaceLightingTechnique } from '#rendering/3d/lighting/ScreenSpaceLighting';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { PbrEnvironment } from '#rendering/3d/pbr/PbrEnvironment';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { SpatialView } from '#rendering/3d/SpatialView';

import { LightingGpuProbe } from '../../../../scripts/qualification/lighting/gpuProbe';
import {
  referenceCameraPosition,
  referenceDiffuse,
  referenceProject,
  referenceQuad,
} from '../../../../scripts/qualification/lighting/reference';
import type { LightingGpuProbePayload } from '../../../rendering/browser/lightingVisualCommand';

type NativeBackend = WebGl2Backend | WebGpuBackend;
const size = 48;
const camera = (): Camera3D =>
  new Camera3D({
    projection: 'orthographic',
    orthoHeight: 2,
    position: { x: 0, y: 0, z: 5 },
    target: { x: 0, y: 0, z: 0 },
    near: 0.1,
    far: 20,
  });

const environment = (): SpatialEnvironment => {
  const env = new SpatialEnvironment();
  env.shadowEnabled = false;
  env.sunIntensity = 0;
  env.ambientIntensity = 0;
  env.fogDensity = 0;

  return env;
};

const pixel = (backend: NativeBackend, target: RenderTexture): Promise<Float32Array> =>
  backend.readPixels(target, size / 2, size / 2, 1, 1, 'float32');

const close = (...values: Array<{ destroy(): void }>): void => {
  for (const value of values) {
    value.destroy();
  }
};

export const lightingContracts = (name: string, create: (size: number) => Promise<NativeBackend>, available = true): void => {
  describe.skipIf(!available)(`${name} spatial illumination`, () => {
    const run = async (body: (backend: NativeBackend) => Promise<void>): Promise<void> => {
      const backend = await create(size);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      try {
        await body(backend);

        if (backend instanceof WebGl2Backend) {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        } else {
          expect(await backend.device.popErrorScope()).toBeNull();
        }
      } finally {
        backend.destroy();
      }
    };

    test('retires only the destroyed backend from shared illumination', async () => {
      const first = await create(size);
      const second = await create(size);
      const firstRenderer = new SpatialRenderer(first);
      const secondRenderer = new SpatialRenderer(second);
      const firstTarget = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
      const secondTarget = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
      const eye = camera();
      const illumination = new ScreenSpaceLighting({ quality: 'low' });
      const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };
      const env = environment();

      try {
        firstRenderer.renderView(view, firstTarget, [], env);
        secondRenderer.renderView(view, secondTarget, [], env);
        const owner = Reflect.get(illumination, '_composite') as object;
        const resources = Reflect.get(owner, first instanceof WebGl2Backend ? '_gl' : '_gpu') as ReadonlyMap<NativeBackend, unknown>;
        expect([...resources.keys()]).toEqual([first, second]);

        first.destroy();
        expect([...resources.keys()]).toEqual([second]);
        secondRenderer.renderView(view, secondTarget, [], env);
        expect(illumination.metrics.compositionPasses).toBe(1);
        expect(Array.from(await pixel(second, secondTarget))).toEqual([0, 0, 0, 1]);
      } finally {
        close(firstRenderer, secondRenderer, illumination, firstTarget, secondTarget, eye, first, second);
      }
    });

    test('a load override preserves previously written opaque color and depth', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.6, 1.6, { centeredY: true });
        const red = new Material3D({ color: 0xff0000, unlit: true, cullMode: 'none' });
        const blue = new Material3D({ color: 0x0000ff, unlit: true, cullMode: 'none' });
        const near = new InstancedMesh3D(geometry, red);
        const far = new InstancedMesh3D(geometry, blue);
        near.add({ position: { x: 0, y: 0, z: 1 } });
        far.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const illumination = new ScreenSpaceLighting({ quality: 'low', intensity: 0 });
        const prepare = vi.spyOn(illumination, 'prepare');
        const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };
        const env = environment();

        try {
          renderer.renderView(view, target, [near], env);
          expect(illumination.metrics.compositionPasses).toBe(1);
          const previous = await pixel(backend, target);
          expect(previous[0]).toBeGreaterThan(0.9);

          renderer.renderView(view, target, [far], env, undefined, { clear: null });
          expect(prepare.mock.calls.at(-1)?.[1]).toBe(view);
          expect(prepare.mock.calls.at(-1)?.[4]).toBeNull();
          expect(Array.from(await pixel(backend, target))).toEqual(Array.from(previous));
          expect(illumination.metrics.compositionPasses).toBe(0);
        } finally {
          close(renderer, illumination, target, near, far, red, blue, geometry, eye);
        }
      }));

    test('captures PBR diffuse response and preserves emissive HDR color with either ambient source', async () => {
      await run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const material = new PbrMaterial3D({ baseColorFactor: [0.6, 0.4, 0.2, 1], emissiveFactor: [2, 1, 0.5], metallicFactor: 0 });
        const population = new InstancedMesh3D(geometry, material);
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const illumination = new ScreenSpaceLighting({ quality: 'low', resolutionScale: 0.25, intensity: 0 });
        const sky = new PbrEnvironment(
          { width: 1, height: 1, data: new Float32Array([0.3, 0.3, 0.3]) },
          { irradianceSize: 2, specularSize: 2, brdfSize: 2, sampleCount: 2, intensity: 0 },
        );
        const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };
        const ambient = environment();

        try {
          population.add({ position: { x: 0, y: 0, z: 0 } });
          renderer.renderView(view, target, [population], ambient);
          const diffuse = await pixel(backend, illumination.target.attachment(1));
          expect(diffuse[0]).toBeCloseTo(0.6 * 0.96, 3);
          expect(diffuse[3]).toBe(1);
          expect(Array.from(await pixel(backend, illumination.target.attachment(2)))).toEqual([2, 1, 0.5, 1]);
          expect(Array.from(await pixel(backend, target))).toEqual([2, 1, 0.5, 1]);

          material.environment = sky;
          renderer.renderView(view, target, [population], ambient);
          expect((await pixel(backend, illumination.target.attachment(1)))[3]).toBe(0);
          expect(Array.from(await pixel(backend, target))).toEqual([2, 1, 0.5, 1]);
        } finally {
          close(renderer, illumination, target, population, material, geometry, eye, sky);
        }
      });
    });

    test('captures a morphed PBR mesh using the same bounds and vertices as the opaque pass', async () => {
      await run(async backend => {
        const geometry = createQuad3D(1.6, 1.6, { centeredY: true });
        const material = new PbrMaterial3D({ emissiveFactor: [2, 0.5, 0.25] });
        const targets = new MorphTargets3D(geometry.vertexCount, [
          { position: Array.from({ length: geometry.vertexCount * 3 }, (_, index) => (index % 3 === 0 ? 2 : 0)) },
        ]);
        const weights = new MorphWeights3D(1);
        const root = new Node3D();
        const mesh = new DeformedMesh3D(geometry, material, { morph: { targets, weights } });
        root.addChild(mesh.setPosition(-2, 0, 0));
        const eye = camera();
        const illumination = new ScreenSpaceLighting({ quality: 'low', intensity: 0 });
        const view = new SpatialView(root, eye, {
          width: size,
          height: size,
          format: TextureFormat.Rgba16F,
          environment: environment(),
          illumination,
          present: false,
          clear: Color.black,
        });
        const context = new RenderingContext(backend);

        try {
          view.render(context);
          expect((await pixel(backend, illumination.target.attachment(0)))[3]).toBe(0);
          weights.set(0, 1);
          view.render(context);
          expect((await pixel(backend, illumination.target.attachment(0)))[3]).toBeCloseTo(5);
          expect(Array.from(await pixel(backend, view.texture))).toEqual([2, 0.5, 0.25, 1]);
        } finally {
          close(view, root, illumination, material, geometry, targets, weights, eye, context);
        }
      });
    });

    test('native GPU probes resolve unique finite samples after timestamp slot reuse', async () => {
      const result: { payload: LightingGpuProbePayload | null } = { payload: null };
      let completed = false;

      try {
        await run(async backend => {
          const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
          const material = new Material3D({ color: 0xffffff, emissive: 1, specular: 0, cullMode: 'none' });
          const population = new InstancedMesh3D(geometry, material);
          population.add({ position: { x: 0, y: 0, z: 0 } });
          const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
          const renderer = new SpatialRenderer(backend);
          const eye = camera();
          const env = environment();
          const illumination = new ScreenSpaceLighting({ quality: 'low', resolutionScale: 0.25 });
          const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };
          let probe: LightingGpuProbe | null = null;

          try {
            renderer.renderView(view, target, [population], env);
            backend.flushPending();
            probe = new LightingGpuProbe(backend, output =>
              output === illumination.target
                ? 'gi-capture'
                : output === illumination.indirectTexture
                  ? 'gi-gather'
                  : 'native-direct-and-composition',
            );

            for (let batch = 0; batch < 2; batch++) {
              for (let frame = 1; frame <= 3; frame++) {
                probe.begin(batch * 3 + frame);
                renderer.renderView(view, target, [population], env);
                backend.flushPending();
                probe.end();
              }

              await probe.finish();
            }

            await probe.finish();
            expect(probe.errors).toEqual([]);
            expect(probe.missedFrames).toBe(0);
            expect(probe.samples.map(sample => sample.frame).sort((a, b) => a - b)).toEqual(probe.available ? [1, 2, 3, 4, 5, 6] : []);

            for (const sample of probe.samples) {
              const durations = [sample.queueSpanMs, ...Object.values(sample.stagesMs)];

              if (backend instanceof WebGpuBackend) {
                durations.push(sample.renderPassSumMs);
                expect(Object.keys(sample.stagesMs)).toEqual(
                  expect.arrayContaining(['gi-capture', 'gi-gather', 'native-direct-and-composition']),
                );
              }

              for (const duration of durations) {
                expect(Number.isFinite(duration)).toBe(true);
                expect(duration).toBeGreaterThanOrEqual(0);
              }
            }
          } finally {
            try {
              if (probe !== null) {
                let adapter: Record<string, unknown>;

                if (backend instanceof WebGpuBackend) {
                  const info = backend.device.adapterInfo;
                  adapter =
                    info === undefined
                      ? { unavailable: true }
                      : { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description };
                } else {
                  const gl = backend.context;
                  const extension = gl.getExtension('WEBGL_debug_renderer_info');
                  adapter = {
                    vendor: extension === null ? null : gl.getParameter(extension.UNMASKED_VENDOR_WEBGL),
                    renderer: extension === null ? null : gl.getParameter(extension.UNMASKED_RENDERER_WEBGL),
                    version: gl.getParameter(gl.VERSION),
                  };
                }

                result.payload = {
                  backend: backend instanceof WebGl2Backend ? 'webgl2' : 'webgpu',
                  browser: server.browser,
                  measurement: {
                    adapter,
                    userAgent: navigator.userAgent,
                    outputPixels: [size, size],
                    lighting: { ...illumination.metrics },
                    timerAvailable: probe.available,
                    boundary: probe.boundary,
                    instrumentationBytes: probe.instrumentationBytes,
                    samples: probe.samples,
                    missedFrames: probe.missedFrames,
                    errors: probe.errors,
                  },
                };
              }
            } finally {
              probe?.destroy();
              close(renderer, illumination, population, material, geometry, target, eye);
            }
          }
        });
        completed = true;
      } finally {
        if (result.payload !== null) {
          const evidence = commands as unknown as { writeLightingGpuProbeEvidence(payload: LightingGpuProbePayload): Promise<string> };
          await evidence.writeLightingGpuProbeEvidence({ ...result.payload, measurement: { ...result.payload.measurement, completed } });
        }
      }
    });

    test.each<ScreenSpaceLightingTechnique>(['ray-march', 'visibility-bitmask'])(
      'preserves direct HDR and excludes ambient/fog/specular from %s transport',
      async technique =>
        run(async backend => {
          const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
          const material = new Material3D({ color: 0xffffff, emissive: 2, specular: 0, cullMode: 'none' });
          const population = new InstancedMesh3D(geometry, material);
          population.add({ position: { x: 0, y: 0, z: 0 } });
          const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
          const renderer = new SpatialRenderer(backend);
          const eye = camera();
          const env = environment();
          env.sunIntensity = 1;
          env.sunDirection.set(0, 0, 1);
          env.sunColor = [1, 1, 1];
          env.ambientIntensity = 0.5;
          env.skyAmbient = env.groundAmbient = [1, 1, 1];
          env.fogColor = [0, 0, 1];
          env.fogStart = 0;
          env.fogEnd = 10;
          env.fogDensity = 0.5;
          const illumination = new ScreenSpaceLighting({ technique, intensity: 0, ambientOcclusion: 0 });
          const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };

          try {
            illumination.enabled = false;
            renderer.renderView(view, target, [population], env);
            const direct = await pixel(backend, target);
            illumination.enabled = true;
            renderer.resetFrameMetrics();
            renderer.renderView(view, target, [population], env);
            const indirectDisabled = await pixel(backend, target);

            for (let channel = 0; channel < 4; channel++) {
              expect(indirectDisabled[channel]).toBeCloseTo(direct[channel]!, 2);
            }

            const source = await pixel(backend, illumination.target.attachment(2));
            expect(Array.from(source)).toEqual([3, 3, 3, 1]);
            const surface = await pixel(backend, illumination.target.attachment(0));
            expect(Array.from(surface)).toEqual([0, 0, 1, 5]);
            expect(renderer.metrics.illuminationCaptureDrawCalls).toBe(1);
            expect(illumination.metrics).toMatchObject({ capturePasses: 1, gatherPasses: 1, compositionPasses: 1 });
          } finally {
            close(renderer, illumination, population, material, geometry, target, eye);
          }
        }),
    );

    test('unlit emission keeps its direct output and composition preserves opaque depth', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const emitter = new Material3D({ color: 0xff0000, unlit: true, emissive: 4, cullMode: 'none' });
        const transparent = new Material3D({ color: 0x0000ff, unlit: true, opacity: 0.5, transparency: 'sorted', cullMode: 'none' });
        const front = new InstancedMesh3D(geometry, emitter);
        front.add({ position: { x: 0, y: 0, z: 1 } });
        const behind = new InstancedMesh3D(geometry, transparent);
        behind.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const illumination = new ScreenSpaceLighting({ ambientOcclusion: 1 });
        const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };

        try {
          renderer.renderView(view, target, [front, behind], environment());
          expect(Array.from(await pixel(backend, target))).toEqual([5, 0, 0, 1]);
          expect(Array.from(await pixel(backend, illumination.target.attachment(1)))).toEqual([0, 0, 0, 1]);
          expect(Array.from(await pixel(backend, illumination.target.attachment(2)))).toEqual([4, 0, 0, 1]);
        } finally {
          close(renderer, illumination, front, behind, emitter, transparent, geometry, target, eye);
        }
      }));

    test.each<ScreenSpaceLightingTechnique>(['ray-march', 'visibility-bitmask'])(
      '%s transfers red emission and removes it immediately when the emitter changes',
      async technique =>
        run(async backend => {
          const floorGeometry = createQuad3D(4, 4, { centeredY: true });
          const wallGeometry = createQuad3D(2.4, 2.4, { centeredY: true });
          const floorMaterial = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
          const emission = new Material3D({ color: 0xff0000, unlit: true, emissive: 4, cullMode: 'none' });
          const floor = new InstancedMesh3D(floorGeometry, floorMaterial);
          floor.add({ position: { x: 0, y: 0, z: 0 }, rotation: new Quaternion().setFromEuler(0, -Math.PI / 2) });
          const wall = new InstancedMesh3D(wallGeometry, emission);
          wall.add({ position: { x: 0, y: 1, z: -1.2 } });
          const eye = new Camera3D({ position: { x: 3, y: 3, z: 5 }, target: { x: 0, y: 0.5, z: -0.4 }, near: 0.1, far: 20 });
          const renderer = new SpatialRenderer(backend);
          const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
          const illumination = new ScreenSpaceLighting({ technique, quality: 'high', resolutionScale: 1, radius: 3, ambientOcclusion: 0 });
          const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };
          const env = environment();

          try {
            renderer.renderView(view, target, [floor, wall], env);
            const response = await backend.readPixels(illumination.target.attachment(1), 0, 0, size, size, 'float32');
            const lit = await backend.readPixels(target, 0, 0, size, size, 'float32');
            let transferred = 0;

            for (let index = 0; index < response.length; index += 4) {
              if (response[index]! > 0.5) {
                transferred += lit[index]!;
                expect(lit[index + 1]).toBe(0);
                expect(lit[index + 2]).toBe(0);
              }
            }

            expect(transferred).toBeGreaterThan(0.1);
            emission.emissive = 0;
            renderer.renderView(view, target, [floor, wall], env);
            const extinguished = await backend.readPixels(target, 0, 0, size, size, 'float32');

            for (let index = 0; index < response.length; index += 4) {
              if (response[index]! > 0.5) {
                expect(extinguished[index]).toBe(0);
              }
            }
          } finally {
            close(renderer, illumination, floor, wall, floorMaterial, emission, floorGeometry, wallGeometry, target, eye);
          }
        }),
    );

    test('projected traversal resolves a grazing area emitter against independent high-sample transport', async () =>
      run(async backend => {
        const width = 192;
        const height = 128;
        const floorGeometry = createQuad3D(6, 6, { centeredY: true });
        const emitterGeometry = createQuad3D(2, 2, { centeredY: true });
        const diffuse = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const emission = new Material3D({ color: 0xffffff, unlit: true, emissive: 4, cullMode: 'none' });
        const floor = new InstancedMesh3D(floorGeometry, diffuse);
        floor.add({ position: { x: 0, y: 0, z: 0 }, rotation: new Quaternion().setFromEuler(0, -Math.PI / 2) });
        const emitter = new InstancedMesh3D(emitterGeometry, emission);
        emitter.add({ position: { x: 0, y: 2, z: 0 }, rotation: new Quaternion().setFromEuler(0, Math.PI / 2) });
        const settings = {
          eye: [0, 1.4, 5] as const,
          target: [0, 0.8, 0] as const,
          projection: 'perspective' as const,
          fovY: Math.PI / 3,
          orthoHeight: 5,
          aspect: width / height,
        };
        const eye = new Camera3D({
          position: { x: 0, y: 1.4, z: 5 },
          target: { x: 0, y: 0.8, z: 0 },
          fovY: settings.fovY,
          near: 0.1,
          far: 20,
        });
        const target = new RenderTexture(width, height, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const illumination = new ScreenSpaceLighting({ quality: 'high', resolutionScale: 0.25, radius: 6, ambientOcclusion: 0 });
        const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };

        try {
          renderer.renderView(view, target, [floor, emitter], environment());
          const indirect = illumination.indirectTexture!;
          const [u, v] = referenceProject(settings, [0, 0, 0]);
          const x = Math.floor(u * indirect.width);
          const y = Math.floor(v * indirect.height);
          const sourceX = Math.floor(((x + 0.5) * width) / indirect.width);
          const sourceY =
            backend instanceof WebGl2Backend
              ? height - 1 - Math.floor((1 - (y + 0.5) / indirect.height) * height)
              : Math.floor(((y + 0.5) * height) / indirect.height);
          const world = referenceCameraPosition(settings, (sourceX + 0.5) / width, (sourceY + 0.5) / height, 1);
          const distance = -settings.eye[1] / (world[1] - settings.eye[1]);
          const receiver = [
            settings.eye[0] + (world[0] - settings.eye[0]) * distance,
            0,
            settings.eye[2] + (world[2] - settings.eye[2]) * distance,
          ] as const;
          const expected = referenceDiffuse(referenceQuad([0, 2, 0], [1, 0, 0], [0, 0, 1], [4, 4, 4]), receiver, [0, 1, 0], 65536, 6);
          // Both native readback APIs accept top-left coordinates; WebGL2
          // converts them to its framebuffer origin inside readPixels.
          const observed = await backend.readPixels(indirect, x, y, 1, 1, 'float32');
          const diagnostic = JSON.stringify({
            backend: name,
            gatherPixel: [x, y],
            sourcePixel: [sourceX, sourceY],
            receiver,
            observed: Array.from(observed),
            expected: expected.incoming,
          });
          console.info(`Spatial GI grazing reference: ${diagnostic}`);

          for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(observed[channel]! - expected.incoming[channel]) / expected.incoming[channel]).toBeLessThan(0.2);
          }
        } finally {
          close(renderer, illumination, floor, emitter, diffuse, emission, floorGeometry, emitterGeometry, target, eye);
        }
      }));

    test('on-demand views observe effect changes and resize lighting resources', async () =>
      run(async backend => {
        const root = new Node3D();
        const eye = camera();
        const illumination = new ScreenSpaceLighting();
        const view = new SpatialView(root, eye, {
          width: size,
          height: size,
          format: TextureFormat.Rgba16F,
          environment: environment(),
          illumination,
          onDemand: true,
          present: false,
        });
        const context = new RenderingContext(backend);

        try {
          expect(view.render(context)).toBe(true);
          expect(view.render(context)).toBe(false);
          illumination.intensity = 0.5;
          expect(view.render(context)).toBe(true);
          view.resize(64, 32);
          expect(view.render(context)).toBe(true);
          expect(illumination.metrics).toMatchObject({ outputWidth: 64, outputHeight: 32, lightingWidth: 32, lightingHeight: 16 });
          illumination.enabled = false;
          expect(view.render(context)).toBe(true);
          expect(illumination.metrics.capturePasses).toBe(0);
          view.destroy();
          expect(illumination.destroyed).toBe(false);
        } finally {
          close(view, illumination, root, eye, context);
        }
      }));

    test('one borrowed illumination preserves independent split-view output and camera changes', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const red = new Material3D({ color: 0xff0000, unlit: true, emissive: 1, cullMode: 'none' });
        const blue = new Material3D({ color: 0x0000ff, unlit: true, emissive: 3, cullMode: 'none' });
        const left = new InstancedMesh3D(geometry, red);
        left.add({ position: { x: -2, y: 0, z: 0 } });
        const right = new InstancedMesh3D(geometry, blue);
        right.add({ position: { x: 2, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const first = camera();
        first.position.x = -2;
        first.lookAt({ x: -2, y: 0, z: 0 });
        const second = camera();
        second.position.x = 2;
        second.lookAt({ x: 2, y: 0, z: 0 });
        const illumination = new ScreenSpaceLighting({ ambientOcclusion: 1 });
        const a = { camera: first, viewport: { x: 0, y: 0, width: 0.5, height: 1 }, clear: Color.black, illumination };
        const b = { camera: second, viewport: { x: 0.5, y: 0, width: 0.5, height: 1 }, clear: Color.black, illumination };
        const env = environment();

        try {
          for (let frame = 0; frame < 2; frame++) {
            renderer.renderView(a, target, [left, right], env);
            renderer.renderView(b, target, [left, right], env);
            expect(Array.from(await backend.readPixels(target, size / 4, size / 2, 1, 1, 'float32'))).toEqual([2, 0, 0, 1]);
            expect(Array.from(await backend.readPixels(target, (size * 3) / 4, size / 2, 1, 1, 'float32'))).toEqual([0, 0, 4, 1]);
            first.position.y = 0.1;
            first.lookAt({ x: -2, y: 0, z: 0 });
          }
        } finally {
          close(renderer, illumination, left, right, red, blue, geometry, target, first, second);
        }
      }));

    if (name === 'WebGL2') {
      test('recreates capture, gather and composition after a real context restoration', async () =>
        run(async backend => {
          if (!(backend instanceof WebGl2Backend)) {
            throw new Error('Expected the native WebGL2 backend.');
          }

          const canvas = backend.context.canvas as HTMLCanvasElement;
          const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
          const material = new Material3D({ color: 0xff0000, emissive: 3, cullMode: 'none' });
          const layer = new InstancedMesh3D(geometry, material);
          layer.add({ position: { x: 0, y: 0, z: 0 } });
          const eye = camera();
          const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
          const renderer = new SpatialRenderer(backend);
          const illumination = new ScreenSpaceLighting();
          const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination };
          const env = environment();
          document.body.append(canvas);

          try {
            renderer.renderView(view, target, [layer], env);
            const before = await pixel(backend, target);
            expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
            const restored = new Promise<void>((resolve, reject) => {
              const timeout = setTimeout(() => reject(new Error('Lighting context restoration did not complete')), 5000);
              backend.onContextRestored.once(() => {
                clearTimeout(timeout);
                resolve();
              });
            });
            const extension = backend.context.getExtension('WEBGL_lose_context');
            expect(extension).not.toBeNull();
            extension!.loseContext();
            await restored;
            renderer.renderView(view, target, [layer], env);
            expect(Array.from(await pixel(backend, target))).toEqual(Array.from(before));
            expect(Array.from(await pixel(backend, illumination.target.attachment(2)))).toEqual([3, 0, 0, 1]);
            expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
          } finally {
            close(renderer, illumination, layer, material, geometry, target, eye);
            canvas.remove();
          }
        }));
    }
  });
};
