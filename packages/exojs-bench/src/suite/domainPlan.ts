import { PHYSICS_ARCHETYPES } from '../physics/archetypes';
import { ARCHETYPES } from '../rendering/archetypes';
import { parseSuite, type PlanDomain, resolveSuitePlan, type RunPlan } from './plan';

export const resolveDomainPlan = (args: ReadonlyMap<string, string>, domain: PlanDomain, exploratory: boolean): RunPlan =>
  resolveSuitePlan({
    suite: parseSuite(args.get('suite')),
    domain,
    extreme: args.has('extreme'),
    exploratory,
    ladders: new Map<string, readonly number[]>(
      domain === 'rendering'
        ? ARCHETYPES.map(archetype => [archetype.id, archetype.nodeCounts])
        : PHYSICS_ARCHETYPES.map(archetype => [archetype.id, archetype.bodyCounts]),
    ),
  });
