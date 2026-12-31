import { GridSpace } from '@codexo/exojs/navigation';
import { describe, expect, it, vi } from 'vitest';

import { createNavigationHarness, NAVIGATION_STEP } from './navigationHarness';

const start = { x: 72, y: 8 };
const first = { x: 104, y: 8 };
const replacement = { x: 24, y: 8 };

const setup = async (scheduled = false) => {
  const { addAgent, frame, pathfinder, scheduler } = await createNavigationHarness();
  const space = new GridSpace(8, 1, { cellSize: 16 });
  const actor = addAgent(start, { space, scheduler: scheduled ? scheduler : null });
  const search = pathfinder.findPathBetween.bind(pathfinder);
  const searches = vi.spyOn(pathfinder, 'findPathBetween');

  return { ...actor, frame, scheduler, search, searches };
};

describe('route command ownership', () => {
  it.each([false, true])('discards a stopped query without losing its scheduler charge (scheduled %s)', async scheduled => {
    const { agent, movement, frame, scheduler, searches, search } = await setup(scheduled);
    let expanded = 0;
    searches.mockImplementationOnce((...args) => {
      const result = search(...args);
      expanded = result.expandedNodes;
      agent.stop();

      return result;
    });

    agent.moveTo(first);
    frame();

    if (scheduled) {
      expect(expanded).toBeGreaterThan(0);
      expect(scheduler.stats.expandedNodesThisStep).toBe(expanded);
    }

    expect(agent.status).toBe('idle');
    expect(agent.destination).toBeNull();
    expect(agent.path).toBeNull();
    expect(movement.moves).toBe(0);
  });

  it.each([false, true])('defers a redirect until the next fixed step (existing path %s)', async previous => {
    const { agent, movement, node, frame, searches, search } = await setup();
    agent.moveTo(first);

    if (previous) {
      frame();
      agent.repath();
    }

    const before = movement.moves;
    const x = node.x;
    const path = agent.path;
    searches.mockImplementationOnce((...args) => {
      const result = search(...args);
      agent.moveTo(replacement);

      return result;
    });

    frame();
    expect(agent.destination?.x).toBe(replacement.x);
    expect(agent.path).toBe(path);
    expect(movement.moves).toBe(before);
    frame();
    expect(agent.path?.points.at(-1)?.x).toBe(replacement.x);
    expect(node.x).toBeLessThan(x);
  });

  it('rechecks ownership after reading the result', async () => {
    const { agent, movement, frame, searches, search } = await setup();
    searches.mockImplementationOnce((...args) => {
      const result = search(...args);

      return {
        ...result,
        get points() {
          agent.stop();

          return result.points;
        },
      };
    });

    agent.moveTo(first);
    frame();
    expect(agent.status).toBe('idle');
    expect(agent.path).toBeNull();
    expect(movement.moves).toBe(0);
  });

  it('discards steering when an arrival listener replaces the goal after displacement', async () => {
    const { node, agent, movement, frame } = await setup();
    agent.moveTo(start);
    frame();
    expect(agent.status).toBe('arrived');
    node.x = 70;
    agent.onStatusChange.once(status => {
      if (status === 'navigating') {
        agent.moveTo(replacement);
      }
    });
    frame();
    expect(movement.moves).toBe(0);
    frame();
    expect(node.x).toBeLessThan(70);
  });

  it('respects cancellation by a status listener', async () => {
    const { agent, movement, frame } = await setup();
    agent.onStatusChange.add(status => {
      if (status === 'navigating') {
        agent.stop();
      }
    });
    agent.moveTo(first);
    frame();
    expect(agent.status).toBe('idle');
    expect(agent.path).toBeNull();
    expect(movement.moves).toBe(0);
  });

  it('reuses a committed path for a destination in the same cell', async () => {
    const { agent, frame, searches } = await setup();
    agent.moveTo(first);
    frame();
    const path = agent.path;
    agent.moveTo({ x: first.x + 1, y: first.y });
    frame();
    expect(agent.path).toBe(path);
    expect(searches).toHaveBeenCalledTimes(1);
  });

  it('propagates stale failures without retrying the cancelled command', async () => {
    const { agent, frame, searches } = await setup();
    searches.mockImplementationOnce(() => {
      agent.stop();

      throw new Error('cancelled query failed');
    });
    agent.moveTo(first);
    expect(() => agent.fixedUpdate(NAVIGATION_STEP)).toThrow('cancelled query failed');
    frame();
    expect(searches).toHaveBeenCalledTimes(1);
    expect(agent.path).toBeNull();
  });
});
