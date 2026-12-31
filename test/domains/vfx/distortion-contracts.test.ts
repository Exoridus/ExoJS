import { type Color, Signal } from '@codexo/exojs';
import {
  Container,
  DataTexture,
  type RenderingContext,
  type RenderNode,
  RenderTarget,
  RenderTexture,
  ShaderFilter,
  TextureFormat,
  View,
} from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend, type RenderPassDescriptor } from '@codexo/exojs/rendering/sdk';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DistortionField, type DistortionMapOptions } from '../../../src/vfx/DistortionField';
import { DistortionPass } from '../../../src/vfx/DistortionPass';
import { DistortionSource } from '../../../src/vfx/DistortionSource';
import { GpuField } from '../../../src/vfx/GpuField';
import { RefractionFilter } from '../../../src/vfx/RefractionFilter';

interface Submission {
  readonly input: RenderTexture;
  readonly output: RenderTexture;
  readonly uniforms: Readonly<Record<string, unknown>>;
  readonly sourceTable: number[] | null;
  readonly sourceVersion: number | null;
  readonly resolution: number;
}

const submissions: Submission[] = [];
const order: string[] = [];
const resources: Array<{ destroy(): void }> = [];

const own = <T extends { destroy(): void }>(resource: T): T => {
  resources.push(resource);

  return resource;
};

const makeBackend = (target: RenderTarget = own(new RenderTarget(320, 180, true)), type = RenderBackendType.WebGl2) => {
  const lost = new Signal();
  const restored = new Signal();
  const clears: Array<RenderTarget | null> = [];
  const state = {
    backendType: type,
    deviceLost: false,
    context: { isContextLost: () => state.deviceLost },
    maxTextureSize: 4096,
    rootResolution: 2,
    renderTarget: target,
    view: target.view,
    onContextLost: lost,
    onContextRestored: restored,
    onDeviceLost: lost,
    onDeviceRestored: restored,
    getColorFormatCapabilities: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
    passCoordinator: {
      withChildPass: (descriptor: RenderPassDescriptor, body: () => void): void => {
        clears.push(descriptor.target);
        body();
      },
    },
  };

  lost.add(() => {
    state.deviceLost = true;
  });
  restored.add(() => {
    state.deviceLost = false;
  });

  return { backend: state as unknown as RenderBackend, state, lost, restored, clears };
};

const uniform = (submission: Submission, name: string): number[] => {
  const value = submission.uniforms[name];
  expect(Array.isArray(value)).toBe(true);

  return value as number[];
};

const displacement = (width = 16, height = 16) => own(new GpuField({ width, height, units: 'domain' }));

beforeEach(() => {
  submissions.length = 0;
  order.length = 0;
  vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(function (
    this: ShaderFilter,
    _backend: RenderBackend,
    input: RenderTexture,
    output: RenderTexture,
    resolution = 1,
  ): void {
    const uniforms: Record<string, unknown> = {};

    for (const [name, value] of Object.entries(this.uniforms)) {
      uniforms[name] = ArrayBuffer.isView(value) ? Array.from(value) : value;
    }

    const table = this.uniforms['uSources'];
    submissions.push({
      input,
      output,
      uniforms,
      sourceTable: table instanceof DataTexture ? Array.from(table.buffer) : null,
      sourceVersion: table instanceof DataTexture ? table.version : null,
      resolution,
    });
    order.push(table instanceof DataTexture ? 'field' : 'refraction');
  });
});

afterEach(() => {
  vi.restoreAllMocks();

  for (const resource of resources.reverse()) {
    resource.destroy();
  }

  resources.length = 0;
});

describe('shared distortion publication', () => {
  test('publishes live analytic changes once and reuses them across consumers', () => {
    const { backend } = makeBackend();
    const field = own(new DistortionField({ width: 32, height: 24, maxSources: 2 }));
    const source = field.add(new DistortionSource({ x: 30, y: 40, strength: -16 }));
    field.render(backend);
    const published = field.field.texture;
    expect(field.field.channels).toEqual(['displacementX', 'displacementY', 'chromatic', 'coverage']);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.sourceTable?.slice(0, 4)).toEqual([30, 40, 100, -16]);
    field.time = 9;
    field.render(backend);
    field.render(backend);
    expect(field.field.texture).toBe(published);
    expect(submissions).toHaveLength(1);
    source.x = 47;
    field.render(backend);
    expect(field.field.texture).not.toBe(published);
    expect(submissions).toHaveLength(2);
    expect(submissions[1]!.sourceTable?.[0]).toBe(47);
    source.enabled = false;
    field.render(backend);
    expect(submissions[2]!.sourceTable?.[15]).toBe(0);
    expect(field.remove(source)).toBe(true);
    expect(field.remove(source)).toBe(false);
    field.render(backend);
    expect(uniform(submissions[3]!, 'uSettings')[0]).toBe(0);
  });

  test('animates noise only when its live time changes and respects pause controls', () => {
    const { backend } = makeBackend();
    const field = own(new DistortionField({ width: 16, height: 16 }));
    const source = field.add(new DistortionSource({ kind: 'noise' }));
    field.render(backend);
    field.render(backend);
    expect(submissions).toHaveLength(1);
    field.time = 0.1;
    field.render(backend);
    expect(submissions).toHaveLength(2);
    source.speed = 0;
    field.render(backend);
    field.time = 0.2;
    field.render(backend);
    expect(submissions).toHaveLength(3);
    source.speed = 1;
    source.enabled = false;
    field.render(backend);
    field.time = 0.3;
    field.render(backend);
    expect(submissions).toHaveLength(4);
  });

  test('retries a partially packed invalid source without retaining stale GPU data', () => {
    const { backend } = makeBackend();
    const field = own(new DistortionField({ width: 16, height: 16 }));
    const source = field.add(new DistortionSource({ x: 10, radius: 40 }));
    field.render(backend);
    const revision = field.field.revision;
    const previousVersion = submissions[0]!.sourceVersion!;
    source.x = 80;
    source.radius = Number.NaN;
    expect(() => field.render(backend)).toThrow(RangeError);
    expect(field.field.revision).toBe(revision);
    expect(submissions).toHaveLength(1);
    source.radius = 40;
    field.render(backend);
    expect(submissions).toHaveLength(2);
    expect(submissions[1]!.sourceVersion).toBeGreaterThan(previousVersion);
    expect(submissions[1]!.sourceTable?.[0]).toBe(80);
    expect(field.field.revision).toBe(revision + 1);
  });

  test('resolves a rotating borrowed map on every publication and tracks its history epoch', () => {
    const { backend } = makeBackend();
    const map = own(new GpuField({ width: 8, height: 8, bounds: { x: 20, y: -50, width: 60, height: 120 } }));
    const field = own(new DistortionField({ width: 16, height: 16 }));
    field.setMap(map, { mode: 'gradient', channel: 1, strength: -3 });
    field.render(backend);
    const first = map.texture;
    expect(submissions[0]!.uniforms['uMap']).toBe(first);
    expect(uniform(submissions[0]!, 'uMapDomain')).toEqual([20, -50, 60, 120]);
    expect(uniform(submissions[0]!, 'uMapSettings')).toEqual([2, -3, 1, 0]);
    field.render(backend);
    expect(submissions).toHaveLength(1);
    map.swap();
    field.render(backend);
    expect(submissions).toHaveLength(2);
    expect(submissions[1]!.uniforms['uMap']).toBe(map.texture);
    expect(submissions[1]!.uniforms['uMap']).not.toBe(first);
    map.reset();
    field.render(backend);
    expect(submissions).toHaveLength(3);
    expect(submissions[2]!.uniforms['uMap']).toBe(first);
    field.setMap(null);
    field.render(backend);
    expect(uniform(submissions[3]!, 'uMapSettings')[0]).toBe(0);
    field.destroy();
    expect(map.destroyed).toBe(false);
  });

  test('preserves local source placement and map offsets far from the world origin', () => {
    const { backend } = makeBackend();
    const bounds = { x: 1e9, y: -1e9, width: 256, height: 128 };
    const field = own(new DistortionField({ width: 32, height: 16, bounds }));
    field.add(new DistortionSource({ x: bounds.x + 17.25, y: bounds.y + 64, radius: 32 }));
    const map = own(new GpuField({ width: 16, height: 16, bounds: { x: bounds.x + 16, y: bounds.y - 32, width: 120, height: 240 } }));
    field.setMap(map);
    field.render(backend);
    expect(submissions[0]!.sourceTable?.slice(0, 3)).toEqual([17.25, 64, 32]);
    expect(uniform(submissions[0]!, 'uDomain')).toEqual([0, 0, 256, 128]);
    expect(uniform(submissions[0]!, 'uMapDomain')).toEqual([16, -32, 120, 240]);
  });

  test('rebuilds cached contributions after resize and backend recovery', () => {
    const { backend, lost, restored, clears } = makeBackend();
    const field = own(new DistortionField({ width: 16, height: 16 }));
    field.add(new DistortionSource());
    field.render(backend);
    field.resize(32, 24);
    field.render(backend);
    expect(submissions).toHaveLength(2);
    expect(clears).toHaveLength(4);
    lost.dispatch();
    expect(() => field.render(backend)).not.toThrow();
    expect(submissions).toHaveLength(2);
    restored.dispatch();
    field.render(backend);
    expect(submissions).toHaveLength(3);
    expect(clears).toHaveLength(6);
  });

  test('enforces bounded capacity, compatible maps, and source lifetime', () => {
    const field = own(new DistortionField({ width: 16, height: 16, maxSources: 1 }));
    const source = field.add(new DistortionSource());
    expect(() => field.add(source)).toThrow('already registered');
    expect(() => field.add(new DistortionSource())).toThrow('capacity');
    expect(() => field.setMap(field.field)).toThrow('different');
    const staggered = own(new GpuField({ width: 16, height: 16, layout: 'staggered' }));
    expect(() => field.setMap(staggered)).toThrow('cell-centered');
    expect(() => field.setMap(null, { mode: 'unknown' } as unknown as DistortionMapOptions)).toThrow('mode');
    expect(() => field.setMap(null, { strength: Number.NaN })).toThrow(RangeError);
    field.destroy();
    source.x = 4;
    expect(() => field.add(source)).toThrow('destroyed');
    expect(() => field.remove(source)).toThrow('destroyed');
    expect(source.x).toBe(4);
  });

  test('releases owned history even when an owned shader fails during teardown', () => {
    const field = own(new DistortionField({ width: 16, height: 16 }));
    const read = field.field.texture;
    const write = field.field.writeTexture;
    vi.spyOn(ShaderFilter.prototype, 'destroy').mockImplementationOnce(() => {
      throw new Error('injected shader teardown failure');
    });
    expect(() => field.destroy()).toThrow(AggregateError);
    expect(read.destroyed).toBe(true);
    expect(write.destroyed).toBe(true);
    expect(() => field.destroy()).not.toThrow();
  });
});

describe('refraction camera and lifetime contract', () => {
  test.each([RenderBackendType.WebGl2, RenderBackendType.WebGpu])('packs domain transforms independent of DPR on %s', type => {
    const { backend } = makeBackend(undefined, type);
    const field = displacement();
    const view = own(new View(200, 100, 400, 200).setZoom(2).setRotation(90));
    const input = own(new RenderTexture(120, 80));
    const output = own(new RenderTexture(120, 80));
    const filter = own(new RefractionFilter(field, { view, strength: -2, chromatic: 0.1, edge: 'clamp' }));
    filter.apply(backend, input, output, 0.5);
    const submission = submissions[0]!;
    const world0 = uniform(submission, 'uWorld0');
    const world1 = uniform(submission, 'uWorld1');
    expect(world0[0]).toBeCloseTo(0, 6);
    expect(world0[1]).toBeCloseTo(50, 6);
    expect(world0[2]).toBeCloseTo(200, 6);
    expect(world1[0]).toBeCloseTo(100, 6);
    expect(world1[1]).toBeCloseTo(0, 6);
    expect(world1[2]).toBeCloseTo(100, 6);
    expect(uniform(submission, 'uClip0')[1]).toBeCloseTo(0.01, 7);
    expect(uniform(submission, 'uClip1')[0]).toBeCloseTo(0.02, 7);
    expect(submission.resolution).toBe(0.5);
    expect(uniform(submission, 'uOptions')[0]).toBe(-2);
    expect(uniform(submission, 'uOptions')[2]).toBe(1);
    const generation = field.generation;
    view.setCenter(-30, 60).setZoom(1);
    filter.apply(backend, input, output);
    expect(uniform(submissions[1]!, 'uWorld0')[2]).toBeCloseTo(-30, 6);
    expect(uniform(submissions[1]!, 'uWorld1')[2]).toBeCloseTo(60, 6);
    expect(field.generation).toBe(generation);
  });

  test('uses the exact texel-rounded capture viewport and rejects an empty quantized viewport', () => {
    const { backend } = makeBackend();
    const view = own(new View(0, 0, 200, 100).setViewport(0.13, 0.17, 0.53, 0.71));
    const input = own(new RenderTexture(101, 57));
    const output = own(new RenderTexture(101, 57));
    const filter = own(new RefractionFilter(displacement(), { view }));
    filter.apply(backend, input, output);
    const actual = uniform(submissions[0]!, 'uViewport');
    const expected = [13 / 101, 10 / 57, 54 / 101, 40 / 57];
    actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 7));
    view.viewport.width = 0.001;
    expect(() => filter.apply(backend, input, output)).toThrow();
    expect(submissions).toHaveLength(1);
  });

  test('subtracts the field origin before camera translation reaches float uniforms', () => {
    const { backend } = makeBackend();
    const bounds = { x: 1e9, y: -1e9, width: 256, height: 128 };
    const field = own(new GpuField({ width: 32, height: 16, bounds, units: 'domain' }));
    const view = own(new View(bounds.x + 128, bounds.y + 64, 256, 128));
    const filter = own(new RefractionFilter(field, { view }));
    const input = own(new RenderTexture(64, 32));
    const output = own(new RenderTexture(64, 32));
    filter.apply(backend, input, output);
    expect(uniform(submissions[0]!, 'uWorld0')).toEqual([128, 0, 128, 0]);
    expect(uniform(submissions[0]!, 'uWorld1')).toEqual([0, -64, 64, 0]);
    expect(uniform(submissions[0]!, 'uDomain')).toEqual([0, 0, 256, 128]);
  });

  test('rejects invalid camera transforms before submitting nonfinite shader uniforms', () => {
    const { backend } = makeBackend();
    const view = own(new View(0, 0, 100, 100));
    const input = own(new RenderTexture(16, 16));
    const output = own(new RenderTexture(16, 16));
    const filter = own(new RefractionFilter(displacement(), { view }));
    view.center.x = Number.NaN;
    expect(() => filter.apply(backend, input, output)).toThrow();
    view.setCenter(0, 0);
    view.rotation = Number.POSITIVE_INFINITY;
    expect(() => filter.apply(backend, input, output)).toThrow();
    view.rotation = 0;
    view.viewport.y = Number.NaN;
    expect(() => filter.apply(backend, input, output)).toThrow();
    expect(submissions).toHaveLength(0);
  });

  test.each([1e-100, 1e100])('rejects camera scale %s that is finite only at CPU precision', extent => {
    const { backend } = makeBackend();
    const view = own(new View(0, 0, extent, extent));
    const filter = own(new RefractionFilter(displacement(), { view }));
    const input = own(new RenderTexture(16, 16));
    const output = own(new RenderTexture(16, 16));
    expect(() => filter.apply(backend, input, output)).toThrow();
    expect(submissions).toHaveLength(0);
  });

  test('rejects overflow in relative camera translation even when both origins are finite float32', () => {
    const { backend } = makeBackend();
    const field = own(new GpuField({ width: 16, height: 16, bounds: { x: -3e38, y: 0, width: 100, height: 100 }, units: 'domain' }));
    const view = own(new View(3e38, 0, 100, 100));
    const filter = own(new RefractionFilter(field, { view }));
    const input = own(new RenderTexture(16, 16));
    const output = own(new RenderTexture(16, 16));
    expect(() => filter.apply(backend, input, output)).toThrow();
    expect(submissions).toHaveLength(0);
  });

  test('resolves the current borrowed field and prevents write feedback', () => {
    const { backend } = makeBackend();
    const field = displacement();
    const filter = own(new RefractionFilter(field));
    const input = own(new RenderTexture(16, 16));
    const output = own(new RenderTexture(16, 16));
    filter.apply(backend, input, output);
    const first = field.texture;
    field.swap();
    filter.apply(backend, input, output);
    expect(submissions[0]!.uniforms['uField']).toBe(first);
    expect(submissions[1]!.uniforms['uField']).toBe(field.texture);
    expect(() => filter.apply(backend, input, input)).toThrow('feedback');
    expect(() => filter.apply(backend, input, field.texture)).toThrow('feedback');
    expect(() => filter.apply(backend, input, field.writeTexture)).toThrow('feedback');
  });

  test('owns only its optional default camera and leaves supplied resources live', () => {
    const field = displacement();
    const view = own(new View(0, 0, 100, 100));
    const borrowed = own(new RefractionFilter(field, { view }));
    borrowed.destroy();
    expect(view.destroyed).toBe(false);
    expect(field.destroyed).toBe(false);
    const managed = own(new RefractionFilter(field));
    const managedView = managed.view;
    managed.destroy();
    expect(managedView.destroyed).toBe(true);
    expect(field.destroyed).toBe(false);
    const scalars = own(new GpuField({ width: 8, height: 8 }));
    expect(() => new RefractionFilter(scalars)).toThrow('domain units');
  });

  test('destroys its default view after a failed owned shader teardown', () => {
    const field = displacement();
    const filter = own(new RefractionFilter(field));
    const view = filter.view;
    vi.spyOn(ShaderFilter.prototype, 'destroy').mockImplementationOnce(() => {
      throw new Error('injected shader teardown failure');
    });
    expect(() => filter.destroy()).toThrow(AggregateError);
    expect(view.destroyed).toBe(true);
    expect(field.destroyed).toBe(false);
  });
});

describe('explicit distortion composition boundaries', () => {
  const makeContext = (backend: RenderBackend, view: View) => {
    const captures: Array<{ node: RenderNode; target: RenderTexture; view: View; clear: Color }> = [];
    const presentations: Array<{ node: RenderNode; view: View }> = [];
    const state = {
      backend,
      view,
      renderTo: vi.fn((node: RenderNode, options: { target: RenderTexture; view: View; clear: Color }) => {
        order.push('capture');
        captures.push({ node, ...options });
      }),
      render: vi.fn((node: RenderNode, options: { view: View }) => {
        order.push('present');
        presentations.push({ node, view: options.view });
      }),
    };

    return { context: state as unknown as RenderingContext, state, captures, presentations };
  };

  test('uses one capture for all sources and leaves later foreground rendering explicit', () => {
    const { backend } = makeBackend();
    const { context, captures } = makeContext(backend, backend.view);
    const background = own(new Container());
    const field = own(new DistortionField({ width: 16, height: 16 }));
    field.add(new DistortionSource({ kind: 'lens' }));
    field.add(new DistortionSource({ kind: 'wave' }));
    const pass = own(new DistortionPass(background, field, { resolution: 0.5 }));
    pass.execute(context);
    order.push('foreground');
    expect(order).toEqual(['field', 'capture', 'refraction', 'present', 'foreground']);
    expect(captures).toHaveLength(1);
    expect(captures[0]!.node).toBe(background);
    expect(captures[0]!.target.width).toBe(320);
    expect(captures[0]!.target.height).toBe(180);
    expect(pass.texture?.format).toBe(TextureFormat.Rgba8Srgb);
    expect(pass.memoryBytes).toBe(320 * 180 * 4 * 2);
    const texture = pass.texture;
    const capture = captures[0]!.target;
    pass.execute(context);
    expect(pass.texture).toBe(texture);
    expect(captures[1]!.target).toBe(capture);
    expect(submissions.filter(submission => submission.sourceTable !== null)).toHaveLength(1);
    pass.destroy();
    expect(texture?.destroyed).toBe(true);
    expect(capture.destroyed).toBe(true);
    expect(background.destroyed).toBe(false);
    expect(field.field.destroyed).toBe(false);
  });

  test('shares one field across separate cameras while preserving independent capture targets', () => {
    const { backend, state } = makeBackend();
    const cameraA = own(new View(40, 40, 80, 80));
    const cameraB = own(new View(-20, 200, 200, 100).setRotation(25));
    const { context, captures } = makeContext(backend, cameraA);
    const field = own(new DistortionField({ width: 16, height: 16 }));
    field.add(new DistortionSource());
    const background = own(new Container());
    const first = own(new DistortionPass(background, field, { view: cameraA }));
    const second = own(new DistortionPass(background, field, { view: cameraB }));
    first.execute(context);
    second.execute(context);
    expect(submissions.filter(submission => submission.sourceTable !== null)).toHaveLength(1);
    expect(captures.map(capture => capture.view)).toEqual([cameraA, cameraB]);
    expect(first.texture).not.toBe(second.texture);
    const generation = field.field.generation;
    const firstTexture = first.texture;
    state.renderTarget.resize(200, 100);
    first.resize(200, 100);
    first.execute(context);
    expect(first.texture).toBe(firstTexture);
    expect(first.texture?.width).toBe(400);
    expect(field.field.generation).toBe(generation);
    expect(submissions.filter(submission => submission.sourceTable !== null)).toHaveLength(1);
  });

  test('inherits nested HDR targets without applying the root pixel ratio twice', () => {
    const target = own(new RenderTexture(101, 57, { format: TextureFormat.Rgba16F }));
    const { backend } = makeBackend(target);
    const { context, captures } = makeContext(backend, target.view);
    const pass = own(new DistortionPass(own(new Container()), displacement(), { resolution: 0.5 }));
    pass.execute(context);
    expect(captures[0]!.target.width).toBe(51);
    expect(captures[0]!.target.height).toBe(29);
    expect(pass.texture?.format).toBe(TextureFormat.Rgba16F);
    expect(pass.memoryBytes).toBe(51 * 29 * 8 * 2);
  });

  test.each(['filterable', 'blendable'] as const)('rejects a scene target that is not %s before allocating captures', capability => {
    const target = own(new RenderTexture(64, 32, { format: TextureFormat.Rgba32F }));
    const { backend, state, clears } = makeBackend(target);
    state.getColorFormatCapabilities = () => ({
      renderable: true,
      blendable: true,
      filterable: true,
      sampleCounts: [1],
      [capability]: false,
    });
    const { context, captures } = makeContext(backend, target.view);
    const field = displacement();
    const pass = own(new DistortionPass(own(new Container()), field));
    expect(() => pass.execute(context)).toThrow();
    expect(pass.texture).toBeNull();
    expect(pass.memoryBytes).toBe(0);
    expect(captures).toHaveLength(0);
    expect(clears).toHaveLength(0);
    expect(field.ready).toBe(false);
  });

  test.each([RenderBackendType.WebGl2, RenderBackendType.WebGpu])('pauses ordinary %s composition during recovery', type => {
    const { backend, state, lost, restored, clears } = makeBackend(undefined, type);
    const { context, captures } = makeContext(backend, backend.view);
    const field = own(new DistortionField({ width: 16, height: 16 }));
    field.add(new DistortionSource());
    const pass = own(new DistortionPass(own(new Container()), field));
    state.deviceLost = true;
    expect(() => pass.execute(context)).not.toThrow();
    expect(pass.texture).toBeNull();
    expect(clears).toHaveLength(0);
    state.deviceLost = false;
    pass.execute(context);
    const published = pass.texture;
    lost.dispatch();

    for (let frame = 0; frame < 10; frame++) {
      expect(() => pass.execute(context)).not.toThrow();
    }

    expect(captures).toHaveLength(1);
    expect(submissions).toHaveLength(2);
    restored.dispatch();
    pass.execute(context);
    expect(pass.texture).toBe(published);
    expect(captures).toHaveLength(2);
    expect(submissions).toHaveLength(4);
    expect(clears).toHaveLength(4);
  });

  test('releases the execution guard on failure and refuses recursive capture', () => {
    const { backend } = makeBackend();
    const { context, state } = makeContext(backend, backend.view);
    const pass = own(new DistortionPass(own(new Container()), displacement()));
    state.renderTo.mockImplementationOnce(() => {
      pass.execute(context);
    });
    expect(() => pass.execute(context)).toThrow('reentrantly');
    expect(() => pass.execute(context)).not.toThrow();
    pass.destroy();
    expect(() => pass.execute(context)).toThrow('destruction');
  });

  test('releases every capture resource when a texture destruction listener throws', () => {
    const { backend } = makeBackend();
    const { context, captures, presentations } = makeContext(backend, backend.view);
    const background = own(new Container());
    const field = displacement();
    const pass = own(new DistortionPass(background, field));
    pass.execute(context);
    const output = pass.texture!;
    const capture = captures[0]!.target;
    const screenView = presentations[0]!.view;
    output.addDestroyListener(() => {
      throw new Error('injected capture teardown failure');
    });
    expect(() => pass.destroy()).toThrow(AggregateError);
    expect(output.destroyed).toBe(true);
    expect(capture.destroyed).toBe(true);
    expect(screenView.destroyed).toBe(true);
    expect(background.destroyed).toBe(false);
    expect(field.destroyed).toBe(false);
    expect(pass.texture).toBeNull();
    expect(pass.memoryBytes).toBe(0);
    expect(() => pass.destroy()).not.toThrow();
  });
});
