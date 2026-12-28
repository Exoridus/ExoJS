import type { Scene } from '@codexo/exojs';
import { NavigationScheduler, type NavigationSchedulerOptions, type NavigationSchedulerStats } from '@codexo/exojs/navigation/2d';

declare const scene: Scene;

const options: NavigationSchedulerOptions = { maxQueriesPerStep: 14 };
const scheduler = scene.systems.add(new NavigationScheduler(options));
const stats: NavigationSchedulerStats = scheduler.stats;
const counts: readonly number[] = [stats.queued, stats.completed, stats.cancelled, stats.queriesThisStep, stats.expandedNodesThisStep];

// @ts-expect-error - construction requires a query allowance
new NavigationScheduler({});

// @ts-expect-error - scheduler options are readonly configuration
options.maxQueriesPerStep = 20;

// @ts-expect-error - the scheduler owns its live counters
stats.queued = 0;

// @ts-expect-error - the public stats getter also preserves readonly counters
scheduler.stats.queriesThisStep = 0;

void counts;
