import { Signal } from '@codexo/exojs';
import { RenderTexture, ShaderFilter } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { FeedbackField } from '../../../src/vfx/FeedbackField';
import { GpuField } from '../../../src/vfx/GpuField';

const backendFixture = () => {
  const lost = new Signal();
  const restored = new Signal();
  const availability = { lost: false };
  const backend = {
    backendType: RenderBackendType.WebGl2,
    maxTextureSize: 4096,
    context: { isContextLost: () => availability.lost },
    onContextLost: lost,
    onContextRestored: restored,
    getColorFormatCapabilities: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
    passCoordinator: { withChildPass: (_descriptor: unknown, body: () => void) => body() },
  } as unknown as RenderBackend;

  return { backend, lost, restored, availability };
};

const capture = () => {
  const passes: Array<{
    readonly evolution: Float32Array;
    readonly flags: Float32Array;
    readonly sourceDomain: Float32Array;
    readonly velocityDomain: Float32Array;
  }> = [];

  vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(function (this: ShaderFilter, _backend, input, output) {
    expect(input).not.toBe(output);

    for (const value of Object.values(this.uniforms)) {
      if (value instanceof RenderTexture) {
        expect(value).not.toBe(output);
      }
    }

    passes.push({
      evolution: new Float32Array(this.uniforms['uEvolution'] as Float32Array),
      flags: new Float32Array(this.uniforms['uFlags'] as Float32Array),
      sourceDomain: new Float32Array(this.uniforms['uSourceDomain'] as Float32Array),
      velocityDomain: new Float32Array(this.uniforms['uVelocityDomain'] as Float32Array),
    });
  });

  return passes;
};

afterEach(() => vi.restoreAllMocks());

describe('FeedbackField temporal contract', () => {
  test('releases history after filter teardown failure and keeps borrowed inputs alive', () => {
    const { backend, lost, restored } = backendFixture();
    const source = new GpuField({ width: 8, height: 8 });
    const history = new FeedbackField({ width: 8, height: 8 });

    history.setSource(source);
    history.execute(backend);
    vi.spyOn(ShaderFilter.prototype, 'destroy').mockImplementation(() => {
      throw new Error('test filter teardown failed');
    });
    expect(() => history.destroy()).toThrow(AggregateError);
    expect(history.field.destroyed).toBe(true);
    expect(source.destroyed).toBe(false);
    expect(lost.count).toBe(0);
    expect(restored.count).toBe(0);
    expect(() => history.destroy()).not.toThrow();
    source.destroy();
  });

  test.each([0, 1e-10, 0.8, 30])('integrates a constant source rate with decay %s', decay => {
    const { backend } = backendFixture();
    const passes = capture();
    const source = new GpuField({ width: 8, height: 8 });
    const history = new FeedbackField({ width: 16, height: 16, decay });

    history.setSource(source, 1.7);

    for (let frame = 0; frame < 60; frame++) {
      history.simulate(backend, 1 / 60);
    }

    let integrated = 0;

    for (const pass of passes) {
      integrated = integrated * pass.evolution[0]! + 2.5 * pass.evolution[1]! * pass.evolution[2]!;
    }

    const expected = decay === 0 ? 2.5 * 1.7 : (2.5 * 1.7 * -Math.expm1(-decay)) / decay;

    // This checks the uniform integration contract in float32; native half-float
    // texture roundoff is qualified separately in the browser suite.
    expect(Math.abs(integrated - expected)).toBeLessThan(3e-6 * Math.max(1, expected));
    expect(history.stats.steps).toBe(60);
    expect(history.stats.memoryBytes).toBe(16 * 16 * 16);
    history.destroy();
    expect(source.destroyed).toBe(false);
    source.destroy();
  });

  test('uses independent field bounds and selects staggered reconstruction explicitly', () => {
    const { backend } = backendFixture();
    const passes = capture();
    const source = new GpuField({ width: 32, height: 8, bounds: { x: 900020, y: -899990, width: 80, height: 20 } });
    const velocity = new GpuField({
      width: 16,
      height: 32,
      bounds: { x: 899950, y: -900050, width: 200, height: 100 },
      units: 'domain-per-second',
      layout: 'staggered',
    });
    const history = new FeedbackField({ width: 8, height: 8, bounds: { x: 900000, y: -900000, width: 100, height: 50 }, velocity });

    history.setSource(source);
    history.simulate(backend, 1 / 60);
    expect(Array.from(passes[0]!.sourceDomain)).toEqual([20, 10, 80, 20]);
    expect(Array.from(passes[0]!.velocityDomain)).toEqual([-50, -50, 200, 100]);
    expect(Array.from(passes[0]!.flags.slice(0, 3))).toEqual([1, 1, 1]);
    const published = history.field.texture;

    history.execute(backend);
    expect(history.field.texture).toBe(published);
    expect(passes).toHaveLength(1);
    history.destroy();
    expect(source.destroyed).toBe(false);
    expect(velocity.destroyed).toBe(false);
    source.destroy();
    velocity.destroy();
  });

  test('bounds catchup and clears owned history after resize, reset and recovery', () => {
    const { backend, lost, restored } = backendFixture();
    const passes = capture();
    const history = new FeedbackField({ width: 8, height: 8, maxSubsteps: 2 });

    history.simulate(backend, 0.5);
    expect(history.stats.lastSteps).toBe(2);
    expect(history.stats.lastPasses).toBe(4);
    expect(history.stats.droppedTime).toBeCloseTo(0.5 - 2 / 60);
    expect(passes).toHaveLength(2);
    const initialGeneration = history.field.generation;

    history.paused = true;
    history.simulate(backend, 1);
    expect(history.stats.lastSteps).toBe(0);
    lost.dispatch();
    restored.dispatch();
    history.execute(backend);
    expect(history.field.generation).toBeGreaterThan(initialGeneration);
    expect(history.stats.lastPasses).toBe(2);
    history.resize(16, 8);
    history.execute(backend);
    expect(history.stats.lastPasses).toBe(2);
    expect(history.stats.memoryBytes).toBe(16 * 8 * 16);
    expect(history.stats.simulationTime).toBe(0);
    history.reset();
    history.execute(backend);
    expect(history.stats.lastPasses).toBe(2);
    history.destroy();
    history.destroy();
    expect(lost.count).toBe(0);
    expect(() => history.update(0)).toThrow('destroyed');
  });

  test('requires compatible live source and velocity contracts', () => {
    const history = new FeedbackField();
    const scalar = new GpuField({ width: 8, height: 8 });
    const staggered = new GpuField({ width: 8, height: 8, layout: 'staggered', units: 'domain-per-second' });
    const displacement = new GpuField({ width: 8, height: 8, units: 'domain' });

    expect(() => (history.velocity = scalar)).toThrow('domain-per-second');
    expect(() => history.setSource(staggered)).toThrow('centered');
    expect(() => history.setSource(displacement)).toThrow('matching units');
    expect(() => history.setSource(scalar, Number.NaN)).toThrow(RangeError);
    scalar.destroy();
    expect(() => history.setSource(scalar)).toThrow('live');
    history.destroy();
    staggered.destroy();
    displacement.destroy();
  });

  test('preserves bounded queued time without submitting against a lost context', () => {
    const { backend, availability, lost, restored } = backendFixture();
    const passes = capture();
    const history = new FeedbackField({ width: 8, height: 8 });

    history.simulate(backend, 1 / 60);
    availability.lost = true;
    lost.dispatch();
    history.simulate(backend, 1 / 60);
    expect(passes).toHaveLength(1);
    expect(history.stats.lastPasses).toBe(0);
    expect(history.stats.steps).toBe(1);
    availability.lost = false;
    restored.dispatch();
    history.execute(backend);
    expect(passes).toHaveLength(2);
    expect(history.stats.lastPasses).toBe(3);
    history.destroy();
  });
});
