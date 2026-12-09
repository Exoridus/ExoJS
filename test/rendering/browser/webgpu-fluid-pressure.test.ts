import { DataTexture, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs';
import { ComputePressure, type ComputePressureOptions, FluidField, FluidObstacle, type GpuField } from '@codexo/exojs/vfx';
import { afterEach, beforeAll, expect, test } from 'vitest';

import { referenceGradientMode, referenceNorm, referenceProject } from '../../../packages/exojs-vfx/test/fluidReference';
import seedFragment from '../fixtures/vfx-seed.frag';
import seedWgsl from '../fixtures/vfx-seed.wgsl';
import { createWebGpuTestBackend } from './_backendSetup';

const owned: Array<{ destroy(): void }> = [];
const errors: string[] = [];
let backend: Awaited<ReturnType<typeof createWebGpuTestBackend>>;

beforeAll(async () => {
  backend = await createWebGpuTestBackend(64);
  backend.onRenderError.add(error => errors.push(error.message));
});

afterEach(() => {
  for (const resource of owned.splice(0).reverse()) {
    resource.destroy();
  }

  expect(errors.splice(0)).toEqual([]);
});

const own = <T extends { destroy(): void }>(resource: T): T => {
  owned.push(resource);

  return resource;
};

const read = async (field: GpuField): Promise<Float32Array> => {
  backend.flush();

  return backend.readPixels(field.texture, 0, 0, field.width, field.height, 'float32');
};

const seed = (field: GpuField, data: ArrayLike<number>): void => {
  const source = own(
    new DataTexture({ width: field.width, height: field.height, format: TextureFormat.Rgba32F, data: Float32Array.from(data) }),
  );
  const dummy = own(new RenderTexture(1, 1, { format: TextureFormat.Rgba16F }));
  const filter = own(new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: source } }));

  field.prepare(backend);
  filter.apply(backend, dummy, field.writeTexture);
  field.swap();
};

interface Setup {
  readonly width: number;
  readonly height: number;
  readonly extentX?: number;
  readonly extentY?: number;
  readonly obstacle?: FluidObstacle;
}

const project = async (setup: Setup, initial: ArrayLike<number>, solver: FluidField['pressureSolver'], pressureIterations = 32) => {
  const extentX = setup.extentX ?? setup.width;
  const extentY = setup.extentY ?? setup.height;
  const field = own(
    new FluidField({
      width: setup.width,
      height: setup.height,
      bounds: { x: 0, y: 0, width: extentX, height: extentY },
      pressureIterations,
      pressureSolver: solver,
      velocityDissipation: 0,
      densityDissipation: 0,
      temperatureDissipation: 0,
      buoyancy: 0,
      smokeWeight: 0,
      vorticity: 0,
    }),
  );

  if (setup.obstacle !== undefined) {
    field.addObstacle(setup.obstacle);
  }

  seed(field.velocity, initial);
  field.project(backend);
  const diagnostics = await read(field.diagnosticsField);
  const obstacles = await read(field.obstacleField);
  let residual = 0;

  for (let index = 0; index < diagnostics.length; index += 4) {
    residual += diagnostics[index]! ** 2;
  }

  return {
    field,
    velocity: await read(field.velocity),
    residual: Math.sqrt(residual),
    solids: Array.from({ length: setup.width * setup.height }, (_, cell) => obstacles[cell * 4]!),
    passes: field.stats.lastPasses,
  };
};

const maxFaceError = (actual: Float32Array, expected: Float64Array): number => {
  let error = 0;

  for (let index = 0; index < expected.length; index += 4) {
    error = Math.max(error, Math.abs(actual[index]! - expected[index]!), Math.abs(actual[index + 1]! - expected[index + 1]!));
  }

  return error;
};

const fused = (options: ComputePressureOptions = {}): ComputePressure => new ComputePressure({ strategy: 'fused', ...options });

test('fused sweeps agree with the dense reference around an obstacle on anisotropic cells', async () => {
  const domain = { width: 16, height: 16, extentX: 16, extentY: 24 };
  const setup = { ...domain, obstacle: new FluidObstacle({ kind: 'box', x: 9, y: 12, width: 4, height: 6 }) };
  const initial = referenceGradientMode(domain, 4, 3);
  const jacobi = await project(setup, initial, null, 128);
  const expected = referenceProject({ ...domain, solids: jacobi.solids }, initial);

  for (const smoother of ['jacobi', 'red-black'] as const) {
    const result = await project(setup, initial, fused({ iterations: 128, smoother }));

    expect(result.solids.some(Boolean)).toBe(true);
    expect(maxFaceError(result.velocity, expected)).toBeLessThan(0.006);
    expect(result.field.pressureSolver).toBeInstanceOf(ComputePressure);
    expect((result.field.pressureSolver as ComputePressure).resolvedStrategy).toBe('fused');
  }

  // Walls and solids use the fragment stencil: the damped-Jacobi fused sweeps track the fragment loop.
  const same = await project(setup, initial, fused({ iterations: 128, smoother: 'jacobi' }));

  expect(maxFaceError(same.velocity, Float64Array.from(jacobi.velocity))).toBeLessThan(0.004);
});

test('fused sweeps reach a smaller divergence residual than fragment Jacobi at the same sweep budget', async () => {
  const domain = { width: 32, height: 32 };
  const setup = { ...domain, obstacle: new FluidObstacle({ kind: 'box', x: 20, y: 12, width: 4, height: 10 }) };
  const slow = referenceGradientMode(domain, 1, 1);
  const detail = referenceGradientMode(domain, 5, 3);
  const initial = slow.map((value, index) => value + 0.3 * detail[index]!);
  const unprojected = referenceNorm(initial);
  const rows: Array<Record<string, number>> = [];

  for (const budget of [8, 16, 32, 64]) {
    const fragment = await project(setup, initial, null, budget);
    const jacobi = await project(setup, initial, fused({ iterations: budget, smoother: 'jacobi' }));
    const redBlack = await project(setup, initial, fused({ iterations: budget, smoother: 'red-black' }));

    rows.push({ budget, fragment: fragment.residual, jacobi: jacobi.residual, redBlack: redBlack.residual });
    expect(jacobi.residual / fragment.residual).toBeGreaterThan(0.85);
    expect(jacobi.residual / fragment.residual).toBeLessThan(1.15);
    expect(redBlack.residual).toBeLessThan(jacobi.residual);
    expect(jacobi.passes).toBeLessThan(fragment.passes);
  }

  expect(rows.at(-1)!['redBlack']).toBeLessThan(rows[0]!['redBlack']!);
  expect(rows.at(-1)!['redBlack']).toBeLessThan(unprojected * 0.1);
});

test('fused sweeps handle grids that are not tile multiples and every fusion depth', async () => {
  const domain = { width: 33, height: 17, extentX: 33, extentY: 17 };
  const setup = { ...domain, obstacle: new FluidObstacle({ kind: 'box', x: 20, y: 8, width: 5, height: 5 }) };
  const initial = referenceGradientMode(domain, 4, 3);
  const reference = await project(setup, initial, fused({ iterations: 128, sweepsPerDispatch: 1 }));
  const expected = referenceProject({ ...domain, solids: reference.solids }, initial);

  for (const sweepsPerDispatch of [1, 2, 3, 4]) {
    const result = await project(setup, initial, fused({ iterations: 128, sweepsPerDispatch }));

    expect(maxFaceError(result.velocity, expected)).toBeLessThan(0.01);
    // Fusion changes only where sweeps run, never their arithmetic.
    expect(maxFaceError(result.velocity, Float64Array.from(reference.velocity))).toBeLessThan(0.004);
  }
});

test('auto selects fused on hardware adapters and fragment on software adapters once per device', async () => {
  const solver = new ComputePressure();
  const initial = referenceGradientMode({ width: 16, height: 16 }, 1, 1);
  const result = await project({ width: 16, height: 16 }, initial, solver);
  const software = (backend.device.adapterInfo as GPUAdapterInfo | undefined)?.isFallbackAdapter === true;

  expect(solver.resolvedStrategy).toBe(software ? 'fragment' : 'fused');
  expect(result.residual).toBeLessThan(referenceNorm(initial));
});
