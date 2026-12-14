/**
 * Native Multi-Application isolation, mixed-backend execution, shared CPU
 * resource lifetime, device-loss isolation, reduced-capability WebGPU fallback
 * and cross-backend rendering parity qualification.
 *
 * Runs in `browser-webgpu` where both native WebGPU and WebGL2 are available.
 *
 * Run via:  pnpm test:browser:webgpu
 */

import { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { RenderError } from '#rendering/RenderError';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Sprite } from '#rendering/sprite/Sprite';
import { Text } from '#rendering/text/Text';
import { CompressedTexture } from '#rendering/texture/CompressedTexture';
import { compressedLevelByteLength, CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';
import { DataTexture } from '#rendering/texture/DataTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes, ScaleModes, TextureFormat } from '#rendering/types';
import { View } from '#rendering/View';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { readWebGl2Pixel, readWebGpuPixels, webGpuAvailable } from './_backendSetup';
import { expectPixelNear } from './_pixels';

const canvasSize = 64;

const createSolidCanvasTexture = (cssColor: string, size = 16): Texture => {
  const source = document.createElement('canvas');

  source.width = size;
  source.height = size;

  const ctx = source.getContext('2d')!;

  ctx.fillStyle = cssColor;
  ctx.fillRect(0, 0, size, size);

  return new Texture(source);
};

const createApp = async (backend: 'webgl2' | 'webgpu'): Promise<{ readonly app: Application; readonly errors: Error[] }> => {
  const errors: Error[] = [];
  const app = new Application({
    backend: { type: backend },
    clearColor: Color.black,
    hello: false,
    canvas: { width: canvasSize, height: canvasSize, pixelRatio: 1 },
    rendering: {
      webglAttributes: {
        antialias: false,
        preserveDrawingBuffer: true,
        depth: false,
      },
    },
  });

  app.onError.add(error => {
    errors.push(error);
  });

  await app.start();
  app.stop();

  return { app, errors };
};

const renderNode = (app: Application, root: Container): void => {
  app.backend.resetStats();
  app.backend.clear(Color.black);
  app.rendering.render(root);
  app.backend.flush();
};

const readPixel = (app: Application, x: number, y: number): readonly [number, number, number, number] => {
  if (app.backend instanceof WebGl2Backend) {
    return readWebGl2Pixel(app.backend, x, y);
  }

  return readWebGpuPixels(app.backend as WebGpuBackend, canvasSize)(x, y);
};

describe('Multi-Application WebGPU & Mixed-Backend qualification', () => {
  test('two simultaneous WebGPU Applications own distinct GPUDevices and stay isolated through mutation and destruction', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const first = await createApp('webgpu');
    const second = await createApp('webgpu');
    const redTexture = createSolidCanvasTexture('#ff0000');
    const blueTexture = createSolidCanvasTexture('#0000ff');
    const rootA = new Container();
    const rootB = new Container();
    const spriteA = new Sprite(redTexture);
    const spriteB = new Sprite(blueTexture);

    try {
      expect(first.app.backend.backendType).toBe(RenderBackendType.WebGpu);
      expect(second.app.backend.backendType).toBe(RenderBackendType.WebGpu);

      const gpuA = first.app.backend as WebGpuBackend;
      const gpuB = second.app.backend as WebGpuBackend;

      expect(gpuA.device).not.toBe(gpuB.device);
      expect(first.app.canvas).not.toBe(second.app.canvas);

      spriteA.setPosition(8, 8);
      spriteB.setPosition(32, 32);
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      gpuA.device.pushErrorScope('validation');
      gpuB.device.pushErrorScope('validation');

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      expect((await gpuA.device.popErrorScope())?.message ?? null).toBeNull();
      expect((await gpuB.device.popErrorScope())?.message ?? null).toBeNull();

      expectPixelNear(readPixel(first.app, 16, 16), [255, 0, 0, 255]);
      expectPixelNear(readPixel(first.app, 40, 40), [0, 0, 0, 255]);
      expectPixelNear(readPixel(second.app, 40, 40), [0, 0, 255, 255]);
      expectPixelNear(readPixel(second.app, 16, 16), [0, 0, 0, 255]);

      // Mutate App A only.
      spriteA.setPosition(32, 8);
      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      expectPixelNear(readPixel(first.app, 40, 16), [255, 0, 0, 255]);
      expectPixelNear(readPixel(second.app, 40, 40), [0, 0, 255, 255]);

      // Destroy App A while App B continues rendering on its own GPUDevice.
      await first.app.destroy();
      expect(gpuB.deviceLost).toBe(false);

      gpuB.device.pushErrorScope('validation');
      spriteB.setPosition(8, 32);
      renderNode(second.app, rootB);
      expect((await gpuB.device.popErrorScope())?.message ?? null).toBeNull();

      expectPixelNear(readPixel(second.app, 16, 40), [0, 0, 255, 255]);
      expectPixelNear(readPixel(second.app, 40, 40), [0, 0, 0, 255]);
      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      redTexture.destroy();
      blueTexture.destroy();
    }
  });

  test('simultaneous WebGL2 and WebGPU Applications share CPU Texture & Geometry independently across destruction', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const glApp = await createApp('webgl2');
    const gpuApp = await createApp('webgpu');
    const sharedTexture = createSolidCanvasTexture('#00ff00');
    const sharedGeometry = new Geometry({
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false },
        { name: 'a_texCoord', size: 2, type: 'f32', offset: 8, normalized: false },
      ],
      stride: 16,
      vertexData: new Float32Array([8, 8, 0, 0, 40, 8, 1, 0, 40, 40, 1, 1, 8, 40, 0, 1]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    });
    const meshGl = new Mesh({ geometry: sharedGeometry, texture: sharedTexture });
    const meshGpu = new Mesh({ geometry: sharedGeometry, texture: sharedTexture });
    const rootGl = new Container();
    const rootGpu = new Container();

    try {
      expect(glApp.app.backend.backendType).toBe(RenderBackendType.WebGl2);
      expect(gpuApp.app.backend.backendType).toBe(RenderBackendType.WebGpu);

      rootGl.addChild(meshGl);
      rootGpu.addChild(meshGpu);

      renderNode(glApp.app, rootGl);
      renderNode(gpuApp.app, rootGpu);

      expectPixelNear(readPixel(glApp.app, 24, 24), [0, 255, 0, 255]);
      expectPixelNear(readPixel(gpuApp.app, 24, 24), [0, 255, 0, 255]);

      // Destroy WebGL2 Application while WebGPU Application updates and renders the shared texture.
      await glApp.app.destroy();
      expect(sharedTexture.destroyed).toBe(false);

      const canvas2d = (sharedTexture.source as HTMLCanvasElement).getContext('2d')!;

      canvas2d.fillStyle = '#ff00ff';
      canvas2d.fillRect(0, 0, 16, 16);
      sharedTexture.updateSource();

      const gpu = gpuApp.app.backend as WebGpuBackend;

      gpu.device.pushErrorScope('validation');
      renderNode(gpuApp.app, rootGpu);
      expect((await gpu.device.popErrorScope())?.message ?? null).toBeNull();
      expectPixelNear(readPixel(gpuApp.app, 24, 24), [255, 0, 255, 255]);

      expect(glApp.errors).toEqual([]);
      expect(gpuApp.errors).toEqual([]);
    } finally {
      await glApp.app.destroy();
      await gpuApp.app.destroy();
      rootGl.destroy();
      rootGpu.destroy();
      sharedGeometry.destroy();
      sharedTexture.destroy();
    }
  });

  test('destroying GPUDevice A notifies App A without disturbing WebGPU App B', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const first = await createApp('webgpu');
    const second = await createApp('webgpu');
    const redTexture = createSolidCanvasTexture('#ff0000');
    const greenTexture = createSolidCanvasTexture('#00ff00');
    const rootA = new Container();
    const rootB = new Container();

    try {
      const spriteA = new Sprite(redTexture);
      const spriteB = new Sprite(greenTexture);

      spriteA.setPosition(8, 8);
      spriteB.setPosition(8, 8);
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      const gpuA = first.app.backend as WebGpuBackend;
      const gpuB = second.app.backend as WebGpuBackend;
      const lostA = vi.fn();
      const lostB = vi.fn();

      first.app.onBackendLost.add(lostA);
      second.app.onBackendLost.add(lostB);

      gpuA.device.destroy();
      await vi.waitFor(() => expect(lostA).toHaveBeenCalledTimes(1));

      expect(gpuA.deviceLost).toBe(true);
      expect(gpuB.deviceLost).toBe(false);
      expect(lostB).not.toHaveBeenCalled();

      gpuB.device.pushErrorScope('validation');
      spriteB.setPosition(24, 24);
      renderNode(second.app, rootB);
      expect((await gpuB.device.popErrorScope())?.message ?? null).toBeNull();
      expectPixelNear(readPixel(second.app, 32, 32), [0, 255, 0, 255]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      redTexture.destroy();
      greenTexture.destroy();
    }
  });

  test('shared DataTexture interleaved partial commitRect updates reach both WebGPU Applications', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const first = await createApp('webgpu');
    const second = await createApp('webgpu');
    const dataTexture = new DataTexture({
      width: 4,
      height: 4,
      format: TextureFormat.Rgba8,
      textureOptions: { scaleMode: ScaleModes.Nearest },
    });
    const rootA = new Container();
    const rootB = new Container();

    try {
      dataTexture.buffer.fill(0);

      for (let i = 3; i < dataTexture.buffer.length; i += 4) {
        dataTexture.buffer[i] = 255;
      }

      dataTexture.commit();

      const spriteA = new Sprite(dataTexture);
      const spriteB = new Sprite(dataTexture);

      spriteA.width = 64;
      spriteA.height = 64;
      spriteB.width = 64;
      spriteB.height = 64;
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      // Update (0,0) -> red, sync App A only.
      dataTexture.buffer[0] = 255;
      dataTexture.buffer[3] = 255;
      dataTexture.commitRect(0, 0, 1, 1);

      renderNode(first.app, rootA);
      expectPixelNear(readPixel(first.app, 8, 8), [255, 0, 0, 255]);

      // Update (3,3) -> blue before App B syncs.
      const brOffset = (3 * 4 + 3) * 4;

      dataTexture.buffer[brOffset + 2] = 255;
      dataTexture.buffer[brOffset + 3] = 255;
      dataTexture.commitRect(3, 3, 1, 1);

      renderNode(second.app, rootB);
      expectPixelNear(readPixel(second.app, 56, 56), [0, 0, 255, 255]);
      expectPixelNear(readPixel(second.app, 8, 8), [255, 0, 0, 255]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      dataTexture.destroy();
    }
  });

  test('reparenting a retained Container across two WebGPU Applications avoids cross-device GPUBuffer validation errors', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const first = await createApp('webgpu');
    const second = await createApp('webgpu');
    const redTexture = createSolidCanvasTexture('#ff0000', 32);
    const rootA = new Container();
    const rootB = new Container();
    const retainedGroup = new RetainedContainer();

    try {
      const sprite = new Sprite(redTexture);

      sprite.setPosition(8, 8);
      retainedGroup.addChild(sprite);
      rootA.addChild(retainedGroup);

      const gpuA = first.app.backend as WebGpuBackend;
      const gpuB = second.app.backend as WebGpuBackend;

      for (let frame = 0; frame < 3; frame++) {
        renderNode(first.app, rootA);
      }

      expectPixelNear(readPixel(first.app, 24, 24), [255, 0, 0, 255]);

      // Move retained Container to App B (different GPUDevice).
      rootA.removeChild(retainedGroup);
      rootB.addChild(retainedGroup);

      gpuB.device.pushErrorScope('validation');

      for (let frame = 0; frame < 3; frame++) {
        renderNode(second.app, rootB);
      }

      const validationError = await gpuB.device.popErrorScope();

      expect(validationError?.message ?? null).toBeNull();
      expectPixelNear(readPixel(second.app, 24, 24), [255, 0, 0, 255]);
      expect(gpuA.deviceLost).toBe(false);
      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      redTexture.destroy();
    }
  });

  test('shared SDF Text across two WebGPU Applications via default GlyphAtlasPool does not drop glyphs', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const first = await createApp('webgpu');
    const second = await createApp('webgpu');
    const rootA = new Container();
    const rootB = new Container();
    const textA = new Text('O', { fontFamily: 'sans-serif', fontSize: 40, fillColor: Color.white });
    const textB = new Text('X', { fontFamily: 'sans-serif', fontSize: 40, fillColor: Color.white });

    try {
      textA.setPosition(8, 4);
      textB.setPosition(8, 4);
      rootA.addChild(textA);
      rootB.addChild(textB);

      // Sync both apps initially so both hold atlas page 0.
      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      // App A rasterizes a new glyph 'H' into shared GlyphAtlas page 0 and syncs.
      textA.text = 'H';
      renderNode(first.app, rootA);

      // Before App B syncs, App B rasterizes a different new glyph 'M' and syncs.
      textB.text = 'M';
      renderNode(second.app, rootB);

      // Now App B renders 'H' (already cached in CPU atlas - no new commitRect).
      textB.text = 'H';
      renderNode(second.app, rootB);

      const readB = readWebGpuPixels(second.app.backend as WebGpuBackend, canvasSize);
      let litPixels = 0;

      for (let y = 0; y < canvasSize; y++) {
        for (let x = 0; x < canvasSize; x++) {
          const [r, g, b] = readB(x, y);

          if (r > 128 && g > 128 && b > 128) {
            litPixels++;
          }
        }
      }

      expect(litPixels, 'App B must render glyph H rather than blank atlas space').toBeGreaterThan(20);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
    }
  });

  test('shared ShaderFilter across two simultaneous WebGPU Applications avoids validation errors', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const first = await createApp('webgpu');
    const second = await createApp('webgpu');
    const whiteTexture = createSolidCanvasTexture('#ffffff', 32);
    const filter = new ColorMatrixFilter();

    filter.setMatrix([0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]);

    const rootA = new Container();
    const rootB = new Container();

    try {
      const spriteA = new Sprite(whiteTexture);
      const spriteB = new Sprite(whiteTexture);

      spriteA.setPosition(8, 8);
      spriteB.setPosition(8, 8);
      spriteA.filters = [filter];
      spriteB.filters = [filter];
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      const gpuA = first.app.backend as WebGpuBackend;
      const gpuB = second.app.backend as WebGpuBackend;

      gpuA.device.pushErrorScope('validation');
      gpuB.device.pushErrorScope('validation');

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      expect((await gpuA.device.popErrorScope())?.message ?? null).toBeNull();
      expect((await gpuB.device.popErrorScope())?.message ?? null).toBeNull();
      expectPixelNear(readPixel(first.app, 24, 24), [0, 255, 0, 255]);
      expectPixelNear(readPixel(second.app, 24, 24), [0, 255, 0, 255]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      filter.destroy();
      whiteTexture.destroy();
    }
  });
});

describe('WebGPU capability probing, reduced-capability fallback and rendering parity', () => {
  test('real reduced-capability WebGPU device enforces float32, compressed and timestamp contracts cleanly', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    // Acquire a real GPU adapter and inspect its actual advertised capabilities.
    const realAdapter = await navigator.gpu.requestAdapter();

    expect(realAdapter).not.toBeNull();

    const adapterFeatures = [...realAdapter!.features].sort();
    const adapterInfo = (realAdapter as GPUAdapter & { info?: GPUAdapterInfo }).info;

    // Emit factual adapter capability snapshot for qualification records.
    console.info(
      '[WebGPU-Capability-Snapshot]',
      JSON.stringify({
        vendor: adapterInfo?.vendor ?? 'unknown',
        architecture: adapterInfo?.architecture ?? 'unknown',
        device: adapterInfo?.device ?? 'unknown',
        description: adapterInfo?.description ?? 'unknown',
        isFallbackAdapter: (realAdapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter ?? false,
        features: adapterFeatures,
        limits: {
          maxTextureDimension2D: realAdapter!.limits.maxTextureDimension2D,
          maxColorAttachments: realAdapter!.limits.maxColorAttachments,
          maxSampledTexturesPerShaderStage: realAdapter!.limits.maxSampledTexturesPerShaderStage,
          maxSamplersPerShaderStage: realAdapter!.limits.maxSamplersPerShaderStage,
          maxStorageBuffersPerShaderStage: realAdapter!.limits.maxStorageBuffersPerShaderStage,
          maxStorageBufferBindingSize: realAdapter!.limits.maxStorageBufferBindingSize,
          maxBufferSize: realAdapter!.limits.maxBufferSize,
          maxComputeWorkgroupSizeX: realAdapter!.limits.maxComputeWorkgroupSizeX,
          maxComputeInvocationsPerWorkgroup: realAdapter!.limits.maxComputeInvocationsPerWorkgroup,
        },
      }),
    );

    // Intercept requestAdapter ONLY to hand back a real GPUDevice requested with
    // NO optional features (genuine reduced-capability device on real hardware).
    const originalRequestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    const requestAdapterSpy = vi.spyOn(navigator.gpu, 'requestAdapter').mockImplementation(async options => {
      const adapter = await originalRequestAdapter(options);

      if (adapter === null) {
        return null;
      }

      return new Proxy(adapter, {
        get(target, prop, receiver) {
          if (prop === 'features') {
            return new Set<string>();
          }

          if (prop === 'requestDevice') {
            return async () => target.requestDevice();
          }

          const value = Reflect.get(target, prop, target);

          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });

    const reducedApp = new Application({
      backend: { type: 'webgpu' },
      clearColor: Color.black,
      hello: false,
      canvas: { width: canvasSize, height: canvasSize, pixelRatio: 1 },
    });

    try {
      await reducedApp.start();
      reducedApp.stop();

      const backend = reducedApp.backend as WebGpuBackend;

      expect(backend.device.features.has('float32-filterable')).toBe(false);
      expect(backend.device.features.has('float32-blendable')).toBe(false);
      expect(backend.device.features.has('timestamp-query')).toBe(false);
      expect(backend.device.features.has('texture-compression-bc')).toBe(false);
      expect(backend.supportedTextureFormats).toEqual([]);
      expect(backend.setGpuTimingEnabled(true)).toBe(false);
      expect(backend.getColorFormatCapabilities(TextureFormat.Rgba32F)).toEqual({
        renderable: true,
        filterable: false,
        blendable: false,
        sampleCounts: [1],
      });

      // Float32 nearest sampling works on the reduced device; linear throws typed RenderError.
      const floatTarget = new RenderTexture(8, 8, { format: TextureFormat.Rgba32F, scaleMode: ScaleModes.Nearest });
      const floatLinear = new RenderTexture(8, 8, { format: TextureFormat.Rgba32F, scaleMode: ScaleModes.Linear });
      const bc7 = new CompressedTexture({
        format: CompressedTextureFormat.Bc7RgbaUnorm,
        levels: [{ data: new Uint8Array(compressedLevelByteLength(CompressedTextureFormat.Bc7RgbaUnorm, 4, 4)), width: 4, height: 4 }],
      });

      try {
        backend.device.pushErrorScope('validation');
        backend.setRenderTarget(floatTarget);
        backend.clear(new Color(255, 128, 0, 1));
        backend.flush();
        expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();

        // Fixed-function blending on unblendable Rgba32F must throw typed RenderError.
        expect(() => backend.setBlendMode(BlendModes.Normal)).toThrow(RenderError);

        // Linear sampling on unfilterable Rgba32F must throw typed RenderError.
        expect(() => backend.getTextureBinding(floatLinear)).toThrow(RenderError);

        // Ungranted compressed format must throw typed RenderError.
        expect(() => backend.getTextureFormat(bc7)).toThrow(RenderError);

        // Standard Rgba16F renders and blends cleanly even with zero optional features.
        const halfTarget = new RenderTexture(16, 16, { format: TextureFormat.Rgba16F });
        const redSprite = new Sprite(createSolidCanvasTexture('#ff0000', 8));

        try {
          redSprite.setPosition(4, 4);
          backend.device.pushErrorScope('validation');
          backend.resetStats();
          backend.setRenderTarget(halfTarget);
          backend.clear(Color.black);
          reducedApp.rendering.render(redSprite, { view: halfTarget.view });
          backend.flush();
          expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();

          const readback = await backend.readPixels(halfTarget, 8, 8, 1, 1, 'float32');

          expect(readback[0]).toBeCloseTo(1, 2);
          expect(readback[1]).toBeCloseTo(0, 2);
          expect(readback[2]).toBeCloseTo(0, 2);
          expect(readback[3]).toBeCloseTo(1, 2);
        } finally {
          backend.setRenderTarget(null);
          redSprite.texture?.destroy();
          redSprite.destroy();
          halfTarget.destroy();
        }
      } finally {
        backend.setRenderTarget(null);
        floatTarget.destroy();
        floatLinear.destroy();
        bc7.destroy();
      }
    } finally {
      requestAdapterSpy.mockRestore();
      await reducedApp.destroy();
    }
  });

  test('mipmap generation on Rgba32F RenderTexture without float32-filterable produces no WebGPU validation error', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const originalRequestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    const requestAdapterSpy = vi.spyOn(navigator.gpu, 'requestAdapter').mockImplementation(async options => {
      const adapter = await originalRequestAdapter(options);

      if (adapter === null) {
        return null;
      }

      return new Proxy(adapter, {
        get(target, prop, receiver) {
          if (prop === 'features') {
            return new Set<string>();
          }

          if (prop === 'requestDevice') {
            return async () => target.requestDevice();
          }

          const value = Reflect.get(target, prop, target);

          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });

    const reducedApp = new Application({
      backend: { type: 'webgpu' },
      clearColor: Color.black,
      hello: false,
      canvas: { width: canvasSize, height: canvasSize, pixelRatio: 1 },
    });

    try {
      await reducedApp.start();
      reducedApp.stop();

      const backend = reducedApp.backend as WebGpuBackend;
      const mipFloatTarget = new RenderTexture(16, 16, {
        format: TextureFormat.Rgba32F,
        scaleMode: ScaleModes.Nearest,
        generateMipMap: true,
      });

      try {
        backend.device.pushErrorScope('validation');
        backend.resetStats();
        backend.setRenderTarget(mipFloatTarget);
        backend.clear(new Color(255, 0, 0, 1));
        backend.flush();

        const validationError = await backend.device.popErrorScope();

        expect(validationError?.message ?? null).toBeNull();
      } finally {
        backend.setRenderTarget(null);
        mipFloatTarget.destroy();
      }
    } finally {
      requestAdapterSpy.mockRestore();
      await reducedApp.destroy();
    }
  });

  test('WebGL2, full WebGPU and reduced WebGPU parity across opacity, partial DataTexture and multi-view', async ctx => {
    if (!(await webGpuAvailable())) {
      ctx.skip('no WebGPU adapter available');

      return;
    }

    const originalRequestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    const glHandle = await createApp('webgl2');
    const fullGpuHandle = await createApp('webgpu');

    const requestAdapterSpy = vi.spyOn(navigator.gpu, 'requestAdapter').mockImplementation(async options => {
      const adapter = await originalRequestAdapter(options);

      if (adapter === null) {
        return null;
      }

      return new Proxy(adapter, {
        get(target, prop) {
          if (prop === 'features') {
            return new Set<string>();
          }

          if (prop === 'requestDevice') {
            return async () => target.requestDevice();
          }

          const value = Reflect.get(target, prop, target);

          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });

    const reducedGpuHandle = await createApp('webgpu');
    requestAdapterSpy.mockRestore();

    // Shared CPU-side textures: solid red, solid blue, and a DataTexture that receives a partial commitRect.
    const redTex = createSolidCanvasTexture('#ff0000', 16);
    const blueTex = createSolidCanvasTexture('#0000ff', 16);
    const dataBytes = new Uint8Array(16 * 16 * 4);

    for (let i = 0; i < 16 * 16; i++) {
      dataBytes[i * 4] = 0;
      dataBytes[i * 4 + 1] = 255;
      dataBytes[i * 4 + 2] = 0;
      dataBytes[i * 4 + 3] = 255;
    }

    const sharedData = new DataTexture({
      width: 16,
      height: 16,
      data: dataBytes,
      format: TextureFormat.Rgba8,
      textureOptions: { scaleMode: ScaleModes.Nearest },
    });

    const buildScene = (): Container => {
      const root = new Container();
      const opaqueRed = new Sprite(redTex);

      opaqueRed.setPosition(4, 8);
      root.addChild(opaqueRed);

      // Semi-transparent blue overlapping the right half of opaqueRed.
      const translucentBlue = new Sprite(blueTex);

      translucentBlue.setPosition(12, 16);
      translucentBlue.alpha = 0.5;
      root.addChild(translucentBlue);

      // Partial-update DataTexture on the lower half.
      const dataSprite = new Sprite(sharedData);

      dataSprite.setPosition(8, 36);
      root.addChild(dataSprite);

      return root;
    };

    const glRoot = buildScene();
    const fullRoot = buildScene();
    const reducedRoot = buildScene();
    const leftView = new View({ center: { x: 16, y: 32 }, size: { width: 32, height: 64 }, viewport: [0, 0, 0.5, 1] });
    const rightView = new View({ center: { x: 16, y: 32 }, size: { width: 32, height: 64 }, viewport: [0.5, 0, 0.5, 1] });

    const renderDualView = (app: Application, root: Container): void => {
      app.backend.resetStats();
      app.backend.clear(Color.black);
      app.rendering.render(root, { view: leftView });
      app.rendering.render(root, { view: rightView });
      app.backend.flush();
    };

    try {
      // Initial sync across all 3 apps.
      renderDualView(glHandle.app, glRoot);
      renderDualView(fullGpuHandle.app, fullRoot);
      renderDualView(reducedGpuHandle.app, reducedRoot);

      // Partial commitRect patch to yellow inside [4..12, 4..12] of sharedData.
      for (let y = 4; y < 12; y++) {
        for (let x = 4; x < 12; x++) {
          const offset = (y * 16 + x) * 4;

          dataBytes[offset] = 255;
          dataBytes[offset + 1] = 255;
          dataBytes[offset + 2] = 0;
          dataBytes[offset + 3] = 255;
        }
      }

      sharedData.commitRect(4, 4, 8, 8);

      // Render patched frame on all three backends (WebGL2, full WebGPU, reduced WebGPU).
      renderDualView(glHandle.app, glRoot);
      renderDualView(fullGpuHandle.app, fullRoot);
      renderDualView(reducedGpuHandle.app, reducedRoot);

      const glBackend = glHandle.app.backend as WebGl2Backend;
      const sampleFullGpu = readWebGpuPixels(fullGpuHandle.app.backend as WebGpuBackend, canvasSize);
      const sampleReducedGpu = readWebGpuPixels(reducedGpuHandle.app.backend as WebGpuBackend, canvasSize);

      // Probe both left view (x) and right view (x + 32):
      // 1. Opaque red (8, 12)
      // 2. Unpatched green border of DataTexture (10, 38)
      // 3. Patched yellow center of DataTexture (16, 44)
      const solidProbes: ReadonlyArray<readonly [number, number, [number, number, number, number]]> = [
        [8, 12, [255, 0, 0, 255]],
        [10, 38, [0, 255, 0, 255]],
        [16, 44, [255, 255, 0, 255]],
        [40, 12, [255, 0, 0, 255]],
        [42, 38, [0, 255, 0, 255]],
        [48, 44, [255, 255, 0, 255]],
      ];

      for (const [x, y, expected] of solidProbes) {
        const glPx = readWebGl2Pixel(glBackend, x, y);
        const fullPx = sampleFullGpu(x, y);
        const reducedPx = sampleReducedGpu(x, y);

        expectPixelNear(glPx, expected, 3);
        expectPixelNear(fullPx, expected, 3);
        expectPixelNear(reducedPx, expected, 3);
        expectPixelNear(fullPx, glPx, 3);
        expectPixelNear(reducedPx, fullPx, 2);
      }

      // Blended 50% blue over opaque red in both views (exact linear->sRGB output must agree across all 3 backends).
      for (const [x, y] of [
        [16, 20],
        [48, 20],
      ] as const) {
        const glPx = readWebGl2Pixel(glBackend, x, y);
        const fullPx = sampleFullGpu(x, y);
        const reducedPx = sampleReducedGpu(x, y);

        expect(glPx[0]).toBeGreaterThan(100);
        expect(glPx[0]).toBeLessThan(220);
        expect(glPx[1]).toBeLessThan(5);
        expect(glPx[2]).toBeGreaterThan(100);
        expect(glPx[2]).toBeLessThan(220);
        expectPixelNear(fullPx, glPx, 3);
        expectPixelNear(reducedPx, fullPx, 2);
      }

      expect(glHandle.errors).toEqual([]);
      expect(fullGpuHandle.errors).toEqual([]);
      expect(reducedGpuHandle.errors).toEqual([]);
    } finally {
      leftView.destroy();
      rightView.destroy();
      glRoot.destroy();
      fullRoot.destroy();
      reducedRoot.destroy();
      redTex.destroy();
      blueTex.destroy();
      sharedData.destroy();
      await glHandle.app.destroy();
      await fullGpuHandle.app.destroy();
      await reducedGpuHandle.app.destroy();
    }
  });
});
