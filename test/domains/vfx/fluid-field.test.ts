import { MacCormackAdvection } from '../../../src/vfx/MacCormackAdvection';
import { Signal } from '@codexo/exojs';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { type DataTexture, RenderTexture, ShaderFilter } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { FluidField } from '../../../src/vfx/FluidField';
import { FluidObstacle } from '../../../src/vfx/FluidObstacle';
import { FluidSource } from '../../../src/vfx/FluidSource';
import { MultigridPressure } from '../../../src/vfx/MultigridPressure';
import { referenceDivergence, referenceGradientMode, referenceNorm, referenceProject } from './fluidReference';

const backendFixture = () => {
  const lost = new Signal();
  const restored = new Signal();
  const availability = { lost: false };
  const clears = vi.fn((_descriptor: unknown, body: () => void) => body());
  const backend = {
    backendType: RenderBackendType.WebGl2,
    maxTextureSize: 4096,
    context: { isContextLost: () => availability.lost },
    onContextLost: lost,
    onContextRestored: restored,
    getColorFormatCapabilities: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
    passCoordinator: { withChildPass: clears },
  } as unknown as RenderBackend;

  return { backend, lost, restored, clears, availability };
};

interface PassSnapshot {
  readonly operation: number;
  readonly impulse: number;
  readonly sourceCount: number;
  readonly source: Float32Array;
  readonly input: RenderTexture;
  readonly output: RenderTexture;
}

const capturePasses = (): PassSnapshot[] => {
  const calls: PassSnapshot[] = [];

  vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(function (this: ShaderFilter, _backend, input, output) {
    const control = this.uniforms['uControl'] as Float32Array;
    const sources = this.uniforms['uSources'] as DataTexture;

    calls.push({
      operation: control[0]!,
      impulse: control[3]!,
      sourceCount: control[1]!,
      source: new Float32Array(sources.buffer),
      input,
      output,
    });
    expect(input).not.toBe(output);

    for (const value of Object.values(this.uniforms)) {
      if (value instanceof RenderTexture) {
        expect(value).not.toBe(output);
      }
    }
  });

  return calls;
};

afterEach(() => vi.restoreAllMocks());

describe('FluidField scheduling and ownership', () => {
  test('releases every owned field and listener when a filter teardown throws', () => {
    const { backend, lost, restored } = backendFixture();
    const field = new FluidField({ width: 16, height: 16 });

    field.execute(backend);
    vi.spyOn(ShaderFilter.prototype, 'destroy').mockImplementation(() => {
      throw new Error('test filter teardown failed');
    });
    expect(() => field.destroy()).toThrow(AggregateError);

    for (const resource of [field.velocity, field.scalars, field.dye, field.pressure, field.diagnosticsField, field.obstacleField]) {
      expect(resource.destroyed).toBe(true);
    }

    expect(lost.count).toBe(0);
    expect(restored.count).toBe(0);
    expect(() => field.destroy()).not.toThrow();
  });

  test('bounds all persistent storage and prevents non-finite simulation state', () => {
    expect(() => new FluidField({ width: 15 })).toThrow(RangeError);
    expect(() => new FluidField({ height: 513 })).toThrow(RangeError);
    expect(() => new FluidField({ pressureIterations: 129 })).toThrow(RangeError);
    expect(() => new FluidField({ fixedStep: 0 })).toThrow(RangeError);
    const field = new FluidField({ width: 32, height: 16 });

    expect(field.stats.memoryBytes).toBe(32 * 16 * 96 + 4608);
    expect(field.velocity.layout).toBe('staggered');
    expect(field.scalars.channels.slice(0, 2)).toEqual(['density', 'temperature']);
    expect(() => field.update(Number.NaN)).toThrow(RangeError);
    expect(() => field.update(-1)).toThrow(RangeError);
    field.destroy();
    field.destroy();
    expect(field.velocity.destroyed).toBe(true);
    expect(field.dye.destroyed).toBe(true);
    expect(() => field.update(0)).toThrow('destroyed');
  });

  test('runs one fixed step after two half steps and only once across camera consumers', () => {
    const { backend, clears } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({ width: 16, height: 16, pressureIterations: 4 });

    field.update(1 / 120);
    field.execute(backend);
    expect(field.stats.lastSteps).toBe(0);
    expect(clears).toHaveBeenCalledTimes(12);
    expect(passes).toHaveLength(0);
    field.update(1 / 120);
    field.execute(backend);
    expect(field.stats.lastSteps).toBe(1);
    expect(field.stats.lastPasses).toBe(15);
    expect(passes.filter(pass => pass.operation === 5)).toHaveLength(4);
    const published = field.velocity.texture;

    field.execute(backend);
    expect(field.stats.lastSteps).toBe(0);
    expect(field.stats.lastPasses).toBe(0);
    expect(field.velocity.texture).toBe(published);
    expect(clears).toHaveBeenCalledTimes(12);
    field.destroy();
  });

  test('drops excessive catchup explicitly and applies impulses once across substeps', () => {
    const { backend } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({ width: 16, height: 16, pressureIterations: 4, maxSubsteps: 3 });
    const color: [number, number, number] = [1, 0.3, 0.1];

    field.impulse({ x: 8, y: 8, density: 5, color });
    color[0] = 8;
    field.update(0.5);
    field.execute(backend);
    expect(field.stats.lastSteps).toBe(3);
    expect(field.stats.droppedTime).toBeCloseTo(0.45, 12);
    expect(passes.filter(pass => pass.operation === 3).map(pass => pass.impulse)).toEqual([1, 0, 0]);
    const injection = passes.find(pass => pass.operation === 3)!;

    expect(injection.sourceCount).toBe(1);
    expect(injection.source[3]).toBe(1);
    expect(injection.source[12]).toBe(1);
    field.simulate(backend, 1 / 60);
    expect(passes.at(-1)!.sourceCount).toBe(0);
    field.destroy();
  });

  test('keeps source coordinates local and updates persistent emitters without recreating textures', () => {
    const { backend } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({
      width: 16,
      height: 16,
      bounds: { x: 900000, y: -900000, width: 4, height: 2 },
      pressureIterations: 4,
    });
    const source = new FluidSource({ x: 900001, y: -899999, radius: 0.25, density: 3 });
    const a = field.scalars.texture;
    const b = field.scalars.writeTexture;

    field.addSource(source).addSource(source);
    field.simulate(backend, 1 / 60);
    expect(passes.at(-1)!.sourceCount).toBe(1);
    expect(passes.at(-1)!.source[0]).toBe(1);
    expect(passes.at(-1)!.source[1]).toBe(1);
    expect(passes.at(-1)!.source[3]).toBe(0);
    source.x += 1;
    source.density = 4;
    field.simulate(backend, 1 / 60);
    expect(passes.at(-1)!.source[0]).toBe(2);
    expect(passes.at(-1)!.source[8]).toBe(4);
    expect(new Set([field.scalars.texture, field.scalars.writeTexture])).toEqual(new Set([a, b]));
    field.removeSource(source);
    field.simulate(backend, 1 / 60);
    expect(passes.at(-1)!.sourceCount).toBe(0);
    field.destroy();
  });

  test('projection is an independent GPU seam and consumes neither pending time nor impulses', () => {
    const { backend } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({ width: 16, height: 16, pressureIterations: 8 });

    field.impulse({ density: 1 });
    field.update(1 / 60);
    field.project(backend);
    expect(field.stats.lastSteps).toBe(0);
    expect(field.stats.simulationTime).toBe(0);
    expect(passes.some(pass => [1, 3, 7, 8].includes(pass.operation))).toBe(false);
    expect(passes.filter(pass => pass.operation === 5)).toHaveLength(8);
    field.execute(backend);
    expect(field.stats.lastSteps).toBe(1);
    expect(passes.at(-1)!.sourceCount).toBe(1);
    field.destroy();
  });

  test('pauses, resets history on resize/recovery and owns lifecycle listeners', () => {
    const { backend, lost, restored, clears } = backendFixture();
    capturePasses();
    const field = new FluidField({ width: 16, height: 16, pressureIterations: 4 });

    field.paused = true;
    field.simulate(backend, 0.5);
    expect(field.stats.steps).toBe(0);
    expect(field.stats.droppedTime).toBe(0);
    field.paused = false;
    field.simulate(backend, 1 / 60);
    expect(field.stats.steps).toBe(1);
    expect(lost.count).toBe(6);
    lost.dispatch();
    restored.dispatch();
    field.execute(backend);
    expect(clears).toHaveBeenCalledTimes(24);
    field.impulse({ density: 2 });
    field.resize(32, 16);
    field.execute(backend);
    expect(clears).toHaveBeenCalledTimes(36);
    expect(field.stats.simulationTime).toBe(0);
    expect(field.stats.memoryBytes).toBe(32 * 16 * 96 + 4608);
    field.destroy();
    expect(lost.count).toBe(0);
    expect(restored.count).toBe(0);
  });

  test('caps input queues and validates mutated source data before submission', () => {
    const { backend } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({ width: 16, height: 16 });

    for (let index = 0; index < 32; index++) {
      expect(field.impulse({ x: index })).toBe(true);
      field.addSource(new FluidSource());
    }

    expect(field.impulse({})).toBe(false);
    expect(() => field.addSource(new FluidSource())).toThrow('32');

    for (let index = 0; index < 16; index++) {
      field.addObstacle(new FluidObstacle());
    }

    expect(() => field.addObstacle(new FluidObstacle())).toThrow('16');
    field.reset();
    field.windX = Number.POSITIVE_INFINITY;
    field.update(1 / 60);
    expect(() => field.execute(backend)).toThrow(RangeError);
    expect(passes).toHaveLength(0);
    field.destroy();
  });

  test('rejects malformed RGB input before it can poison persistent GPU history', () => {
    const { backend } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({ width: 16, height: 16 });
    const source = new FluidSource();

    field.addSource(source);
    source.color = [1, 0] as unknown as readonly [number, number, number];
    expect(() => field.simulate(backend, 1 / 60)).toThrow('exactly three');
    expect(passes).toHaveLength(0);
    expect(() => field.impulse({ color: [1, 0, 0, 1] as unknown as readonly [number, number, number] })).toThrow('exactly three');
    source.color = [1, 0, 0];
    const obstacle = new FluidObstacle();

    field.addObstacle(obstacle);
    obstacle.kind = 'typo' as 'circle';
    expect(() => field.execute(backend)).toThrow('circle or box');
    expect(passes).toHaveLength(0);
    obstacle.kind = 'circle';
    field.execute(backend);
    expect(field.stats.lastSteps).toBe(1);
    expect(passes.length).toBeGreaterThan(0);
    expect(passes.at(-1)!.source.every(Number.isFinite)).toBe(true);
    field.destroy();
  });

  test('skips unavailable backend submissions and resumes after history recovery', () => {
    const { backend, lost, restored, availability } = backendFixture();
    const passes = capturePasses();
    const field = new FluidField({ width: 16, height: 16, pressureIterations: 4 });

    field.simulate(backend, 1 / 60);
    const submitted = passes.length;

    availability.lost = true;
    lost.dispatch();
    field.update(1 / 60);
    field.execute(backend);
    field.project(backend);
    expect(passes).toHaveLength(submitted);
    expect(field.stats.lastPasses).toBe(0);
    expect(field.stats.steps).toBe(1);
    availability.lost = false;
    restored.dispatch();
    field.execute(backend);
    expect(field.stats.steps).toBe(2);
    expect(field.stats.lastPasses).toBe(27);
    field.destroy();
  });
});

describe('Independent pressure qualification reference', () => {
  test('annihilates a manufactured Neumann gradient on anisotropic cells', () => {
    const domain = { width: 8, height: 6, extentX: 24, extentY: 3 };
    const input = referenceGradientMode(domain, 1, 2);
    const divergence = referenceDivergence(domain, input);
    const hx = domain.extentX / domain.width;
    const hy = domain.extentY / domain.height;
    const eigenvalue = -4 * (Math.sin(Math.PI / (2 * domain.width)) / hx) ** 2 - 4 * (Math.sin(Math.PI / domain.height) / hy) ** 2;

    for (let y = 0; y < domain.height; y++) {
      for (let x = 0; x < domain.width; x++) {
        const pressure = Math.cos((Math.PI * (x + 0.5)) / domain.width) * Math.cos((2 * Math.PI * (y + 0.5)) / domain.height);

        expect(divergence[y * domain.width + x]).toBeCloseTo(eigenvalue * pressure, 12);
      }
    }

    const output = referenceProject(domain, input);

    expect(referenceNorm(output)).toBeLessThan(1e-12);
    expect(referenceNorm(referenceDivergence(domain, output))).toBeLessThan(1e-12);
  });

  test('projects disconnected obstacle regions independently without adding kinetic energy', () => {
    const width = 8;
    const height = 6;
    const solids = Uint8Array.from({ length: width * height }, (_, index) => (index % width === 4 ? 1 : 0));
    const input = Float64Array.from({ length: width * height * 4 }, (_, index) => Math.sin(index * 0.743));
    const domain = { width, height, solids };
    const result = referenceProject(domain, input);

    expect(referenceNorm(referenceDivergence(domain, result))).toBeLessThan(1e-12);
    expect(referenceNorm(result)).toBeLessThan(referenceNorm(input));
    const twice = referenceProject(domain, result);

    for (let index = 0; index < result.length; index++) {
      expect(twice[index]).toBeCloseTo(result[index]!, 12);
    }
  });

  test('owns its scalar transport strategy and accounts for its memory', () => {
    const field = new FluidField({ width: 16, height: 16 });
    const baseline = field.stats.memoryBytes;
    const first = new MacCormackAdvection();
    const second = new MacCormackAdvection();
    vi.spyOn(first, 'memoryBytes', 'get').mockReturnValue(512);
    vi.spyOn(second, 'memoryBytes', 'get').mockReturnValue(256);
    vi.spyOn(first, 'destroy');
    vi.spyOn(second, 'destroy');

    field.advection = first;
    expect(field.stats.memoryBytes).toBe(baseline + 512);
    expect(field.stats.renderTextures).toBe(14);
    field.advection = first;
    expect(first.destroy).not.toHaveBeenCalled();
    field.advection = second;
    expect(first.destroy).toHaveBeenCalledOnce();
    field.advection = null;
    expect(second.destroy).toHaveBeenCalledOnce();
    expect(field.stats.memoryBytes).toBe(baseline);
    expect(field.stats.renderTextures).toBe(12);
    field.advection = first;
    field.destroy();
    expect(first.destroy).toHaveBeenCalledTimes(2);
    expect(() => {
      field.advection = second;
    }).toThrow('destroyed');
  });
});

describe('MultigridPressure', () => {
  test('replaces the Jacobi loop with V-cycles over halved levels and owns its resources', () => {
    const { backend } = backendFixture();
    const passes = capturePasses();
    const solver = new MultigridPressure({ cycles: 2 });
    const field = new FluidField({ width: 32, height: 20, pressureIterations: 64, pressureSolver: solver });

    field.project(backend);
    // Levels 16x10, 8x5, 4x3 and 2x2: six passes per finer level and four coarsest sweeps.
    // The second cycle first refines velocity with three fullscreen passes.
    expect(field.stats.lastPasses).toBe(12 + 6 + 2 * (6 * 4 + 4) + 3);
    expect(passes.filter(pass => pass.operation === 9)).toHaveLength(2);
    expect(solver.renderTextures).toBe(8);
    expect(field.stats.renderTextures).toBe(20);
    expect(solver.memoryBytes).toBe((16 * 10 + 8 * 5 + 4 * 3 + 2 * 2) * 16);
    expect(field.stats.memoryBytes).toBe(32 * 20 * 96 + solver.memoryBytes + 4608);
    field.resize(16, 16);
    field.project(backend);
    expect(solver.renderTextures).toBe(6);
    field.destroy();
    expect(solver.memoryBytes).toBe(0);
    expect(() => solver.solvePressure(field, backend)).toThrow('destroyed');
  });

  test('rejects cycle counts outside 1 through 8 and non-integers', () => {
    expect(() => new MultigridPressure({ cycles: 0 })).toThrow(RangeError);
    expect(() => new MultigridPressure({ cycles: 9 })).toThrow(RangeError);
    expect(() => new MultigridPressure({ cycles: 1.5 })).toThrow(RangeError);
    expect(new MultigridPressure().cycles).toBe(2);
  });
});

test('rejects incomplete native solvers at admission without taking ownership', () => {
  const impostor = { memoryBytes: 0, renderTextures: 0, destroy: vi.fn() };
  expect(() => new FluidField({ pressureSolver: impostor as never })).toThrow(/Pressure/);
  expect(() => new FluidField({ advection: impostor as never })).toThrow(/Advection/);
  const field = new FluidField();
  expect(() => {
    field.advection = impostor as never;
  }).toThrow(/Advection/);
  expect(field.advection).toBeNull();
  field.destroy();
  expect(impostor.destroy).not.toHaveBeenCalled();
});
