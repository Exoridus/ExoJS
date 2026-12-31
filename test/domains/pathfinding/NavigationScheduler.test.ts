import { Time } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NavigationScheduler } from '../../../src/navigation/2d/agents/NavigationScheduler';
import { GridSpace } from '../../../src/navigation/2d/spaces/GridSpace';
import { WaypointGraph } from '../../../src/navigation/2d/spaces/WaypointGraph';
import { createNavigationHarness, NavigationTestScene, OtherNavigationTestScene } from './navigationHarness';

type Harness = Awaited<ReturnType<typeof createNavigationHarness>>;
const harnesses: Harness[] = [];

const setup = async (maxQueriesPerStep = 1, register = true): Promise<Harness> => {
  const harness = await createNavigationHarness(maxQueriesPerStep, register);

  harnesses.push(harness);

  return harness;
};

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.director._dispose();
  }
});

describe('NavigationScheduler', () => {
  it('rejects budgets that are not positive safe integers', () => {
    for (const maxQueriesPerStep of [0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => new NavigationScheduler({ maxQueriesPerStep })).toThrow(RangeError);
    }
  });

  it('discovers the scene scheduler and runs bounded queries before applying results in the next component phase', async () => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup(2);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const actors = Array.from({ length: 5 }, (_, index) => addAgent({ x: index + 0.5, y: 0.5 }, { scheduler: undefined }));

    expect(scene.systems.find(NavigationScheduler)).toBe(scheduler);
    expect(scheduler.available).toBe(true);
    expect(actors.every(({ agent }) => agent.scheduler === scheduler)).toBe(true);

    for (const { agent } of actors) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    expect(searches).not.toHaveBeenCalled();
    frame();
    expect(searches).toHaveBeenCalledTimes(2);
    expect(actors.every(({ movement, agent }) => movement.moves === 0 && agent.path === null && agent.planning)).toBe(true);
    expect(scheduler.stats).toMatchObject({ queued: 3, completed: 2, cancelled: 0, queriesThisStep: 2 });
    expect(scheduler.stats.expandedNodesThisStep).toBe(
      searches.mock.results[0]!.value.expandedNodes + searches.mock.results[1]!.value.expandedNodes,
    );

    frame();
    expect(actors.map(({ movement }) => movement.moves)).toEqual([1, 1, 0, 0, 0]);
    expect(actors.map(({ agent }) => agent.planning)).toEqual([false, false, true, true, true]);
    expect(scheduler.stats).toMatchObject({ queued: 1, completed: 4, queriesThisStep: 2 });
    frame();
    frame();
    expect(actors.every(({ movement }) => movement.moves > 0)).toBe(true);
    expect(scheduler.stats).toMatchObject({ queued: 0, completed: 5, queriesThisStep: 0, expandedNodesThisStep: 0 });
  });

  it('resets the allowance for each fixed step, including several in one rendered frame', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup(2);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');

    for (let index = 0; index < 7; index++) {
      addAgent().agent.moveTo({ x: 29.5, y: 0.5 });
    }

    frame(3);
    expect(searches).toHaveBeenCalledTimes(6);
    expect(scheduler.stats.queriesThisStep).toBe(2);
    expect(scheduler.stats.queued).toBe(1);
  });

  it('preserves FIFO positions when queued goals and revisions keep changing', async () => {
    const { scheduler, space, pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const actors = Array.from({ length: 6 }, (_, index) => addAgent({ x: index + 0.5, y: 0.5 }));

    for (let step = 0; step < actors.length; step++) {
      space.setCost(20, 3, 1 + step);

      for (const { agent } of actors) {
        agent.moveTo({ x: 29.5 - step, y: 0.5 });
      }

      frame();
      expect(scheduler.stats.queriesThisStep).toBe(1);
    }

    expect(searches.mock.calls.map(call => call[1])).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5]);
    expect(actors.every(({ movement }) => movement.moves === 0)).toBe(true);
  });

  it('coalesces repeated manual requests and reuses a completed result for the same goal node', async () => {
    const { pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const { agent, movement } = addAgent();

    agent.moveTo({ x: 29.2, y: 0.5 });
    agent.repath();
    agent.repath();
    frame();
    agent.moveTo({ x: 29.8, y: 0.5 });
    frame();

    expect(searches).toHaveBeenCalledTimes(1);
    expect(agent.planning).toBe(false);
    expect(movement.moves).toBe(1);
    expect(agent.destination?.x).toBe(29.8);
  });

  it('rejects a completed result superseded by a new destination', async () => {
    const { pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const { agent, movement } = addAgent();

    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    agent.moveTo({ x: 10.5, y: 3.5 });
    frame();
    expect(movement.moves).toBe(0);
    expect(agent.path).toBeNull();
    frame();

    expect(searches).toHaveBeenCalledTimes(2);
    expect(agent.path?.points.at(-1)).toMatchObject({ x: 10.5, y: 3.5 });
  });

  it('reads the latest followed target when servicing a queued request', async () => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const target = new Vector(29.5, 0.5);
    const first = addAgent();
    const second = addAgent();

    first.agent.follow(target);
    second.agent.follow(target);
    frame();
    scene.systems.add(
      {
        fixedUpdate: () => {
          target.set(14.5, 3.5);
        },
      },
      { order: -1 },
    );
    frame();

    expect(scheduler.stats.queriesThisStep).toBe(1);
    expect(searches.mock.calls[1]!.slice(3, 5)).toEqual([14.5, 3.5]);
  });

  it('puts explicit, moving-target, revision, partial-route and stalled replans through the same allowance', async () => {
    const { scheduler, space, pathfinder, addAgent, frame } = await setup(2);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const target = new Vector(25.5, 0.5);
    const manual = addAgent();
    const follower = addAgent({ x: 1.5, y: 0.5 }, { repathInterval: Time.seconds(0) });
    const revision = addAgent({ x: 2.5, y: 0.5 }, { repathInterval: Time.seconds(0) });
    const partial = addAgent({ x: 3.5, y: 0.5 }, { repathInterval: Time.seconds(0), search: { pruning: false, maxExpandedNodes: 3 } });
    const stalled = addAgent({ x: 4.5, y: 0.5 }, { repathInterval: Time.seconds(0) });

    partial.movement.maxSpeed = 120;
    stalled.movement.frozen = true;
    manual.agent.moveTo(target);
    follower.agent.follow(target);
    revision.agent.moveTo(target);
    partial.agent.moveTo(target);
    stalled.agent.moveTo(target);

    for (let step = 0; step < 20; step++) {
      const before = searches.mock.calls.length;

      if (step === 5) {
        manual.agent.repath();
        target.set(26.5, 0.5);
        space.setCost(20, 3, 2);
      }

      frame();
      expect(searches.mock.calls.length - before).toBeLessThanOrEqual(2);
      expect(scheduler.stats.queriesThisStep).toBe(searches.mock.calls.length - before);
    }

    expect(searches.mock.calls.filter(call => call[1] === 4.5).length).toBeGreaterThan(1);
    expect(partial.node.x).toBeGreaterThan(3.5);
    expect(searches.mock.calls.some(call => call[3] === 26.5)).toBe(true);
    expect(manual.agent.path?.revision).toBe(space.revision);
    expect(revision.agent.path?.revision).toBe(space.revision);
  });

  it('stops an unknown route immediately and rejects results from an older revision', async () => {
    const { addAgent, frame } = await setup();
    const space = new GridSpace(30, 1);
    const { agent, movement } = addAgent(undefined, { space, repathInterval: Time.seconds(10) });

    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    space.setCost(10, 0, 0);
    frame();
    expect(movement.moves).toBe(0);
    frame();
    expect(agent.status).toBe('unreachable');
    expect(agent.path?.revision).toBe(space.revision);
    expect(movement.moves).toBe(0);

    space.setCost(10, 0, 1);
    agent.repath();
    frame();
    frame();
    expect(movement.moves).toBe(1);
    space.setCost(10, 0, 0);
    frame();
    expect(movement.moves).toBe(1);
    expect(movement.stops).toBe(1);
  });

  it('continues a valid route while a manual replan waits behind another actor', async () => {
    const { scheduler, addAgent, frame } = await setup();
    const waiting = addAgent();
    const moving = addAgent();

    moving.agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();
    waiting.agent.moveTo({ x: 29.5, y: 0.5 });
    moving.agent.repath();
    frame();

    expect(scheduler.stats.queued).toBe(1);
    expect(moving.agent.planning).toBe(true);
    expect(moving.movement.moves).toBe(2);
  });

  it('cancels queued and completed work on stop without reviving it', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const first = addAgent();
    const second = addAgent();

    first.agent.moveTo({ x: 29.5, y: 0.5 });
    second.agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    first.agent.stop();
    second.agent.stop();
    frame(3);

    expect(searches).toHaveBeenCalledTimes(1);
    expect(scheduler.stats).toMatchObject({ queued: 0, completed: 1, cancelled: 1 });
    expect(first.agent.planning).toBe(false);
    expect(second.agent.planning).toBe(false);
    expect(first.agent.path).toBeNull();
    expect(first.movement.moves + second.movement.moves).toBe(0);
  });

  it('cancels on disable, component removal and node destruction', async () => {
    const { scheduler, addAgent, frame } = await setup();
    const actors = Array.from({ length: 4 }, () => addAgent());

    for (const { agent } of actors) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    frame();
    actors[0]!.agent.enabled = false;
    actors[1]!.agent.enabled = false;
    actors[2]!.node.removeComponent(actors[2]!.agent);
    actors[3]!.node.destroy();
    frame();

    expect(scheduler.stats.queued).toBe(0);
    expect(scheduler.stats.cancelled).toBe(3);
    expect(actors.every(({ agent }) => !agent.planning)).toBe(true);
    expect(actors.every(({ movement }) => movement.moves === 0)).toBe(true);

    actors[0]!.agent.enabled = true;
    frame();
    expect(actors[0]!.movement.moves).toBe(0);
    frame();
    expect(actors[0]!.movement.moves).toBe(1);
  });

  it('waits for a fresh route when re-enabled after the actor changes position', async () => {
    const { addAgent, frame } = await setup();
    const { agent, node, movement } = addAgent();

    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();
    const moves = movement.moves;

    agent.enabled = false;
    node.setPosition(5.5, 3.5);
    agent.enabled = true;
    frame();
    expect(movement.moves).toBe(moves);
    frame();
    expect(movement.moves).toBe(moves + 1);
    expect(agent.path?.points[0]).toMatchObject({ x: 5.5, y: 3.5 });
  });

  it('rejects a result when a later system moved the actor into another navigation node', async () => {
    const { scene, pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const { agent, node, movement } = addAgent();
    let relocate = true;

    scene.systems.add(
      {
        fixedUpdate: () => {
          if (relocate) {
            relocate = false;
            node.setPosition(5.5, 3.5);
          }
        },
      },
      { order: 1 },
    );
    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();
    expect(movement.moves).toBe(0);
    frame();
    expect(movement.moves).toBe(1);
    expect(searches).toHaveBeenCalledTimes(2);
    expect(agent.path?.points[0]).toMatchObject({ x: 5.5, y: 3.5 });
  });

  it('waits for registration without falling back to synchronous search', async () => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup(1, false);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const { agent, movement } = addAgent();

    agent.moveTo({ x: 29.5, y: 0.5 });
    frame(3);
    expect(scheduler.available).toBe(false);
    expect(searches).not.toHaveBeenCalled();
    expect(movement.moves).toBe(0);
    scene.systems.add(scheduler);
    frame();
    expect(searches).toHaveBeenCalledTimes(1);
    expect(movement.moves).toBe(0);
    frame();
    expect(movement.moves).toBe(1);
  });

  it.each([false, true])('halts automatic agents on removal and resumes within budget (replacement: %s)', async replaceScheduler => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const first = addAgent(undefined, { scheduler: undefined });
    const second = addAgent(undefined, { scheduler: undefined });

    first.agent.moveTo({ x: 29.5, y: 0.5 });
    second.agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();
    first.agent.repath();
    second.agent.repath();
    frame();
    scene.systems.remove(scheduler);
    const count = searches.mock.calls.length;
    const moves = first.movement.moves + second.movement.moves;

    expect(scheduler.available).toBe(false);
    expect(scheduler.stats.queued).toBe(0);
    expect(first.agent.planning).toBe(false);
    expect(second.agent.planning).toBe(false);
    first.agent.repath();
    second.agent.repath();
    frame(3);
    expect(searches).toHaveBeenCalledTimes(count);
    expect(first.movement.moves + second.movement.moves).toBe(moves);

    if (replaceScheduler) {
      const other = await setup(1, false);
      other.scene.systems.add(scheduler);
    }

    const resumedScheduler = replaceScheduler ? new NavigationScheduler({ maxQueriesPerStep: 1 }) : scheduler;
    scene.systems.add(resumedScheduler);
    frame();
    expect(searches).toHaveBeenCalledTimes(count + 1);
    expect(first.agent.scheduler).toBe(resumedScheduler);
    expect(second.agent.scheduler).toBe(resumedScheduler);
    expect(first.movement.moves + second.movement.moves).toBe(moves);
    frame(2);
    expect(first.movement.moves + second.movement.moves).toBeGreaterThan(moves);
  });

  it('keeps unscheduled planning synchronous and discovers a late registration on the next request', async () => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup(1, false);
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const { agent, movement } = addAgent(undefined, { scheduler: undefined });

    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    expect(searches).toHaveBeenCalledTimes(1);
    expect(movement.moves).toBe(1);
    expect(agent.planning).toBe(false);

    scene.systems.add(scheduler);
    agent.moveTo({ x: 29.5, y: 1.5 });
    frame();
    expect(scheduler.stats.queriesThisStep).toBe(1);
    expect(agent.planning).toBe(true);
    frame();
    expect(agent.planning).toBe(false);
  });

  it('supports an explicit scheduler and a synchronous opt-out with multiple registered schedulers', async () => {
    const { scene, scheduler, addAgent, frame } = await setup();
    const explicit = scene.systems.add(new NavigationScheduler({ maxQueriesPerStep: 1 }));
    const scheduled = addAgent(undefined, { scheduler: explicit });
    const synchronous = addAgent(undefined, { scheduler: null });

    scheduled.agent.moveTo({ x: 29.5, y: 0.5 });
    synchronous.agent.moveTo({ x: 29.5, y: 0.5 });
    frame();

    expect(scheduler.stats.queriesThisStep).toBe(0);
    expect(explicit.stats.queriesThisStep).toBe(1);
    expect(scheduled.agent.planning).toBe(true);
    expect(synchronous.agent.planning).toBe(false);
    expect(synchronous.movement.moves).toBe(1);
  });

  it('destroys idempotently and unregisters itself without hidden replanning', async () => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup();
    const searches = vi.spyOn(pathfinder, 'findPathBetween');
    const actors = [addAgent(), addAgent()];

    for (const { agent } of actors) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    frame();
    scheduler.destroy();
    scheduler.destroy();
    frame(3);

    expect(scheduler.destroyed).toBe(true);
    expect(scheduler.available).toBe(false);
    expect(scene.systems.find(NavigationScheduler)).toBeNull();
    expect(scheduler.stats.queued).toBe(0);
    expect(searches).toHaveBeenCalledTimes(1);
    expect(actors.every(({ movement, agent }) => movement.moves === 0 && !agent.planning)).toBe(true);
  });

  it('resolves a new scene independently when an automatic agent moves out of a scheduled scene', async () => {
    const { director, scheduler, addAgent, frame } = await setup();
    const { agent, node, movement } = addAgent(undefined, { scheduler: undefined });
    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    expect(agent.planning).toBe(true);

    await director.change(OtherNavigationTestScene, { suspendCurrent: true });
    director.currentScene!.addChild(node);
    frame();

    expect(scheduler.stats.queued).toBe(0);
    expect(agent.scheduler).toBeNull();
    expect(agent.planning).toBe(false);
    expect(movement.moves).toBe(1);
  });

  it('does not execute agents from another scene', async () => {
    const first = await setup();
    const second = await setup();
    const searches = vi.spyOn(second.pathfinder, 'findPathBetween');
    const { agent, movement } = second.addAgent(undefined, { scheduler: first.scheduler });

    agent.moveTo({ x: 29.5, y: 0.5 });
    second.frame();
    first.frame();
    second.frame();

    expect(searches).not.toHaveBeenCalled();
    expect(first.scheduler.stats.queued).toBe(0);
    expect(movement.moves).toBe(0);
  });

  it('releases pending work during retention and replans after restore', async () => {
    const { director, scheduler, addAgent, frame } = await setup();
    const actors = Array.from({ length: 3 }, () => addAgent(undefined, { scheduler: undefined }));

    for (const { agent } of actors) {
      agent.moveTo({ x: 29.5, y: 0.5 });
    }

    frame();
    await director.change(OtherNavigationTestScene, { suspendCurrent: true });
    expect(scheduler.available).toBe(false);
    expect(scheduler.stats).toMatchObject({ queued: 0, completed: 1, cancelled: 2 });
    expect(actors.every(({ agent }) => !agent.planning)).toBe(true);
    frame(3);
    await director.restore(NavigationTestScene);
    frame();
    expect(actors.every(({ movement }) => movement.moves === 0)).toBe(true);
    frame(3);
    expect(actors.every(({ movement }) => movement.moves > 0)).toBe(true);
  });

  it('preserves requests through pause and destroys pending work with the scene', async () => {
    const { director, scheduler, addAgent, frame } = await setup();

    addAgent().agent.moveTo({ x: 29.5, y: 0.5 });
    addAgent().agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    director.pause();
    frame(4);
    expect(scheduler.stats).toMatchObject({ queued: 1, completed: 1 });
    director.resume();
    frame();
    expect(scheduler.stats.completed).toBe(2);
    await director._dispose();
    expect(scheduler.destroyed).toBe(true);
    expect(scheduler.stats.queued).toBe(0);
  });

  it('consumes a failing query slot and leaves other requests serviceable', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup();
    const failure = new Error('test space failed');
    const searches = vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      throw failure;
    });
    const first = addAgent();
    const second = addAgent();

    first.agent.moveTo({ x: 29.5, y: 0.5 });
    second.agent.moveTo({ x: 29.5, y: 0.5 });
    expect(() => frame()).toThrow(failure);
    expect(scheduler.stats).toMatchObject({ queued: 1, completed: 0, queriesThisStep: 1 });
    expect(first.agent.planning).toBe(false);
    frame();
    frame();
    expect(second.movement.moves).toBe(1);
    expect(searches).toHaveBeenCalledTimes(3);
  });

  it('does not dereference a discarded route after a query fails during re-registration', async () => {
    const { scene, scheduler, pathfinder, addAgent, frame } = await setup();
    const { agent } = addAgent();

    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();
    scene.systems.remove(scheduler);
    scene.systems.add(scheduler);
    vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce(() => {
      throw new Error('test space failed');
    });

    expect(() => frame()).toThrow('test space failed');
    expect(agent.planning).toBe(false);
    expect(() => frame()).not.toThrow();
  });

  it('discards a result if a query hook destroys the scheduler and rejects recursive stepping', async () => {
    const { scheduler, pathfinder, addAgent, frame } = await setup(2);
    const original = pathfinder.findPathBetween.bind(pathfinder);
    const { agent, movement } = addAgent();

    vi.spyOn(pathfinder, 'findPathBetween').mockImplementationOnce((...args) => {
      scheduler.fixedUpdate(Time.seconds(1 / 60));
      const result = original(...args);

      scheduler.destroy();

      return result;
    });
    agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    expect(scheduler.stats.queriesThisStep).toBe(1);
    expect(scheduler.stats.completed).toBe(1);
    expect(agent.planning).toBe(false);
    frame();
    expect(movement.moves).toBe(0);
  });

  it('releases every agent even when stopping one movement throws', async () => {
    const { scheduler, addAgent, frame } = await setup(2);
    const first = addAgent();
    const second = addAgent();

    first.agent.moveTo({ x: 29.5, y: 0.5 });
    second.agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();
    vi.spyOn(first.movement, 'stop').mockImplementationOnce(() => {
      throw new Error('test stop failed');
    });

    expect(() => scheduler.destroy()).toThrow('test stop failed');
    expect(scheduler.stats.queued).toBe(0);
    expect(first.agent.planning).toBe(false);
    expect(second.agent.planning).toBe(false);
    expect(second.movement.stops).toBe(1);
    expect(() => scheduler.destroy()).not.toThrow();
  });

  it('does not steer after a result status listener stops or disables the agent', async () => {
    const { addAgent, frame } = await setup(2);
    const stopped = addAgent();
    const disabled = addAgent();

    stopped.agent.onStatusChange.add(() => stopped.agent.stop());
    disabled.agent.onStatusChange.add(() => {
      disabled.agent.enabled = false;
    });
    stopped.agent.moveTo({ x: 29.5, y: 0.5 });
    disabled.agent.moveTo({ x: 29.5, y: 0.5 });
    frame();
    frame();

    expect(stopped.movement.moves).toBe(0);
    expect(disabled.movement.moves).toBe(0);
    expect(stopped.agent.planning).toBe(false);
    expect(disabled.agent.planning).toBe(false);
  });

  it('handles directed graph edits and counts the native snapping fallback', async () => {
    const { scheduler, addAgent, frame } = await setup(2);
    const graph = new WaypointGraph();
    const a = graph.addNode(0, 0);
    const b = graph.addNode(5, 0);
    const c = graph.addNode(10, 0);

    graph.connect(a, b);
    graph.connect(b, c);
    const graphActor = addAgent({ x: 0, y: 0 }, { space: graph });
    const grid = GridSpace.from(5, 3, x => (x === 2 ? 0 : 1));
    const snapped = addAgent(undefined, { space: grid, search: { snapToNearest: true } });

    graphActor.agent.moveTo({ x: 10, y: 0 });
    snapped.agent.moveTo({ x: 4.5, y: 1.5 });
    frame();
    const expanded = scheduler.stats.expandedNodesThisStep;

    frame();
    expect(expanded).toBe(graphActor.agent.path!.expandedNodes + snapped.agent.path!.expandedNodes);
    expect(snapped.agent.path!.expandedNodes).toBe(7);
    graph.removeEdge(b, c);
    graphActor.agent.repath();
    const moves = graphActor.movement.moves;

    frame();
    expect(graphActor.movement.moves).toBe(moves);
    frame();
    expect(graphActor.agent.status).toBe('unreachable');
  });
});
