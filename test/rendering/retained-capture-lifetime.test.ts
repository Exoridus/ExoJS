import { detachedNodeDirtyIndex } from '#core/nodeDirtyIndex';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import { createEmptyMaterialKey } from '#rendering/material/MaterialKey';
import { type DrawCommand, RenderEntryKind } from '#rendering/plan/renderCommand';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { type BarrierScopeEntry, ClipKind, type DrawScopeEntry, type GroupScopeEntry, type ScopeEntry } from '#rendering/plan/RenderScope';
import { RetainedGroupFragment } from '#rendering/plan/RetainedGroupFragment';
import { RetainedInstructionKind, RetainedInstructionSet } from '#rendering/plan/RetainedInstructionSet';
import { RetainedPlanCache } from '#rendering/plan/RetainedPlanCache';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { RenderNode } from '#rendering/RenderNode';
import { createRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { BlendModes } from '#rendering/types';
import { View } from '#rendering/View';

const backend = {} as RenderBackend;
const view = new View(0, 0, 320, 200);

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('Retained capture lifetime tests require --expose-gc.');
  }

  // Isolate retained products from the independent dirty-index lifetime contract.
  detachedNodeDirtyIndex.reset();

  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
};

const commandFor = (drawable: Drawable): DrawCommand => ({
  kind: RenderEntryKind.Draw,
  drawable,
  nodeIndex: 0,
  seq: 0,
  zIndex: 0,
  material: createEmptyMaterialKey(),
  groupIndex: undefined,
  minX: 0,
  minY: 0,
  maxX: 16,
  maxY: 16,
});

const drawEntry = (drawable: Drawable): DrawScopeEntry => ({
  kind: RenderEntryKind.Draw,
  seq: 0,
  zIndex: 0,
  command: commandFor(drawable),
});

const groupEntry = (
  transformNode: RenderNode | null,
  entries: ScopeEntry[],
  retainedInstructions: RetainedInstructionSet | null = null,
): GroupScopeEntry => ({
  kind: RenderEntryKind.Group,
  seq: 0,
  zIndex: 0,
  scope: {
    kind: RenderEntryKind.Group,
    entries,
    hasMixedZ: false,
    hasMixedPipeline: false,
    preserveDrawOrder: false,
    transformNode,
    retainedInstructions,
    persistentDraw: null,
    retainedRecordTarget: null,
  },
});

const barrierEntry = (node: RenderNode): BarrierScopeEntry => ({
  kind: RenderEntryKind.Barrier,
  seq: 0,
  zIndex: 0,
  scope: {
    kind: RenderEntryKind.Barrier,
    node,
    effect: { filters: [], clip: ClipKind.None, clipShape: null, maskSource: null, cacheAsTexture: false, blendMode: BlendModes.Normal },
    childPlan: null,
    left: 0,
    top: 0,
    width: 16,
    height: 16,
    resolution: 1,
  },
});

const captureSlots = (cache: RetainedPlanCache, drawables: readonly Drawable[], revision: number): void => {
  cache._beginCapture();

  for (let index = 0; index < drawables.length; index++) {
    cache._appendSlot(index, commandFor(drawables[index]!), false);
  }

  cache._commitCapture(revision, revision, revision, view.updateId, backend, view);
};

/** Local construction leaves only WeakRefs and the retained product alive when GC runs. */
const captureMixedFragment = (fragment: RetainedGroupFragment, kept: Drawable): Array<WeakRef<object>> => {
  const nested = new Drawable();
  const transformNode = new Container();
  const barrier = new Container();
  const instructions = new RetainedInstructionSet();
  const marker = new Container();

  instructions.beginRecording(backend);
  instructions.append({ kind: RetainedInstructionKind.EnterGroup, node: marker });
  instructions.commitRecording();
  fragment.capture(1, 1, backend, [
    drawEntry(kept),
    groupEntry(transformNode, [drawEntry(nested)]),
    barrierEntry(barrier),
    groupEntry(null, [], instructions),
  ]);
  fragment.recordedRowIndex(nested); // Also exercise the lazy strong-key row map.

  const references = [nested, transformNode, barrier, instructions, marker].map(value => new WeakRef(value));

  nested.destroy();
  transformNode.destroy();
  barrier.destroy();
  marker.destroy();

  return references;
};

describe('retained capture reference lifetime', () => {
  afterEach(() => {
    detachedNodeDirtyIndex.reset();
  });

  test('a shorter slot capture releases removed drawables and preserves reusable record identity', async () => {
    const cache = new RetainedPlanCache();
    const kept = new Drawable();

    const captureRemoved = (): { reference: WeakRef<Drawable>; record: ReturnType<RetainedPlanCache['slotAt']> } => {
      const removed = new Drawable();

      captureSlots(cache, [kept, removed], 1);
      const record = cache.slotAt(1);
      removed.destroy();

      return { reference: new WeakRef(removed), record };
    };

    const { reference, record } = captureRemoved();
    const first = cache.slotAt(0);

    captureSlots(cache, [kept], 2);
    await forceGc();

    expect(reference.deref()).toBeUndefined();
    expect(cache.slotCount).toBe(1);
    expect(cache.slotAt(0)).toBe(first);
    expect(cache.slotAt(0).drawable).toBe(kept);

    const replacement = new Drawable();

    captureSlots(cache, [kept, replacement], 3);
    expect(cache.slotAt(1)).toBe(record);
    expect(record.drawable).toBe(replacement);
    cache.invalidate();
    kept.destroy();
    replacement.destroy();
  });

  test('a shorter fragment releases nested draws, transform nodes, barriers and borrowed instruction sets', async () => {
    const owner = new Container();
    const fragment = new RetainedGroupFragment(owner);
    const kept = new Drawable();
    const references = captureMixedFragment(fragment, kept);
    const first = fragment.entries[0];

    fragment.capture(2, 2, backend, [drawEntry(kept)]);
    await forceGc();

    expect(references.map(reference => reference.deref())).toEqual(references.map(() => undefined));
    expect(fragment.hasCapture).toBe(true);
    expect(fragment.entryCount).toBe(1);
    expect(fragment.entries[0]).toBe(first);
    expect(fragment.recordedRowIndex(kept)).toBe(0);
    fragment.dispose();
    kept.destroy();
    owner.destroy();
  });

  test.each(['invalidate', 'dispose'] as const)('%s releases every fragment reference without another capture', async operation => {
    const owner = new Container();
    const fragment = new RetainedGroupFragment(owner);
    const kept = new Drawable();
    const references = captureMixedFragment(fragment, kept);

    fragment[operation]();
    await forceGc();

    expect(references.map(reference => reference.deref())).toEqual(references.map(() => undefined));
    expect(fragment.hasCapture).toBe(false);
    expect(fragment.entryCount).toBe(0);
    expect(fragment.hasLiveEntries).toBe(false);
    kept.destroy();
    owner.destroy();
  });

  test('dropping a borrowed instruction set does not invalidate or destroy its owner resources', () => {
    const owner = new Container();
    const fragment = new RetainedGroupFragment(owner);
    const borrowed = new RetainedInstructionSet();
    const destroy = vi.fn();

    borrowed.ownedBundle = { generation: 1, destroy };
    borrowed.beginRecording(backend);
    borrowed.commitRecording();
    fragment.capture(1, 1, backend, [groupEntry(null, [], borrowed)]);
    fragment.capture(2, 2, backend, []);
    fragment.dispose();

    expect(borrowed.hasRecording).toBe(true);
    expect(borrowed.isValidFor(backend)).toBe(true);
    expect(destroy).not.toHaveBeenCalled();
    borrowed.dispose();
    expect(destroy).toHaveBeenCalledTimes(1);
    owner.destroy();
  });

  test('a failed fragment capture drops partial records and the obsolete recording, then can recover', async () => {
    const owner = new Container();
    const fragment = new RetainedGroupFragment(owner);
    const kept = new Drawable();
    const oldReferences = captureMixedFragment(fragment, kept);
    const instructions = fragment.instructionsForRecording();

    instructions.beginRecording(backend);
    instructions.commitRecording();

    const failCapture = (): WeakRef<Drawable> => {
      const partial = new Drawable();
      const poison = drawEntry(partial);

      Object.defineProperty(poison, 'command', {
        get() {
          throw new Error('capture aborted');
        },
      });
      expect(() => fragment.capture(2, 2, backend, [drawEntry(partial), poison])).toThrow('capture aborted');
      partial.destroy();

      return new WeakRef(partial);
    };

    const partialReference = failCapture();

    await forceGc();

    expect(partialReference.deref()).toBeUndefined();
    expect(oldReferences.map(reference => reference.deref())).toEqual(oldReferences.map(() => undefined));
    expect(fragment.hasCapture).toBe(false);
    expect(fragment.entryCount).toBe(0);
    expect(instructions.hasRecording).toBe(false);

    fragment.capture(3, 3, backend, [drawEntry(kept)]);
    expect(fragment.isClean(3, 3, backend)).toBe(true);
    expect(fragment.recordedRowIndex(kept)).toBe(0);
    fragment.dispose();
    kept.destroy();
    owner.destroy();
  });

  test('invalidated slot and fragment captures do not retain their backend identities', async () => {
    const owner = new Container();
    const fragment = new RetainedGroupFragment(owner);
    const cache = new RetainedPlanCache();

    const captureBackend = (): WeakRef<object> => {
      const temporary = {} as RenderBackend;

      fragment.capture(1, 1, temporary, []);
      cache._commitCapture(1, 1, 1, view.updateId, temporary, view);

      return new WeakRef(temporary);
    };

    const reference = captureBackend();

    fragment.invalidate();
    cache.invalidate();
    await forceGc();

    expect(reference.deref()).toBeUndefined();
    owner.destroy();
  });

  test.each(['abortRecording', 'invalidate', 'dispose'] as const)(
    '%s releases an unused instruction backend and permits reuse',
    async operation => {
      const instructions = new RetainedInstructionSet();

      const record = (): WeakRef<object> => {
        const temporary = {} as RenderBackend;

        instructions.beginRecording(temporary);

        if (operation !== 'abortRecording') {
          instructions.commitRecording();
        }

        return new WeakRef(temporary);
      };

      const reference = record();

      instructions[operation]();
      await forceGc();

      expect(reference.deref()).toBeUndefined();
      expect(instructions.hasRecording).toBe(false);
      expect(instructions.isRecording).toBe(false);
      instructions.beginRecording(backend);
      instructions.commitRecording();
      expect(instructions.isValidFor(backend)).toBe(true);
      instructions.dispose();
    },
  );

  test('instruction disposal invalidates before releasing its owned bundle exactly once', () => {
    const instructions = new RetainedInstructionSet();
    const destroy = vi.fn(() => {
      expect(instructions.hasRecording).toBe(false);
      expect(instructions.isValidFor(backend)).toBe(false);
      expect(instructions.ownedBundle).toBe(bundle);
    });
    const bundle = { generation: 1, destroy };

    instructions.ownedBundle = bundle;
    instructions.beginRecording(backend);
    instructions.commitRecording();
    instructions.dispose();
    instructions.dispose();

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(instructions.ownedBundle).toBeNull();
  });
});

class CollectableLeaf extends Drawable {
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

const retainedPlanOf = (container: Container): RetainedPlanCache =>
  (container as unknown as { _retainedPlan: RetainedPlanCache })._retainedPlan;

const collect = (root: Container, renderTarget: RenderTarget): void => {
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

describe('container retained capture cleanup', () => {
  afterEach(() => {
    detachedNodeDirtyIndex.reset();
  });

  test('removing the last child releases the old slot capture on the next collect', () => {
    const root = new Container();
    const leaf = new CollectableLeaf();
    const target = new RenderTarget(320, 200, true);

    root.addChild(leaf);
    collect(root, target);

    const cache = retainedPlanOf(root);
    const record = cache.slotAt(0);

    root.removeChild(leaf);
    leaf.destroy();
    collect(root, target);

    expect(cache.slotCount).toBe(0);
    expect(record.drawable).toBeUndefined();
    root.destroy();
    target.destroy();
  });

  test('a throwing child abandons the partial slot capture and permits a later retry', () => {
    const root = new Container();
    const first = new CollectableLeaf();
    const second = new CollectableLeaf();
    const target = new RenderTarget(320, 200, true);

    root.addChild(first, second);
    collect(root, target);
    const cache = retainedPlanOf(root);
    const records = [cache.slotAt(0), cache.slotAt(1)];

    second.failCollect = true;
    root.setPosition(1, 0);
    expect(() => collect(root, target)).toThrow('child collect failed');

    expect(cache.slotCount).toBe(0);
    expect(records.map(record => record.drawable)).toEqual([undefined, undefined]);

    second.failCollect = false;
    collect(root, target);
    expect(cache.slotCount).toBe(2);
    expect(cache.slotAt(0)).toBe(records[0]);
    expect(cache.slotAt(1)).toBe(records[1]);
    root.destroy();
    target.destroy();
  });
});
