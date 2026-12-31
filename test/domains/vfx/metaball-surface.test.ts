import { Signal } from '@codexo/exojs';
import { type RenderingContext, ShaderFilter } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DensitySurface } from '../../../src/vfx/DensitySurface';
import { GpuField } from '../../../src/vfx/GpuField';
import { MetaballField } from '../../../src/vfx/MetaballField';

const fixture = () => {
  const backend = {
    backendType: RenderBackendType.WebGl2,
    context: { isContextLost: () => false },
    maxTextureSize: 4096,
    onContextLost: new Signal(),
    onContextRestored: new Signal(),
    getColorFormatCapabilities: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
    passCoordinator: { withChildPass: (_descriptor: unknown, body: () => void) => body() },
  } as unknown as RenderBackend;
  const render = vi.fn();

  return { backend, render, context: { backend, render } as unknown as RenderingContext };
};

afterEach(() => vi.restoreAllMocks());

describe('implicit density ownership and publication', () => {
  test('coalesces source edits, keeps write/read distinct and republishes after domain/recovery changes', () => {
    const { backend } = fixture();
    const apply = vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(() => {});
    const field = new MetaballField({ width: 16, height: 8, capacity: 4 });
    const source = { x: 10, y: 12, radius: 5 };
    field.set(0, source).set(1, { x: 20, y: 12, radius: 5 });
    source.x = NaN;
    field.render(backend);
    expect(field.count).toBe(2);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![1]).not.toBe(apply.mock.calls[0]![2]);
    expect(field.field.texture).toBe(apply.mock.calls[0]![2]);
    field.render(backend);
    expect(apply).toHaveBeenCalledTimes(1);
    field.field.setBounds({ x: -80, y: 0, width: 160, height: 80 });
    field.render(backend);
    expect(apply).toHaveBeenCalledTimes(2);
    field.field.reset();
    field.render(backend);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(field.remove(1)).toBe(true);
    expect(field.remove(1)).toBe(false);
    expect(field.count).toBe(1);
    expect(() => field.set(0, { x: 0, y: 0, radius: Number.MIN_VALUE })).toThrow(RangeError);
    expect(field.count).toBe(1);
    field.clear();
    field.render(backend);
    expect(field.count).toBe(0);
    field.destroy();
    field.destroy();
    expect(field.memoryBytes).toBe(0);
    expect(field.field.destroyed).toBe(true);
  });

  test('surfaces borrow the latest scalar texture and never destroy the producer', () => {
    const { context, render } = fixture();
    const apply = vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(() => {});
    const field = new GpuField({ width: 8, height: 8, bounds: { x: 10, y: 20, width: 200, height: 100 } });
    const surface = new DensitySurface(field, { resolution: 0.5 });
    surface.execute(context);
    expect(surface.texture.width).toBe(100);
    expect(surface.texture.height).toBe(50);
    expect(surface.memoryBytes).toBe(40000);
    const first = field.texture;
    expect(apply.mock.calls[0]![1]).toBe(first);
    field.swap();
    surface.execute(context);
    expect(apply.mock.calls[1]![1]).not.toBe(first);
    expect(render).toHaveBeenCalledTimes(2);
    surface.destroy();
    surface.destroy();
    expect(field.destroyed).toBe(false);
    expect(surface.texture.destroyed).toBe(true);
    expect(() => surface.execute(context)).toThrow('destroyed');
    field.destroy();
  });

  test('rejects incompatible channels/layout contracts and invalid capacities', () => {
    expect(() => new MetaballField({ width: 8, height: 8, capacity: 129 })).toThrow(RangeError);
    const field = new GpuField({ width: 8, height: 8, layout: 'staggered', units: 'domain-per-second' });
    expect(() => new DensitySurface(field)).toThrow(TypeError);
    field.destroy();
  });
});
