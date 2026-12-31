import { Signal } from '@codexo/exojs';
import { type RenderBackend, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { type RenderingContext, RenderTexture, Texture } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { SpatialView } from '#rendering/3d/SpatialView';
import { Sprite3D } from '#rendering/3d/Sprite3D';

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('Spatial ownership GC tests require --expose-gc.');
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
};

interface FakeBackendHandle {
  readonly backend: WebGl2Backend | WebGpuBackend;
  destroy(): void;
}

const createFakeBackend = (kind: 'webgl2' | 'webgpu'): FakeBackendHandle => {
  const onDestroy = new Signal();
  const onLost = new Signal();
  const onRestored = new Signal();
  let destroyed = false;

  const proto = kind === 'webgl2' ? WebGl2Backend.prototype : WebGpuBackend.prototype;
  const backend = Object.create(proto) as Record<string, unknown>;

  Object.defineProperties(backend, {
    _isDestroyed: { get: () => destroyed, configurable: true },
    _onDestroy: { value: onDestroy, configurable: true },
    maxTextureSize: { value: 4096, configurable: true },
    rootResolution: { value: 1, configurable: true },
    flushPending: { value: (): void => undefined, configurable: true },
    ...(kind === 'webgl2'
      ? {
          onContextLost: { value: onLost, configurable: true },
          onContextRestored: { value: onRestored, configurable: true },
          // Mark lost so SpatialRenderer.renderView exercises lifecycle attachment without issuing GL calls.
          context: { value: { isContextLost: () => true }, configurable: true },
        }
      : {
          onDeviceLost: { value: onLost, configurable: true },
          onDeviceRestored: { value: onRestored, configurable: true },
          deviceLost: { value: true, configurable: true },
        }),
  });

  return {
    backend: backend as unknown as WebGl2Backend | WebGpuBackend,
    destroy: (): void => {
      if (destroyed) {
        return;
      }

      destroyed = true;

      try {
        onDestroy.dispatchIsolated(() => undefined);
      } finally {
        onDestroy.destroy();
        onLost.destroy();
        onRestored.destroy();
      }
    },
  };
};

const createContext = (backend: RenderBackend): RenderingContext =>
  ({
    backend,
    screenView: { width: 64, height: 64 },
    render: (): void => undefined,
  }) as unknown as RenderingContext;

const rendererOf = (view: SpatialView, backend: RenderBackend): SpatialRenderer | null => {
  const refs = (view as unknown as { _renderers: Set<WeakRef<{ renderer: SpatialRenderer }>> })._renderers;

  for (const ref of refs) {
    const renderer = ref.deref()?.renderer;

    if (renderer?.backend === backend) {
      return renderer;
    }
  }

  return null;
};

describe('Sprite3D shared default quad geometry protection', () => {
  test('sprites share one immutable quad without per-instance allocation, and destroy/mutation cannot affect siblings', () => {
    const first = new Sprite3D(Texture.white, { width: 2, height: 3 });
    const second = new Sprite3D(Texture.white, { width: 4, height: 5 });

    expect(first.geometry).toBe(second.geometry);
    expect(first.geometry.destroyed).toBe(false);

    // Destroying the shared built-in quad is a safe no-op.
    first.geometry.destroy();
    expect(first.geometry.destroyed).toBe(false);
    expect(second.geometry.destroyed).toBe(false);

    // Mutating the shared built-in quad via update() is rejected.
    expect(() => first.geometry.update()).toThrow('Cannot update a shared built-in Geometry3D.');

    // Mutating returned typed-array views cannot corrupt the shared internal buffers.
    const originalX = second.geometry.vertices[0];
    const originalIndex = second.geometry.indices[0];
    const verticesCopy = first.geometry.vertices;
    const indicesCopy = first.geometry.indices;

    verticesCopy[0] = 999;
    indicesCopy[0] = 999;
    expect(second.geometry.vertices[0]).toBe(originalX);
    expect(second.geometry.indices[0]).toBe(originalIndex);

    // Frozen localBounds rejects direct mutation in strict mode.
    expect(() => {
      (first.geometry.localBounds.min as { x: number }).x = 999;
    }).toThrow(TypeError);

    // Both sprites still batch into one shared MeshGroup in SpatialPreparation.
    const root = new Node3D();

    root.addChild(first, second);
    const prepared = SpatialPreparation.acquire(root);

    prepared.prepare();
    expect(prepared.layers).toHaveLength(1);
    expect(prepared.layers[0]?.activeCount).toBe(2);

    prepared.release();
    first.destroy();
    second.destroy();
    root.destroy();
  });

  test('un-destroyed Sprite3D instances are not pinned by the shared default quad signals', async () => {
    const createDetachedSprite = (): WeakRef<Sprite3D> => {
      const sprite = new Sprite3D(Texture.white);

      return new WeakRef(sprite);
    };

    const ref = createDetachedSprite();

    await forceGc();
    expect(ref.deref()).toBeUndefined();
  });
});

describe('SpatialView backend isolation, refcounting and teardown', () => {
  test.each(['webgl2', 'webgpu'] as const)(
    'shared renderer refcounting across views on %s keeps renderer alive until the last view is destroyed',
    kind => {
      const root = new Node3D();
      const otherRoot = new Node3D();
      const targetA = new RenderTexture(32, 32, { depth: true });
      const targetB = new RenderTexture(32, 32, { depth: true });
      const targetOther = new RenderTexture(32, 32, { depth: true });
      const viewA = new SpatialView(root, new Camera3D(), { target: targetA, present: false });
      const viewB = new SpatialView(root, new Camera3D(), { target: targetB, present: false });
      const viewOther = new SpatialView(otherRoot, new Camera3D(), { target: targetOther, present: false });
      const handle = createFakeBackend(kind);
      const context = createContext(handle.backend);

      viewA.render(context);
      viewB.render(context);
      viewOther.render(context);

      const sharedRenderer = rendererOf(viewA, handle.backend)!;
      const otherRenderer = rendererOf(viewOther, handle.backend)!;

      expect(sharedRenderer).not.toBeNull();
      expect(rendererOf(viewB, handle.backend)).toBe(sharedRenderer);
      expect(otherRenderer).not.toBe(sharedRenderer);

      // Destroying viewA decrements refcount from 2 to 1; sharedRenderer stays live for viewB.
      viewA.destroy();
      expect(sharedRenderer.destroyed).toBe(false);
      expect(otherRenderer.destroyed).toBe(false);

      // Destroying viewB drops refcount to 0 and destroys sharedRenderer, leaving otherRoot's renderer live.
      viewB.destroy();
      expect(sharedRenderer.destroyed).toBe(true);
      expect(otherRenderer.destroyed).toBe(false);

      viewOther.destroy();
      expect(otherRenderer.destroyed).toBe(true);

      handle.destroy();
      root.destroy();
      otherRoot.destroy();
      targetA.destroy();
      targetB.destroy();
      targetOther.destroy();
    },
  );

  test('destroying one backend tears down only its SpatialRenderer, isolates surviving backends, and allows GC', async () => {
    const root = new Node3D();
    const target = new RenderTexture(32, 32, { depth: true });
    const view = new SpatialView(root, new Camera3D(), { target, present: false });
    const surviving = createFakeBackend('webgpu');

    const attachAndDestroyEphemeral = (): { backendRef: WeakRef<RenderBackend>; rendererRef: WeakRef<SpatialRenderer> } => {
      const ephemeral = createFakeBackend('webgl2');

      view.render(createContext(ephemeral.backend));
      view.render(createContext(surviving.backend));

      const ephemeralRenderer = rendererOf(view, ephemeral.backend)!;
      const survivingRenderer = rendererOf(view, surviving.backend)!;

      expect(ephemeralRenderer).not.toBeNull();
      expect(survivingRenderer).not.toBeNull();
      expect(ephemeralRenderer).not.toBe(survivingRenderer);

      // Destroy backendA while view is still alive.
      ephemeral.destroy();

      expect(ephemeralRenderer.destroyed).toBe(true);
      expect(rendererOf(view, ephemeral.backend)).toBeNull();
      expect(survivingRenderer.destroyed).toBe(false);
      expect(rendererOf(view, surviving.backend)).toBe(survivingRenderer);

      // Attempting to create a new SpatialRenderer on a destroyed backend fails loudly.
      expect(() => new SpatialRenderer(ephemeral.backend)).toThrow('SpatialRenderer requires a live backend.');

      return {
        backendRef: new WeakRef(ephemeral.backend),
        rendererRef: new WeakRef(ephemeralRenderer),
      };
    };

    const refs = attachAndDestroyEphemeral();
    const survivingRenderer = rendererOf(view, surviving.backend)!;

    await forceGc();
    expect(refs.backendRef.deref()).toBeUndefined();
    expect(refs.rendererRef.deref()).toBeUndefined();

    // Surviving backend still renders and cleans up cleanly when view is destroyed.
    view.requestRender();
    expect(view.render(createContext(surviving.backend))).toBe(true);

    view.destroy();
    expect(survivingRenderer.destroyed).toBe(true);

    surviving.destroy();
    root.destroy();
    target.destroy();
  });

  test('destroying a backend shared by multiple SpatialViews detaches both views and destroys the renderer once', () => {
    const root = new Node3D();
    const targetA = new RenderTexture(32, 32, { depth: true });
    const targetB = new RenderTexture(32, 32, { depth: true });
    const viewA = new SpatialView(root, new Camera3D(), { target: targetA, present: false });
    const viewB = new SpatialView(root, new Camera3D(), { target: targetB, present: false });
    const handle = createFakeBackend('webgpu');
    const context = createContext(handle.backend);

    viewA.render(context);
    viewB.render(context);

    const sharedRenderer = rendererOf(viewA, handle.backend)!;
    const destroySpy = vi.spyOn(sharedRenderer, 'destroy');

    expect(rendererOf(viewB, handle.backend)).toBe(sharedRenderer);

    handle.destroy();
    expect(sharedRenderer.destroyed).toBe(true);
    expect(rendererOf(viewA, handle.backend)).toBeNull();
    expect(rendererOf(viewB, handle.backend)).toBeNull();

    const callsAfterBackendDestroy = destroySpy.mock.calls.length;

    // Subsequent view teardown completes cleanly without re-entering destroyed backend's renderer.
    viewA.destroy();
    viewB.destroy();
    expect(destroySpy.mock.calls.length).toBe(callsAfterBackendDestroy);
    root.destroy();
    targetA.destroy();
    targetB.destroy();
  });

  test('standalone SpatialRenderer tears down automatically when its backend is destroyed', () => {
    const handle = createFakeBackend('webgl2');
    const renderer = new SpatialRenderer(handle.backend);

    expect(renderer.destroyed).toBe(false);
    handle.destroy();
    expect(renderer.destroyed).toBe(true);
  });
});
