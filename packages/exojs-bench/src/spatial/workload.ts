export const engines = ['exojs', 'three', 'babylon', 'playcanvas'] as const;
export type Engine = (typeof engines)[number];
export type Backend = 'webgl2' | 'webgpu';

export const scenarios = {
  static: 'instances',
  camera: 'instances',
  sparse: 'instances',
  dense: 'instances',
  mixed: 'instances',
  'graph-flat': 'nodes',
  'graph-broad': 'nodes',
  'graph-deep': 'nodes',
  'graph-sparse': 'nodes',
  'graph-reattach': 'nodes',
  'graph-churn': 'nodes',
  'graph-visibility': 'nodes',
  'graph-culling': 'nodes',
  'graph-materials': 'nodes',
  'graph-textures': 'nodes',
  'graph-resource': 'nodes',
  'graph-depth': 'nodes',
  'graph-alpha-test': 'nodes',
} as const;
export type Scenario = keyof typeof scenarios;

export interface Workload {
  readonly scenario: Scenario;
  readonly count: number;
  readonly width: number;
  readonly height: number;
}

export const geometry = { edge: 0.6, vertices: 24, triangles: 12 } as const;
export const cameraZ = 10;
export const alternateEdge = 0.4;
export const palette = [0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0x00ffff, 0xff00ff] as const;
export const textureSize = 32;
export const appearance = { clear: 0x000000, mesh: 0xffffff, near: 0.1, far: 30, samples: 1 } as const;

export const matrix: readonly Workload[] = [
  ...Object.keys(scenarios).map(scenario => ({
    scenario: scenario as Scenario,
    count: scenarios[scenario as Scenario] === 'instances' ? 10_000 : 1000,
    width: 1280,
    height: 720,
  })),
  { scenario: 'static', count: 1000, width: 960, height: 600 },
  { scenario: 'static', count: 100_000, width: 2560, height: 1440 },
  { scenario: 'sparse', count: 100_000, width: 1920, height: 1080 },
  { scenario: 'dense', count: 100_000, width: 1920, height: 1080 },
  { scenario: 'graph-broad', count: 10_000, width: 1920, height: 1080 },
];

export const unsupported = {
  'sparse-instance-appearance': 'Needs matched per-instance color or material metadata and an independent appearance oracle.',
  'instance-culling':
    'Instanced arms use whole-population rendering. Comparable per-instance culling needs separately validated submission and survival counts.',
  'gpu-driven': 'Needs distinct compute and indirect-draw variants with validated visibility.',
  'texture-array': 'Needs equivalent texture layers or another explicitly identified batching strategy.',
  'sorted-and-weighted-transparency': 'Needs matched linear-light blending and independent overlapping-surface admission.',
  shadows: 'Needs matched directional light, filtering, depth bias and moving shadow-caster fixtures.',
  'multi-view-and-targets': 'Needs equivalent view and target topology with explicit sharing boundaries.',
  hybrid: 'Native 2D and external compositing dependencies require separate capability and rendering comparisons.',
} as const;

export const layout = ({ count, scenario, width, height }: Workload) => {
  const slots = scenario === 'graph-depth' ? Math.ceil(count / 2) : count;
  const aspect = width / height;
  const columns = Math.ceil(Math.sqrt(slots * aspect));
  const rows = Math.ceil(slots / columns);
  const viewHeight = Math.max(rows + 4, (columns + 4) / aspect);

  return { columns, rows, viewHeight, viewWidth: viewHeight * aspect };
};

export const groupSize = 64;

export const groupDepth = (scenario: Scenario): number => {
  if (scenario === 'graph-deep') {
    return 16;
  }

  return Number(scenario === 'graph-broad' || scenario === 'graph-reattach');
};

export const motion = (frame: number): number => (frame % 2 === 0 ? 0.24 : -0.24);
export const cameraX = (scenario: Scenario, frame: number): number =>
  scenario === 'camera' || scenario === 'graph-culling' ? motion(frame) : 0;

export const indices = (count: number, frame: number) => ({
  first: (frame - 1) % 100,
  stride: 100,
  end: count,
});

export const baseX = (id: number, { columns }: ReturnType<typeof layout>): number => (id % columns) - (columns - 1) / 2;
export const baseY = (id: number, { columns, rows }: ReturnType<typeof layout>): number => (rows - 1) / 2 - Math.floor(id / columns);

export const materialCount = (scenario: Scenario): number => {
  if (scenario === 'graph-depth' || scenario === 'graph-alpha-test') {
    return 2;
  }

  return ['graph-materials', 'graph-textures', 'graph-resource'].includes(scenario) ? palette.length : 1;
};

export const gridId = (scenario: Scenario, id: number): number => (scenario === 'graph-depth' ? Math.floor(id / 2) : id);
export const objectZ = (scenario: Scenario, id: number): number => 0.6 * (1 - 2 * (id % 2)) * Number(scenario === 'graph-depth');
export const usesTextures = (scenario: Scenario): boolean => scenario === 'graph-textures' || scenario === 'graph-alpha-test';

export const objectX = (workload: Workload, id: number, grid: ReturnType<typeof layout>): number =>
  baseX(gridId(workload.scenario, id), grid) + (workload.scenario === 'graph-culling' && id % 10 !== 0 ? grid.viewWidth * 2 : 0);

export const textureCanvas = (color: number, transparent = false): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = textureSize;
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Cannot create a texture fixture.');
  }

  if (!transparent) {
    context.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    context.fillRect(0, 0, textureSize, textureSize);
  }

  return canvas;
};

export const translationBuffer = (workload: Workload): Float32Array => {
  const grid = layout(workload);
  const matrices = new Float32Array(workload.count * 16);

  for (let id = 0; id < workload.count; id++) {
    const offset = id * 16;
    matrices[offset] = matrices[offset + 5] = matrices[offset + 10] = matrices[offset + 15] = 1;
    matrices[offset + 12] = baseX(id, grid);
    matrices[offset + 13] = baseY(id, grid);
  }

  return matrices;
};

export interface Population {
  move(id: number, x: number, y: number): void;
  commit(first: number, end: number, stride: number): void;
  moveGroup(group: number, x: number): void;
  moveCamera(x: number): void;
  reattach(id: number, alternate: boolean): void;
  replace(id: number): void;
  show(id: number, visible: boolean): void;
  appearance(id: number, material: number, alternateGeometry: boolean): void;
}

/** All positions are absolute relative to their current native parent. */
export const mutator = (workload: Workload, population: Population) => {
  const grid = layout(workload);
  const { count, scenario } = workload;
  const groups = Math.ceil(count / groupSize);

  return (frame: number): void => {
    const offset = motion(frame);

    switch (scenario) {
      case 'camera':
      case 'graph-culling':
        population.moveCamera(cameraX(scenario, frame));
        break;
      case 'dense':
      case 'mixed': {
        const end = scenario === 'dense' ? count : Math.floor(count / 2);

        for (let id = 0; id < end; id++) {
          population.move(id, baseX(id, grid) + offset, baseY(id, grid));
        }

        population.commit(0, end, 1);
        break;
      }
      case 'sparse':
      case 'graph-sparse':
      case 'graph-reattach':
      case 'graph-churn': {
        const { first, end, stride } = indices(count, frame);

        for (let id = first; id < end; id += stride) {
          if (scenario === 'graph-reattach') {
            population.reattach(id, Math.floor((frame - 1) / 100) % 2 === 0);
          } else if (scenario === 'graph-churn') {
            population.replace(id);
          }

          population.move(id, baseX(id, grid) + (scenario === 'graph-reattach' ? 0 : offset), baseY(id, grid));
        }

        population.commit(first, end, stride);
        break;
      }
      case 'graph-broad':
      case 'graph-deep':
        for (let group = 0; group < groups; group++) {
          population.moveGroup(group, group % 2 === 0 ? offset : -offset);
        }

        break;
      case 'graph-resource': {
        const { first, end, stride } = indices(count, frame);

        for (let id = first; id < end; id += stride) {
          const generation = Math.floor((frame - 1) / 100) + 1;
          population.appearance(id, (id + generation) % palette.length, generation % 2 === 1);
        }

        break;
      }
      case 'graph-visibility':
        for (let id = frame % 2; id < count; id += 2) {
          population.show(id, true);
        }

        for (let id = 1 - (frame % 2); id < count; id += 2) {
          population.show(id, false);
        }

        break;
      default:
        break;
    }
  };
};

/** Closed-form oracle for the last write to each slot, independent of the mutation loop. */
export const expected = (scenario: Scenario, count: number, id: number, frame: number) => {
  const firstWrite = (id % 100) + 1;
  const lastWrite = frame - ((frame - firstWrite + 100) % 100);
  let dx = 0;

  if (scenario === 'dense' || (scenario === 'mixed' && id < Math.floor(count / 2))) {
    dx = motion(frame);
  } else if (['sparse', 'graph-sparse', 'graph-churn'].includes(scenario) && frame >= firstWrite) {
    dx = motion(lastWrite);
  } else if (scenario === 'graph-reattach' && frame >= firstWrite && Math.floor((lastWrite - 1) / 100) % 2 === 0) {
    dx = 0.24;
  } else if (scenario === 'graph-broad' || scenario === 'graph-deep') {
    dx = Math.floor(id / groupSize) % 2 === 0 ? motion(frame) : -motion(frame);
  }

  const generation = scenario === 'graph-resource' && frame >= firstWrite ? Math.floor((lastWrite - 1) / 100) + 1 : 0;

  return {
    dx,
    visible:
      (scenario !== 'graph-visibility' || id % 2 === frame % 2) &&
      (scenario !== 'graph-culling' || id % 10 === 0) &&
      ((scenario !== 'graph-depth' && scenario !== 'graph-alpha-test') || id % 2 === 0),
    rgb: palette[(id + generation) % materialCount(scenario)]!,
    edge: generation % 2 === 1 ? alternateEdge : geometry.edge,
  };
};
