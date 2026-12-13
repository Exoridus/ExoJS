import { describe, expect, test, vi } from 'vitest';

import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { Geometry } from '#rendering/geometry/Geometry';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { CompressedTexture } from '#rendering/texture/CompressedTexture';
import { CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';
import { observeTextureChanges, type TextureChangeObserver } from '#rendering/texture/deferredTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';

import { createWebGl2Harness } from '../perf/rendering/harness';
import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('native renderer attachment ownership', () => {
  test('sampleable and attachment-only depth have explicit distinct contracts', () => {
    const plain = new RenderTexture(8, 8);
    const sampled = new RenderTexture(8, 8, { depth: true });
    const attachment = new RenderTexture(8, 8, { depth: 'attachment' });
    const multiple = new MultiRenderTarget(8, 8, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba8], depth: 'attachment' });

    try {
      expect(plain.hasDepth).toBe(false);
      expect(plain.depthTexture).toBeNull();
      expect(sampled.hasDepth).toBe(true);
      expect(sampled.depthTexture).not.toBeNull();
      expect(attachment.hasDepth).toBe(true);
      expect(attachment.depthTexture).toBeNull();
      expect(multiple.hasDepth).toBe(true);
      expect(multiple.depthTexture).toBeNull();
    } finally {
      plain.destroy();
      sampled.destroy();
      attachment.destroy();
      multiple.destroy();
    }
  });

  test('WebGL2 attachment-only depth matches MSAA storage through resize and disposal', () => {
    const harness = createWebGl2Harness({ coreRenderers: false, sampleCountSupport: [1, 2, 4] });
    const target = new RenderTexture(16, 8, { depth: 'attachment' });
    const allocations = vi.spyOn(harness.context, 'renderbufferStorageMultisample');
    const baseline = harness.backend.resourceAccounting.liveBytes;

    try {
      target.sampleCount = 4;
      harness.backend.setRenderTarget(target).clear();
      expect(allocations).toHaveBeenCalledWith(harness.context.RENDERBUFFER, 4, harness.context.DEPTH24_STENCIL8, 16, 8);
      expect(harness.backend.resourceAccounting.liveBytes - baseline).toBe(16 * 8 * 4 * (1 + 4 + 4));

      target.setSize(32, 24);
      harness.backend.setRenderTarget(target).clear();
      expect(harness.backend.resourceAccounting.liveBytes - baseline).toBe(32 * 24 * 4 * (1 + 4 + 4));

      target.sampleCount = 1;
      harness.backend.setRenderTarget(target).clear();
      expect(harness.backend.resourceAccounting.liveBytes - baseline).toBe(32 * 24 * 4 * 2);
      target.destroy();
      expect(harness.backend.resourceAccounting.liveBytes).toBe(baseline);
    } finally {
      target.destroy();
      harness.destroy();
    }
  });

  test('WebGPU attachment-only depth matches MSAA and cannot be sampled', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(16, 8, { depth: 'attachment' });
    const textures = vi.spyOn(backend.device, 'createTexture');
    const baseline = backend.resourceAccounting.liveBytes;

    try {
      target.sampleCount = 4;
      backend.setRenderTarget(target).clear().flushPending();
      expect(textures).toHaveBeenCalledWith(
        expect.objectContaining({
          format: 'depth24plus-stencil8',
          sampleCount: 4,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        }),
      );
      expect(backend.resourceAccounting.liveBytes - baseline).toBe(16 * 8 * 4 * (1 + 4 + 4));

      target.setSize(32, 24);
      backend.setRenderTarget(target).clear().flushPending();
      expect(backend.resourceAccounting.liveBytes - baseline).toBe(32 * 24 * 4 * (1 + 4 + 4));

      target.sampleCount = 1;
      backend.setRenderTarget(target).clear().flushPending();
      expect(backend.resourceAccounting.liveBytes - baseline).toBe(32 * 24 * 4 * 2);
      target.destroy();
      expect(backend.resourceAccounting.liveBytes).toBe(baseline);
    } finally {
      target.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('WebGPU depth scopes retain nested ownership and restore it after exceptions', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(8, 8, { depth: 'attachment' });
    const coordinator = backend.passCoordinator;

    try {
      backend.setRenderTarget(target);
      coordinator.withDepthWrites(() => {
        expect(coordinator.depthWritesActive).toBe(true);
        expect(() =>
          coordinator.withDepthWrites(() => {
            coordinator.acquirePass();

            throw new Error('native draw failed');
          }),
        ).toThrow('native draw failed');
        expect(coordinator.depthWritesActive).toBe(true);
        coordinator.beginDepthWrites();
        coordinator.endDepthWrites();
        expect(coordinator.depthWritesActive).toBe(true);
      });
      expect(coordinator.depthWritesActive).toBe(false);
      expect(coordinator.hasActivePass).toBe(false);
      coordinator.endDepthWrites();
      expect(coordinator.depthWritesActive).toBe(false);

      expect(() =>
        coordinator.withDepthWrites(() => {
          throw new Error('outer failure');
        }),
      ).toThrow('outer failure');
      expect(coordinator.depthWritesActive).toBe(false);
    } finally {
      target.destroy();
      backend.destroy();
      environment.restore();
    }
  });
});

describe('native renderer resource transfers', () => {
  test.each([
    [CompressedTextureFormat.Bc1RgbUnorm, true],
    [CompressedTextureFormat.Bc1RgbUnormSrgb, true],
    [CompressedTextureFormat.Bc1RgbaUnorm, false],
    [CompressedTextureFormat.Bc1RgbaUnormSrgb, false],
  ] as const)('native sampling preserves the declared alpha semantics of %s', async (format, emulatedOpaque) => {
    const environment = createMockWebGpuEnvironment();
    const gpu = await createMockBackend(environment);
    const gl = createWebGl2Harness({ coreRenderers: false });
    const texture = new CompressedTexture({ format, levels: [{ width: 4, height: 4, data: new Uint8Array(8) }] });
    const target = new RenderTexture(4, 4);

    try {
      expect(gpu.shouldForceOpaqueTextureSample(texture)).toBe(emulatedOpaque);
      expect(gl.backend.shouldForceOpaqueTextureSample(texture)).toBe(false);
      expect(gpu.shouldForceOpaqueTextureSample(target)).toBe(false);
      expect(gl.backend.shouldForceOpaqueTextureSample(target)).toBe(false);
    } finally {
      texture.destroy();
      target.destroy();
      gl.destroy();
      gpu.destroy();
      environment.restore();
    }
  });

  test('WebGL2 target allocation and resizing count storage without inventing uploads', () => {
    const harness = createWebGl2Harness({ coreRenderers: false });
    const target = new RenderTexture(8, 4);
    const before = harness.backend.stats.textureUploadBytes;

    try {
      harness.backend.setRenderTarget(target);
      target.setSize(16, 8);
      harness.backend.setRenderTarget(target);
      expect(harness.backend.stats.textureUploadBytes).toBe(before);

      target.source = new DataView(new ArrayBuffer(16 * 8 * 4));
      harness.backend.setRenderTarget(target);
      expect(harness.backend.stats.textureUploadBytes - before).toBe(16 * 8 * 4);
      harness.backend.setRenderTarget(target);
      expect(harness.backend.stats.textureUploadBytes - before).toBe(16 * 8 * 4);
    } finally {
      target.destroy();
      harness.destroy();
    }
  });

  test('WebGL2 normalized browser sources count their uploaded pixel bytes', () => {
    const harness = createWebGl2Harness({ coreRenderers: false });
    const canvas = document.createElement('canvas');

    canvas.width = 8;
    canvas.height = 4;
    const texture = new Texture(canvas, { generateMipMap: false });
    const before = harness.backend.stats.textureUploadBytes;

    try {
      harness.backend.bindTexture(texture);
      expect(harness.backend.stats.textureUploadBytes - before).toBe(8 * 4 * 4);
      harness.backend.bindTexture(texture);
      expect(harness.backend.stats.textureUploadBytes - before).toBe(8 * 4 * 4);
    } finally {
      texture.destroy();
      harness.destroy();
    }
  });

  test.each([
    [TextureFormat.Rgba8, 4],
    [TextureFormat.Rgba16F, 8],
    [TextureFormat.Rgba32F, 16],
  ] as const)('WebGPU uploads %s render texture source once per content change', async (format, bytesPerPixel) => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(8, 4, { format });
    const bytes = 8 * 4 * bytesPerPixel;
    const source = new DataView(new ArrayBuffer(bytes));
    const before = backend.stats.textureUploadBytes;

    try {
      backend.getTextureBinding(target);
      expect(backend.stats.textureUploadBytes).toBe(before);
      target.source = source;
      backend.getTextureBinding(target);
      expect(environment.writeTextureData()).toContain(source);
      expect(environment.writeTextureRows()).toContain(8 * bytesPerPixel);
      expect(backend.stats.textureUploadBytes - before).toBe(bytes);
      backend.getTextureBinding(target);
      expect(backend.stats.textureUploadBytes - before).toBe(bytes);

      target.source = new DataView(new ArrayBuffer(bytes));
      backend.getTextureBinding(target);
      expect(backend.stats.textureUploadBytes - before).toBe(bytes * 2);
    } finally {
      target.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('WebGPU refuses a source too small for its render texture extent', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(8, 4);

    try {
      target.source = new DataView(new ArrayBuffer(1));
      expect(() => backend.getTextureBinding(target)).toThrow(/source/i);
    } finally {
      target.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('WebGPU stencil storage is accounted once, resized and freed with its target', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(8, 4);
    const shape = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 8, 0, 4, 4]),
      stride: 8,
    });

    try {
      backend.setRenderTarget(target).clear();
      backend.pushStencilClip(shape, Matrix.identity);
      backend.popStencilClip();
      const persistentBytes = backend.resourceAccounting.liveBytes - 8 * 4 * 4 * 2;

      expect(persistentBytes).toBeGreaterThan(0);
      target.setSize(16, 8);
      backend.setRenderTarget(target).clear();
      backend.pushStencilClip(shape, Matrix.identity);
      backend.popStencilClip();
      expect(backend.resourceAccounting.liveBytes).toBe(persistentBytes + 16 * 8 * 4 * 2);
      target.destroy();
      expect(backend.resourceAccounting.liveBytes).toBe(persistentBytes);
      backend.destroy();
      expect(backend.resourceAccounting.liveBytes).toBe(0);
    } finally {
      target.destroy();
      shape.destroy();
      backend.destroy();
      environment.restore();
    }
  });
});

describe('native state and texture consumer boundaries', () => {
  test('WebGL2 native scopes restore the selected target and draw state even after a throw', () => {
    const harness = createWebGl2Harness({ coreRenderers: false });
    const target = new RenderTexture(16, 8, { depth: 'attachment' });
    const { backend, context: gl } = harness;
    const masks = vi.spyOn(gl, 'depthMask');
    const viewport = vi.spyOn(gl, 'viewport');
    const binds = vi.spyOn(gl, 'bindSampler');

    try {
      backend.setRenderTarget(target).clear(Color.black);
      expect(() =>
        backend.withNativeState(context => {
          context.bindFramebuffer(context.FRAMEBUFFER, null);
          context.viewport(0, 0, 1, 1);
          context.depthMask(true);
          context.activeTexture(context.TEXTURE0 + 1);
          expect(() => backend.withNativeState(() => {}, 2)).toThrow(/nested/);

          throw new Error('native draw failed');
        }, 2),
      ).toThrow('native draw failed');
      expect(viewport).toHaveBeenLastCalledWith(0, 0, 16, 8);
      expect(masks).toHaveBeenLastCalledWith(false);
      expect(binds).toHaveBeenCalledWith(1, null);
      expect(backend.renderTarget).toBe(target);
      expect(backend.withNativeState(() => 42, 0)).toBe(42);
      expect(() => backend.withNativeState(() => {}, -1)).toThrow(RangeError);
      expect(() => backend.withNativeState(() => {}, 1.5)).toThrow(RangeError);
    } finally {
      target.destroy();
      harness.destroy();
    }
  });

  test('a dimension-neutral observer receives updates and disposes without owning its texture', () => {
    const canvas = document.createElement('canvas');
    const texture = new Texture(canvas, { generateMipMap: false });
    const observer: TextureChangeObserver = {
      destroyed: false,
      invalidateCache: vi.fn(),
      _invalidateTexturePixels: vi.fn(),
    };
    const dispose = observeTextureChanges(observer, texture);

    try {
      texture.updateSource();
      expect(observer._invalidateTexturePixels).toHaveBeenCalledTimes(1);
      canvas.width++;
      texture.updateSource();
      expect(observer.invalidateCache).toHaveBeenCalled();
      const updates = vi.mocked(observer.invalidateCache).mock.calls.length;
      dispose();
      texture.updateSource();
      expect(observer.invalidateCache).toHaveBeenCalledTimes(updates);
      expect(observer._invalidateTexturePixels).toHaveBeenCalledTimes(1);
      expect(texture.destroyed).toBe(false);
    } finally {
      dispose();
      texture.destroy();
    }
  });
});
