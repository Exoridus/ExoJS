import { Time } from '@codexo/exojs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GridSpace } from '../../../src/navigation/2d/spaces/GridSpace';
import { createNavigationHarness } from './navigationHarness';

type Harness = Awaited<ReturnType<typeof createNavigationHarness>>;
const harnesses: Harness[] = [];
class BeforeNavigationQueries {
  public next: (() => void) | null = null;

  public fixedUpdate(): void {
    const action = this.next;
    this.next = null;
    action?.();
  }
}
afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.director._dispose();
  }

  vi.restoreAllMocks();
});

const setup = async (previous: 'arrived' | 'unreachable', scheduled = true) => {
  const harness = await createNavigationHarness(1, false);
  harnesses.push(harness);
  const before = harness.scene.systems.add(new BeforeNavigationQueries());
  harness.scene.systems.add(harness.scheduler);
  const space = new GridSpace(30, 1);

  if (previous === 'unreachable') {
    space.setCost(10, 0, 0);
  }

  const actor = harness.addAgent(undefined, {
    space,
    scheduler: scheduled ? harness.scheduler : null,
    repathInterval: Time.seconds(60),
  });
  actor.agent.moveTo({ x: previous === 'arrived' ? 0.5 : 29.5, y: 0.5 });
  harness.frame(2);
  expect(actor.agent.status).toBe(previous);

  return { ...harness, ...actor, space, before };
};

describe.each(['arrived', 'unreachable'] as const)('scheduled completion callbacks after %s', previous => {
  it('preserves a newer command issued by a successful preparation lookup', async () => {
    const { agent, node, space, pathfinder, before, frame } = await setup(previous);
    const original = space.pointToNode.bind(space);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    agent.moveTo({ x: 8.5, y: 0.5 });

    before.next = () => {
      vi.spyOn(space, 'pointToNode').mockImplementationOnce((x, y) => {
        agent.moveTo({ x: 5.5, y: 0.5 });

        return original(x, y);
      });
    };

    frame();
    expect(agent.destination).toMatchObject({ x: 5.5, y: 0.5 });
    frame(120);
    expect(searches.mock.calls.some(call => call[3] === 5.5)).toBe(true);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    expect(node.x).toBeGreaterThan(0.5);
  });

  it('recovers after a transient completed-result validation lookup failure', async () => {
    const { agent, node, movement, space, frame } = await setup(previous);
    const priorPath = agent.path;
    agent.moveTo({ x: 5.5, y: 0.5 });
    frame();
    expect(agent.planning).toBe(true);
    const failure = new Error('completed result validation failed');
    vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
      throw failure;
    });
    let caught: unknown;

    try {
      frame();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(failure);
    frame(120);
    expect(agent.path).not.toBe(priorPath);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    expect(movement.moves).toBeGreaterThan(0);
    expect(node.x).toBeGreaterThan(0.5);
  });

  it('retains the native unscheduled result-validation retry control', async () => {
    const { agent, node, movement, space, pathfinder, frame } = await setup(previous, false);
    const findPathBetween = pathfinder.findPathBetween.bind(pathfinder);
    const failure = new Error('synchronous result application failed');
    agent.moveTo({ x: 5.5, y: 0.5 });
    vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce((...args) => {
      const result = findPathBetween(...args);
      vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
        throw failure;
      });

      return result;
    });
    let caught: unknown;

    try {
      frame();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(failure);
    frame(120);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    expect(movement.moves).toBeGreaterThan(0);
    expect(node.x).toBeGreaterThan(0.5);
  });
});

describe('scheduled publication ownership', () => {
  it.each(['goal', 'position', 'target', 'revision', 'result revision'] as const)(
    'preserves a replacement command from a successful %s callback',
    async boundary => {
      const { agent, node, space, pathfinder, before, frame } = await setup('arrived');
      const originalLookup = space.pointToNode.bind(space);
      const originalSearch = pathfinder.findPathBetween.bind(pathfinder);
      const searches = vi.spyOn(pathfinder, 'findPathBetween');
      const target = {
        get x() {
          return 8.5;
        },
        get y() {
          return 0.5;
        },
      };

      if (boundary === 'target') {
        agent.follow(target);
      } else {
        agent.moveTo({ x: 8.5, y: 0.5 });
      }

      const replace = () => agent.moveTo({ x: 5.5, y: 0.5 });

      before.next = () => {
        if (boundary === 'goal') {
          vi.spyOn(space, 'pointToNode').mockImplementationOnce((x, y) => {
            replace();

            return originalLookup(x, y);
          });
        } else if (boundary === 'position') {
          const x = node.x;
          vi.spyOn(node, 'x', 'get').mockImplementationOnce(() => {
            replace();

            return x;
          });
        } else if (boundary === 'target') {
          vi.spyOn(target, 'x', 'get').mockImplementationOnce(() => {
            replace();

            return 8.5;
          });
        } else if (boundary === 'revision') {
          const revision = space.revision;
          vi.spyOn(space, 'revision', 'get').mockImplementationOnce(() => {
            replace();

            return revision;
          });
        } else {
          searches.mockImplementationOnce((...args) => {
            const result = originalSearch(...args);
            const revision = space.revision;
            vi.spyOn(space, 'revision', 'get').mockImplementationOnce(() => {
              replace();

              return revision;
            });

            return result;
          });
        }
      };

      frame();
      expect(agent.destination).toMatchObject({ x: 5.5, y: 0.5 });
      frame(120);
      expect(searches.mock.calls.some(call => call[3] === 5.5)).toBe(true);
      expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
      expect(node.x).toBeGreaterThan(0.5);
    },
  );

  it.each(['preparation', 'consumption'] as const)('preserves disable/re-enable during %s', async phase => {
    const { agent, node, space, pathfinder, before, frame } = await setup('arrived');
    const lookup = space.pointToNode.bind(space);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    agent.moveTo({ x: 8.5, y: 0.5 });
    const arm = () =>
      vi.spyOn(space, 'pointToNode').mockImplementationOnce((x, y) => {
        agent.enabled = false;
        node.setPosition(3.5, 0.5);
        agent.enabled = true;

        return lookup(x, y);
      });

    if (phase === 'preparation') {
      before.next = arm;
    } else {
      frame();
      arm();
    }

    frame();
    frame(120);
    expect(searches.mock.calls.some(call => call[1] === 3.5 && call[3] === 8.5)).toBe(true);
    expect(agent.path?.points[0]).toMatchObject({ x: 3.5, y: 0.5 });
    expect(node.x).toBeGreaterThan(3.5);
  });

  it.each(['stop', 'disable', 'detach', 'destroy'] as const)('does not revive %s during failed consumption', async action => {
    const { agent, node, movement, space, frame } = await setup('arrived');
    agent.moveTo({ x: 5.5, y: 0.5 });
    frame();
    const failure = new Error('cancelled consumption');
    vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
      if (action === 'stop') {
        agent.stop();
      } else if (action === 'disable') {
        agent.enabled = false;
      } else if (action === 'detach') {
        node.removeComponent(agent);
      } else {
        node.destroy();
      }

      throw failure;
    });
    expect(() => frame()).toThrow(failure);
    frame(120);
    expect(agent.planning).toBe(false);
    expect(movement.moves).toBe(0);
  });

  it('keeps a newer command when completed-result validation throws', async () => {
    const { agent, space, frame } = await setup('arrived');
    agent.moveTo({ x: 8.5, y: 0.5 });
    frame();
    const failure = new Error('superseded consumption');
    vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
      agent.moveTo({ x: 5.5, y: 0.5 });

      throw failure;
    });
    expect(() => frame()).toThrow(failure);
    frame(120);
    expect(agent.destination).toMatchObject({ x: 5.5, y: 0.5 });
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
  });

  it('publishes no partial route when application validation fails', async () => {
    const { agent, space, frame } = await setup('arrived');
    const previous = agent.path;
    const lookup = space.pointToNode.bind(space);
    agent.moveTo({ x: 5.5, y: 0.5 });
    frame();
    const failure = new Error('application validation');
    vi.spyOn(space, 'pointToNode')
      .mockImplementationOnce(lookup)
      .mockImplementationOnce(lookup)
      .mockImplementationOnce(() => {
        throw failure;
      });
    expect(() => frame()).toThrow(failure);
    expect(agent.path).toBe(previous);
    frame(120);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
  });

  it('does not retry an already published route after a status listener fails', async () => {
    const { agent, pathfinder, frame } = await setup('unreachable');
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    agent.moveTo({ x: 5.5, y: 0.5 });
    frame();
    const failure = new Error('status listener');
    agent.onStatusChange.once(() => {
      throw failure;
    });
    expect(() => frame()).toThrow(failure);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    frame(10);
    expect(searches).toHaveBeenCalledTimes(1);
  });
});
