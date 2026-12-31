import { Time } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { NavigationDomain } from '../../../src/navigation/2d/agents/NavigationDomain';
import { Pathfinder } from '../../../src/navigation/2d/Pathfinder';
import { GridSpace } from '../../../src/navigation/2d/spaces/GridSpace';
import type { FindPathOptions, NavigationSpace, PathResult } from '../../../src/navigation/types';
import { createNavigationHarness, NavigationTestScene, OtherNavigationTestScene } from './navigationHarness';

const QUERY_BUDGET = 14;
const REPORT = process.env['EXOJS_NAVIGATION_WORKLOAD'] === '1';

/** Observes real queries without changing the native search or its returned results. */
class ObservedPathfinder extends Pathfinder {
  public queries = 0;
  public expandedNodes = 0;
  public maxExpandedNodes = 0;

  public override findPathBetween<Payload>(
    space: NavigationSpace<Payload>,
    startX: number,
    startY: number,
    goalX: number,
    goalY: number,
    options: FindPathOptions = {},
  ): PathResult<Payload> {
    this.queries++;
    const result = super.findPathBetween(space, startX, startY, goalX, goalY, options);

    this.expandedNodes += result.expandedNodes;
    this.maxExpandedNodes = Math.max(this.maxExpandedNodes, result.expandedNodes);

    return result;
  }
}

const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? 0;
};

describe('native navigation scheduling workload', () => {
  it.each([100, 250, 500, 1000])(
    'budgets and completes a %i-actor scene through commands, edits and retention',
    async actorCount => {
      const harness = await createNavigationHarness(QUERY_BUDGET);
      const { director, scheduler, attachAgent, frame } = harness;
      const pathfinder = new ObservedPathfinder();
      const space = GridSpace.from(64, 48, (x, y) => {
        if (x === 35 && y !== 12 && y !== 36) {
          return 0;
        }

        return x > 40 && y % 9 === 0 ? 2 : 1;
      });
      const domain = new NavigationDomain(space, { query: pathfinder, search: { maxExpandedNodes: 4096 } });
      const actors = Array.from({ length: actorCount }, (_, index) => {
        const start = { x: (index % 32) + 0.5, y: Math.floor(index / 32) + 0.5 };
        const destination = { x: 61.5, y: (index % 48) + 0.5 };
        const actor = attachAgent(start, movement => domain.createAgent(movement, { repathInterval: Time.seconds(0.45) }));

        actor.movement.maxSpeed = 12;

        return { ...actor, start, destination };
      });
      let maxQueriesInStep = 0;
      let maxExpandedNodesInStep = 0;

      const checkedStep = (): void => {
        const beforeQueries = pathfinder.queries;
        const beforeExpanded = pathfinder.expandedNodes;
        frame();

        const queries = pathfinder.queries - beforeQueries;
        const expanded = pathfinder.expandedNodes - beforeExpanded;

        expect(queries).toBeLessThanOrEqual(QUERY_BUDGET);
        expect(scheduler.stats.queriesThisStep).toBe(queries);
        expect(scheduler.stats.expandedNodesThisStep).toBe(expanded);
        maxQueriesInStep = Math.max(maxQueriesInStep, queries);
        maxExpandedNodesInStep = Math.max(maxExpandedNodesInStep, expanded);
      };

      const initialBurst = () => {
        const beforeQueries = pathfinder.queries;
        const beforeExpanded = pathfinder.expandedNodes;
        const queueAges: number[] = [];
        const applied = new Set<number>();

        for (const { agent, node, start, destination } of actors) {
          agent.stop();
          node.setPosition(start.x, start.y);
          agent.moveTo(destination);
        }

        const fixedSteps = Math.ceil(actorCount / QUERY_BUDGET) + 1;

        for (let step = 1; step <= fixedSteps; step++) {
          checkedStep();

          actors.forEach(({ agent }, index) => {
            if (agent.path !== null && !applied.has(index)) {
              applied.add(index);
              // Every request enters on step 1; a result is consumed one step
              // after service. Subtract that fixed consumption latency.
              queueAges.push(step - 2);
            }
          });
        }

        expect(applied.size).toBe(actorCount);
        expect(pathfinder.queries - beforeQueries).toBe(actorCount);
        expect(actors.every(({ agent }) => agent.path?.status === 'found' && !agent.planning)).toBe(true);
        expect(Math.max(...queueAges)).toBe(Math.ceil(actorCount / QUERY_BUDGET) - 1);

        return {
          queries: pathfinder.queries - beforeQueries,
          expandedNodes: pathfinder.expandedNodes - beforeExpanded,
          queueAgeP50Steps: percentile(queueAges, 0.5),
          queueAgeP95Steps: percentile(queueAges, 0.95),
          queueAgeMaxSteps: Math.max(...queueAges),
          fixedSteps,
        };
      };

      try {
        // Warm the same actors, component lists, grid caches and search buffers.
        // Warmup queries are excluded from the three burst samples.
        const warmup = initialBurst();
        const bursts = [initialBurst(), initialBurst(), initialBurst()];
        const target = new Vector(61.5, 36.5);

        for (const { agent } of actors) {
          agent.follow(target);
        }

        const beforeMovingTarget = pathfinder.queries;
        const movingTargetSteps = Math.ceil(actorCount / QUERY_BUDGET) + 8;

        for (let step = 0; step < movingTargetSteps; step++) {
          target.set(56.5 + (step % 6), step % 2 === 0 ? 12.5 : 36.5);
          checkedStep();
        }

        const movingTargetQueries = pathfinder.queries - beforeMovingTarget;

        expect(movingTargetQueries).toBeGreaterThanOrEqual(actorCount);

        // Close one gap while requests are outstanding. Every result eventually
        // applied must describe the new topology, even for the old queue tail.
        space.setCost(35, 12, 0);
        target.set(61.5, 36.5);
        const editRevision = space.revision;
        let editSteps = 0;

        for (; editSteps < Math.ceil(actorCount / QUERY_BUDGET) + 120; editSteps++) {
          checkedStep();

          if (actors.every(({ agent }) => agent.path?.revision === editRevision && !agent.planning)) {
            break;
          }
        }

        expect(actors.every(({ agent }) => agent.path?.revision === editRevision && !agent.planning)).toBe(true);

        // Requeue the crowd, then cancel three quarters through distinct native
        // lifetimes before retaining the surviving quarter's scene.
        for (const { agent, node, start, destination } of actors) {
          agent.stop();
          node.setPosition(start.x, start.y);
          agent.moveTo(destination);
        }

        checkedStep();
        const beforeCancelled = scheduler.stats.cancelled;
        const beforeQueue = scheduler.stats.queued;

        actors.forEach(({ agent, node }, index) => {
          switch (index % 4) {
            case 0:
              agent.stop();
              break;
            case 1:
              agent.enabled = false;
              break;
            case 2:
              node.destroy();
              break;
          }
        });

        const cancelledBeforeRetention = scheduler.stats.cancelled - beforeCancelled;

        expect(cancelledBeforeRetention).toBe(beforeQueue - scheduler.stats.queued);
        expect(cancelledBeforeRetention).toBeGreaterThan(0);
        await director.change(OtherNavigationTestScene, { suspendCurrent: true });
        expect(scheduler.stats.queued).toBe(0);
        expect(actors.every(({ agent }) => !agent.planning)).toBe(true);
        const retainedQueries = pathfinder.queries;

        frame(4);
        expect(pathfinder.queries).toBe(retainedQueries);
        await director.restore(NavigationTestScene);

        const survivors = actors.filter((_, index) => index % 4 === 3);
        const previousMoves = survivors.map(({ movement }) => movement.moves);

        checkedStep();
        expect(survivors.map(({ movement }) => movement.moves)).toEqual(previousMoves);

        let arrivalSteps = 1;

        for (; arrivalSteps < 900 && survivors.some(({ agent }) => agent.status !== 'arrived'); arrivalSteps++) {
          checkedStep();
        }

        expect(survivors.every(({ agent }) => agent.status === 'arrived')).toBe(true);

        for (const { node, destination } of survivors) {
          expect(node.x).toBeCloseTo(destination.x, 6);
          expect(node.y).toBeCloseTo(destination.y, 6);
        }

        expect(harness.errors).toEqual([]);
        expect(scheduler.stats.queued).toBe(0);

        if (REPORT) {
          process.stdout.write(
            `${JSON.stringify({
              actors: actorCount,
              queryBudget: QUERY_BUDGET,
              warmupQueries: warmup.queries,
              bursts,
              movingTargetSteps,
              movingTargetQueries,
              obstacleEditSteps: editSteps + 1,
              cancelledBeforeRetention,
              arrivedAfterRetention: survivors.length,
              arrivalSteps,
              maxQueriesInStep,
              maxExpandedNodesInStep,
              maxExpandedNodesInQuery: pathfinder.maxExpandedNodes,
              totalQueriesIncludingWarmup: pathfinder.queries,
            })}\n`,
          );
        }
      } finally {
        await director._dispose();
      }
    },
    120_000,
  );
});
