import { Time } from '@codexo/exojs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GridSpace } from '../../../src/navigation/2d/spaces/GridSpace';
import { createNavigationHarness } from './navigationHarness';

type Harness = Awaited<ReturnType<typeof createNavigationHarness>>;
const harnesses: Harness[] = [];

const setup = async (): Promise<Harness> => {
  const harness = await createNavigationHarness(1);
  harnesses.push(harness);

  return harness;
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

describe.each(['arrived', 'unreachable'] as const)('navigation query recovery after %s', previousStatus => {
  it.each([true, false])('preserves the current move command (scheduled=%s)', async scheduled => {
    const { scheduler, pathfinder, addAgent, frame } = await setup();
    const space = new GridSpace(30, 1);

    if (previousStatus === 'unreachable') {
      space.setCost(10, 0, 0);
    }

    const { agent, node, movement } = addAgent(undefined, {
      space,
      scheduler: scheduled ? scheduler : undefined,
      repathInterval: Time.seconds(0.1),
    });

    agent.moveTo({ x: previousStatus === 'arrived' ? 0.5 : 29.5, y: 0.5 });
    frame(2);
    expect(agent.status).toBe(previousStatus);
    expect(agent.path?.revision).toBe(space.revision);
    const previousPath = agent.path;
    const previousMoves = movement.moves;
    const previousX = node.x;
    const failure = new Error('transient navigation query failure');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      throw failure;
    });
    const goalX = previousStatus === 'arrived' ? 29.5 : 5.5;

    agent.moveTo({ x: goalX, y: 0.5 });
    expectSameFailure(frame, failure);
    expect(searches).toHaveBeenCalledTimes(1);
    expect(agent.path).toBe(previousPath);
    expect(agent.planning).toBe(false);

    if (scheduled) {
      expect(scheduler.stats).toMatchObject({ queriesThisStep: 1, completed: 1, queued: 0, expandedNodesThisStep: 0 });
    }

    // Twenty automatic repath intervals must not strand an explicit command.
    frame(120);
    expect(searches).toHaveBeenCalledTimes(2);
    expect(node.x).toBeGreaterThan(previousX);
    expect(movement.moves).toBeGreaterThan(previousMoves);
    expect(agent.path).not.toBe(previousPath);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: goalX, y: 0.5 });
  });
});

describe('scheduled navigation query failure lifecycle', () => {
  it('retains an explicit repath even when the current route is already at its destination', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup();
    const { agent } = addAgent();
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    expect(agent.status).toBe('arrived');
    const previousPath = agent.path;
    const failure = new Error('repath failed');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      throw failure;
    });

    agent.repath();
    expectSameFailure(frame, failure);
    frame(2);

    expect(searches).toHaveBeenCalledTimes(2);
    expect(scheduler.stats.completed).toBe(2);
    expect(agent.path).not.toBe(previousPath);
    expect(agent.status).toBe('arrived');
    expect(agent.planning).toBe(false);
  });

  it('requeues only in the next component phase, behind agents already waiting', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup();
    const first = addAgent();
    first.agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const second = addAgent({ x: 1.5, y: 0.5 });
    const third = addAgent({ x: 2.5, y: 0.5 });
    const failure = new Error('first query failed');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      throw failure;
    });

    for (const { agent } of [first, second, third]) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    expectSameFailure(frame, failure);
    expect(scheduler.stats).toMatchObject({ queued: 2, completed: 1, queriesThisStep: 1, expandedNodesThisStep: 0 });
    expect(first.agent.planning).toBe(false);
    frame();
    expect(scheduler.stats).toMatchObject({ queued: 2, completed: 2, queriesThisStep: 1 });
    expect(first.agent.planning).toBe(true);
    frame();
    expect(scheduler.stats).toMatchObject({ queued: 1, completed: 3, queriesThisStep: 1 });
    expect(second.movement.moves).toBe(1);
    frame();
    expect(scheduler.stats).toMatchObject({ queued: 0, completed: 4, queriesThisStep: 1 });
    expect(first.movement.moves).toBe(0);
    expect(searches.mock.calls.map(call => call[1])).toEqual([0.5, 1.5, 2.5, 0.5]);
    frame();
    expect(first.movement.moves).toBe(1);
  });

  it('keeps repeated failures at the FIFO tail and consumes one allowance on every attempt', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup();
    const actors = [0.5, 1.5, 2.5].map(x => addAgent({ x, y: 0.5 }));

    for (const { agent, node } of actors) {
      agent.moveTo(node);
    }

    frame(4);
    expect(actors.every(({ agent }) => agent.status === 'arrived')).toBe(true);
    const failure = new Error('persistent query failure');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementation(() => {
      throw failure;
    });

    for (const { agent } of actors) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    for (let attempt = 0; attempt < 9; attempt++) {
      expectSameFailure(frame, failure);
      expect(scheduler.stats).toMatchObject({ queued: 2, completed: 3, queriesThisStep: 1, expandedNodesThisStep: 0 });
    }

    expect(searches.mock.calls.map(call => call[1])).toEqual([0.5, 1.5, 2.5, 0.5, 1.5, 2.5, 0.5, 1.5, 2.5]);
    expect(actors.every(({ movement }) => movement.moves === 0)).toBe(true);
  });

  it.each(['stop', 'disable', 'detach', 'destroy', 'remove-scheduler', 'destroy-scheduler'] as const)(
    'does not revive a failed request after its query hook performs %s',
    async action => {
      const { scene, scheduler, pathfinder, addAgent, frame } = await setup();
      const { agent, node, movement } = addAgent();
      agent.moveTo({ x: 0.5, y: 0.5 });
      frame(2);
      const failure = new Error('cancelled query failed');
      const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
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

      agent.moveTo({ x: 29.5, y: 0.5 });
      expectSameFailure(frame, failure);
      expect(scheduler.stats).toMatchObject({ queued: 0, completed: 1, queriesThisStep: 1 });
      frame(120);
      expect(searches).toHaveBeenCalledTimes(1);
      expect(agent.planning).toBe(false);
      expect(scheduler.stats.queued).toBe(0);
      expect(movement.moves).toBe(0);
    },
  );

  it('keeps a superseding goal requested from the failed query hook', async () => {
    const { pathfinder, addAgent, frame } = await setup();
    const { agent, movement } = addAgent();
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const failure = new Error('superseded query failed');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      agent.moveTo({ x: 5.5, y: 0.5 });

      throw failure;
    });

    agent.moveTo({ x: 29.5, y: 0.5 });
    expectSameFailure(frame, failure);
    frame(2);

    expect(searches.mock.calls.map(call => call.slice(3, 5))).toEqual([
      [29.5, 0.5],
      [5.5, 0.5],
    ]);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 5.5, y: 0.5 });
    expect(movement.moves).toBe(1);
  });

  it('does not rearm the old request when its query hook resumes an already reusable route', async () => {
    const { pathfinder, addAgent, frame } = await setup();
    const { agent, node } = addAgent();
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const previousPath = agent.path;
    const failure = new Error('obsolete query failed');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      agent.moveTo({ x: 0.75, y: 0.5 });

      throw failure;
    });

    agent.moveTo({ x: 29.5, y: 0.5 });
    expectSameFailure(frame, failure);
    frame(120);

    expect(searches).toHaveBeenCalledTimes(1);
    expect(agent.path).toBe(previousPath);
    expect(node.x).toBeCloseTo(0.75, 10);
    expect(agent.status).toBe('arrived');
  });

  it('uses a fresh lifecycle and start node when a throwing query disables and re-enables its agent', async () => {
    const { pathfinder, addAgent, frame } = await setup();
    const { agent, node, movement } = addAgent();
    agent.moveTo({ x: 0.5, y: 0.5 });
    frame(2);
    const failure = new Error('old activation query failed');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      agent.enabled = false;
      node.setPosition(5.5, 3.5);
      agent.enabled = true;

      throw failure;
    });

    agent.moveTo({ x: 29.5, y: 0.5 });
    expectSameFailure(frame, failure);
    expect(agent.path).toBeNull();
    frame();
    expect(searches).toHaveBeenCalledTimes(2);
    expect(searches.mock.calls[1]!.slice(1, 5)).toEqual([5.5, 3.5, 29.5, 0.5]);
    expect(movement.moves).toBe(0);
    frame();
    expect(agent.path?.points[0]).toMatchObject({ x: 5.5, y: 3.5 });
    expect(movement.moves).toBe(1);
  });
});
