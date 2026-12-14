import { parseArgs } from 'node:util';

import { sha256 } from '../shared/execution';
import {
  alternateEdge,
  appearance,
  type Backend,
  type Engine,
  engines,
  geometry,
  matrix,
  palette,
  sustainedSparse,
  textureSize,
  unsupportedFor,
  type Workload,
} from './workload';

const backends = ['webgl2', 'webgpu'] as const;
export const referencePins = { three: '0.187.0', babylon: '9.39.0', playcanvas: '2.24.4' } as const;

export interface Plan {
  readonly engines: readonly Engine[];
  readonly backends: readonly Backend[];
  readonly workloads: ReadonlyArray<Workload & { hash: string }>;
  readonly warmup: number;
  readonly frames: number;
  readonly repetitions: number;
  readonly mode: 'software' | 'physical';
  readonly exoVisibility?: 'cpu' | 'gpu';
  readonly instrumentation: 'timing' | 'gpu' | 'uploads' | 'allocation' | 'cpu-profile';
}

export const workloadHash = (workload: Workload): string =>
  sha256(
    JSON.stringify({
      protocol: 'spatial-orthographic-boxes/v1',
      scenario: workload.scenario,
      count: workload.count,
      width: workload.width,
      height: workload.height,
      geometry,
      appearance,
      ...(workload.scenario === 'graph-resource' && { alternateEdge, palette }),
      ...(['graph-materials', 'sparse-appearance'].includes(workload.scenario) && { palette }),
      ...(['graph-textures', 'graph-alpha-test'].includes(workload.scenario) && { palette, textureSize }),
    }),
  );

export const parseSpatialOptions = (args: readonly string[]) => {
  const { values, tokens } = parseArgs({
    tokens: true,
    args: args.filter(arg => arg !== '--'),
    options: {
      domain: { type: 'string' },
      engine: { type: 'string' },
      backend: { type: 'string' },
      scenario: { type: 'string' },
      load: { type: 'string' },
      runs: { type: 'string' },
      frames: { type: 'string' },
      'warmup-frames': { type: 'string' },
      instrumentation: { type: 'string' },
      'exo-visibility': { type: 'string' },
      'exo-checkout': { type: 'string' },
      'exo-commit': { type: 'string' },
      executable: { type: 'string' },
      out: { type: 'string' },
      smoke: { type: 'boolean' },
      software: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      list: { type: 'boolean' },
    },
  });
  const flags = tokens.flatMap(token => (token.kind === 'option' ? token.name : []));

  if (new Set(flags).size !== flags.length || (values.domain !== undefined && values.domain !== 'spatial')) {
    throw new Error('Spatial options may appear once and require --domain=spatial.');
  }

  if (values['exo-visibility']?.includes(',') || values['exo-visibility'] === 'all') {
    throw new Error('Choose a single native visibility implementation per campaign.');
  }

  const software = values.software === true || values.smoke === true;

  const select = <T extends string>(given: string | undefined, all: readonly T[], flag: string): T[] => {
    const selections = given === undefined || given === 'all' ? [...all] : (given.split(',') as T[]);

    if (new Set(selections).size !== selections.length || selections.some(value => !all.includes(value))) {
      throw new Error(`Invalid spatial --${flag}. Choose from ${all.join(', ')}.`);
    }

    return selections;
  };

  const integer = (given: string | undefined, fallback: number, max: number): number => {
    const value = given === undefined ? fallback : Number(given);

    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      throw new Error(`Expected an integer between 1 and ${max}.`);
    }

    return value;
  };

  const names = select(
    values.scenario ?? (values.smoke ? 'sparse,graph-reattach' : undefined),
    [...new Set(matrix.map(row => row.scenario))],
    'scenario',
  );
  const loads = select(values.load ?? (values.smoke ? '1000,10000' : undefined), ['1000', '10000', '100000'], 'load').map(Number);
  const workloads = matrix.filter(
    row =>
      names.includes(row.scenario) &&
      loads.includes(row.count) &&
      ((row.scenario !== 'instance-culling' && !sustainedSparse(row.scenario)) || values.scenario?.split(',').includes(row.scenario)),
  );

  if (workloads.length === 0) {
    throw new Error('No canonical workloads match the spatial selectors.');
  }

  const plan: Plan = {
    engines: select(values.engine, engines, 'engine'),
    backends: select(values.backend ?? (values.smoke ? 'webgl2' : undefined), backends, 'backend'),
    workloads: workloads.map(row => ({ ...row, hash: workloadHash(row) })),
    mode: software ? 'software' : 'physical',
    exoVisibility: select(values['exo-visibility'] ?? 'cpu', ['cpu', 'gpu'] as const, 'exo-visibility')[0]!,
    instrumentation: select(
      values.instrumentation ?? 'timing',
      ['timing', 'gpu', 'uploads', 'allocation', 'cpu-profile'] as const,
      'instrumentation',
    )[0]!,
    warmup: integer(values['warmup-frames'], values.smoke ? 2 : 60, 3000),
    frames: integer(values.frames, values.smoke ? 5 : 180, 3000),
    repetitions: integer(values.runs, values.smoke ? 1 : 3, 10),
  };

  if (values.instrumentation?.includes(',') || values.instrumentation === 'all') {
    throw new Error('Spatial instrumentation is acquired in separate campaigns.');
  }

  if (plan.mode === 'physical' && (plan.warmup < 60 || plan.frames < 180 || plan.repetitions < 3)) {
    throw new Error('Physical acquisition requires at least 60 warmup frames, 180 measured frames and three repetitions.');
  }

  if (
    plan.exoVisibility === 'gpu' &&
    (plan.engines.length !== 1 ||
      plan.engines[0] !== 'exojs' ||
      plan.backends.length !== 1 ||
      plan.backends[0] !== 'webgpu' ||
      plan.workloads.some(workload => workload.scenario !== 'instance-culling'))
  ) {
    throw new Error('GPU visibility requires the ExoJS-only WebGPU instance-culling cell.');
  }

  return { plan, values };
};

export const armKey = (engine: Engine, backend: Backend): string => `${engine}-${backend}`;
export const cellKey = (engine: Engine, backend: Backend, workload: Workload & { hash: string }): string =>
  `${armKey(engine, backend)}-${workload.scenario}-${workload.count}-${workload.hash.slice(0, 12)}`;

export const scheduled = (plan: Plan) => {
  const rows = [];

  for (let repetition = 0; repetition < plan.repetitions; repetition++) {
    for (const [index, workload] of plan.workloads.entries()) {
      for (const [backendIndex, backend] of plan.backends.entries()) {
        const offset = (index + repetition + backendIndex) % plan.engines.length;
        const order = [...plan.engines.slice(offset), ...plan.engines.slice(0, offset)];

        for (const engine of order) {
          rows.push({
            engine,
            backend,
            workload,
            repetition: repetition + 1,
            key: cellKey(engine, backend, workload),
            unsupported: unsupportedFor(engine, workload.scenario),
          });
        }
      }
    }
  }

  return rows;
};

export type Cell = ReturnType<typeof scheduled>[number];
