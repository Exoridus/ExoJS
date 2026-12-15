import { describe, expect, test, vi } from 'vitest';

import { Color } from '#core/Color';
import { RenderTexture } from '#rendering/texture/RenderTexture';

import { createWebGl2Harness } from '../perf/rendering/harness';
import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('native renderer depth contracts', () => {
  test('WebGPU clears depth before sampling a clear-only target', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(16, 16, { depth: true });

    try {
      backend.setRenderTarget(target).clear(Color.black).flushPending();
      backend.setRenderTarget(null);
      backend.getTextureBinding(target.depthTexture!);

      expect(environment.depthLoadOps()).toEqual(['clear']);
      expect(environment.renderPassAttachmentCounts()).toContain(0);

      backend.setRenderTarget(target).clear(Color.black).flushPending();

      expect(environment.depthLoadOps()).toEqual(['clear', 'clear']);
    } finally {
      target.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('WebGL2 releases sampled depth when its target becomes a destination again', () => {
    const harness = createWebGl2Harness({ coreRenderers: false });
    const target = new RenderTexture(16, 16, { depth: true });
    const bindings = new Map<number, WebGLTexture | null>();
    let activeUnit = 0;

    vi.spyOn(harness.context, 'activeTexture').mockImplementation(unit => {
      activeUnit = unit - harness.context.TEXTURE0;
    });
    vi.spyOn(harness.context, 'bindTexture').mockImplementation((_target, texture) => {
      bindings.set(activeUnit, texture);
    });

    try {
      harness.backend.setRenderTarget(target).clear();
      harness.backend.setRenderTarget(null).bindTexture(target.depthTexture, 5);

      expect(bindings.get(5)).not.toBeNull();

      harness.backend.setRenderTarget(target);

      expect(bindings.get(5)).toBeNull();
    } finally {
      target.destroy();
      harness.destroy();
    }
  });

  test('WebGL2 refuses sampling a bound depth attachment', () => {
    const harness = createWebGl2Harness({ coreRenderers: false });
    const target = new RenderTexture(16, 16, { depth: true });

    try {
      harness.backend.setRenderTarget(target).clear();

      expect(() => harness.backend.bindTexture(target.depthTexture)).toThrow(/feedback/i);
    } finally {
      target.destroy();
      harness.destroy();
    }
  });

  test('direct WebGL2 depth-write requests are ignored without an owned attachment', () => {
    const harness = createWebGl2Harness({ coreRenderers: false });
    const mask = vi.spyOn(harness.context, 'depthMask');

    try {
      harness.backend.setDepthWrite(true);

      expect(mask).not.toHaveBeenCalledWith(true);
    } finally {
      harness.destroy();
    }
  });
});
