import { detachedNodeDirtyIndex } from '#core/nodeDirtyIndex';
import { Drawable } from '#rendering/Drawable';
import { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import { playRenderTree } from '#rendering/plan/playRenderTree';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RetainedCaptureSlot } from '#rendering/plan/RetainedCaptureSlot';
import type { RetainedGroupFragment } from '#rendering/plan/RetainedGroupFragment';
import { RetainedInstructionSet } from '#rendering/plan/RetainedInstructionSet';
import type { RetainedRecordPool } from '#rendering/plan/RetainedRecordPool';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { createRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { View } from '#rendering/View';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGl2RetainedGroupResources } from '#rendering/webgl2/WebGl2RetainedGroupResources';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { WebGpuRetainedGroupBundle } from '#rendering/webgpu/WebGpuRetainedGroupBundle';

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('Retained container lifetime tests require --expose-gc.');
  }

  // Isolate retained products from the independent dirty-index lifetime contract.
  detachedNodeDirtyIndex.reset();

  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
};

class Leaf extends Drawable {
  public failCollect = false;

  public constructor() {
    super();
    this.setLocalBounds(0, 0, 16, 16);
  }

  public override collect(builder: RenderPlanBuilder, seq?: number): void {
    if (this.failCollect) {
      throw new Error('child collect failed');
    }

    super.collect(builder, seq);
  }
}

interface FragmentInternals {
  readonly _drawPool: RetainedRecordPool<{ drawable: Drawable | undefined }>;
}

const fragmentOf = (group: RetainedContainer): RetainedGroupFragment =>
  (group as unknown as { _fragment: RetainedGroupFragment })._fragment;
const fragmentViewOf = (group: RetainedContainer): View | null => (group as unknown as { _fragmentView: View | null })._fragmentView;
const drawPoolOf = (group: RetainedContainer): FragmentInternals['_drawPool'] =>
  (fragmentOf(group) as unknown as FragmentInternals)._drawPool;

const collect = (root: RetainedContainer, renderTarget: RenderTarget): void => {
  const builder = RenderPlanBuilder.acquire();

  try {
    builder.build(root, {
      renderTarget,
      view: renderTarget.view,
      stats: createRenderStats(),
      backendType: RenderBackendType.WebGl2,
    } as unknown as RenderBackend);
  } finally {
    RenderPlanBuilder.release(builder);
  }
};

/** Built in its own frame so only the returned WeakRef can keep the leaf alive. */
const captureAndEmpty = (group: RetainedContainer, target: RenderTarget): WeakRef<Leaf> => {
  const leaf = new Leaf();

  group.addChild(leaf);
  collect(group, target);
  expect(fragmentOf(group).hasCapture).toBe(true);
  group.removeChild(leaf);

  return new WeakRef(leaf);
};

describe('RetainedContainer capture lifetime', () => {
  afterEach(() => {
    detachedNodeDirtyIndex.reset();
  });

  test('an emptied group releases its removed drawable and view but keeps pooled capacity', async () => {
    const group = new RetainedContainer();
    const target = new RenderTarget(320, 200, true);
    const removed = captureAndEmpty(group, target);
    const capacity = drawPoolOf(group).capacity;

    collect(group, target);

    expect(fragmentOf(group).hasCapture).toBe(false);
    expect(fragmentViewOf(group)).toBeNull();
    expect(drawPoolOf(group).capacity).toBe(capacity);
    expect(drawPoolOf(group).at(0).drawable).toBeUndefined();

    await forceGc();
    expect(removed.deref()).toBeUndefined();

    group.destroy();
    target.destroy();
  });

  test('a throwing child drops the previous capture and a retry reuses the same records', () => {
    const group = new RetainedContainer();
    const first = new Leaf();
    const second = new Leaf();
    const target = new RenderTarget(320, 200, true);

    group.addChild(first, second);
    collect(group, target);

    const pool = drawPoolOf(group);
    const records = [pool.at(0), pool.at(1)];

    expect(records.map(record => record.drawable)).toEqual([first, second]);

    second.failCollect = true;
    first.invalidateContent();
    expect(() => collect(group, target)).toThrow('child collect failed');

    expect(fragmentOf(group).hasCapture).toBe(false);
    expect(fragmentViewOf(group)).toBeNull();
    expect(records.map(record => record.drawable)).toEqual([undefined, undefined]);

    second.failCollect = false;
    collect(group, target);

    expect(fragmentOf(group).hasCapture).toBe(true);
    expect(pool.at(0)).toBe(records[0]);
    expect(pool.at(1)).toBe(records[1]);
    expect(records.map(record => record.drawable)).toEqual([first, second]);

    group.destroy();
    target.destroy();
  });

  test('destroy releases the captured view key', () => {
    const group = new RetainedContainer();
    const target = new RenderTarget(320, 200, true);

    group.addChild(new Leaf());
    collect(group, target);
    group.destroy();

    expect(fragmentOf(group).hasCapture).toBe(false);
    expect(fragmentViewOf(group)).toBeNull();
    target.destroy();
  });
});

describe('RetainedCaptureSlot observed view lifetime', () => {
  const backend = {} as RenderBackend;

  /** Two wasted captures open the suppression window, which records the observed view. */
  const suppressWith = (slot: RetainedCaptureSlot): WeakRef<View> => {
    const view = new View(0, 0, 320, 200);

    slot.commitCapture(1, 1, 1, 1, view, backend, [], 0);
    expect(slot.shouldSuppressCapture(2, 2, 2, view)).toBe(false);
    slot.commitCapture(2, 2, 2, 1, view, backend, [], 0);
    expect(slot.shouldSuppressCapture(3, 3, 3, view)).toBe(true);

    return new WeakRef(view);
  };

  test('invalidation releases the suppression key view', async () => {
    const slot = new RetainedCaptureSlot(new Drawable());
    const observed = suppressWith(slot);

    slot.invalidate();

    await forceGc();
    expect(observed.deref()).toBeUndefined();
    slot.dispose();
  });

  test('retargeting to another presentation releases the suppression key view', async () => {
    const slot = new RetainedCaptureSlot(new Drawable());
    const observed = suppressWith(slot);

    slot.retarget(backend, null, null);

    await forceGc();
    expect(observed.deref()).toBeUndefined();
    slot.dispose();
  });

  test('committing a new capture after suppression releases the previously observed view', async () => {
    const slot = new RetainedCaptureSlot(new Drawable());
    const observed = suppressWith(slot);
    const replacementView = new View(0, 0, 320, 200);

    slot.commitCapture(4, 4, 4, 1, replacementView, backend, [], 0);

    await forceGc();
    expect(observed.deref()).toBeUndefined();
    slot.dispose();
  });

  test('retargeting to a different backend disposes the old GPU bundle while same-backend retarget keeps it', () => {
    const backendA = {} as RenderBackend;
    const backendB = {} as RenderBackend;
    const destroy = vi.fn();
    const slot = new RetainedCaptureSlot(new Drawable());

    slot.retarget(backendA, null, null);
    slot.fragment.instructionsForRecording().ownedBundle = { generation: 1, destroy };

    // Same-backend retarget preserves grow-only GPU bundle.
    slot.retarget(backendA, {} as RenderTarget, null);
    expect(destroy).not.toHaveBeenCalled();
    expect(slot.fragment.instructions?.ownedBundle).not.toBeNull();

    // Cross-backend retarget releases the old backend's GPU bundle immediately.
    slot.retarget(backendB, null, null);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(slot.fragment.instructions?.ownedBundle).toBeNull();
    slot.dispose();
  });
});

describe('RenderPlanBuilder pool reference release', () => {
  afterEach(() => {
    detachedNodeDirtyIndex.reset();
  });

  test('playRenderTree drops strong references to backend, view and drawables from the static builder pool', async () => {
    const runBuild = (): { backendRef: WeakRef<object>; viewRef: WeakRef<object>; leafRef: WeakRef<object> } => {
      const target = new RenderTarget(320, 200, true);
      const localBackend = {
        renderTarget: target,
        view: target.view,
        stats: createRenderStats(),
        backendType: RenderBackendType.WebGl2,
        draw: (): void => {},
      } as unknown as RenderBackend;
      const group = new RetainedContainer();
      const leaf = new Leaf();

      group.addChild(leaf);
      playRenderTree(group, localBackend);

      group.destroy();
      target.destroy();

      return {
        backendRef: new WeakRef(localBackend),
        viewRef: new WeakRef(target.view),
        leafRef: new WeakRef(leaf),
      };
    };

    const refs = runBuild();

    await forceGc();
    expect(refs.leafRef.deref()).toBeUndefined();
    expect(refs.viewRef.deref()).toBeUndefined();
    expect(refs.backendRef.deref()).toBeUndefined();
  });
});

describe('retained GPU bundle ownership', () => {
  test('a destroyed WebGL2 bundle drops its owner callback', async () => {
    const make = (): [WebGl2RetainedGroupResources, WeakRef<object>] => {
      const owner = { bundles: new Set<unknown>() };
      const bundle = new WebGl2RetainedGroupResources(released => owner.bundles.delete(released));

      owner.bundles.add(bundle);

      return [bundle, new WeakRef(owner)];
    };

    const [bundle, owner] = make();

    bundle.destroy();

    await forceGc();
    expect(owner.deref()).toBeUndefined();
    expect(bundle).toBeInstanceOf(WebGl2RetainedGroupResources);
  });

  test('WebGL2 releases a bundle left behind by the previous backend', () => {
    const previous = new Set<WebGl2RetainedGroupResources>();
    const stale = new WebGl2RetainedGroupResources(released => previous.delete(released));
    const set = new RetainedInstructionSet();

    previous.add(stale);
    set.ownedBundle = stale;

    const generation = stale.generation;
    const next = { _flushActiveRenderer: (): void => {}, _retainedBundles: new Set<WebGl2RetainedGroupResources>(), _retainedCaptures: [] };

    WebGl2Backend.prototype._beginRetainedCapture.call(next as unknown as WebGl2Backend, set);

    expect(previous.size).toBe(0);
    expect(stale.generation).toBeGreaterThan(generation);
    expect(set.ownedBundle).not.toBe(stale);
    expect(next._retainedBundles.has(set.ownedBundle as WebGl2RetainedGroupResources)).toBe(true);
  });

  test('WebGPU releases a bundle left behind by another device', () => {
    const accountant = new GpuResourceAccountant(createRenderStats());
    const previous = new Set<WebGpuRetainedGroupBundle>();
    const stale = new WebGpuRetainedGroupBundle(accountant, released => previous.delete(released));
    const set = new RetainedInstructionSet();

    previous.add(stale);
    set.ownedBundle = stale;

    const generation = stale.generation;
    const next = {
      _renderer: null,
      _accountant: accountant,
      _retainedBundles: new Set<WebGpuRetainedGroupBundle>(),
      _retainedCaptureFrames: [],
    };

    WebGpuBackend.prototype._beginRetainedCapture.call(next as unknown as WebGpuBackend, set);

    expect(previous.size).toBe(0);
    expect(stale.generation).toBeGreaterThan(generation);
    expect(set.ownedBundle).not.toBe(stale);
    expect(next._retainedBundles.has(set.ownedBundle as WebGpuRetainedGroupBundle)).toBe(true);
  });
});
