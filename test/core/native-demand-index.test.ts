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

  test('does not prepare a child moved out of the requested root by an earlier callback', () => {
    const first = new Container();
    const second = new Container();
    const mover = new Container();
    const moved = new Container();
    first.addChild(mover, moved);
    let runs = 0;
    queueNodeDemand(mover, DemandPhase.Binding, () => {
      second.addChild(moved);
    });
    queueNodeDemand(moved, DemandPhase.Binding, () => {
      runs++;
    });
    synchronizeNode(first);
    expect(runs).toBe(0);
    synchronizeNode(second);
    expect(runs).toBe(1);
    first.destroy();
    second.destroy();
  });

  test('pending work in an unrelated tree costs one parent walk and no preparation', () => {
    const busy = new Container();
    const busyChild = new Container();
    busy.addChild(busyChild);
    const idle = new Container();
    const chain = Array.from({ length: 32 }, () => new CountedParentReads());
    idle.addChild(chain[0]!);

    for (let index = 1; index < chain.length; index++) {
      chain[index - 1]!.addChild(chain[index]!);
    }

    let ran = 0;

    const task = (): void => {
      ran++;
    };

    queueNodeDemand(busyChild, DemandPhase.Binding, task);
    queueNodeDemand(busyChild, DemandPhase.Layout, task);

    for (const node of chain) {
      node.parentReads = 0;
    }

    const leaf = chain.at(-1)!;
    void leaf.x;
    void leaf.getGlobalTransform();
    synchronizeNode(leaf, true);

    // One root walk per read; the old path walked the chain at least twice per read.
    expect(chain.reduce((total, node) => total + node.parentReads, 0)).toBeLessThanOrEqual(chain.length * 3);
    expect(ran).toBe(0);
    synchronizeNode(busy);
    expect(ran).toBe(2);
    busy.destroy();
    idle.destroy();
  });

  test('a pending ancestor binding still runs before a descendant read', () => {
    const root = new Container();
    const middle = new Container();
    const leaf = new Container();
    root.addChild(middle);
    middle.addChild(leaf);
    const calls: string[] = [];

    queueNodeDemand(root, DemandPhase.Binding, () => {
      calls.push('root');
    });
    queueNodeDemand(middle, DemandPhase.Binding, () => {
      calls.push('middle');
      leaf.x = 7;
    });

    expect(leaf.x).toBe(7);
    expect(calls).toEqual(['root', 'middle']);
    root.destroy();
  });

  test.each([DemandPhase.Binding, DemandPhase.Layout, DemandPhase.Paint])('diagnoses a requeued descendant in phase %s', phase => {
    const root = new Container();
    const child = new Container();
    root.addChild(child);
    let runs = 0;

    const repeat = (): void => {
      runs++;
      queueNodeDemand(child, phase, repeat);
    };

    queueNodeDemand(child, phase, repeat);
    expect(() => synchronizeNode(root, true)).toThrow('did not stabilize after 100 rounds');
    expect(runs).toBe(100);
    root.destroy();
  });
});
