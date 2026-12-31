/// <reference lib="dom" />
/// <reference types="@webgpu/types" />

export interface FluidPressureCellOptions {
  readonly strategy: 'fragment-jacobi' | 'multigrid' | 'fused';
  readonly size: number;
  readonly iterations: number;
  readonly sweepsPerDispatch?: number;
  readonly projections: number;
  readonly repetitions: number;
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

/** Browser workload: one projection strategy on one grid, timed and measured for residual divergence. */
export const runFluidPressureCell = async (options: FluidPressureCellOptions) => {
  const root = '';
  const core = (await import(`${root}/esm/index.js`)) as typeof import('@codexo/exojs');
  const vfx = (await import(`${root}/esm/vfx/index.js`)) as typeof import('@codexo/exojs/vfx');
  const canvas = document.createElement('canvas');

  canvas.width = canvas.height = 64;
  document.body.append(canvas);
  const app = new core.Application({
    canvas: { element: canvas, width: 64, height: 64, pixelRatio: 1 },
    backend: { type: 'webgpu' },
    hello: false,
  });

  await app.start();
  app.stop();
  const backend = app.backend as unknown as import('@codexo/exojs/rendering/sdk').WebGpuBackend;
  const device = backend.device;
  const info = (device as GPUDevice & { adapterInfo?: GPUAdapterInfo }).adapterInfo;
  const { strategy, size, iterations } = options;
  const solver =
    strategy === 'multigrid'
      ? new vfx.MultigridPressure({ cycles: 2 })
      : strategy === 'fused'
        ? new vfx.ComputePressure({
            strategy: 'fused',
            iterations,
            sweepsPerDispatch: options.sweepsPerDispatch ?? 4,
          })
        : null;
  const field = new vfx.FluidField({
    width: size,
    height: size,
    bounds: { x: 0, y: 0, width: size, height: size },
    pressureIterations: Math.max(4, iterations),
    pressureSolver: solver,
    velocityDissipation: 0,
    buoyancy: 0,
    vorticity: 0,
  });

  field.addObstacle(new vfx.FluidObstacle({ kind: 'box', x: size * 0.62, y: size * 0.4, width: size * 0.12, height: size * 0.3 }));
  field.addSource(
    new vfx.FluidSource({ x: size * 0.3, y: size * 0.5, radius: size * 0.2, radialVelocity: 400, velocityX: 120, density: 1 }),
  );
  field.simulate(backend, 1 / 60);
  backend.flush();
  await device.queue.onSubmittedWorkDone();
  const diagnostics = await backend.readPixels(field.diagnosticsField.texture, 0, 0, size, size, 'float32');
  let residual = 0;

  for (let index = 0; index < diagnostics.length; index += 4) {
    residual += diagnostics[index]! ** 2;
  }

  const wall: number[] = [];
  const submission: number[] = [];
  let passes = 0;

  // Untimed warmup compiles pipelines and bind groups.
  field.project(backend);
  backend.flush();
  await device.queue.onSubmittedWorkDone();

  for (let repetition = 0; repetition < options.repetitions; repetition++) {
    const submitted: number[] = [];
    const start = performance.now();

    for (let projection = 0; projection < options.projections; projection++) {
      field.project(backend);
      submitted.push(field.stats.cpuSubmissionMs);
      passes = field.stats.lastPasses;
    }

    backend.flush();
    await device.queue.onSubmittedWorkDone();
    wall.push((performance.now() - start) / options.projections);
    submission.push(median(submitted));
  }

  const result = {
    ...options,
    resolvedStrategy: solver instanceof vfx.ComputePressure ? solver.resolvedStrategy : null,
    adapter: {
      vendor: info?.vendor,
      architecture: info?.architecture,
      description: info?.description,
      isFallbackAdapter: info?.isFallbackAdapter,
    },
    divergenceResidual: Math.sqrt(residual),
    passesPerProjection: passes,
    medianWallMsPerProjection: median(wall),
    medianCpuSubmissionMs: median(submission),
    wallSamplesMs: wall,
    memoryBytes: field.stats.memoryBytes,
    renderTextures: field.stats.renderTextures,
  };

  field.destroy();
  await app.destroy();
  canvas.remove();

  return result;
};
