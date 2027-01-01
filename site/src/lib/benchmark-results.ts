import { readReleaseBenchmark } from '../../../packages/exojs-bench/src/unified/release-result';
import snapshot from '../data/benchmarks-0.23.1.json';

// The package fixture follows the development branch. This published snapshot
// must stay tied to its release, including the browser and adapter versions.
export const release = readReleaseBenchmark(snapshot);
export const source = 'https://github.com/Exoridus/ExoJS/blob/44749f0472777c416c9b780b927620cd074bae28/packages/exojs-bench';
const versions = new Map<string, string>(
  release.libraries.flatMap(value =>
    (JSON.parse(value) as { name: string; version: string }[]).map(({ name, version }) => [name, version] as const),
  ),
);
const engines = new Map([
  ['exojs', ['ExoJS', '']],
  ['exojs-physics', ['ExoJS', '@codexo/exojs/physics/2d']],
  ['pixi', ['PixiJS', 'pixi.js']],
  ['phaser', ['Phaser', 'phaser']],
  ['rapier', ['Rapier', '@dimforge/rapier2d-compat']],
  ['nape-js', ['Nape-JS', '@newkrok/nape-js']],
  ['matter-js', ['Matter.js', 'matter-js']],
  ['planck', ['Planck', 'planck']],
]);
const workloads = [
  ['dynamic-heavy', 10000, 'Moving sprites', 'Move 750 sprites each frame through a four-level scene graph.'],
  ['batch-breaking', 5000, 'Many textures', 'Draw sprites in order using 40 textures.'],
  ['scrolling-world', 10000, 'Scrolling world', 'Move the camera in ExoJS and the container in PixiJS. Offscreen handling differs.'],
  ['many-dynamic', 1500, 'Moving bodies', 'Start every circle in motion inside four walls.'],
  ['box-stack', 5500, 'Box stack', 'Let columns of boxes settle on a floor.'],
  ['raycast', 1700, 'Ray queries', 'Step the field and cast 64 rays per step.'],
] as const;

export const resultsFor = (backend: 'cpu' | 'webgl2' | 'webgpu') =>
  workloads.flatMap(([scenario, load, title, description]) => {
    const rows = release.cells
      .flatMap(cell => {
        const engine = engines.get(cell.engine);

        if (
          !engine ||
          cell.scenario !== scenario ||
          cell.backend !== backend ||
          cell.load !== load ||
          cell.reasons.length ||
          cell.instrumentation !== 'timing' ||
          cell.cycle !== (backend === 'cpu' ? null : 1) ||
          cell.runs !== 3
        ) {
          return [];
        }

        const [name, pkg] = engine;
        const version = pkg ? versions.get(pkg) : release.engineVersion;
        const { medianCpuMs: median, medianP95Ms: p95, medianP99Ms: p99 } = cell;

        if (
          !version ||
          median === null ||
          p95 === null ||
          p99 === null ||
          ![median, p95, p99].every(value => Number.isFinite(value) && value > 0)
        ) {
          return [];
        }

        return [{ name, version, config: cell.config, median, p95, p99, unit: cell.unit }];
      })
      .sort((a, b) => a.median - b.median || a.name.localeCompare(b.name));

    if (new Set(rows.map(row => row.name)).size < 2 || !rows.some(row => row.name === 'ExoJS')) {
      return [];
    }

    return [{ scenario, load, title, description, rows }];
  });
