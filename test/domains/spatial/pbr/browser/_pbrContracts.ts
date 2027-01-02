import { Color } from '@codexo/exojs';
import { DataTexture, RenderTexture, ScaleModes, Texture, TextureFormat, WrapModes } from '@codexo/exojs/rendering';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { Geometry3D } from '#rendering/3d/Geometry3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { PbrEnvironment } from '#rendering/3d/pbr/PbrEnvironment';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { evaluatePbrBrdf, srgbToLinear } from '#rendering/3d/pbr/pbrMath';
import { createPbrShaderSources } from '#rendering/3d/pbr/pbrShaderSources';
import { spatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { SpatialShader } from '#rendering/3d/SpatialShader';

type Backend = WebGl2Backend | WebGpuBackend;
const size = 64;

const colorTexture = (width: number, height: number, values: readonly number[]): Texture =>
  Texture.fromPixels(
    {
      colorSpace: 'srgb',
      alphaMode: 'straight',
      levels: [{ width, height, data: new Uint8Array(values) }],
    },
    { premultiplyAlpha: false, scaleMode: ScaleModes.Nearest },
  );

const dataTexture = (values: readonly number[]): DataTexture<TextureFormat.Rgba8> =>
  new DataTexture({
    width: 1,
    height: 1,
    format: TextureFormat.Rgba8,
    data: new Uint8Array(values),
  });

const close = (...values: Array<{ destroy(): void }>): void => {
  for (const value of values) {
    value.destroy();
  }
};

const fixture = (backend: Backend, material: PbrMaterial3D, geometry = createQuad3D(1.8, 1.8, { centeredY: true })) => {
  const renderer = new SpatialRenderer(backend);
  const target = new RenderTexture(size, size, { depth: true });
  const eye = new Camera3D({
    projection: 'orthographic',
    orthoHeight: 2,
    position: { x: 0, y: 0, z: 5 },
    target: { x: 0, y: 0, z: 0 },
    near: 0.1,
    far: 20,
  });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  environment.ambientIntensity = 0;
  environment.sunIntensity = 0;
  environment.sunColor = [1, 1, 1];
  environment.sunDirection.set(0, 0, 1);
  const clear = new Color(0x000000);
  clear.a = 0;
  const view = { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear };
  const layer = new InstancedMesh3D(geometry, material);
  layer.add({ position: { x: 0, y: 0, z: 0 } });

  return {
    renderer,
    target,
    eye,
    environment,
    layer,
    geometry,
    render: async (layers: readonly InstancedMesh3D[] = [layer]): Promise<number[]> => {
      renderer.renderView(view, target, layers, environment);

      return Array.from(await backend.readPixels(target, 32, 32, 1, 1));
    },
    destroy: () => close(renderer, layer, target, eye, geometry),
  };
};

const uvQuad = (u: number, v: number, secondU = u, secondV = v): Geometry3D => {
  const base = createQuad3D(1.8, 1.8, { centeredY: true });
  const vertices = new Float32Array(base.vertexCount * 18);

  for (let vertex = 0; vertex < base.vertexCount; vertex++) {
    vertices.set(base.vertices.subarray(vertex * 12, vertex * 12 + 12), vertex * 18);
    vertices.set([u, v], vertex * 18 + 6);
    vertices.set([1, 0, 0, 1, secondU, secondV], vertex * 18 + 12);
  }

  const geometry = new Geometry3D(vertices, base.indices.slice(), 'pbr-uv-fixture', {
    stride: 72,
    attributes: [
      { location: 5, components: 4, offset: 48 },
      { location: 6, components: 2, offset: 64 },
    ],
  });
  base.destroy();

  return geometry;
};

export const pbrContracts = (name: string, create: (size: number) => Promise<Backend>, available = true): void => {
  describe.skipIf(!available)(`${name} native PBR response`, () => {
    const run = async (body: (backend: Backend) => Promise<void>): Promise<void> => {
      const backend = await create(size);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      try {
        await body(backend);

        if (backend instanceof WebGl2Backend) {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        } else {
          expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
        }
      } finally {
        backend.destroy();
      }
    };

    test('captures only visible optical runs, scales thickness per instance and isolates viewport and MSAA', async () =>
      run(async backend => {
        const packed = dataTexture([255, 0, 0, 255]);
        const material = new PbrMaterial3D({
          metallicRoughnessTexture: { texture: packed },
          transmissionFactor: 1,
          thicknessFactor: 1,
          attenuationDistance: 1,
          attenuationColor: [0.5, 1, 1],
        });
        const f = fixture(backend, material);
        const optical = new InstancedMesh3D(f.geometry, material);
        optical.add({ position: { x: -0.5, y: 0, z: 0 }, scale: { x: 0.4, y: 1, z: 1 } });
        optical.add({ position: { x: 0.5, y: 0, z: 0 }, scale: { x: -0.4, y: 1, z: 2 } });
        const off = new InstancedMesh3D(f.geometry, material);
        off.add({ position: { x: 100, y: 0, z: 0 } });
        const msaa = new RenderTexture(size, size, { depth: 'attachment' });
        msaa.sampleCount = 4;
        const view = { camera: f.eye, viewport: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, clear: Color.white };

        try {
          f.renderer.renderView(view, f.target, [off], f.environment);
          expect(f.renderer.metrics.sceneColorPasses).toBe(0);
          f.renderer.renderView(view, f.target, [optical], f.environment);
          expect(f.renderer.metrics.sceneColorPasses).toBe(1);
          const red = async (x: number) => (await backend.readPixels(f.target, x, 32, 1, 1))[0]!;
          expect(Math.abs((await red(24)) - 122)).toBeLessThan(3);
          expect(Math.abs((await red(40)) - 61)).toBeLessThan(3);
          view.viewport = { x: 0, y: 0, width: 1, height: 1 };
          f.renderer.renderView(view, msaa, [optical], f.environment);
          expect(f.renderer.metrics.sceneColorWithoutDepth).toBe(1);
          expect(Math.abs((await backend.readPixels(msaa, 16, 32, 1, 1))[0]! - 122)).toBeLessThan(3);
          f.renderer.renderView(view, f.target, [optical], f.environment);
          expect(Math.abs((await red(48)) - 61)).toBeLessThan(3);

          // Exercise the same loss signals without destroying the test runner's device.
          if (backend instanceof WebGl2Backend) {
            backend.onContextLost.dispatch();
            expect(f.renderer.metrics.gpuMemoryBytes).toBe(0);
            backend.onContextRestored.dispatch();
          } else {
            backend.onDeviceLost.dispatch({ reason: 'unknown', message: 'Test reset' } as GPUDeviceLostInfo);
            expect(f.renderer.metrics.gpuMemoryBytes).toBe(0);
            backend.onDeviceRestored.dispatch();
          }

          f.renderer.renderView(view, f.target, [optical], f.environment);
          expect(Math.abs((await red(48)) - 61)).toBeLessThan(3);
          f.renderer.destroy();
          expect(f.renderer.metrics.gpuMemoryBytes).toBe(0);
        } finally {
          close(msaa, optical, off);
          f.destroy();
          close(material, packed);
        }
      }));

    test('displaces an edge, rejects foreground hits and blurs a rough sheet', async () =>
      run(async backend => {
        const glass = new PbrMaterial3D({ metallicFactor: 0, transmissionFactor: 1, roughnessFactor: 0 });
        const f = fixture(backend, glass);
        const white = new PbrMaterial3D({ unlit: true });
        const wall = new InstancedMesh3D(f.geometry, white);
        const foreground = new InstancedMesh3D(f.geometry, white);
        const inclined = new InstancedMesh3D(f.geometry, glass);
        wall.add({ position: { x: -0.9, y: 0, z: -2 } });
        foreground.add({ position: { x: -0.9, y: 0, z: 2 } });
        inclined.add({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: Math.sin(0.3), z: 0, w: Math.cos(0.3) } });

        try {
          f.eye.far = 1000;
          expect((await f.render([inclined, wall]))[0]).toBe(0);
          glass.thicknessFactor = 1;
          expect((await f.render([inclined, wall]))[0]).toBeGreaterThan(220);
          expect((await f.render([inclined, foreground]))[0]).toBe(0);
          glass.thicknessFactor = 0;
          glass.roughnessFactor = 1;
          const red = (await f.render([f.layer, wall]))[0]!;
          expect(red).toBeGreaterThan(20);
          expect(red).toBeLessThan(180);
          glass.ior = 1;
          expect((await f.render([f.layer, wall]))[0]).toBe(0);
        } finally {
          close(inclined, wall, foreground, white);
          f.destroy();
          glass.destroy();
        }
      }));

    test('routes seven independent layer maps through spare core bindings without tinting the base', async () =>
      run(async backend => {
        const color = colorTexture(1, 1, [255, 255, 255, 255]);
        const masks = Array.from({ length: 4 }, () => dataTexture([128, 128, 255, 255]));
        const trans = dataTexture([255, 0, 0, 255]);
        const thickness = dataTexture([0, 255, 0, 255]);
        const material = new PbrMaterial3D({
          metallicFactor: 0,
          transmissionFactor: 1,
          thicknessFactor: 1,
          specularTexture: { texture: masks[0]! },
          specularColorTexture: { texture: color },
          clearcoatTexture: { texture: masks[1]! },
          clearcoatRoughnessTexture: { texture: masks[2]! },
          clearcoatNormalTexture: { texture: masks[3]! },
          transmissionTexture: { texture: trans },
          thicknessTexture: { texture: thickness },
        });
        const f = fixture(backend, material);

        try {
          const view = { camera: f.eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.white };
          f.renderer.renderView(view, f.target, [f.layer], f.environment);
          const pixel = await backend.readPixels(f.target, 32, 32, 1, 1);

          for (const channel of pixel.slice(0, 3)) {
            expect(Math.abs(channel - 245)).toBeLessThan(3);
          }
        } finally {
          f.destroy();
          close(material, trans, thickness, color, ...masks);
        }
      }));

    test('samples the lit background once, with linear R/G, Beer attenuation and independent coverage', async () =>
      run(async backend => {
        const map = dataTexture([255, 128, 0, 0]);
        const glass = new PbrMaterial3D({
          metallicFactor: 0,
          roughnessFactor: 0,
          transmissionFactor: 1,
          thicknessFactor: 2,
          transmissionTexture: { texture: map },
          thicknessTexture: { texture: map },
          attenuationDistance: 1,
          attenuationColor: [0.1, 0.5, 0.9],
          baseColorFactor: [1, 1, 1, 0.5],
        });
        const f = fixture(backend, glass);
        const white = new PbrMaterial3D({ unlit: true });
        const wall = new InstancedMesh3D(f.geometry, white);
        wall.add({ position: { x: 0, y: 0, z: -2 } });
        const read = () => f.render([f.layer, wall]);

        try {
          const solid = await read();
          expect(f.renderer.metrics.sceneColorPasses).toBe(1);

          for (const [i, t] of [0.1, 0.5, 0.9].entries()) {
            expect(Math.abs(solid[i]! - 255 * 0.96 * t ** ((2 * 128) / 255))).toBeLessThan(3);
          }

          expect(solid[3]).toBe(255);
          glass.thicknessFactor = 0;
          expect((await read())[0]).toBeCloseTo(245, 0);
          glass.ior = 1;
          f.environment.fogStart = 0;
          f.environment.fogEnd = 10;
          f.environment.fogDensity = 1;
          const fogged = await f.render([wall]);
          expect(await read()).toEqual(fogged);
          f.environment.fogDensity = 0;
          glass.ior = 2;
          expect((await read())[1]).toBeCloseTo(227, 0);
          glass.alphaMode = 'MASK';
          glass.alphaCutoff = 0.6;
          expect((await read())[0]).toBe(255);
          glass.alphaMode = 'BLEND';
          // IOR 2 reflects 1/9 at normal incidence. Half coverage over white loses half of that.
          // Fixed-point blending can quantize the premultiplied source before adding the destination.
          const expectedRed = 255 * (1 - 0.5 / 9);
          expect(Math.abs((await read())[0]! - expectedRed)).toBeLessThanOrEqual(1);
          glass.transmissionFactor = 0;
          const before = f.renderer.metrics.sceneColorPasses;
          await read();
          expect(f.renderer.metrics.sceneColorPasses).toBe(before);
        } finally {
          wall.destroy();
          white.destroy();
          f.destroy();
          glass.destroy();
          map.destroy();
        }
      }));

    test('scales linear emission, attenuates it under coat and preserves alpha', async () =>
      run(async backend => {
        const material = new PbrMaterial3D({ emissiveFactor: [0.1, 0.2, 0.05], emissiveStrength: 4 });
        const scene = fixture(backend, material);

        try {
          expect(await scene.render()).toEqual([102, 204, 51, 255]);
          material.clearcoatFactor = 1;
          expect(await scene.render()).toEqual([98, 196, 49, 255]);
          material.clearcoatFactor = 0;
          material.emissiveStrength = 20;
          const hdr = new RenderTexture(size, size, { format: TextureFormat.Rgba16F, depth: true });

          try {
            scene.renderer.renderView(
              { camera: scene.eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color(0) },
              hdr,
              [scene.layer],
              scene.environment,
            );
            const radiance = await backend.readPixels(hdr, 32, 32, 1, 1, 'float32');
            expect(Array.from(radiance)).toEqual([2, 4, 1, 1]);
          } finally {
            hdr.destroy();
          }

          material.emissiveStrength = 0;
          expect(await scene.render()).toEqual([0, 0, 0, 255]);
        } finally {
          scene.destroy();
          material.destroy();
        }
      }));

    test('isolates dielectric F0, grazing weight and a separate GGX top layer', async () =>
      run(async backend => {
        const material = new PbrMaterial3D({ baseColorFactor: [0, 0, 0, 1], metallicFactor: 0, roughnessFactor: 0.4 });
        const scene = fixture(backend, material);
        scene.environment.sunIntensity = 1;

        try {
          const base = (await scene.render())[0]!;
          expect(base).toBeGreaterThan(25);
          material.ior = 2;
          expect((await scene.render())[0]! / base).toBeCloseTo(1 / 9 / 0.04, 1);
          material.specularFactor = 0;
          expect(await scene.render()).toEqual([0, 0, 0, 255]);
          material.clearcoatFactor = 1;
          material.clearcoatRoughnessFactor = 0.4;
          expect(Math.abs((await scene.render())[0]! - base)).toBeLessThan(2);
          material.clearcoatRoughnessFactor = 0.9;
          expect((await scene.render())[0]!).toBeLessThan(base / 10);
          material.clearcoatFactor = 0;
          material.baseColorFactor = [0.1, 0.03, 0.05, 1];
          material.metallicFactor = 1;
          const metal = await scene.render();
          material.specularFactor = 1;
          material.ior = 1;
          expect(await scene.render()).toEqual(metal);
        } finally {
          scene.destroy();
          material.destroy();
        }
      }));

    test('keeps tinted dielectric energy out of the diffuse ambient and environment response', async () =>
      run(async backend => {
        const material = new PbrMaterial3D({ metallicFactor: 0, ior: 0, specularColorFactor: [1, 0, 0] });
        const scene = fixture(backend, material);
        const light = new PbrEnvironment(
          { width: 8, height: 4, data: new Float32Array(96).fill(0.7) },
          { irradianceSize: 4, specularSize: 8, brdfSize: 32, sampleCount: 32 },
        );

        try {
          scene.environment.ambientIntensity = 1;
          scene.environment.groundAmbient = scene.environment.skyAmbient = [1, 1, 1];
          expect(await scene.render()).toEqual([0, 0, 0, 255]);
          material.environment = light;
          const [red, green, blue] = await scene.render();
          expect(red).toBeGreaterThan(100);
          expect(green).toBeLessThan(8);
          expect(blue).toBeLessThan(8);
        } finally {
          scene.destroy();
          close(material, light);
        }
      }));

    test('matches all five layer maps to equivalent factors under direct and packed image lighting', async () =>
      run(async backend => {
        const light = new PbrEnvironment(
          { width: 8, height: 4, data: new Float32Array(96).fill(0.7) },
          { irradianceSize: 4, specularSize: 8, brdfSize: 32, sampleCount: 32 },
        );
        const mask = dataTexture([128, 192, 0, 64]);
        const color = colorTexture(1, 1, [128, 255, 64, 255]);
        const normal = dataTexture([218, 128, 218, 255]);
        const plain = new PbrMaterial3D({
          baseColorFactor: [0.04, 0.04, 0.04, 1],
          metallicFactor: 0,
          roughnessFactor: 0.5,
          ior: 2,
          specularFactor: 64 / 255,
          specularColorFactor: [srgbToLinear(128 / 255), 1, srgbToLinear(64 / 255)],
          clearcoatFactor: 128 / 255,
          clearcoatRoughnessFactor: 192 / 255,
          environment: light,
        });
        const layered = plain.clone({
          specularTexture: { texture: mask },
          specularColorTexture: { texture: color },
          clearcoatTexture: { texture: mask },
          clearcoatRoughnessTexture: { texture: mask },
          clearcoatNormalTexture: { texture: normal },
          specularFactor: 1,
          specularColorFactor: [1, 1, 1],
          clearcoatFactor: 1,
          clearcoatRoughnessFactor: 1,
          clearcoatNormalScale: 0,
        });
        const scene = fixture(backend, layered);
        const reference = new InstancedMesh3D(scene.geometry, plain);
        reference.add({ position: { x: 0, y: 0, z: 0 } });

        try {
          for (const sun of [0, 2]) {
            scene.environment.sunIntensity = sun;
            const actual = await scene.render();
            const expected = await scene.render([reference]);
            expect(actual[1]).toBeGreaterThan(actual[2]!);

            for (let i = 0; i < 3; i++) {
              expect(Math.abs(actual[i]! - expected[i]!)).toBeLessThan(2);
            }
          }

          const flat = await scene.render();
          layered.clearcoatNormalScale = 1;
          expect(await scene.render()).not.toEqual(flat);
        } finally {
          reference.destroy();
          scene.destroy();
          close(plain, layered, mask, color, normal, light);
        }
      }));

    test('decodes sRGB before factors, preserves coverage, and draws OPAQUE/MASK/BLEND on raw and minified sources', async () =>
      run(async backend => {
        const texture = colorTexture(1, 1, [128, 64, 255, 128]);
        const material = new PbrMaterial3D({
          unlit: true,
          baseColorFactor: [0.5, 1, 0.25, 0.5],
          baseColorTexture: { texture },
          alphaMode: 'BLEND',
        });
        const scene = fixture(backend, material);
        const sources = createPbrShaderSources({
          vertex: stripShaderSource(spatialShaderSources.vertex),
          gpu: stripShaderSource(spatialShaderSources.gpu),
        });
        const stripped = new SpatialShader({
          vertex: stripShaderSource(sources.vertex),
          fragment: stripShaderSource(sources.fragment),
          gpu: stripShaderSource(sources.gpu),
          castShadow: true,
          weighted: true,
          attributes: material.shader!.attributes,
        });

        try {
          for (const shader of [material.shader, stripped]) {
            material.shader = shader;
            material.alphaMode = 'BLEND';
            const blended = await scene.render();
            const alpha = (128 / 255) * 0.5;
            expect(blended[0]).toBeCloseTo(srgbToLinear(128 / 255) * 0.5 * alpha * 255, 0);
            expect(blended[1]).toBeCloseTo(srgbToLinear(64 / 255) * alpha * 255, 0);
            expect(blended[2]).toBeCloseTo(0.25 * alpha * 255, 0);
            expect(blended[3]).toBe(64);
            material.alphaMode = 'OPAQUE';
            const opaque = await scene.render();
            expect(opaque[0]).toBeCloseTo(srgbToLinear(128 / 255) * 0.5 * 255, 0);
            expect(opaque[3]).toBe(255);
            material.alphaMode = 'MASK';
            material.alphaCutoff = 0.3;
            expect(await scene.render()).toEqual([0, 0, 0, 0]);
            material.alphaCutoff = 0.25;
            expect((await scene.render())[3]).toBe(255);
          }
        } finally {
          scene.destroy();
          close(material, stripped, texture);
        }
      }));

    test('uses roughness G and metallic B in the same numerical GGX response on both backends', async () =>
      run(async backend => {
        const packed = dataTexture([17, 128, 255, 0]);
        const emission = colorTexture(1, 1, [128, 64, 255, 255]);
        const material = new PbrMaterial3D({
          baseColorFactor: [0.8, 0.2, 0.1, 1],
          metallicFactor: 0.7,
          roughnessFactor: 0.8,
          metallicRoughnessTexture: { texture: packed },
        });
        const scene = fixture(backend, material);
        scene.environment.sunIntensity = 0.2;

        try {
          const pixel = await scene.render();
          const reference = evaluatePbrBrdf([0.8, 0.2, 0.1], 0.7, (0.8 * 128) / 255, [0, 0, 1], [0, 0, 1], [0, 0, 1]);

          for (let component = 0; component < 3; component++) {
            expect(Math.abs(pixel[component]! - reference[component]! * 0.2 * 255)).toBeLessThan(3);
          }

          packed.buffer[0] = 255;
          packed.buffer[3] = 255;
          packed.commit();
          expect(await scene.render()).toEqual(pixel);
          packed.buffer[1] = 255;
          packed.commit();
          expect((await scene.render())[0]).toBeLessThan(pixel[0]! / 2);
          scene.environment.sunIntensity = 0;
          material.emissiveTexture = { texture: emission };
          material.emissiveFactor = [0.5, 1, 0.25];
          const emissive = await scene.render();
          expect(Math.abs(emissive[0]! - srgbToLinear(128 / 255) * 0.5 * 255)).toBeLessThan(1);
          expect(Math.abs(emissive[1]! - srgbToLinear(64 / 255) * 255)).toBeLessThan(1);
          expect(Math.abs(emissive[2]! - 0.25 * 255)).toBeLessThan(1);
        } finally {
          scene.destroy();
          close(material, packed, emission);
        }
      }));

    test('uses UV1, per-slot transforms and independent wrap and magnification sampler settings', async () =>
      run(async backend => {
        const texture = colorTexture(2, 2, [64, 64, 64, 255, 192, 192, 192, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
        const material = new PbrMaterial3D({ unlit: true, baseColorTexture: { texture, texCoord: 1, offset: [0.5, 0] } });
        const scene = fixture(backend, material, uvQuad(0.25, 0.25, 0.25, 0.75));

        try {
          expect(await scene.render()).toEqual([255, 255, 255, 255]);
          material.baseColorTexture = {
            texture,
            offset: [1, 1],
            sampler: { minFilter: ScaleModes.Linear, magFilter: ScaleModes.Nearest, wrapS: WrapModes.Repeat, wrapT: WrapModes.ClampToEdge },
          };
          expect(await scene.render()).toEqual([0, 0, 255, 255]);
          material.baseColorTexture = {
            texture,
            offset: [0.25, 0],
            sampler: { minFilter: ScaleModes.Nearest, magFilter: ScaleModes.Linear, wrapS: WrapModes.Repeat, wrapT: WrapModes.ClampToEdge },
          };
          const mixed = await scene.render();
          const linearAverage = (srgbToLinear(64 / 255) + srgbToLinear(192 / 255)) * 0.5 * 255;

          for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(mixed[channel]! - linearAverage)).toBeLessThan(1.1);
          }
        } finally {
          scene.destroy();
          close(material, texture);
        }
      }));

    test('samples finite irradiance at both environment poles', async () =>
      run(async backend => {
        const light = new PbrEnvironment(
          { width: 8, height: 4, data: new Float32Array(96).fill(0.5) },
          { irradianceSize: 4, specularSize: 8, brdfSize: 16, sampleCount: 32 },
        );
        const material = new PbrMaterial3D({ metallicFactor: 0, roughnessFactor: 1, environment: light });
        const scene = fixture(backend, material);
        const vertices = scene.geometry.vertices.slice();

        try {
          for (const y of [1, -1]) {
            for (let i = 0; i < vertices.length; i += 12) {
              vertices.set([0, y, 0], i + 3);
            }

            scene.geometry.update(vertices);
            const pixel = await scene.render();

            for (const channel of pixel.slice(0, 3)) {
              expect(Math.abs(channel - 127.5)).toBeLessThan(3);
            }
          }
        } finally {
          scene.destroy();
          close(material, light);
        }
      }));

    test('reuses HDR environment maps, changes reflection roughness and rotation, and limits occlusion to indirect light', async () =>
      run(async backend => {
        const data = new Float32Array(16 * 8 * 3);

        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 16; x++) {
            data.set(x >= 8 ? [0.5, 0.02, 0] : [0.02, 0.5, 0], (y * 16 + x) * 3);
          }
        }

        const imageLight = new PbrEnvironment(
          { width: 16, height: 8, data },
          { irradianceSize: 4, specularSize: 8, brdfSize: 16, sampleCount: 128 },
        );
        const occlusion = dataTexture([0, 255, 255, 255]);
        const material = new PbrMaterial3D({ environment: imageLight, metallicFactor: 1, roughnessFactor: 0.1 });
        const scene = fixture(backend, material);

        try {
          const first = await scene.render();
          expect(first[0]).toBeGreaterThan(first[1]! * 4);
          imageLight.rotation = Math.PI;
          const rotated = await scene.render();
          expect(rotated[1]).toBeGreaterThan(rotated[0]! * 4);
          imageLight.rotation = 0;
          material.roughnessFactor = 1;
          const rough = await scene.render();
          // Multiple scattering keeps a rough conductor's energy; roughness shows as lost directional contrast.
          expect(rough[0]! / rough[1]!).toBeLessThan((first[0]! / first[1]!) * 0.5);
          expect(rough[0]).toBeLessThan(first[0]!);
          material.occlusionTexture = { texture: occlusion };
          material.emissiveFactor = [0.1, 0.1, 0.1];
          expect(Math.abs((await scene.render())[0]! - 25.5)).toBeLessThan(1);
          scene.environment.sunIntensity = 0.5;
          const direct = await scene.render();
          expect(direct[0]).toBeGreaterThan(30);
          material.occlusionStrength = 0;
          expect((await scene.render())[0]).toBeGreaterThan(direct[0]! + 5);
          const version = imageLight.specularTexture.version;
          imageLight.intensity = 0;
          expect(await scene.render()).toEqual(direct);
          expect(imageLight.specularTexture.version).toBe(version);
        } finally {
          scene.destroy();
          close(material, imageLight, occlusion);
        }
      }));

    test('uses derivative tangent frames for missing tangents and reverses the complete mapped normal on back faces', async () =>
      run(async backend => {
        const normal = dataTexture([218, 128, 218, 255]);
        const material = new PbrMaterial3D({
          metallicFactor: 0,
          roughnessFactor: 1,
          normalTexture: { texture: normal },
          doubleSided: true,
        });
        const scene = fixture(backend, material);
        scene.environment.sunDirection.set(1, 0, 0);
        scene.environment.sunIntensity = 1;

        try {
          const mapped = await scene.render();
          expect(mapped[0]).toBeGreaterThan(20);
          material.normalScale = 0;
          expect((await scene.render())[0]).toBeLessThan(2);
          material.normalScale = 1;
          scene.layer.setTransform(0, { x: 0, y: 0, z: 0 }, undefined, { x: -1, y: 1, z: 1 });
          scene.environment.sunDirection.set(-1, 0, 0);
          const reflected = await scene.render();
          expect(Math.abs(reflected[0]! - mapped[0]!)).toBeLessThan(3);
        } finally {
          scene.destroy();
          close(material, normal);
        }
      }));

    test('matches green-channel (+Y up) normal-map lighting between authored tangents and derivative fallback', async () =>
      run(async backend => {
        const upNormal = dataTexture([128, 218, 218, 255]);
        const material = new PbrMaterial3D({ metallicFactor: 0, roughnessFactor: 1, normalTexture: { texture: upNormal } });
        const authoredScene = fixture(backend, material, uvQuad(0.5, 0.5));
        const derivativeScene = fixture(backend, material, createQuad3D(1.8, 1.8, { centeredY: true }));
        authoredScene.environment.sunDirection.set(0, 1, 0);
        authoredScene.environment.sunIntensity = 1;
        derivativeScene.environment.sunDirection.set(0, 1, 0);
        derivativeScene.environment.sunIntensity = 1;

        try {
          const authoredLit = await authoredScene.render();
          const derivativeLit = await derivativeScene.render();
          expect(authoredLit[0]).toBeGreaterThan(20);
          expect(derivativeLit[0]).toBeGreaterThan(20);
          expect(Math.abs(derivativeLit[0]! - authoredLit[0]!)).toBeLessThan(3);

          derivativeScene.environment.sunDirection.set(0, -1, 0);
          expect((await derivativeScene.render())[0]).toBeLessThan(2);
        } finally {
          authoredScene.destroy();
          derivativeScene.destroy();
          close(material, upNormal);
        }
      }));

    test('uses authored tangents with non-uniform transforms and zero UV derivatives', async () =>
      run(async backend => {
        const normal = dataTexture([218, 128, 218, 255]);
        const material = new PbrMaterial3D({ metallicFactor: 0, roughnessFactor: 1, normalTexture: { texture: normal } });
        const scene = fixture(backend, material, uvQuad(0.5, 0.5));
        scene.environment.sunDirection.set(1, 0, 0);
        scene.environment.sunIntensity = 1;
        scene.layer.setTransform(0, { x: 0, y: 0, z: 0 }, undefined, { x: 1.1, y: 0.8, z: 0.4 });

        try {
          expect((await scene.render())[0]).toBeGreaterThan(20);
        } finally {
          scene.destroy();
          close(material, normal);
        }
      }));

    test('uses the material alpha cutoff in the native shadow pass and compiles weighted composition', async () =>
      run(async backend => {
        const texture = colorTexture(1, 1, [255, 255, 255, 128]);
        const receiver = new PbrMaterial3D({ metallicFactor: 0, roughnessFactor: 1 });
        const caster = new PbrMaterial3D({ unlit: true, baseColorTexture: { texture }, alphaMode: 'MASK', alphaCutoff: 0.25 });
        const casterGeometry = createQuad3D(0.5, 1.3, { centeredY: true });
        const casterLayer = new InstancedMesh3D(casterGeometry, caster);
        casterLayer.add({ position: { x: 0.7, y: 0, z: 1 } });
        const scene = fixture(backend, receiver);
        scene.environment.shadowEnabled = true;
        scene.environment.shadowExtent = 2;
        scene.environment.sunDirection.set(0.7, 0, 1);
        scene.environment.sunIntensity = 1;

        try {
          const shadowed = await scene.render([scene.layer, casterLayer]);
          caster.alphaCutoff = 0.75;
          const open = await scene.render([scene.layer, casterLayer]);
          expect(open[0]).toBeGreaterThan(shadowed[0]! + 20);
          expect(scene.renderer.metrics.shadowDrawCalls).toBeGreaterThan(0);
          receiver.unlit = true;
          receiver.baseColorFactor = [1, 0, 0, 0.5];
          receiver.alphaMode = 'BLEND';
          scene.environment.shadowEnabled = false;
          const sorted = await scene.render();
          receiver.transparency = 'wboit';
          const weighted = await scene.render();

          for (let channel = 0; channel < 4; channel++) {
            expect(Math.abs(weighted[channel]! - sorted[channel]!)).toBeLessThanOrEqual(2);
          }
        } finally {
          scene.destroy();
          close(receiver, casterLayer, casterGeometry, caster, texture);
        }
      }));
  });
};
