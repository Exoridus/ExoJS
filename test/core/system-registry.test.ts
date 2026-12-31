import { logger, LogSeverity } from '#core/Logger';
import type { System } from '#core/System';
import { SystemRegistry } from '#core/SystemRegistry';
import { Time } from '#core/units';

// Direct SystemRegistry tests - order/before/after ordering in isolation,
// without going through Scene/Application wiring (see scene-systems.test.ts
// for the Scene-level integration).

const makeSystem = (log: string[], name: string, order?: number): System => ({
  ...(order !== undefined && { order }),
  update: (): void => {
    log.push(name);
  },
});

const tick = (registry: SystemRegistry): void => {
  registry._beginFrame();
  registry._update(Time.toSeconds(Time.milliseconds(16)));
  registry._endFrame();
};

describe('SystemRegistry ordering — order/sequence baseline (regression)', () => {
  test('systems tick in ascending order; equal order keeps registration order', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];

    registry.add(makeSystem(log, 'c', 30));
    registry.add(makeSystem(log, 'a', 10));
    registry.add(makeSystem(log, 'b', 20));

    tick(registry);

    expect(log).toEqual(['a', 'b', 'c']);
  });
});

describe('SystemRegistry ordering — before/after', () => {
  test('before pulls a system ahead of its target regardless of order', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];

    const c = registry.add(makeSystem(log, 'c', 10));

    registry.add(makeSystem(log, 'a', 999), { before: [c] });

    tick(registry);

    expect(log).toEqual(['a', 'c']);
  });

  test('after pushes a system behind its target regardless of order', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];

    const a = registry.add(makeSystem(log, 'a', 999));

    registry.add(makeSystem(log, 'c', 10), { after: [a] });

    tick(registry);

    expect(log).toEqual(['a', 'c']);
  });

  test('two systems both declaring before the same target, all tied on order, keep registration order', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];

    const c = registry.add(makeSystem(log, 'c', 100));

    registry.add(makeSystem(log, 'a', 100), { before: [c] });
    registry.add(makeSystem(log, 'b', 100), { before: [c] });

    tick(registry);

    expect(log).toEqual(['a', 'b', 'c']);
  });

  test('a before/after constraint referencing a system outside this phase list is a silent no-op', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];
    const drawOnlySystem: System = { draw: (): void => {} };

    registry.add(makeSystem(log, 'c', 10));
    // 'a' declares before:[drawOnlySystem], but drawOnlySystem never enters the
    // update list - the constraint must not affect update-phase ordering.
    registry.add(makeSystem(log, 'a', 20), { before: [drawOnlySystem] });

    tick(registry);

    expect(log).toEqual(['c', 'a']);
  });

  test('a cycle throws a clear error naming the participating systems', () => {
    const registry = new SystemRegistry();

    class CycleSystemA {
      public update(): void {
        /* no-op */
      }
    }
    class CycleSystemB {
      public update(): void {
        /* no-op */
      }
    }

    const a = new CycleSystemA();
    const b = new CycleSystemB();

    registry.add(a, { before: [b] });

    expect(() => registry.add(b, { before: [a] })).toThrow(/CycleSystemA/);
    expect(registry.has(b)).toBe(false);
    expect(registry.size).toBe(1);
    expect(() => tick(registry)).not.toThrow();
  });

  test('a cycle closed by an add buffered during a frame is rejected without losing the other adds of that frame', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];
    const a = makeSystem(log, 'a');
    const b = makeSystem(log, 'b');
    const ok = makeSystem(log, 'ok');

    registry.add(a, { before: [b] });

    registry._beginFrame();
    registry.add(b, { before: [a] });
    registry.add(ok);

    expect(() => registry._endFrame()).toThrow(/cycle/);
    expect(registry.has(b)).toBe(false);
    expect(registry.has(ok)).toBe(true);

    registry.add(b);
    tick(registry);

    expect(log).toEqual(['a', 'ok', 'b']);
  });

  test.each(['add-first', 'remove-first'] as const)('ignores an inactive cycle target at the frame boundary (%s)', mutationOrder => {
    const registry = new SystemRegistry();
    const log: string[] = [];
    const a = makeSystem(log, 'a');
    const b = makeSystem(log, 'b');
    const removed: System[] = [];

    registry.onRemove.add(system => removed.push(system));
    registry.add(a, { before: [b] });
    registry._beginFrame();

    if (mutationOrder === 'add-first') {
      registry.add(b, { before: [a] });
      registry.remove(a);
    } else {
      registry.remove(a);
      registry.add(b, { before: [a] });
    }

    expect(registry.has(a)).toBe(false);
    expect(() => registry._endFrame()).not.toThrow();
    expect(registry.has(b)).toBe(true);
    expect(registry.size).toBe(1);
    expect(removed).toEqual([a]);

    tick(registry);

    expect(log).toEqual(['b']);
  });
});

describe('SystemRegistry.destroy() — a throwing system cannot strand the rest', () => {
  test('every remaining system is destroyed even when an earlier one throws', () => {
    const registry = new SystemRegistry();
    const destroyed: string[] = [];

    // Reverse registration order, so the thrower sits between two survivors.
    registry.add({ update: (): void => {}, destroy: (): void => void destroyed.push('first') });
    registry.add({
      update: (): void => {},
      destroy: (): never => {
        throw new Error('extension system blew up');
      },
    });
    registry.add({ update: (): void => {}, destroy: (): void => void destroyed.push('last') });

    registry.destroy();

    expect(destroyed).toEqual(['last', 'first']);
  });

  test('a system removed by an earlier destroy() is not destroyed afterwards', () => {
    const registry = new SystemRegistry();
    const destroyed: string[] = [];
    const removed: System = { update: (): void => {}, destroy: (): void => void destroyed.push('removed') };

    registry.add(removed);
    registry.add({
      update: (): void => {},
      destroy: (): void => {
        destroyed.push('remover');
        registry.remove(removed);
      },
    });

    registry.destroy();

    expect(destroyed).toEqual(['remover']);
  });

  test('the clear-and-reset tail still runs, so the registry does not stay live', () => {
    const registry = new SystemRegistry();
    const survivor = { update: (): void => {} };

    registry.add({
      update: (): void => {},
      destroy: (): never => {
        throw new Error('extension system blew up');
      },
    });
    registry.add(survivor);
    registry.onRemove.add(() => {});

    registry.destroy();

    expect(registry.size).toBe(0);
    expect(registry.has(survivor)).toBe(false);
    expect(registry.onRemove.count).toBe(0);
  });

  test('destroy() does not propagate a system failure to its caller', () => {
    const registry = new SystemRegistry();

    registry.add({
      update: (): void => {},
      destroy: (): never => {
        throw new Error('extension system blew up');
      },
    });

    expect(() => registry.destroy()).not.toThrow();
  });
  test('the swallowed failure is reported through the logger, not lost', () => {
    const registry = new SystemRegistry();
    const reported: string[] = [];
    const removeSink = logger.addSink(entry => {
      if (entry.severity === LogSeverity.Error) {
        reported.push(entry.message);
      }
    });

    registry.add({
      update: (): void => {},
      destroy: (): never => {
        throw new Error('extension system blew up');
      },
    });

    try {
      registry.destroy();
    } finally {
      removeSink();
      logger._resetOnce();
    }

    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatch(/SystemRegistry\.destroy\(\)/);
  });
});

describe('SystemRegistry frame-scoped mutations', () => {
  test('re-adding a system removed earlier in the same frame keeps it registered', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];
    const system = makeSystem(log, 'a');

    registry.add(system);
    tick(registry);

    registry._beginFrame();
    expect(registry.remove(system)).toBe(true);
    registry.add(system);
    registry._endFrame();

    // The queued removal drains at the frame boundary, so a re-add that
    // resolved to add()'s duplicate no-op left nothing behind at all.
    expect(registry.has(system)).toBe(true);

    tick(registry);

    expect(log).toEqual(['a', 'a']);
  });

  test('a re-add inside the same frame takes the order the new call asks for', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];
    const first = makeSystem(log, 'first', 10);
    const second = makeSystem(log, 'second', 20);

    registry.add(first);
    registry.add(second);
    tick(registry);

    registry._beginFrame();
    registry.remove(first);
    registry.add(first, { order: 30 });
    registry._endFrame();

    log.length = 0;
    tick(registry);

    expect(log).toEqual(['second', 'first']);
  });

  test('remove() reports false for a buffered add that was never registered', () => {
    const registry = new SystemRegistry();
    const system = makeSystem([], 'a');

    registry._beginFrame();
    registry.add(system);

    // has() already answers false for it, so a `true` here would contradict
    // remove()'s own "true if it was registered".
    expect(registry.has(system)).toBe(false);
    expect(registry.remove(system)).toBe(false);

    registry._endFrame();

    expect(registry.has(system)).toBe(false);
  });
});

describe('SystemRegistry._halt', () => {
  test('ends the pass in progress after the running system and keeps every later pass empty', () => {
    const registry = new SystemRegistry();
    const log: string[] = [];

    registry.add({
      update: (): void => {
        log.push('first');
        registry._halt();
      },
    });
    registry.add(makeSystem(log, 'second'));

    tick(registry);
    tick(registry);

    expect(log).toEqual(['first']);
    expect(registry.size).toBe(2);
  });
});

describe('SystemRegistry - one registry per system', () => {
  const warnings = (run: () => void): string[] => {
    const reported: string[] = [];
    const removeSink = logger.addSink(entry => {
      if (entry.severity === LogSeverity.Warning) {
        reported.push(entry.message);
      }
    });

    try {
      run();
    } finally {
      removeSink();
    }

    return reported;
  };

  test('rejects a system entering a second registry while the first still owns it', () => {
    const first = new SystemRegistry();
    const second = new SystemRegistry();
    const system = makeSystem([], 'shared');

    first.add(system);

    expect(() => second.add(system)).toThrow(/another system registry/);
    expect(first.has(system)).toBe(true);
    expect(second.has(system)).toBe(false);
  });

  test('stays quiet when a system is moved: removed from one registry, then added to another', () => {
    const first = new SystemRegistry();
    const second = new SystemRegistry();
    const system = makeSystem([], 'moved');

    const reported = warnings(() => {
      first.add(system);
      first._beginFrame();
      first.remove(system);
      second.add(system);
      first._endFrame();
    });

    expect(reported).toEqual([]);
    expect(first.has(system)).toBe(false);
    expect(second.has(system)).toBe(true);
  });
});

test('nested registry destruction from a system cannot destroy a member twice', () => {
  const registry = new SystemRegistry();
  const calls: string[] = [];
  registry.add({
    update() {},
    destroy: () => {
      calls.push('first');
    },
  });
  registry.add({
    update() {},
    destroy() {
      calls.push('last');

      if (calls.length === 1) {
        registry.destroy();
      }
    },
  });
  registry.destroy();
  expect(calls).toEqual(['last', 'first']);
});

test('registration during or after shutdown cannot enable an orphan system', () => {
  const registry = new SystemRegistry();
  const enable = vi.fn();
  const late = { update() {}, onEnable: enable };
  registry.add({
    update() {},
    destroy: () => {
      registry.add(late);
    },
  });
  const errors: unknown[] = [];
  registry._destroy(error => errors.push(error));
  expect(enable).not.toHaveBeenCalled();
  expect(errors).toHaveLength(1);
  expect(() => registry.add(late)).toThrow(/destroyed/);
  const other = new SystemRegistry();
  other.add(late);
  expect(enable).toHaveBeenCalledOnce();
  other.destroy();
});

test('a transfer cannot attach after the old owner closed the destination in onDetach', () => {
  const source = new SystemRegistry();
  const destination = new SystemRegistry();
  const system = source.add({ update() {}, onDetach: () => destination.destroy() });
  source._beginFrame();
  source.remove(system);
  expect(() => destination.add(system)).toThrow(/destroyed/);
  source._endFrame();
  expect(destination.has(system)).toBe(false);
  const other = new SystemRegistry();
  other.add(system);
  other.destroy();
});
