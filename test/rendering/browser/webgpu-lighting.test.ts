/**
 * WebGPU browser coverage for `@codexo/exojs-lighting`: the `rgba32f` light
 * texture binds through the custom sprite-material group(2) layout without a
 * validation error, the distance falloff is visible in the framebuffer, and a
 * mirrored instance is shaded exactly like an unmirrored one.
 *
 * Run via:  pnpm test:browser:webgpu
 */

import { ForwardLighting, LineLight, LitMaterial, NormalMap, PointLight, SpotLight } from '@codexo/exojs/lighting/2d';

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import type { TextureOptions } from '#rendering/texture/TextureOptions';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { readWebGpuPixels } from './_backendSetup';
import { wireCoreRenderers } from './_coreRenderers';
import { testCustomLighting } from './_customLighting';
import { getBackendDevice } from './webgpu-test-helpers';

const canvasSize = 64;

const makeApp = (canvas: HTMLCanvasElement): Application =>
  ({
    canvas,
    options: {
      canvas: { width: canvasSize, height: canvasSize },
      clearColor: Color.black,
    },
  }) as unknown as Application;

const createBackend = async (): Promise<WebGpuBackend> => {
  const canvas = document.createElement('canvas');

  canvas.width = canvasSize;
  canvas.height = canvasSize;

  const backend = new WebGpuBackend(makeApp(canvas));

  await backend.initialize();
  wireCoreRenderers(backend);

  return backend;
};

const createSolidTexture = (fillStyle: string, options?: Partial<TextureOptions>): Texture => {
  const source = document.createElement('canvas');

  source.width = 4;
  source.height = 4;

  const context = source.getContext('2d');

  if (!context) {
    throw new Error('2D context is required to create test textures.');
  }

  context.fillStyle = fillStyle;
  context.fillRect(0, 0, 4, 4);

  return new Texture(source, options);
};

/** Opaque white albedo, so the framebuffer reads back the light term alone. */
const createAlbedo = (): Texture => createSolidTexture('#ffffff');

/** Flat normal map: every texel is (0, 0, 1), so mirroring must not change shading. */
// Numeric channels, so the map declares itself non-colour: an sRGB view would
// hardware-decode the normal on sample.
const createFlatNormalMap = (): Texture => createSolidTexture('rgb(128, 128, 255)', { colorSpace: 'none' });

describe('lighting WebGPU browser', () => {
  test('shades a batch by distance and treats a mirrored sprite identically', async ctx => {
    const backend = await createBackend();
    const device = getBackendDevice(backend);
    const albedo = createAlbedo();
    const normalMap = createFlatNormalMap();
    const lighting = new ForwardLighting({ maxLights: 4, ambient: Color.black });
    const material = new LitMaterial({ lighting, normals: new NormalMap(normalMap) });
    const root = new Container();
    const upright = new Sprite(albedo);
    const mirrored = new Sprite(albedo);

    // Two 24x24 quads either side of a light at (32, 32): the upright one spans
    // x 4..28, the mirrored one (negative x scale) spans x 36..60.
    upright.material = material;
    upright.setPosition(4, 20).setScale(6, 6);
    mirrored.material = material;
    mirrored.setPosition(60, 20).setScale(-6, 6);
    root.addChild(upright);
    root.addChild(mirrored);

    lighting.add(new PointLight({ radius: 64, intensity: 1, height: 20 })).setPosition(32, 32);
    lighting.update();

    const cleanup = (): void => {
      root.destroy();
      material.destroy();
      lighting.destroy();
      normalMap.destroy();
      albedo.destroy();
      backend.destroy();
    };

    let validationError: GPUError | null;

    device.pushErrorScope('validation');

    try {
      backend.resetStats();
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();
      validationError = await device.popErrorScope();
      await device.queue.onSubmittedWorkDone();
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError')) {
        cleanup();
        // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: the software WebGPU adapter can drop the device mid-test
        ctx.skip('WebGPU device lost mid-test — unstable software adapter');

        return;
      }

      throw error;
    }

    try {
      const readPixel = readWebGpuPixels(backend, canvasSize);
      const near = readPixel(26, 32);
      const far = readPixel(6, 32);
      // Mirror of x=26 about the light at x=32: both texel centres sit 5.5 px away.
      const mirroredNear = readPixel(37, 32);

      expect(validationError).toBeNull();
      // One material, one base texture: both quads stay in a single batch.
      expect(backend.stats.drawCalls).toBe(1);
      expect(near[0]).toBeGreaterThan(150);
      expect(far[0]).toBeLessThan(100);
      expect(near[0] - far[0]).toBeGreaterThan(60);
      expect(Math.abs(mirroredNear[0] - near[0])).toBeLessThanOrEqual(2);

      material.receiverElevation = 21;
      device.pushErrorScope('validation');
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();

      expect(await device.popErrorScope()).toBeNull();
      await device.queue.onSubmittedWorkDone();

      expect(readWebGpuPixels(backend, canvasSize)(26, 32)[0]).toBeLessThanOrEqual(1);
    } finally {
      cleanup();
    }
  });

  test.each(['point', 'spot', 'line'] as const)('receiver elevation preserves XY falloff for a %s light', async shape => {
    const backend = await createBackend();
    const device = getBackendDevice(backend);
    const albedo = createAlbedo();
    const normalMap = createFlatNormalMap();
    const lighting = new ForwardLighting({ maxLights: 1, ambient: Color.black });
    const material = new LitMaterial({ lighting, normals: new NormalMap(normalMap), receiverElevation: -8 });
    const root = new Container();
    const surface = new Sprite(albedo);

    surface.material = material;
    surface.width = canvasSize;
    surface.height = canvasSize;
    root.addChild(surface);

    const options = { radius: 32, intensity: 1, height: 8 };
    const light =
      shape === 'line'
        ? new LineLight({ ...options, length: 16 }).setPosition(26.5, 26.5).setRotation(90)
        : (shape === 'spot' ? new SpotLight({ ...options, angle: 15 }) : new PointLight(options)).setPosition(26.5, 32.5);

    lighting.add(light);
    lighting.update();

    const render = async (): Promise<number> => {
      device.pushErrorScope('validation');
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();

      expect(await device.popErrorScope()).toBeNull();
      await device.queue.onSubmittedWorkDone();

      return readWebGpuPixels(backend, canvasSize)(32, 32)[0];
    };

    try {
      // Six XY units from the nearest emitter point, with radius 32. Gaps
      // 16, 8 and 4 predict bytes 157, 134 and 93, including the 8-bit normal.
      expect(Math.abs((await render()) - 157)).toBeLessThanOrEqual(2);

      for (const [elevation, expected] of [
        [0, 134],
        [4, 93],
        [8, 0],
        [9, 0],
      ] as const) {
        material.receiverElevation = elevation;

        expect(Math.abs((await render()) - expected)).toBeLessThanOrEqual(2);
      }
    } finally {
      root.destroy();
      material.destroy();
      lighting.destroy();
      normalMap.destroy();
      albedo.destroy();
      backend.destroy();
    }
  });

  test.each(['point', 'spot'] as const)('normalizes tiny elevation gaps and preserves ambient at a %s apex', async shape => {
    const backend = await createBackend();
    const device = getBackendDevice(backend);
    const albedo = createAlbedo();
    const normalMap = createFlatNormalMap();
    const lighting = new ForwardLighting({ maxLights: 1, ambient: new Color(64, 64, 64) });
    const material = new LitMaterial({ lighting, normals: new NormalMap(normalMap) });
    const root = new Container();
    const surface = new Sprite(albedo);

    surface.material = material;
    // A power-of-two quad exactly covers the viewport: interpolating world
    // position must not introduce an XY gap larger than the tested elevation.
    surface.width = canvasSize;
    surface.height = canvasSize;
    root.addChild(surface);

    const options = { radius: 32, intensity: 1, height: 0 };
    const light = lighting.add(shape === 'spot' ? new SpotLight({ ...options, angle: 17 }) : new PointLight(options));

    light.setPosition(32.5, 32.5);

    try {
      for (const [height, elevation, expected] of [
        [1e-7, 0, 255],
        [0, -1e-7, 255],
        [0, 0, 13],
        [0, 1e-7, 13],
      ] as const) {
        light.height = height;
        material.receiverElevation = elevation;
        lighting.update();
        device.pushErrorScope('validation');
        backend.clear(Color.black);
        root.render(backend);
        backend.flush();

        expect(await device.popErrorScope()).toBeNull();
        await device.queue.onSubmittedWorkDone();
        const readPixel = readWebGpuPixels(backend, canvasSize);

        expect(Math.abs(readPixel(32, 32)[0] - expected)).toBeLessThanOrEqual(1);
        // Ambient alone is linear-light byte 13; a nearby receiver stays grazing.
        expect(Math.abs(readPixel(33, 32)[0] - 13)).toBeLessThanOrEqual(1);
      }
    } finally {
      root.destroy();
      material.destroy();
      lighting.destroy();
      normalMap.destroy();
      albedo.destroy();
      backend.destroy();
    }
  });

  test('a forward line lights along its rotated capsule, not the midpoint disc', async ctx => {
    const backend = await createBackend();
    const device = getBackendDevice(backend);
    const albedo = createAlbedo();
    const normalMap = createFlatNormalMap();
    const lighting = new ForwardLighting({ maxLights: 1, ambient: Color.black });
    const material = new LitMaterial({ lighting, normals: new NormalMap(normalMap) });
    const root = new Container();
    const surface = new Sprite(albedo);

    surface.material = material;
    surface.setPosition(0, 0).setScale(canvasSize, canvasSize);
    root.addChild(surface);

    const line = lighting.add(new LineLight({ length: 40, radius: 8, height: 16, intensity: 1 })).setPosition(32, 32);

    const render = async (): Promise<void> => {
      lighting.update();
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();
      await device.queue.onSubmittedWorkDone();
    };

    const cleanup = (): void => {
      root.destroy();
      material.destroy();
      lighting.destroy();
      normalMap.destroy();
      albedo.destroy();
      backend.destroy();
    };

    device.pushErrorScope('validation');

    try {
      await render();
      const readPixel = readWebGpuPixels(backend, canvasSize);

      expect(readPixel(50, 32)[0]).toBeGreaterThan(170);
      expect(readPixel(32, 45)[0]).toBeLessThan(10);

      line.rotation = 90;
      await render();
      // Readback is a snapshot: obtain fresh pixels after rendering the rotated line.
      const rotatedReadPixel = readWebGpuPixels(backend, canvasSize);

      expect(rotatedReadPixel(32, 50)[0]).toBeGreaterThan(170);
      expect(rotatedReadPixel(50, 32)[0]).toBeLessThan(10);
      expect(await device.popErrorScope()).toBeNull();
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError')) {
        cleanup();
        // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: the software WebGPU adapter can drop the device mid-test
        ctx.skip('WebGPU device lost mid-test — unstable software adapter');

        return;
      }

      throw error;
    } finally {
      if (!albedo.destroyed) {
        cleanup();
      }
    }
  });

  test('an emissive surface lights itself where no light reaches, and keeps its alpha', async ctx => {
    const backend = await createBackend();
    const device = getBackendDevice(backend);
    const albedo = createAlbedo();
    const lighting = new ForwardLighting({ maxLights: 4, ambient: Color.black });
    const dark = new LitMaterial({ lighting });
    const lava = new LitMaterial({ lighting, emissive: 0.75 });
    const plain = new Sprite(albedo);
    const glowing = new Sprite(albedo);
    const root = new Container();

    // Two quads, no light at all: only emission can tell them apart.
    plain.material = dark;
    plain.setPosition(4, 20).setScale(24, 24);
    glowing.material = lava;
    glowing.setPosition(36, 20).setScale(24, 24);
    root.addChild(plain, glowing);
    lighting.update();

    const cleanup = (): void => {
      root.destroy();
      dark.destroy();
      lava.destroy();
      lighting.destroy();
      albedo.destroy();
      backend.destroy();
    };

    let validationError: GPUError | null;

    device.pushErrorScope('validation');

    try {
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();
      validationError = await device.popErrorScope();
      await device.queue.onSubmittedWorkDone();
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError')) {
        cleanup();
        // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: the software WebGPU adapter can drop the device mid-test
        ctx.skip('WebGPU device lost mid-test — unstable software adapter');

        return;
      }

      throw error;
    }

    try {
      const readPixel = readWebGpuPixels(backend, canvasSize);
      const unlit = readPixel(16, 32);
      const emissive = readPixel(48, 32);

      expect(validationError).toBeNull();
      expect(unlit[0]).toBeLessThan(10);
      expect(emissive[0]).toBeGreaterThan(170);
      expect(emissive[0]).toBeLessThan(215);
      // Emission scales the albedo rather than being added to it, so the
      // surface is no more opaque for glowing.
      expect(emissive[3]).toBe(255);
    } finally {
      cleanup();
    }
  });

  test('an unlit scene falls back to the ambient term and a committed light lights it', async ctx => {
    const backend = await createBackend();
    const device = getBackendDevice(backend);
    const albedo = createAlbedo();
    const normalMap = createFlatNormalMap();
    const lighting = new ForwardLighting({ maxLights: 4, ambient: new Color(64, 64, 64) });
    const material = new LitMaterial({ lighting, normals: new NormalMap(normalMap) });
    const root = new Container();
    const sprite = new Sprite(albedo);

    sprite.material = material;
    sprite.setPosition(16, 16).setScale(32, 32);
    root.addChild(sprite);

    const cleanup = (): void => {
      root.destroy();
      material.destroy();
      lighting.destroy();
      normalMap.destroy();
      albedo.destroy();
      backend.destroy();
    };

    const render = async (): Promise<void> => {
      backend.resetStats();
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();
      await device.queue.onSubmittedWorkDone();
    };

    try {
      await render();

      const ambientOnly = readWebGpuPixels(backend, canvasSize)(32, 32);

      // The canvas holds linear light here: an authored 64 is 0.051, byte 13.
      expect(ambientOnly[0]).toBeGreaterThan(8);
      expect(ambientOnly[0]).toBeLessThan(20);

      lighting.add(new PointLight({ radius: 64, intensity: 1, height: 16 })).setPosition(32, 32);
      lighting.update();
      await render();

      const lit = readWebGpuPixels(backend, canvasSize)(32, 32);

      expect(lit[0]).toBeGreaterThan(ambientOnly[0] + 100);
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError')) {
        cleanup();
        // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: the software WebGPU adapter can drop the device mid-test
        ctx.skip('WebGPU device lost mid-test — unstable software adapter');

        return;
      }

      throw error;
    } finally {
      if (!albedo.destroyed) {
        cleanup();
      }
    }
  });
});
test('independent distance field and portal lighting follow active membership', () => testCustomLighting('webgpu'));
