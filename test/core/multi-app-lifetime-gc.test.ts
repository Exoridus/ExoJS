/**
 * Forced-GC, WeakRef lifetime and multi-application shared-resource isolation
 * unit regressions.
 *
 * Runs in the `exojs` project (which passes `--expose-gc` in a fork pool) to
 * prove real object reachability after teardown and multi-consumer dirty
 * tracking without requiring a live GPU context.
 */

import { Scene } from '#core/scene/Scene';
import { Drawable } from '#rendering/Drawable';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import type { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { createRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (!gc) {
    throw new Error('globalThis.gc is unavailable - run in the exojs vitest project with --expose-gc.');
  }

  for (let i = 0; i < 6; i++) {
    gc();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

const createMinimalBackend = (backendType: RenderBackendType = RenderBackendType.WebGl2): RenderBackend => {
  const target = new RenderTarget(128, 128, true);

  return {
    backendType,
    renderTarget: target,
    view: target.view,
    stats: createRenderStats(false),
    rendererRegistry: {
      resolve: () => ({ supportsRetainedBatches: true }),
    },
  } as unknown as RenderBackend;
};

describe('Multi-Application shared-resource & forced-GC lifetime contracts', () => {
  test('DataTexture._consumeDirtyRegion preserves dirty rectangles for every concurrent backend consumer', () => {
    const data = new Uint8Array(16 * 16 * 4);
    const texture = new DataTexture({ width: 16, height: 16, data, format: TextureFormat.Rgba8 });

    try {
      // Initial upload consumes the constructor's full-image dirty region on both backends.
      expect(texture._consumeDirtyRegion(0)).toEqual({ x: 0, y: 0, width: 16, height: 16, full: true });
      let backendAVersion = texture.version;
      let backendBVersion = texture.version;

      texture.commitRect(2, 3, 4, 5);

      // Backend A consumes the dirty rect first; Backend B must still observe it.
      const rectA = texture._consumeDirtyRegion(backendAVersion);

      expect(rectA).toEqual({ x: 2, y: 3, width: 4, height: 5, full: false });
      backendAVersion = texture.version;

      const rectB = texture._consumeDirtyRegion(backendBVersion);

      expect(rectB).toEqual({ x: 2, y: 3, width: 4, height: 5, full: false });
      backendBVersion = texture.version;

      // A second commit starts a fresh dirty window once any consumer observed the prior one.
      texture.commitRect(10, 10, 2, 2);

      // Backend A sees only the new patch.
      expect(texture._consumeDirtyRegion(backendAVersion)).toEqual({ x: 10, y: 10, width: 2, height: 2, full: false });
      backendAVersion = texture.version;

      // A backend lagging behind `_dirtyBaseVersion` falls back to null (full re-upload).
      const staleVersion = 0;

      expect(texture._consumeDirtyRegion(staleVersion)).toBeNull();
      expect(texture._consumeDirtyRegion(backendBVersion)).toEqual({ x: 10, y: 10, width: 2, height: 2, full: false });

      // Legacy single-consumer zero-arg call still consumes and clears the dirty region.
      texture.commitRect(0, 0, 1, 1);
      expect(texture._consumeDirtyRegion()).toEqual({ x: 0, y: 0, width: 1, height: 1, full: false });
      expect(texture._consumeDirtyRegion()).toBeNull();
    } finally {
      texture.destroy();
    }
  });

  test('ShaderFilter isolates passes per backend and allows destroyed backends and passes to be garbage-collected', async () => {
    const filter = new ColorMatrixFilter();
    const shaderFilter = (filter as unknown as { _shaderFilter: ShaderFilter })._shaderFilter;
    const attach = (backend: RenderBackend): { destroy(): void } =>
      (shaderFilter as unknown as { _attach(b: RenderBackend): { destroy(): void } })._attach(backend);

    const survivingBackend = createMinimalBackend(RenderBackendType.WebGl2);
    const survivingPass = attach(survivingBackend);

    let ephemeralBackendRef!: WeakRef<RenderBackend>;
    let ephemeralPassRef!: WeakRef<object>;

    (() => {
      const ephemeralBackend = createMinimalBackend(RenderBackendType.WebGl2);
      const ephemeralPass = attach(ephemeralBackend);

      expect(ephemeralPass).not.toBe(survivingPass);
      expect(attach(ephemeralBackend)).toBe(ephemeralPass);

      ephemeralBackendRef = new WeakRef(ephemeralBackend);
      ephemeralPassRef = new WeakRef(ephemeralPass);
    })();

    await forceGc();

    // The ephemeral backend and its cached pass must not be pinned by the live ShaderFilter.
    expect(ephemeralBackendRef.deref()).toBeUndefined();
    expect(ephemeralPassRef.deref()).toBeUndefined();
    expect(attach(survivingBackend)).toBe(survivingPass);

    filter.destroy();
  });

  test('RetainedContainer destroy releases captured drawables under forced GC', async () => {
    const backend = createMinimalBackend();
    const childRefs: Array<WeakRef<Drawable>> = [];

    (() => {
      const retained = new RetainedContainer();

      for (let i = 0; i < 64; i++) {
        const child = new Drawable();

        childRefs.push(new WeakRef(child));
        retained.addChild(child);
      }

      for (let frame = 0; frame < 2; frame++) {
        const builder = new RenderPlanBuilder();

        builder.build(retained, backend);
      }

      retained.destroy();
    })();

    await forceGc();

    const live = childRefs.filter(ref => ref.deref() !== undefined).length;

    expect(live).toBe(0);
  });

  test('repeated Scene create, populate and destroy releases scenes and child nodes under forced GC', async () => {
    const sceneRefs: Array<WeakRef<Scene>> = [];
    const nodeRefs: Array<WeakRef<Drawable>> = [];

    class EphemeralScene extends Scene {
      public populate(): void {
        for (let i = 0; i < 16; i++) {
          const node = new Drawable();

          nodeRefs.push(new WeakRef(node));
          this.addChild(node);
        }
      }
    }

    (() => {
      for (let cycle = 0; cycle < 16; cycle++) {
        const scene = new EphemeralScene();

        sceneRefs.push(new WeakRef(scene));
        scene.populate();
        scene.destroy();
      }
    })();

    await forceGc();

    expect(sceneRefs.filter(ref => ref.deref() !== undefined).length).toBe(0);
    expect(nodeRefs.filter(ref => ref.deref() !== undefined).length).toBe(0);
  });
});
