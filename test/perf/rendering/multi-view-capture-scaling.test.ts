/**
 * Four stationary cameras with disjoint visibility, using the canonical real
 * renderer / recording-GL harness. Counts are structural evidence, not timings
 * or physical GPU qualification. Spies observe collection and source selection
 * independently of draw-call counts.
 *
 * The positional constructor plus explicit root assignment also runs against
 * the pre-Camera2D baseline. Copy this exact fixture into an independently built
 * baseline worktree for a matched record; its candidate assertions should fail
 * while preserving the printed measurements. Do not remove those failures.
 */
import { describe, expect, test, vi } from 'vitest';

import { Container } from '#rendering/Container';
import { DerivedRootProduct } from '#rendering/plan/DerivedRootProduct';
import { RenderRootSource } from '#rendering/plan/RenderRootSource';
import { RetainedCaptureSlot } from '#rendering/plan/RetainedCaptureSlot';
import { Sprite } from '#rendering/sprite/Sprite';
import { View } from '#rendering/View';

import { makeTextures } from './fixtures';
import { createWebGl2Harness } from './harness';

const VIEW_COUNT = 4;
const WARMUP_FRAMES = 4;
const MEASURED_FRAMES = 10;

const measureDisjointViews = (nodeCount: number) => {
  const harness = createWebGl2Harness({ width: 1024, height: 1024 });
  const root = new Container();
  const [texture] = makeTextures(1, 8);
  const perView = nodeCount / VIEW_COUNT;
  const columns = Math.ceil(Math.sqrt(perView));
  const views: View[] = [];

  for (let viewIndex = 0; viewIndex < VIEW_COUNT; viewIndex++) {
    const offsetX = viewIndex * 2000;
    const view = new View(offsetX + 256, 256, 512, 512).setViewport((viewIndex % 2) / 2, Math.floor(viewIndex / 2) / 2, 0.5, 0.5);

    (view as View & { root: Container }).root = root;
    views.push(view);

    for (let index = 0; index < perView; index++) {
      const sprite = new Sprite(texture!).setPosition(
        offsetX + 16 + ((index % columns) * 472) / columns,
        16 + (Math.floor(index / columns) * 472) / columns,
      );

      sprite.cullable = true;
      root.addChild(sprite);
    }
  }

  const collected = vi.spyOn(Sprite.prototype, '_collectForRenderPlan');
  const discoveries = vi.spyOn(RenderRootSource.prototype, 'adopt');
  const selections = vi.spyOn(DerivedRootProduct.prototype, 'beginSelection');
  const captures = vi.spyOn(RetainedCaptureSlot.prototype, 'commitCapture');
  const { backend, recorder } = harness;

  const drawFrame = (): void => {
    backend.resetStats();
    recorder.reset();
    backend.clear();

    for (const view of views) {
      backend.setView(view);
      root.render(backend);
    }

    backend.flush();
  };

  try {
    for (let frame = 0; frame < WARMUP_FRAMES; frame++) {
      drawFrame();
    }

    const warmup = {
      frames: WARMUP_FRAMES,
      sourceDiscoveries: discoveries.mock.calls.length,
      captureCommits: captures.mock.calls.length,
      collectedLeaves: collected.mock.calls.length,
    };
    collected.mockClear();
    discoveries.mockClear();
    selections.mockClear();
    captures.mockClear();

    const steady = {
      frames: MEASURED_FRAMES,
      sourceDiscoveries: 0,
      sourceSelections: 0,
      captureCommits: 0,
      collectedLeaves: 0,
      drawCalls: 0,
      instances: 0,
      bufferUploadBytes: 0,
      transformUploadBytes: 0,
    };

    for (let frame = 0; frame < MEASURED_FRAMES; frame++) {
      drawFrame();
      steady.drawCalls += recorder.drawCalls;
      steady.instances += recorder.instances;
      steady.bufferUploadBytes += recorder.bufferUploadBytes;
      steady.transformUploadBytes += recorder.transformUploadBytes;
    }

    steady.sourceDiscoveries = discoveries.mock.calls.length;
    steady.sourceSelections = selections.mock.calls.length;
    steady.captureCommits = captures.mock.calls.length;
    steady.collectedLeaves = collected.mock.calls.length;
    const representation = root._retainedRootRepresentation();
    const captureSlots = (representation as unknown as { _captureSlots: readonly unknown[] })._captureSlots.length;

    return { nodeCount, views: VIEW_COUNT, warmup, steady, sourceItems: representation.source?.itemCount ?? 0, captureSlots };
  } finally {
    collected.mockRestore();
    discoveries.mockRestore();
    selections.mockRestore();
    captures.mockRestore();
    views.forEach(view => view.destroy());
    root.destroy();
    texture!.destroy();
    harness.destroy();
  }
};

describe('disjoint multi-view capture reuse', () => {
  test.each([1000, 10_000])('four stationary views retain independent selections at n=%i', count => {
    const result = measureDisjointViews(count);

    console.info('MULTIVIEW_CAPTURE', JSON.stringify(result));
    expect(result.warmup.sourceDiscoveries).toBe(0);
    expect(result.captureSlots).toBe(VIEW_COUNT);
    expect(result.sourceItems).toBe(0);
    expect(result.steady.collectedLeaves).toBe(0);
    expect(result.steady.sourceSelections).toBe(0);
    expect(result.steady.captureCommits).toBe(0);
    expect(result.steady.instances).toBe(count * MEASURED_FRAMES);
    expect(result.steady.drawCalls).toBeGreaterThan(0);
    expect(result.steady.bufferUploadBytes).toBe(0);
    expect(result.steady.transformUploadBytes).toBe(0);
  });
});
