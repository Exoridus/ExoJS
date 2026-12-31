import { Signal } from '@codexo/exojs';
import {
  BloomFilter,
  type DataTexture,
  type RenderingContext,
  type RenderTexture,
  ShaderFilter,
  TextureFormat,
} from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { FluidField } from '../../../src/vfx/FluidField';
import { FluidRenderer } from '../../../src/vfx/FluidRenderer';
import { OpticalGlow } from '../../../src/vfx/OpticalGlow';

const fixture = () => {
  const state = { lost: false };
  const backend = {
    backendType: RenderBackendType.WebGl2,
    maxTextureSize: 4096,
    context: { isContextLost: () => state.lost },
    onContextLost: new Signal(),
    onContextRestored: new Signal(),
    getColorFormatCapabilities: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
    passCoordinator: { withChildPass: (_descriptor: unknown, body: () => void) => body() },
  } as unknown as RenderBackend;
  const render = vi.fn();
  const context = { backend, render } as unknown as RenderingContext;

  return { state, backend, context, render };
};

const submissions = () => {
  const values: Array<{ input: RenderTexture; output: RenderTexture; uniforms: Record<string, unknown> }> = [];
  vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(function (this: ShaderFilter, _backend, input, output) {
    values.push({
      input,
      output,
      uniforms: Object.fromEntries(
        Object.entries(this.uniforms).map(([name, value]) => [name, value instanceof Float32Array ? new Float32Array(value) : value]),
      ),
    });
  });

  return values;
};

afterEach(() => vi.restoreAllMocks());

describe('field presentation ownership and scheduling', () => {
  test('prepares borrowed colorized texture without simulation, sprite presentation or filter ownership', () => {
    const { state, backend, render } = fixture();
    const passes = submissions();
    const fluid = new FluidField({ width: 16, height: 16, bounds: { x: 0, y: 0, width: 60, height: 40 } });
    const display = new FluidRenderer(fluid);
    const advance = vi.spyOn(fluid, 'execute');
    const prepare = vi.spyOn(fluid.scalars, 'prepare');
    const texture = display.prepareTexture(backend);
    expect(texture).toBe(display.texture);
    expect(texture.width).toBe(30);
    expect(texture.height).toBe(20);
    expect(advance).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(passes).toHaveLength(1);
    expect(passes[0]!.output).toBe(texture);
    fluid.scalars.swap();
    fluid.dye.swap();
    display.prepareTexture(backend);
    expect(passes[1]!.input).toBe(fluid.scalars.texture);
    expect(passes[1]!.uniforms['uDye']).toBe(fluid.dye.texture);
    prepare.mockClear();
    state.lost = true;
    expect(display.prepareTexture(backend)).toBe(texture);
    expect(prepare).not.toHaveBeenCalled();
    expect(passes).toHaveLength(2);
    display.destroy();
    expect(() => display.prepareTexture(backend)).toThrow('destroyed');
    expect(fluid.scalars.destroyed).toBe(false);
    fluid.destroy();
  });

  test('presents the latest GPU surfaces independently of simulation and texel resolution', () => {
    const { backend, context, render } = fixture();
    const passes = submissions();
    const fluid = new FluidField({ width: 32, height: 16, bounds: { x: 30, y: -20, width: 500, height: 200 } });
    const display = new FluidRenderer(fluid, { resolution: 0.5 });
    const advance = vi.spyOn(fluid, 'execute').mockImplementation(() => {});

    display.render(context);
    expect(advance).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(1);
    expect(display.texture.width).toBe(250);
    expect(display.texture.height).toBe(100);
    expect(display.texture.format).toBe(TextureFormat.Rgba16F);
    expect(display.texture.premultiplyAlpha).toBe(true);
    expect(display.memoryBytes).toBe(250 * 100 * 8);
    const target = display.texture;
    const first = passes[0]!;
    expect(first.input).toBe(fluid.scalars.texture);
    expect(first.output).not.toBe(first.input);
    fluid.scalars.swap();
    fluid.dye.swap();
    fluid.velocity.swap();
    display.execute(context);
    expect(advance).toHaveBeenCalledExactlyOnceWith(backend);
    expect(passes[1]!.input).toBe(fluid.scalars.texture);
    expect(passes[1]!.input).not.toBe(first.input);
    expect(passes[1]!.uniforms['uDye']).toBe(fluid.dye.texture);
    expect(passes[1]!.uniforms['uVelocity']).toBe(fluid.velocity.texture);
    expect(display.texture).toBe(target);
    fluid.resize(64, 32);
    display.render(context);
    expect(display.texture).toBe(target);
    expect(display.texture.width).toBe(250);
    display.destroy();
    expect(target.destroyed).toBe(true);
    expect(display.memoryBytes).toBe(0);
    expect(fluid.scalars.destroyed).toBe(false);
    expect(() => display.render(context)).toThrow('destroyed');
    fluid.destroy();
  });

  test('copies author colors and lights and preserves externally owned bloom', () => {
    const { context } = fixture();
    const passes = submissions();
    const fluid = new FluidField();
    const color: [number, number, number] = [0.2, 0.4, 0.8];
    const lightDirection: [number, number] = [-1, -2];
    const display = new FluidRenderer(fluid, { color, lightDirection });
    const bloom = new BloomFilter();
    const destroyBloom = vi.spyOn(bloom, 'destroy');
    display.filters = [bloom];
    color[0] = 50;
    lightDirection[0] = 999;
    display.render(context);
    expect(Array.from(passes[0]!.uniforms['uColor'] as Float32Array)).toEqual([
      expect.closeTo(0.2),
      expect.closeTo(0.4),
      expect.closeTo(0.8),
      1,
    ]);
    expect(Array.from(passes[0]!.uniforms['uLight'] as Float32Array).slice(0, 2)).toEqual([-1, -2]);
    display.destroy();
    display.destroy();
    expect(destroyBloom).not.toHaveBeenCalled();
    bloom.destroy();
    fluid.destroy();
  });

  test('does no field preparation or presentation work while a backend recovers', () => {
    const { state, context, render } = fixture();
    const passes = submissions();
    const fluid = new FluidField();
    const display = new FluidRenderer(fluid);
    const glow = new OpticalGlow();
    const advance = vi.spyOn(fluid, 'execute');
    const prepare = vi.spyOn(fluid.scalars, 'prepare');
    state.lost = true;
    display.execute(context);
    display.render(context);
    glow.execute(context);
    expect(advance).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(passes).toHaveLength(0);
    state.lost = false;
    display.render(context);
    glow.execute(context);
    expect(passes).toHaveLength(2);
    display.destroy();
    glow.destroy();
    fluid.destroy();
  });

  test('bounds optical impact storage, copies local positions and rejects another backend', () => {
    const { context } = fixture();
    const passes = submissions();
    const glow = new OpticalGlow({ x: 100, y: 200, radius: 50, resolution: 0.5 });
    glow.time = 2;

    for (let index = 0; index < 12; index++) {
      glow.impact(100 + index * 5, 225, index);
    }

    glow.execute(context);
    const impacts = passes[0]!.uniforms['uImpacts'] as DataTexture;
    expect(impacts.width).toBe(8);
    expect(impacts.height).toBe(1);
    expect(impacts.buffer.length).toBe(32);
    expect(Array.from(impacts.buffer.slice(0, 4))).toEqual([expect.closeTo(0.8), 0.5, 0, 8]);
    const target = passes[0]!.output;
    expect(target.format).toBe(TextureFormat.Rgba16F);
    expect(target.width).toBe(100);
    glow.radius = 80;
    glow.execute(context);
    expect(passes[1]!.output).toBe(target);
    expect(target.width).toBe(160);
    expect(() => glow.execute(fixture().context)).toThrow('across rendering backends');
    glow.destroy();
    glow.destroy();
    expect(impacts.destroyed).toBe(true);
    expect(target.destroyed).toBe(true);
    expect(glow.memoryBytes).toBe(0);
    expect(() => glow.impact(0, 0)).toThrow('destroyed');
  });

  test('rejects invalid appearance before submitting a shader', () => {
    const { context } = fixture();
    const passes = submissions();
    const fluid = new FluidField();
    expect(() => new FluidRenderer(fluid, { color: [NaN, 1, 1] })).toThrow(RangeError);
    expect(() => new FluidRenderer(fluid, { lightDirection: [Infinity, 1] })).toThrow(RangeError);
    expect(() => new OpticalGlow({ color: [1, -1, 1] })).toThrow(RangeError);
    const display = new FluidRenderer(fluid);
    display.opacity = -1;
    expect(() => display.render(context)).toThrow(RangeError);
    display.opacity = 1;
    display.time = 1e308;
    expect(() => display.render(context)).toThrow(RangeError);
    const glow = new OpticalGlow();
    glow.time = 1e308;
    expect(() => glow.execute(context)).toThrow(RangeError);
    expect(() => glow.impact(0, 0)).toThrow(RangeError);
    glow.time = 0;
    expect(() => glow.impact(1e308, 0)).toThrow('eight radii');
    glow.radius = NaN;
    expect(() => glow.execute(context)).toThrow(RangeError);
    expect(passes).toHaveLength(0);
    display.destroy();
    glow.destroy();
    fluid.destroy();
  });

  test('rejects sparse JavaScript color and light tuples', () => {
    const fluid = new FluidField();
    const color = new Array<number>(3) as [number, number, number];
    const lightDirection = new Array<number>(2) as [number, number];

    expect(() => new FluidRenderer(fluid, { color })).toThrow(RangeError);
    expect(() => new FluidRenderer(fluid, { lightDirection })).toThrow(RangeError);
    expect(() => new OpticalGlow({ color })).toThrow(RangeError);
    color[0] = 0.2;
    color[2] = 0.8;
    lightDirection[1] = -1;
    expect(() => new FluidRenderer(fluid, { color })).toThrow(RangeError);
    expect(() => new FluidRenderer(fluid, { lightDirection })).toThrow(RangeError);
    expect(() => new OpticalGlow({ color })).toThrow(RangeError);
    fluid.destroy();
  });

  test('keeps bounded ages across phase wrapping without resurrecting expired impacts', () => {
    const { context } = fixture();
    const passes = submissions();
    const glow = new OpticalGlow({ mode: 'shield' });
    glow.time = 65535.5;
    glow.impact(0, 0);
    glow.time = 65536.25;
    glow.execute(context);
    const impacts = passes[0]!.uniforms['uImpacts'] as DataTexture;
    expect(impacts.buffer[2]).toBe(0.75);
    expect((passes[0]!.uniforms['uShape'] as Float32Array)[1]).toBe(0.25);
    glow.time = 131071.6;
    glow.execute(context);
    expect(impacts.buffer[3]).toBe(0);
    glow.time = 65536;
    glow.execute(context);
    expect(impacts.buffer[3]).toBe(0);
    glow.impact(0, 0);
    glow.time = 65535;
    glow.execute(context);
    expect(impacts.buffer[7]).toBe(0);
    glow.destroy();
  });

  test('attempts every private resource after a throwing cleanup', () => {
    const { context } = fixture();
    const passes = submissions();
    const fluid = new FluidField();
    const display = new FluidRenderer(fluid);
    const glow = new OpticalGlow();
    display.render(context);
    glow.execute(context);
    const displayTarget = display.texture;
    const opticalTarget = passes[1]!.output;
    const impacts = passes[1]!.uniforms['uImpacts'] as DataTexture;
    const original = ShaderFilter.prototype.destroy;
    vi.spyOn(ShaderFilter.prototype, 'destroy').mockImplementation(function (this: ShaderFilter) {
      original.call(this);

      throw new Error('injected cleanup listener failure');
    });

    expect(() => display.destroy()).toThrow(AggregateError);
    expect(() => glow.destroy()).toThrow(AggregateError);
    expect(displayTarget.destroyed).toBe(true);
    expect(opticalTarget.destroyed).toBe(true);
    expect(impacts.destroyed).toBe(true);
    expect(fluid.scalars.destroyed).toBe(false);
    expect(() => display.destroy()).not.toThrow();
    expect(() => glow.destroy()).not.toThrow();
    vi.restoreAllMocks();
    fluid.destroy();
  });
});
