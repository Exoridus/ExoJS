import { vi } from 'vitest';

import type { Application } from '#core/Application';
import { Sprite } from '#rendering/sprite/Sprite';
import { DataTexture } from '#rendering/texture/DataTexture';
import type { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createFakeCanvas, createFakeWebGl2Context, GlRecorder, installFakeWebGl2Globals } from '../perf/rendering/fakeWebGl2';
import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

interface TextureOwnership {
  readonly _textureStates: Map<Texture, unknown>;
  readonly _textureDestroyHandlers: Map<Texture, () => void>;
  readonly _textureReleaseHandlers: Map<Texture, () => void>;
}

interface TextureListeners {
  readonly _destroyListeners: Set<() => void>;
  readonly _releaseListeners: Set<() => void>;
}

interface BackendHarness {
  readonly backend: WebGl2Backend | WebGpuBackend;
  bind(texture: Texture): void;
  destroy(): void;
}

const ownership = (backend: BackendHarness['backend']): TextureOwnership => backend as unknown as TextureOwnership;
const listeners = (texture: Texture): TextureListeners => texture as unknown as TextureListeners;
const createTexture = (): Texture => new DataTexture({ width: 4, height: 4, format: TextureFormat.Rgba8 });

const createHarness = async (type: 'webgl2' | 'webgpu'): Promise<BackendHarness> => {
  if (type === 'webgpu') {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);

    return {
      backend,
      bind: texture => void backend.getTextureBinding(texture),
      destroy: () => {
        backend.destroy();
        environment.restore();
      },
    };
  }

  installFakeWebGl2Globals();

  const context = createFakeWebGl2Context(new GlRecorder());
  const app = {
    canvas: createFakeCanvas(64, 64, context),
    options: { canvas: { width: 64, height: 64 }, rendering: { debug: false } },
  } as unknown as Application;
  const backend = new WebGl2Backend(app);

  return {
    backend,
    bind: texture => void backend.bindTexture(texture),
    destroy: () => backend.destroy(),
  };
};

describe.each(['webgl2', 'webgpu'] as const)('%s texture release lifetime', type => {
  let harness: BackendHarness;

  beforeEach(async () => {
    harness = await createHarness(type);
  });

  afterEach(() => {
    harness.destroy();
  });

  test('repeated GPU release drops backend ownership of unloaded handles', () => {
    const textures = Array.from({ length: 64 }, createTexture);
    const { backend } = harness;
    const owned = ownership(backend);
    const initialBytes = backend.stats.gpuMemoryBytes;
    const initialStates = owned._textureStates.size;
    const initialDestroyHandlers = owned._textureDestroyHandlers.size;
    const initialReleaseHandlers = owned._textureReleaseHandlers.size;

    try {
      for (const texture of textures) {
        harness.bind(texture);
        texture.releaseGpu();
      }

      expect(backend.stats.gpuMemoryBytes).toBe(initialBytes);
      expect(owned._textureStates.size).toBe(initialStates);
      // These maps otherwise pin every unloaded asset handle even though the
      // loader keeps its evicted handles weakly and no GPU payload remains.
      expect(owned._textureDestroyHandlers.size).toBe(initialDestroyHandlers);
      expect(owned._textureReleaseHandlers.size).toBe(initialReleaseHandlers);

      for (const texture of textures) {
        expect(texture.destroyed).toBe(false);
        expect(listeners(texture)._destroyListeners.size).toBe(0);
        expect(listeners(texture)._releaseListeners.size).toBe(0);
      }
    } finally {
      for (const texture of textures) {
        texture.destroy();
      }
    }
  });

  test('rebinding a released handle restores destruction and release cleanup', () => {
    const texture = createTexture();
    const { backend } = harness;
    const initialBytes = backend.stats.gpuMemoryBytes;

    try {
      harness.bind(texture);
      texture.releaseGpu();
      harness.bind(texture);

      expect(backend.stats.gpuMemoryBytes).toBeGreaterThan(initialBytes);
      expect(listeners(texture)._destroyListeners.size).toBe(1);
      expect(listeners(texture)._releaseListeners.size).toBe(1);

      texture.releaseGpu();
      expect(backend.stats.gpuMemoryBytes).toBe(initialBytes);

      harness.bind(texture);
      texture.destroy();

      expect(backend.stats.gpuMemoryBytes).toBe(initialBytes);
      expect(ownership(backend)._textureStates.has(texture)).toBe(false);
      expect(ownership(backend)._textureDestroyHandlers.has(texture)).toBe(false);
      expect(ownership(backend)._textureReleaseHandlers.has(texture)).toBe(false);
    } finally {
      texture.destroy();
    }
  });

  test('backend teardown leaves no callbacks on previously released handles', () => {
    const released = createTexture();
    const resident = createTexture();

    try {
      harness.bind(released);
      released.releaseGpu();
      harness.bind(resident);
      harness.backend.destroy();

      for (const texture of [released, resident]) {
        expect(listeners(texture)._destroyListeners.size).toBe(0);
        expect(listeners(texture)._releaseListeners.size).toBe(0);
        expect(ownership(harness.backend)._textureDestroyHandlers.has(texture)).toBe(false);
        expect(ownership(harness.backend)._textureReleaseHandlers.has(texture)).toBe(false);
      }
    } finally {
      released.destroy();
      resident.destroy();
    }
  });
});

test('WebGPU retains destruction cleanup when releasing an active pass fails to flush', async () => {
  const environment = createMockWebGpuEnvironment();
  const backend = await createMockBackend(environment);
  const texture = createTexture();
  const sprite = new Sprite(texture);
  const renderer = backend.rendererRegistry.resolve(sprite);
  const flush = vi.spyOn(renderer, 'flush');
  const failure = new Error('Pending renderer flush failed');

  try {
    backend.clear();
    sprite.render(backend);
    renderer.flush();
    expect(backend.passCoordinator.hasActivePass).toBe(true);

    flush.mockImplementationOnce(() => {
      // Reentrant release must not retry the same callback while it is flushing.
      texture.releaseGpu();

      throw failure;
    });

    expect(() => texture.releaseGpu()).toThrow(failure);
    expect(ownership(backend)._textureStates.has(texture)).toBe(true);
    expect(ownership(backend)._textureReleaseHandlers.has(texture)).toBe(false);

    // The failed flush still owns GPU state, so destruction must retry cleanup
    // after the renderer has recovered instead of orphaning the resident state.
    texture.destroy();

    expect(ownership(backend)._textureStates.has(texture)).toBe(false);
    expect(ownership(backend)._textureDestroyHandlers.has(texture)).toBe(false);
    expect(listeners(texture)._destroyListeners.size).toBe(0);
  } finally {
    flush.mockRestore();
    backend.destroy();
    sprite.destroy();
    texture.destroy();
    environment.restore();
  }
});
