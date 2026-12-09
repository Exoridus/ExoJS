import { describe, expect, test } from 'vitest';

import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RenderNode } from '#rendering/RenderNode';

import { type CollectPhase, withCollectPhaseProfile } from '../collect-phase-profiler';

const emptyTotals = (): Record<CollectPhase, number> => ({
  traversal: 0,
  cull: 0,
  'world-transform': 0,
  'material-key': 0,
});

describe('collect phase instrumentation isolation', () => {
  test('removes inherited wrappers after repeated native hierarchy cycles', () => {
    const prototypes = [Container.prototype, Drawable.prototype];
    const descriptors = prototypes.map(prototype => Object.getOwnPropertyDescriptor(prototype, 'collect'));
    const original = Drawable.prototype.collect;
    const node = new Drawable();
    node.visible = false;
    const unusedBuilder = {} as RenderPlanBuilder;
    let clockReads = 0;
    const clock = (): number => ++clockReads;

    try {
      for (let cycle = 0; cycle < 3; cycle++) {
        const totals = emptyTotals();

        // Reproduces the old inherited-owner configuration. Restoration must
        // remove an introduced property, not retain its inherited wrapper.
        withCollectPhaseProfile(
          prototypes.map(prototype => ({ prototype, method: 'collect', phase: 'traversal' })),
          totals,
          () => node.collect(unusedBuilder),
          clock,
        );

        expect(totals.traversal).toBeGreaterThan(0);
        expect(prototypes.map(prototype => Object.getOwnPropertyDescriptor(prototype, 'collect'))).toEqual(descriptors);
        expect(Drawable.prototype.collect).toBe(original);
        const before = clockReads;
        const snapshot = { ...totals };

        for (let index = 0; index < 1000; index++) {
          node.collect(unusedBuilder);
        }

        expect(clockReads).toBe(before);
        expect(totals).toEqual(snapshot);
      }
    } finally {
      node.destroy();
    }
  });

  test('wraps the shared collect owner once and observes actual cull admission', () => {
    const node = new Drawable();
    node.setLocalBounds(0, 0, 10, 10);
    const rect = new Rectangle(100, 100, 10, 10);
    const stats = { culledNodes: 0 };
    let culled = 0;
    const builder = {
      _isViewCullSuppressed: false,
      cullRect: rect,
      backend: { stats },
      _noteViewCulled: () => culled++,
    } as unknown as RenderPlanBuilder;
    const totals = emptyTotals();
    let clockReads = 0;

    try {
      withCollectPhaseProfile(
        [
          { prototype: RenderNode.prototype, method: 'collect', phase: 'traversal' },
          { prototype: RenderNode.prototype, method: '_inCullRect', phase: 'cull' },
        ],
        totals,
        () => node.collect(builder),
        () => ++clockReads,
      );

      expect(culled).toBe(1);
      expect(stats.culledNodes).toBe(1);
      expect(clockReads).toBe(4);
      expect(totals).toEqual({ traversal: 2, cull: 1, 'world-transform': 0, 'material-key': 0 });
    } finally {
      rect.destroy();
      node.destroy();
    }
  });

  test('preserves receiver, arguments, result and complete own descriptor', () => {
    class Counter {
      public value = 2;

      public add(amount: number): number {
        this.value += amount;

        return this.value;
      }
    }

    Object.defineProperty(Counter.prototype, 'add', { writable: false, enumerable: true });
    const descriptor = Object.getOwnPropertyDescriptor(Counter.prototype, 'add');
    const counter = new Counter();
    const result = withCollectPhaseProfile([{ prototype: Counter.prototype, method: 'add', phase: 'traversal' }], emptyTotals(), () =>
      counter.add(7),
    );

    expect(result).toBe(9);
    expect(counter.value).toBe(9);
    expect(Object.getOwnPropertyDescriptor(Counter.prototype, 'add')).toEqual(descriptor);
  });

  test('restores every descriptor when the scoped body throws', () => {
    const prototypes = [Container.prototype, Drawable.prototype];
    const descriptors = prototypes.map(prototype => Object.getOwnPropertyDescriptor(prototype, 'collect'));
    const failure = new Error('injected build failure');

    expect(() =>
      withCollectPhaseProfile(
        prototypes.map(prototype => ({ prototype, method: 'collect', phase: 'traversal' })),
        emptyTotals(),
        () => {
          throw failure;
        },
      ),
    ).toThrow(failure);
    expect(prototypes.map(prototype => Object.getOwnPropertyDescriptor(prototype, 'collect'))).toEqual(descriptors);
  });

  test('unwinds exclusive accounting after a profiled method throws', () => {
    const failure = new Error('injected method failure');
    const inner = {
      call(fail: boolean): number {
        if (fail) {
          throw failure;
        }

        return 7;
      },
    };
    const outer = { call: (fail: boolean): number => inner.call(fail) };
    const descriptors = [Object.getOwnPropertyDescriptor(outer, 'call'), Object.getOwnPropertyDescriptor(inner, 'call')];
    const totals = emptyTotals();
    let tick = 0;

    withCollectPhaseProfile(
      [
        { prototype: outer, method: 'call', phase: 'traversal' },
        { prototype: inner, method: 'call', phase: 'world-transform' },
      ],
      totals,
      () => {
        expect(() => outer.call(true)).toThrow(failure);
        expect(outer.call(false)).toBe(7);
      },
      () => ++tick,
    );

    expect(totals).toEqual({ traversal: 4, cull: 0, 'world-transform': 2, 'material-key': 0 });
    expect([Object.getOwnPropertyDescriptor(outer, 'call'), Object.getOwnPropertyDescriptor(inner, 'call')]).toEqual(descriptors);
  });

  test('rejects a missing method and restores an earlier partial installation', () => {
    const prototype = { call: (): number => 1 };
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'call');

    expect(() =>
      withCollectPhaseProfile(
        [
          { prototype, method: 'call', phase: 'traversal' },
          { prototype, method: 'absent', phase: 'cull' },
        ],
        emptyTotals(),
        () => undefined,
      ),
    ).toThrow('Cannot profile non-callable method absent.');
    expect(Object.getOwnPropertyDescriptor(prototype, 'call')).toEqual(descriptor);
    expect(Object.hasOwn(prototype, 'absent')).toBe(false);
  });
});
