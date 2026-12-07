import { bindProperty, bindWith, unbindProperty } from '#core/bindProperty';
import { computed } from '#core/computed';
import { DemandPhase, queueNodeDemand, synchronizeNode, synchronizeNodeStructure } from '#core/nodeDemand';
import { Observable } from '#core/Observable';
import { ObservableVector } from '#math/ObservableVector';
import { Container } from '#rendering/Container';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderingContext } from '#rendering/RenderingContext';
import { View } from '#rendering/View';
import { Stack } from '#ui/Stack';
import { UIRoot } from '#ui/UIRoot';
import { Widget } from '#ui/Widget';

import { createRenderBackendDouble } from '../support/render-backend-double';

class Probe extends Widget {
  public layouts = 0;
  public paints = 0;
  public writes = 0;
  private _amount = 0;

  public get amount(): number {
    return this._amount;
  }

  public set amount(value: number) {
    this.writes++;
    this._amount = value;
    this.setSize(value, 10);
  }

  protected override _relayout(): void {
    this.layouts++;
    super._relayout();
  }

  protected override _repaint(): void {
    this.paints++;
  }
}

const contextOf = (): { context: RenderingContext; backend: RenderBackend } => {
  const backend = createRenderBackendDouble();

  return { context: new RenderingContext(backend), backend };
};

describe('native reactive demand', () => {
  test('does not walk native ancestry for geometry or structure while only paint is queued', () => {
    const root = new Container();
    const node = new Container();
    const sibling = new Container();
    root.addChild(node);
    root.addChild(sibling);

    try {
      const paint = vi.fn();
      queueNodeDemand(sibling, DemandPhase.Paint, paint);
      const parent = vi.spyOn(node, 'parent', 'get');

      synchronizeNode(node);
      synchronizeNode(node, true);
      synchronizeNodeStructure(root);
      expect(parent).not.toHaveBeenCalled();
      expect(paint).not.toHaveBeenCalled();

      synchronizeNode(root, true);
      expect(paint).toHaveBeenCalledOnce();
    } finally {
      root.destroy();
    }
  });

  test('keeps failed native layout work reachable from its parent', () => {
    const root = new Container();
    const child = new Container();
    root.addChild(child);

    try {
      const layout = vi.fn().mockImplementationOnce(() => {
        throw new Error('layout failed');
      });
      queueNodeDemand(child, DemandPhase.Layout, layout);

      expect(() => synchronizeNode(root)).toThrow('layout failed');
      synchronizeNode(root);
      expect(layout).toHaveBeenCalledTimes(2);
    } finally {
      root.destroy();
    }
  });

  test('coalesces writes, validates stable output, and keeps clean passes quiet', () => {
    const source = new Observable(10);
    const node = new Probe();
    let reads = 0;
    bindProperty(node, 'amount', () => {
      reads++;

      return Math.min(source.value, 20);
    });
    const { context } = contextOf();
    context.render(node);
    expect([reads, node.writes, node.layouts, node.paints]).toEqual([1, 1, 1, 1]);

    for (let value = 11; value <= 20; value++) {
      source.value = value;
    }

    expect(reads).toBe(1);
    context.render(node);
    expect([reads, node.writes, node.layouts, node.paints]).toEqual([2, 2, 2, 2]);
    const revision = node._contentRevision;
    source.value = 25;
    source.value = 30;
    context.render(node);
    context.render(node);
    expect([reads, node.writes, node.layouts, node.paints]).toEqual([3, 2, 2, 2]);
    expect(node._contentRevision).toBe(revision);
    node.destroy();
  });

  test('renders every requested intermediate state inside one open batch', () => {
    const health = new Observable(100);
    const node = new Probe();
    const { context, backend } = contextOf();
    bindProperty(node, 'amount', () => health.value);
    const delivered: number[] = [];
    const dispose = health.subscribe(value => delivered.push(value));
    Observable.batch(() => {
      health.value = 90;
      context.render(node);
      expect(node.amount).toBe(90);
      expect(delivered).toEqual([]);
      health.value = 80;
      node.render(backend);
      expect(node.amount).toBe(80);
      expect(delivered).toEqual([]);
    });
    expect(delivered).toEqual([80]);
    dispose();
    node.destroy();
  });

  test('does not visit another root and shares computations across overlapping roots and views', () => {
    const source = new Observable(1);
    let commonReads = 0;
    const shared = computed(() => {
      commonReads++;

      return source.value * 10;
    });
    const left = new Container();
    const right = new Probe();
    const child = new Probe();
    left.addChild(child);
    let leftReads = 0;
    let rightReads = 0;
    bindProperty(child, 'amount', () => {
      leftReads++;

      return shared.value;
    });
    bindProperty(right, 'amount', () => {
      rightReads++;

      return shared.value;
    });
    const { context } = contextOf();
    context.render(left);
    source.value = 2;
    context.render(child);
    const view = new View(50, 50, 100, 100);
    context.render(left, { view });
    expect([leftReads, rightReads, commonReads]).toEqual([2, 1, 2]);
    context.render(right);
    expect([rightReads, commonReads]).toEqual([2, 2]);
    left.destroy();
    right.destroy();
    view.destroy();
  });

  test('geometry and hit tests settle layout without paint', () => {
    const size = new Observable(10);
    const stack = new Stack({ direction: 'row', spacing: 5 });
    const first = new Probe();
    const second = new Probe();
    first.amount = 10;
    second.amount = 10;
    stack.addChild(first, second);
    bindProperty(first, 'amount', () => size.value);
    size.value = 30;
    expect(second.x).toBe(35);
    expect(stack.uiWidth).toBe(45);
    expect(first.contains(29, 5)).toBe(true);
    expect(first.contains(31, 5)).toBe(false);
    expect(first.paints).toBe(0);
    const { context } = contextOf();
    context.render(stack);
    expect(first.paints).toBe(1);
    stack.destroy();
  });

  test('reparents pending work and destroys subscriptions without a later flush', () => {
    const source = new Observable(1);
    const first = new Container();
    const second = new Container();
    const child = new Probe();
    let reads = 0;
    bindProperty(child, 'amount', () => {
      reads++;

      return source.value;
    });
    first.addChild(child);
    source.value = 2;
    second.addChild(child);
    const { context } = contextOf();
    context.render(first);
    expect(reads).toBe(1);
    context.render(second);
    expect([reads, child.amount]).toEqual([2, 2]);
    source.value = 3;
    second.destroy();
    expect(source.subscriberCount).toBe(0);
    context.render(first);
    first.destroy();
  });

  test('preserves same-identity mutable source signals and retries failed readers', () => {
    const vector = new ObservableVector(null, 0, 10, 0);
    const node = new Probe();
    bindWith(
      node,
      vector,
      value => {
        node.amount = (value as ObservableVector).x;
      },
      undefined,
      'point',
    );
    vector.x = 30;
    synchronizeNode(node);
    expect(node.amount).toBe(30);
    unbindProperty(node, 'point');
    const value = new Observable(10);
    bindProperty(node, 'amount', () => {
      if (value.value < 0) {
        throw new Error('reader failed');
      }

      return value.value;
    });
    value.value = -1;
    expect(() => synchronizeNode(node)).toThrow('reader failed');
    value.value = 25;
    expect(node.amount).toBe(25);
    node.destroy();
    expect(value.subscriberCount).toBe(0);
    vector.destroy();
  });

  test('prepares capture and initially hidden nodes before renderer cache and culling decisions', () => {
    const show = new Observable(false);
    const source = new Observable(10);
    const root = new Container();
    const node = new Probe();
    root.addChild(node);
    bindProperty(node, 'visible', () => show.value);
    bindProperty(node, 'amount', () => source.value);
    const { context } = contextOf();
    context.render(root);
    show.value = true;
    source.value = 30;
    const capture = context.capture(root, { width: 100, height: 100 });
    expect([node.visible, node.amount, node.paints]).toEqual([true, 30, 2]);
    capture.destroy();
    root.destroy();
  });

  test('preserves explicit native target writes until a later source change and unbind restores descriptors', () => {
    const source = new Observable(10);
    const node = new Probe();
    bindProperty(node, 'amount', () => source.value);
    source.value = 20;
    node.amount = 99;
    expect(node.amount).toBe(99);
    source.value = 30;
    expect(node.amount).toBe(30);
    unbindProperty(node, 'amount');
    expect(Object.hasOwn(node, 'amount')).toBe(false);
    node.amount = 50;
    source.value = 60;
    expect(node.amount).toBe(50);
    node.destroy();
  });

  test('retains existing ownership after a replacement reader fails validation', () => {
    const source = new Observable(10);
    const node = new Probe();
    bindProperty(node, 'amount', source);
    expect(() =>
      bindProperty(node, 'amount', () => {
        throw new Error('invalid candidate');
      }),
    ).toThrow('invalid candidate');
    source.value = 20;
    expect(node.amount).toBe(20);
    node.destroy();
  });

  test('manual UI policy keeps sizing and allows one explicit screen-space pass', () => {
    const ui = new UIRoot();
    const { context } = contextOf();
    const render = vi.spyOn(context, 'render');
    ui._render(context);
    expect(render).toHaveBeenCalledTimes(1);
    render.mockClear();
    ui.renderPolicy = 'manual';
    ui._render(context);
    expect(render).not.toHaveBeenCalled();
    expect(ui.screenWidth).toBe(800);
    ui.renderTo(context);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(ui, { view: context.screenView });
    ui.destroy();
  });

  test('a rejecting replacement setter preserves the previous binding', () => {
    class ValidatedProbe extends Probe {
      public override get amount(): number {
        return super.amount;
      }

      public override set amount(value: number) {
        if (value < 0) {
          throw new RangeError('negative amount');
        }

        super.amount = value;
      }
    }

    const node = new ValidatedProbe();
    const source = new Observable(10);
    const invalid = new Observable(-1);
    bindProperty(node, 'amount', source);
    expect(() => bindProperty(node, 'amount', invalid)).toThrow('negative amount');
    source.value = 20;
    expect(node.amount).toBe(20);
    expect(invalid.subscriberCount).toBe(0);
    node.destroy();
  });

  test('preparation rejects model writes and retries without corrupting demand state', () => {
    const model = new Observable(0);
    let invalid = true;

    class PreparingWidget extends Widget {
      protected override _repaint(): void {
        if (invalid) {
          model.value = 1;
        }
      }
    }

    const widget = new PreparingWidget().setSize(10, 10);
    const { context } = contextOf();
    expect(() => context.render(widget)).toThrow('must not write observable state');
    expect(model.value).toBe(0);
    invalid = false;
    expect(() => context.render(widget)).not.toThrow();
    widget.destroy();
  });

  test('diagnoses non-settling native layout and asynchronous preparation', () => {
    class CyclingWidget extends Widget {
      protected override _relayout(): void {
        this._invalidateLayout();
      }
    }

    const cycle = new CyclingWidget().setSize(10, 10);
    expect(() => cycle.uiWidth).toThrow('did not stabilize');
    cycle.destroy();
    const asynchronous = new Probe();
    Object.assign(asynchronous, { _repaint: async () => undefined });
    asynchronous.setSize(10, 10);
    const { context } = contextOf();
    expect(() => context.render(asynchronous)).toThrow('must be synchronous');
    asynchronous.destroy();
  });
});
