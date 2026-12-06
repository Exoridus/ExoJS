import { cancelNodeDemand, DemandPhase, queueNodeDemand, synchronizeNode } from '#core/nodeDemand';
import { Container } from '#rendering/Container';

class CountedParentReads extends Container {
  public parentReads = 0;

  public override get parent(): Container | null {
    this.parentReads++;

    return super.parent;
  }
}

describe('native pending subtree index', () => {
  test('queues and cancels broad fanout without repeatedly visiting siblings', () => {
    const root = new Container();
    const children = Array.from({ length: 512 }, () => new CountedParentReads());
    root.addChild(...children);
    const task = (): void => {};

    for (const child of children) {
      child.parentReads = 0;
    }

    for (const child of children) {
      queueNodeDemand(child, DemandPhase.Binding, task);
      queueNodeDemand(child, DemandPhase.Paint, task);
    }

    for (const child of children) {
      cancelNodeDemand(child, DemandPhase.Binding, task);
      cancelNodeDemand(child, DemandPhase.Paint, task);
    }

    expect(children.reduce((total, child) => total + child.parentReads, 0)).toBeLessThanOrEqual(children.length * 8);
    root.destroy();
  });

  test('preserves independent phases across reparenting, cancellation and destruction', () => {
    const first = new Container();
    const second = new Container();
    const moved = new Container();
    const kept = new Container();
    const destroyed = new Container();
    first.addChild(moved, kept, destroyed);
    const calls: string[] = [];

    const cancelled = (): void => {
      calls.push('cancelled');
    };

    queueNodeDemand(moved, DemandPhase.Binding, () => {
      calls.push('moved binding');
    });
    queueNodeDemand(moved, DemandPhase.Layout, () => {
      calls.push('moved layout');
    });
    queueNodeDemand(moved, DemandPhase.Paint, () => {
      calls.push('moved paint');
    });
    queueNodeDemand(kept, DemandPhase.Layout, () => {
      calls.push('kept layout');
    });
    queueNodeDemand(kept, DemandPhase.Binding, cancelled);
    queueNodeDemand(destroyed, DemandPhase.Layout, () => {
      calls.push('destroyed');
    });
    second.addChild(moved);
    destroyed.destroy();
    cancelNodeDemand(kept, DemandPhase.Binding, cancelled);
    synchronizeNode(first, true);
    expect(calls).toEqual(['kept layout']);
    synchronizeNode(second);
    expect(calls).toEqual(['kept layout', 'moved binding', 'moved layout']);
    synchronizeNode(second, true);
    expect(calls).toEqual(['kept layout', 'moved binding', 'moved layout', 'moved paint']);
    first.destroy();
    second.destroy();
  });

  test('keeps new work queued during traversal and retries failed work', () => {
    const root = new Container();
    const child = new Container();
    root.addChild(child);
    const calls: string[] = [];
    let fail = true;
    queueNodeDemand(child, DemandPhase.Binding, () => {
      calls.push('binding');

      if (fail) {
        fail = false;

        throw new Error('retry');
      }

      queueNodeDemand(root, DemandPhase.Layout, () => {
        calls.push('layout');
      });
    });
    expect(() => synchronizeNode(root)).toThrow('retry');
    synchronizeNode(root);
    expect(calls).toEqual(['binding', 'binding', 'layout']);
    synchronizeNode(root, true);
    expect(calls).toHaveLength(3);
    root.destroy();
  });
});
