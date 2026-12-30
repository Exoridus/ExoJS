import { createHash } from 'node:crypto';

import { buildPhysicsMatrix } from '../physics/archetypes';
import { PHYSICS_ARMS } from '../physics/arms';
import { ARCHETYPES } from '../rendering/archetypes';
import type { CellSpec } from '../rendering/EngineAdapter';
import { resolveMatrixCells } from '../rendering/plan';
import { selectWorkloads, type Workload } from './catalog';
import type { AcquisitionPlan, AcquisitionSettings, PlannedCell, UnsupportedCell } from './model';

/** Sorted object keys make identity independent of parser or serialization property order. */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }

  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
};

export const fingerprint = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex');

export const specKey = (spec: object): string => canonicalJson(spec);

const ENGINES = ['exojs', 'exojs-physics', 'pixi', 'phaser', 'excalibur', 'matter-js', 'planck', 'rapier', 'nape-js'];
const CONFIGS = [
  'current',
  'retained',
  'default',
  'culled',
  'webgl2',
  'native',
  ...['1_32', '1_16', '3_32', '1_8', '3_16', '1_4'].map(ratio => `cull-margin-${ratio}`),
];

const loadsFor = (workload: Workload, settings: AcquisitionSettings, required: boolean): readonly number[] => {
  if (required) {
    return workload.requiredLoads;
  }

  const load = settings.load;

  if (typeof load !== 'string') {
    if (workload.domain === 'physics' && load.some(value => !workload.loads.includes(value))) {
      throw new Error(`${workload.id} physics loads must be canonical seeded worlds: ${workload.loads.join(', ')}.`);
    }

    return [...new Set(load)];
  }

  switch (load) {
    case 'all':
      return workload.loads;
    case 'low':
      return [workload.loads[0]!];
    case 'high':
      return [workload.loads.at(-1)!];
    case 'primary':
      return [workload.primary];
  }
};

const summarizePlan = (cells: readonly PlannedCell[], duplicateRequestsRemoved = 0, cpuProfile = false): AcquisitionPlan['summary'] => ({
  cells: cells.length,
  uniqueWorkloads: new Set(cells.map(cell => cell.workloadHash)).size,
  independentRepetitions: new Set(cells.map(cell => cell.repetition)).size,
  acquisitionBatches: new Set(cells.map(cell => `${cell.domain}/${cell.repetition}/${cell.instrumentation}`)).size,
  duplicateRequestsRemoved,
  ...(cpuProfile && {
    cpuProfiling: {
      cells: cells.filter(cell => cell.domain === 'rendering').length,
      timedFrames: cells.reduce((sum, cell) => sum + (cell.domain === 'rendering' ? cell.spec.timedFrames : 0), 0),
      warmupFrames: cells.reduce((sum, cell) => sum + (cell.domain === 'rendering' ? cell.spec.warmupFrames : 0), 0),
    },
  }),
  renderingFrames: cells.reduce((sum, cell) => sum + (cell.domain === 'rendering' ? cell.spec.timedFrames + cell.spec.warmupFrames : 0), 0),
  physicsSteps: cells.reduce((sum, cell) => sum + (cell.domain === 'physics' ? cell.spec.timedSteps + cell.spec.warmupSteps : 0), 0),
});

/** One canonical planner for acquisition, resumption, comparisons and release coverage. */
export const buildAcquisitionPlan = (settings: AcquisitionSettings, required = false): AcquisitionPlan => {
  for (const [label, selected, known] of [
    ['engine', settings.engines, ENGINES],
    ['config', settings.configs, CONFIGS],
  ] as const) {
    for (const value of selected) {
      if (value !== 'all' && !known.includes(value)) {
        throw new Error(`Unknown ${label} '${value}'.`);
      }
    }
  }

  const workloads = selectWorkloads(settings.scenarios).filter(workload => settings.domains.includes(workload.domain));
  const engineSelected = (engine: string): boolean =>
    settings.engines.includes('all') ||
    settings.engines.includes(engine) ||
    (engine === 'exojs-physics' && settings.engines.includes('exojs'));
  const configSelected = (config: string): boolean => settings.configs.includes('all') || settings.configs.includes(config);
  const cells: PlannedCell[] = [];
  const unsupported: UnsupportedCell[] = [];
  const seen = new Set<string>();
  let duplicateRequestsRemoved = 0;

  const append = (cell: Omit<PlannedCell, 'id' | 'workloadHash'>, semantics: unknown): void => {
    const workloadHash = fingerprint({
      revision: 1,
      semantics,
      domain: cell.domain,
      spec: cell.spec,
      runtime: settings.runtime,
      browser: settings.browser,
      software: settings.software,
      capture: settings.capture,
      cpuProfile: settings.cpuProfile === true,
      platform: settings.platform,
    });
    const id = fingerprint({ workloadHash, repetition: cell.repetition });

    if (seen.has(id)) {
      duplicateRequestsRemoved++;

      return;
    }

    seen.add(id);
    cells.push({ ...cell, workloadHash, id } as PlannedCell);
  };

  for (const workload of workloads) {
    const loads = loadsFor(workload, settings, required);

    if (workload.domain === 'rendering') {
      const archetype = ARCHETYPES.find(entry => entry.id === workload.id)!;
      const candidates = resolveMatrixCells({
        backends: settings.backends,
        selection: {
          archetypes: [workload.id],
          nodeCounts: loads,
          ...(settings.configs.includes('all') ? {} : { configs: settings.configs }),
        },
      }).filter(cell => engineSelected(cell.engine) && configSelected(cell.config) && (workload.crossEngine || cell.engine === 'exojs'));

      for (const engine of ENGINES.filter(entry => ['exojs', 'pixi', 'phaser', 'excalibur'].includes(entry) && engineSelected(entry))) {
        for (const backend of settings.backends) {
          if (!candidates.some(cell => cell.engine === engine && cell.backend === backend)) {
            unsupported.push({
              domain: 'rendering',
              scenario: workload.id,
              engine,
              backend,
              reason: 'Adapter capability or selected configuration does not implement this workload.',
            });
          }
        }
      }

      for (let repetition = 0; repetition < settings.runs; repetition++) {
        for (const instrumentation of settings.instrumentation) {
          for (let cycle = 0; cycle < settings.cycles; cycle++) {
            for (const candidate of candidates) {
              const spec: CellSpec = {
                ...candidate,
                timedFrames: settings.frames,
                warmupFrames: settings.warmupFrames,
                rawSamples: true,
                measurement: { profile: instrumentation, cycle },
              };
              append(
                {
                  domain: 'rendering',
                  spec,
                  repetition,
                  instrumentation,
                  scenario: workload.id,
                  engine: spec.engine,
                  config: spec.config,
                  backend: spec.backend,
                  load: spec.nodeCount,
                  unit: workload.unit,
                },
                archetype,
              );
            }
          }
        }
      }
    } else {
      const candidates = buildPhysicsMatrix(PHYSICS_ARMS).filter(
        cell =>
          cell.archetype === workload.id && loads.includes(cell.bodyCount) && engineSelected(cell.engine) && configSelected(cell.config),
      );

      for (let repetition = 0; repetition < settings.runs; repetition++) {
        for (const candidate of candidates) {
          const spec = { ...candidate, rawSamples: true, ...(settings.steps !== undefined && { timedSteps: settings.steps }) };
          append(
            {
              domain: 'physics',
              spec,
              repetition,
              instrumentation: 'timing',
              scenario: workload.id,
              engine: spec.engine,
              config: spec.config,
              backend: 'cpu',
              load: spec.bodyCount,
              unit: workload.unit,
            },
            workload,
          );
        }
      }
    }
  }

  if (cells.length === 0) {
    throw new Error('No executable cells match these selectors. See pnpm bench --list.');
  }

  const sorted = cells.sort((a, b) => a.id.localeCompare(b.id));

  return {
    schemaVersion: 1,
    kind: 'exojs-benchmark-plan',
    hash: fingerprint(sorted.map(cell => cell.id)),
    settings,
    cells: sorted,
    unsupported,
    summary: {
      ...summarizePlan(sorted, duplicateRequestsRemoved, settings.cpuProfile),
    },
  };
};

/** Recurring release sentinels. Extended workloads remain available through the normal selectors. */
export const RELEASE_SCENARIOS = [
  'static-heavy',
  'dynamic-heavy',
  'scrolling-world',
  'batch-breaking',
  'fill-layers',
  'filter-chain-1',
  'box-stack',
  'many-dynamic',
  'raycast',
] as const;

export const requiredPlan = (settings: AcquisitionSettings): AcquisitionPlan => {
  const { steps: _steps, ...base } = settings;

  return buildAcquisitionPlan({
    ...base,
    domains: ['rendering', 'physics'],
    scenarios: RELEASE_SCENARIOS,
    engines: ['all'],
    configs: ['current', 'default', 'native', 'webgl2'],
    backends: ['webgl2', 'webgpu'],
    runs: 3,
    frames: 300,
    warmupFrames: 90,
    cycles: 1,
    instrumentation: ['timing'],
    runtime: 'production-esm',
    smoke: false,
    software: false,
    capture: false,
    cpuProfile: false,
    monitored: true,
    browser: 'chromium',
    load: 'primary',
  });
};

/** Identical repeated requests collapse; requested independent repetitions have distinct IDs. */
export const unionPlans = (plans: readonly AcquisitionPlan[]): readonly PlannedCell[] => {
  const cells = new Map<string, PlannedCell>();

  for (const plan of plans) {
    for (const cell of plan.cells) {
      cells.set(cell.id, cell);
    }
  }

  return [...cells.values()].sort((a, b) => a.id.localeCompare(b.id));
};

/** Complete a compatible campaign with mandatory work, retaining every earlier observation and its exact cell spec. */
export const completePlan = (previous: AcquisitionPlan): AcquisitionPlan => {
  const settings = previous.settings;

  if (
    !settings.monitored ||
    settings.runtime !== 'production-esm' ||
    settings.browser !== 'chromium' ||
    settings.software ||
    settings.smoke ||
    settings.capture ||
    settings.cpuProfile
  ) {
    throw new Error(
      'Mandatory completion requires an existing monitored Chromium production hardware campaign. Diagnostic evidence remains preserved; start a fresh pnpm bench --monitor campaign.',
    );
  }

  const mandatory = requiredPlan(settings);
  const cells = unionPlans([previous, mandatory]);
  const summary = summarizePlan(cells);

  return {
    ...mandatory,
    cells,
    hash: fingerprint(cells.map(cell => cell.id)),
    summary,
    settings: { ...mandatory.settings, runs: summary.independentRepetitions },
    unsupported: [...new Map([...previous.unsupported, ...mandatory.unsupported].map(cell => [canonicalJson(cell), cell])).values()],
  };
};
