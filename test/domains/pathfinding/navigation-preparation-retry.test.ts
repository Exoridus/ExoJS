import { Time } from '@codexo/exojs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GridSpace } from '../../../src/navigation/2d/spaces/GridSpace';
import { createNavigationHarness } from './navigationHarness';

type Harness = Awaited<ReturnType<typeof createNavigationHarness>>;
const harnesses: Harness[] = [];

class BeforeNavigationQueries {
  public next: (() => void) | null = null;

  public fixedUpdate(): void {
    const next = this.next;
    this.next = null;
    next?.();
  }
}

const setup = async () => {
  const harness = await createNavigationHarness(1, false);
  harnesses.push(harness);
  // Arm failures after native components enqueue, immediately before the
  // scheduler's native system phase. No internal agent methods are invoked.
  const beforeQueries = harness.scene.systems.add(new BeforeNavigationQueries());
  harness.scene.systems.add(harness.scheduler);

  return { ...harness, beforeQueries };
};

const expectSameFailure = (run: () => void, failure: Error): void => {
  let caught: unknown;

  try {
    run();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBe(failure);
};

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.director._dispose();
  }

  vi.restoreAllMocks();
});

const failurePoints = ['goal lookup', 'start lookup', 'position read', 'target read', 'revision read', 'result validation'] as const;

describe.each(['arrived', 'unreachable'] as const)('scheduled attempt callbacks after %s', previousStatus => {
  it.each(failurePoints)('retries the current command after a transient %s failure', async failurePoint => {
    const { scheduler, pathfinder, addAgent, beforeQueries, frame } = await setup();
    const space = new GridSpace(30, 1);

    if (previousStatus === 'unreachable') {
      space.setCost(10, 0, 0);
    }

    const { agent, node, movement } = addAgent(undefined, { space, repathInterval: Time.seconds(60) });
    agent.moveTo({ x: previousStatus === 'arrived' ? 0.5 : 29.5, y: 0.5 });
    frame(2);
    expect(agent.status).toBe(previousStatus);
    expect(agent.path?.revision).toBe(space.revision);
    const previousPath = agent.path;
    const failure = new Error(`transient ${failurePoint} failure`);
    const findPathBetween = pathfinder.findPathBetween.bind(pathfinder);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const target = {
      get x() {
        return 5.5;
      },
      get y() {
        return 0.5;
      },
    };
    let failures = 0;

    const fail = (): never => {
      failures++;

      throw failure;
    };

    if (failurePoint === 'target read') {
      agent.follow(target);
    } else {
      agent.moveTo({ x: 5.5, y: 0.5 });
    }

    beforeQueries.next = () => {
      if (failurePoint === 'goal lookup') {
        vi.spyOn(space, 'pointToNode').mockImplementationOnce(fail);
      } else if (failurePoint === 'start lookup') {
        const pointToNode = space.pointToNode.bind(space);
        vi.spyOn(space, 'pointToNode').mockImplementationOnce(pointToNode).mockImplementationOnce(fail);
      } else if (failurePoint === 'position read') {
        vi.spyOn(node, 'x', 'get').mockImplementationOnce(fail);
      } else if (failurePoint === 'target read') {
        vi.spyOn(target, 'x', 'get').mockImplementationOnce(fail);
      } else if (failurePoint === 'revision read') {
        vi.spyOn(space, 'revision', 'get').mockImplementationOnce(fail);
      } else {
        searches.mockImplementationOnce((...args) => {
          const result = findPathBetween(...args);
          vi.spyOn(space, 'revision', 'get').mockImplementationOnce(fail);

          return result;
        });
      }
    };

    expectSameFailure(frame, failure);
    expect(failures).toBe(1);
    const queriesBeforeFailure = failurePoint === 'result validation' ? 1 : 0;
    expect(searches).toHaveBeenCalledTimes(queriesBeforeFailure);
    expect(agent.path).toBe(previousPath);
    expect(agent.planning).toBe(false);
    expect(scheduler.stats).toMatchObject({ queued: 0, completed: 1, queriesThisStep: 1, expandedNodesThisStep: 0 });

    // Retry admission must not wait for the one-minute automatic repath timer.
    frame(2);
    expect(searches).toHaveBeenCalledTimes(queriesBeforeFailure + 1);
    expect(agent.path).not.toBe(previousPath);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    expect(scheduler.stats.completed).toBe(2);
    expect(movement.moves).toBe(1);
    expect(node.x).toBeGreaterThan(0.5);
  });
});

describe('scheduled attempt preparation lifecycle', () => {
  it('retries a nearest-node preparation failure for an out-of-space goal', async () => {
    const { scheduler, space, pathfinder, addAgent, beforeQueries, frame } = await setup();
    const { agent, movement } = addAgent(undefined, { search: { snapToNearest: true }, repathInterval: Time.seconds(60) });
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const failure = new Error('nearest-node preparation failed');
    agent.moveTo({ x: 5.5, y: -0.5 });

    beforeQueries.next = () => {
      vi.spyOn(space, 'nearestNode').mockImplementationOnce(() => {
        throw failure;
      });
    };

    expectSameFailure(frame, failure);
    expect(searches).not.toHaveBeenCalled();
    expect(scheduler.stats).toMatchObject({ completed: 1, queriesThisStep: 1, queued: 0 });
    frame(2);
    expect(searches).toHaveBeenCalledTimes(1);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    expect(agent.destination).toMatchObject({ x: 5.5, y: -0.5 });
    expect(movement.moves).toBe(1);
  });

  it('counts failed preparation as one attempt and retries behind the waiting agents', async () => {
    const { scheduler, space, pathfinder, addAgent, beforeQueries, frame } = await setup();
    const first = addAgent();
    first.agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const second = addAgent({ x: 1.5, y: 0.5 });
    const third = addAgent({ x: 2.5, y: 0.5 });
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const failure = new Error('first preparation failed');

    for (const { agent } of [first, second, third]) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    beforeQueries.next = () => {
      vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
        throw failure;
      });
    };

    expectSameFailure(frame, failure);
    expect(searches).not.toHaveBeenCalled();
    expect(scheduler.stats).toMatchObject({ queued: 2, completed: 1, queriesThisStep: 1, expandedNodesThisStep: 0 });
    frame();
    expect(first.agent.planning).toBe(true);
    expect(scheduler.stats).toMatchObject({ queued: 2, completed: 2, queriesThisStep: 1 });
    frame(2);
    expect(searches.mock.calls.map(call => call[1])).toEqual([1.5, 2.5, 0.5]);
    expect(scheduler.stats).toMatchObject({ queued: 0, completed: 4, queriesThisStep: 1 });
    expect(first.movement.moves).toBe(0);
    frame();
    expect(first.movement.moves).toBe(1);
  });

  it.each(['stop', 'disable', 'detach', 'destroy', 'remove-scheduler', 'destroy-scheduler'] as const)(
    'does not revive work when a throwing preparation callback performs %s',
    async action => {
      const { scene, scheduler, space, pathfinder, addAgent, beforeQueries, frame } = await setup();
      const { agent, node, movement } = addAgent();
      agent.moveTo({ x: 0.5, y: 0.5 });
      frame(2);
      const searches = vi.spyOn(pathfinder, 'findPathBetween');
      const failure = new Error('cancelled preparation failed');
      agent.moveTo({ x: 29.5, y: 0.5 });

      beforeQueries.next = () => {
        vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
          if (action === 'stop') {
            agent.stop();
          } else if (action === 'disable') {
            agent.enabled = false;
          } else if (action === 'detach') {
            node.removeComponent(agent);
          } else if (action === 'destroy') {
            node.destroy();
          } else if (action === 'remove-scheduler') {
            scene.systems.remove(scheduler);
          } else {
            scheduler.destroy();
          }

          throw failure;
        });
      };

      expectSameFailure(frame, failure);
      expect(scheduler.stats).toMatchObject({ queued: 0, completed: 1, queriesThisStep: 1 });
      frame(120);
      expect(searches).not.toHaveBeenCalled();
      expect(agent.planning).toBe(false);
      expect(movement.moves).toBe(0);
    },
  );

  it.each([5.5, 0.75])('preserves a replacement goal at x=%s from a throwing preparation callback', async replacementX => {
    const { space, pathfinder, addAgent, beforeQueries, frame } = await setup();
    const { agent, node } = addAgent();
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const previousPath = agent.path;
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const failure = new Error('superseded preparation failed');
    agent.moveTo({ x: 29.5, y: 0.5 });

    beforeQueries.next = () => {
      vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
        agent.moveTo({ x: replacementX, y: 0.5 });

        throw failure;
      });
    };

    expectSameFailure(frame, failure);
    frame(120);
    expect(agent.destination).toMatchObject({ x: replacementX, y: 0.5 });

    if (replacementX === 0.75) {
      expect(searches).not.toHaveBeenCalled();
      expect(agent.path).toBe(previousPath);
      expect(node.x).toBeCloseTo(replacementX, 10);
      expect(agent.status).toBe('arrived');
    } else {
      expect(searches).toHaveBeenCalledTimes(1);
      expect(searches.mock.calls[0]!.slice(3, 5)).toEqual([replacementX, 0.5]);
      expect(agent.path?.points.at(-1)).toMatchObject({ x: replacementX, y: 0.5 });
      expect(node.x).toBeGreaterThan(0.5);
    }
  });

  it('preserves a new activation and its updated position after a preparation callback throws', async () => {
    const { space, pathfinder, addAgent, beforeQueries, frame } = await setup();
    const { agent, node, movement } = addAgent();
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const failure = new Error('old activation preparation failed');
    agent.moveTo({ x: 29.5, y: 0.5 });

    beforeQueries.next = () => {
      vi.spyOn(space, 'pointToNode').mockImplementationOnce(() => {
        agent.enabled = false;
        node.setPosition(5.5, 3.5);
        agent.enabled = true;

        throw failure;
      });
    };

    expectSameFailure(frame, failure);
    expect(agent.path).toBeNull();
    frame();
    expect(searches).toHaveBeenCalledTimes(1);
    expect(searches.mock.calls[0]!.slice(1, 5)).toEqual([5.5, 3.5, 29.5, 0.5]);
    expect(movement.moves).toBe(0);
    frame();
    expect(agent.path?.points[0]).toMatchObject({ x: 5.5, y: 3.5 });
    expect(movement.moves).toBe(1);
  });
});
