import { PHYSICS_ARCHETYPES } from '../physics/archetypes';
import { ARCHETYPES } from '../rendering/archetypes';
import { type LoadUnit, PHYSICS_SCENARIOS, RENDERING_SCENARIOS } from '../suite/catalog';
import type { BenchmarkDomain } from './model';

export interface Workload {
  readonly id: string;
  readonly domain: BenchmarkDomain;
  readonly unit: LoadUnit;
  readonly loads: readonly number[];
  readonly primary: number;
  readonly requiredLoads: readonly number[];
  readonly groups: readonly string[];
  readonly crossEngine: boolean;
}

/** Unit of an archetype without a catalogue scenario, such as an ExoJS-internal probe. */
const fallbackUnit = (archetype: (typeof ARCHETYPES)[number]): LoadUnit => {
  if (archetype.deviceParticles) {
    return 'particles';
  }

  return archetype.id.startsWith('dirty-') ? 'sprites' : 'nodes';
};

/** Definitions and load metadata are shared with historical presentation; no competing acquisition catalog. */
export const WORKLOAD_CATALOG: readonly Workload[] = [
  ...ARCHETYPES.map(archetype => {
    const metadata = RENDERING_SCENARIOS.find(scenario => scenario.scenarioId === archetype.id);
    const loads = [...new Set([...archetype.nodeCounts, ...(metadata?.loads.map(load => load.value) ?? [])])].sort((a, b) => a - b);
    const primary = metadata?.loads.find(load => load.primary)?.value ?? loads[Math.min(1, loads.length - 1)]!;

    return {
      id: archetype.id,
      domain: 'rendering' as const,
      unit: metadata?.unit ?? fallbackUnit(archetype),
      loads,
      primary,
      requiredLoads: [...new Set([primary, ...(metadata?.loads.filter(load => load.reference).map(load => load.value) ?? [])])],
      groups: [
        archetype.category,
        ...(archetype.particles ? ['particles'] : []),
        ...(archetype.layoutPassesPerFrame ? ['layout', 'ui'] : []),
      ],
      crossEngine: archetype.crossArm,
    };
  }),
  ...PHYSICS_ARCHETYPES.map(archetype => {
    const metadata = PHYSICS_SCENARIOS.find(scenario => scenario.scenarioId === archetype.id)!;
    const primary = metadata.loads.find(load => load.primary)!.value;

    return {
      id: archetype.id,
      domain: 'physics' as const,
      unit: 'bodies' as const,
      loads: archetype.bodyCounts,
      primary,
      requiredLoads: [primary],
      groups: ['physics'],
      crossEngine: true,
    };
  }),
];

export const selectWorkloads = (selectors: readonly string[]): readonly Workload[] => {
  for (const selector of selectors) {
    if (selector !== 'all' && !WORKLOAD_CATALOG.some(workload => workload.id === selector || workload.groups.includes(selector))) {
      throw new Error(`Unknown scenario '${selector}'. Use pnpm bench --list.`);
    }
  }

  return WORKLOAD_CATALOG.filter(workload =>
    selectors.some(selector => selector === 'all' || selector === workload.id || workload.groups.includes(selector)),
  );
};
