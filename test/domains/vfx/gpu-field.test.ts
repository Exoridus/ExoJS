import { Color, Signal } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { RenderError, RenderTexture, ScaleModes, TextureFormat } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend, type RenderPassDescriptor } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test, vi } from 'vitest';

import { GpuField, type GpuFieldOptions } from '../../../src/vfx/GpuField';

const makeBackend = (type = RenderBackendType.WebGl2, coordinated = true) => {
  const root = new RenderTexture(80, 60);
  const lost = new Signal();
  const restored = new Signal();
  const cleared: RenderTexture[] = [];
  const state = {
    backendType: type,
    deviceLost: false,
    context: { isContextLost: () => state.deviceLost },
    maxTextureSize: 4096,
    renderTarget: root,
    view: root.view,
    getColorFormatCapabilities: vi.fn(() => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] })),
    onContextLost: lost,
    onContextRestored: restored,
    onDeviceLost: lost,
    onDeviceRestored: restored,
    setRenderTarget: vi.fn((target: RenderTexture) => {
      state.renderTarget = target;
    }),
    setView: vi.fn((view: RenderTexture['view']) => {
      state.view = view;
    }),
    clear: vi.fn((color: Color) => {
      expect(color).toBe(Color.transparentBlack);
      cleared.push(state.renderTarget);
    }),
  };
  const passes: RenderPassDescriptor[] = [];
  const passCoordinator = coordinated
    ? {
        withChildPass: vi.fn((descriptor: RenderPassDescriptor, body: () => void) => {
          passes.push(descriptor);
          cleared.push(descriptor.target as RenderTexture);
          body();
        }),
      }
    : undefined;
  const backend = Object.assign(state, { passCoordinator }) as unknown as RenderBackend;

  return { backend, state, root, lost, restored, cleared, passes };
};

describe('GpuField resource contract', () => {
  test('keeps bounded, signed numeric surfaces separate from presentation color', () => {
    const field = new GpuField({ width: 64, height: 32 });
    const read = field.texture;
    const write = field.writeTexture;

    expect(read).not.toBe(write);
    expect(read.format).toBe(TextureFormat.Rgba16F);
    expect(write.format).toBe(TextureFormat.Rgba16F);
    expect(read.scaleMode).toBe(ScaleModes.Nearest);
    expect(read.premultiplyAlpha).toBe(false);
    expect(read.generateMipMap).toBe(false);
    expect(read.sampleCount).toBe(1);
    expect(field.memoryBytes).toBe(64 * 32 * 16);
    expect(field.ready).toBe(false);
    expect(() => field.swap()).toThrow('initialize history');
    expect(() => field.orientation).toThrow('establish a backend');
    field.destroy();
  });

  test.each([0, -1, 0.5, 1025, Number.NaN, Number.POSITIVE_INFINITY])('rejects unsafe resolution %s before allocation', size => {
    expect(() => new GpuField({ width: size, height: 16 })).toThrow(RangeError);
    expect(() => new GpuField({ width: 16, height: size })).toThrow(RangeError);
  });

  test('snapshots domain and channels, and maps points without clamping', () => {
    const bounds = { x: -40, y: 30, width: 200, height: 80 };
    const channels: [string, string, string, string] = ['vx', 'vy', 'unused', 'unused'];
    const field = new GpuField({ width: 16, height: 32, bounds, channels, units: 'domain-per-second', layout: 'staggered' });
    bounds.x = 900;
    channels[0] = 'changed';

    expect(field.bounds.x).toBe(-40);
    expect(field.channels[0]).toBe('vx');
    expect(field.units).toBe('domain-per-second');
    expect(field.layout).toBe('staggered');
    const out = new Vector();
    expect(field.toUv(60, 50, out)).toBe(out);
    expect(out.x).toBe(0.5);
    expect(out.y).toBe(0.25);
    field.toUv(-140, 150, out);
    expect(out.x).toBe(-0.5);
    expect(out.y).toBe(1.5);
    field.destroy();
  });

  test('rejects domains that become infinity or zero at shader precision', () => {
    const field = new GpuField({ width: 16, height: 16 });
    const original = field.bounds;
    expect(() => field.setBounds({ x: 1e308, y: 0, width: 1, height: 1 })).toThrow(RangeError);
    expect(() => field.setBounds({ x: 0, y: -1e308, width: 1, height: 1 })).toThrow(RangeError);
    expect(() => field.setBounds({ x: 0, y: 0, width: 1e300, height: 1 })).toThrow(RangeError);
    expect(() => field.setBounds({ x: 0, y: 0, width: 1e-300, height: 1 })).toThrow(RangeError);
    expect(() => field.setBounds({ x: 0, y: 0, width: 1, height: 1e-300 })).toThrow(RangeError);
    expect(field.bounds).toBe(original);
    expect(field.generation).toBe(0);
    field.destroy();
  });

  test('preserves separate domain origins and extents for consumers that rebase before float32 conversion', () => {
    const bounds = { x: 1e9, y: -1e9, width: 32, height: 16 };
    const field = new GpuField({ width: 16, height: 16, bounds });
    const uv = field.toUv(bounds.x + 16, bounds.y + 8, new Vector());
    expect(uv.x).toBe(0.5);
    expect(uv.y).toBe(0.5);
    expect(Math.fround(bounds.x + bounds.width)).toBe(Math.fround(bounds.x));

    // A field stores an origin and extent, not absolute float32 endpoints.
    // Consumers that upload absolute coordinates must validate their own math.
    for (const domain of [
      { x: 3e38, y: 0, width: 3e38, height: 1 },
      { x: 0, y: 3e38, width: 1, height: 3e38 },
      { x: 1e20, y: 0, width: 1, height: 1 },
      { x: 0, y: -1e20, width: 1, height: 1 },
    ]) {
      field.setBounds(domain);
      expect(field.bounds).toEqual(domain);
    }

    field.destroy();
  });

  test('rejects malformed metadata from JavaScript callers instead of mislabeling shader data', () => {
    const malformed: unknown[] = [
      { width: 16, height: 16, layout: 'faces' },
      { width: 16, height: 16, units: 'pixels-per-frame' },
      { width: 16, height: 16, channels: ['x', 'y'] },
      { width: 16, height: 16, channels: ['x', 'y', 0, 'alpha'] },
      { width: 16, height: 16, channels: 'rgba' },
      { width: 16, height: 16, channels: null },
    ];

    for (const options of malformed) {
      expect(() => new GpuField(options as GpuFieldOptions)).toThrow(RangeError);
    }
  });

  test('rejects sparse channel tuples from JavaScript callers', () => {
    const channels: string[] = [];

    channels.length = 4;
    channels[0] = 'r';
    channels[1] = 'g';
    channels[3] = 'a';

    expect(
      () => new GpuField({ width: 16, height: 16, channels: channels as unknown as readonly [string, string, string, string] }),
    ).toThrow('exactly four strings');
  });

  test('initializes exactly once, swaps without allocation and never aliases its write surface', () => {
    const { backend, cleared, passes } = makeBackend();
    const field = new GpuField({ width: 16, height: 16 });
    const a = field.texture;
    const b = field.writeTexture;
    field.prepare(backend);
    field.prepare(backend);
    expect(cleared).toEqual([a, b]);
    expect(passes.every(pass => pass.load === 'clear' && pass.clearColor === Color.transparentBlack)).toBe(true);
    expect(field.orientation).toBe(-1);
    expect(field.ready).toBe(true);
    const epoch = field.generation;

    for (let i = 0; i < 10; i++) {
      const read = field.texture;
      const write = field.writeTexture;
      field.swap();
      expect(field.texture).toBe(write);
      expect(field.writeTexture).toBe(read);
      expect(field.texture).not.toBe(field.writeTexture);
      field.prepare(backend);
    }

    expect(field.revision).toBe(10);
    expect(field.generation).toBe(epoch);
    expect(cleared).toHaveLength(2);
    field.destroy();
  });

  test('rejects unsupported attachments and backend texture limits without taking ownership', () => {
    const { backend, state, lost, cleared } = makeBackend();
    const field = new GpuField({ width: 64, height: 32 });
    state.getColorFormatCapabilities.mockReturnValue({ renderable: true, blendable: false, filterable: true, sampleCounts: [1] });
    expect(() => field.prepare(backend)).toThrow(RenderError);
    expect(lost.count).toBe(0);
    expect(cleared).toHaveLength(0);
    state.getColorFormatCapabilities.mockReturnValue({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] });
    state.maxTextureSize = 32;
    expect(() => field.prepare(backend)).toThrow('texture limit');
    expect(lost.count).toBe(0);
    field.destroy();
  });

  test('does not silently migrate history into a different renderer', () => {
    const first = makeBackend();
    const second = makeBackend();
    const field = new GpuField({ width: 16, height: 16 });
    field.prepare(first.backend);
    field.swap();
    const revision = field.revision;
    expect(() => field.prepare(second.backend)).toThrow('across rendering backends');
    expect(() => field.reset(second.backend)).toThrow('different rendering backend');
    expect(field.revision).toBe(revision);
    expect(second.cleared).toHaveLength(0);
    field.destroy();
  });

  test('resize reuses object identities, resets both surfaces and preserves domain scale', () => {
    const { backend, cleared } = makeBackend();
    const field = new GpuField({ width: 32, height: 16, bounds: { x: 10, y: 20, width: 640, height: 360 } });
    const a = field.texture;
    const b = field.writeTexture;
    field.prepare(backend);
    field.swap();
    field.resize(64, 32);
    expect(field.ready).toBe(false);
    expect(field.generation).toBe(1);
    expect(field.texture).toBe(a);
    expect(field.writeTexture).toBe(b);
    expect(field.width).toBe(64);
    expect(field.height).toBe(32);
    expect(field.bounds).toEqual({ x: 10, y: 20, width: 640, height: 360 });
    expect(a.view.width).toBe(64);
    expect(a.view.height).toBe(32);
    field.prepare(backend);
    expect(cleared).toEqual([a, b, a, b]);
    field.resize(64, 32);
    expect(field.ready).toBe(true);
    expect(field.generation).toBe(1);
    field.destroy();
  });

  test('reset and domain change invalidate history without mandatory GPU work', () => {
    const { backend, cleared } = makeBackend();
    const field = new GpuField({ width: 16, height: 16 });
    field.prepare(backend);
    field.setBounds({ x: 20, y: 10, width: 100, height: 50 });
    expect(field.generation).toBe(1);
    expect(field.ready).toBe(false);
    expect(cleared).toHaveLength(2);
    field.prepare(backend);
    field.reset(backend);
    expect(field.generation).toBe(2);
    expect(field.ready).toBe(true);
    expect(cleared).toHaveLength(6);
    expect(() => field.setBounds({ x: Number.NaN, y: 0, width: 1, height: 1 })).toThrow(RangeError);
    expect(() => field.setBounds({ x: 0, y: 0, width: 0, height: 1 })).toThrow(RangeError);
    expect(field.generation).toBe(2);
    field.destroy();
  });

  test.each([RenderBackendType.WebGl2, RenderBackendType.WebGpu])('clears lost %s history after recovery and releases listeners', type => {
    const { backend, lost, restored, cleared } = makeBackend(type);
    const field = new GpuField({ width: 16, height: 16 });
    field.prepare(backend);
    expect(field.orientation).toBe(type === RenderBackendType.WebGl2 ? -1 : 1);
    expect(lost.count).toBe(1);
    expect(restored.count).toBe(1);
    lost.dispatch();
    expect(field.ready).toBe(false);
    expect(field.generation).toBe(1);
    expect(() => field.prepare(backend)).toThrow('recovers');
    expect(cleared).toHaveLength(2);
    restored.dispatch();
    field.prepare(backend);
    expect(field.ready).toBe(true);
    expect(cleared).toHaveLength(4);
    field.destroy();
    expect(lost.count).toBe(0);
    expect(restored.count).toBe(0);
  });

  test.each([RenderBackendType.WebGl2, RenderBackendType.WebGpu])(
    'does not publish uninitialized history when first prepared during %s recovery',
    type => {
      const { backend, state, lost, restored, cleared } = makeBackend(type);
      const field = new GpuField({ width: 16, height: 16 });
      state.deviceLost = true;
      expect(() => field.prepare(backend)).toThrow('recovers');
      expect(field.ready).toBe(false);
      expect(lost.count).toBe(0);
      expect(restored.count).toBe(0);
      expect(cleared).toHaveLength(0);
      state.deviceLost = false;
      field.prepare(backend);
      expect(field.ready).toBe(true);
      expect(cleared).toHaveLength(2);
      field.destroy();
    },
  );

  test('restores legacy target and view even when a clear fails', () => {
    const { backend, state, root } = makeBackend(RenderBackendType.WebGl2, false);
    const field = new GpuField({ width: 16, height: 16 });
    state.clear.mockImplementationOnce(() => {
      throw new Error('test clear failed');
    });
    expect(() => field.prepare(backend)).toThrow('test clear failed');
    expect(state.renderTarget).toBe(root);
    expect(state.view).toBe(root.view);
    expect(field.ready).toBe(false);
    field.prepare(backend);
    expect(state.renderTarget).toBe(root);
    expect(field.ready).toBe(true);
    field.destroy();
  });

  test('destruction is idempotent and attempts both surfaces when a listener throws', () => {
    const field = new GpuField({ width: 16, height: 16 });
    const a = field.texture;
    const b = field.writeTexture;
    a.addDestroyListener(() => {
      throw new Error('test teardown failed');
    });
    expect(() => field.destroy()).toThrow('test teardown failed');
    expect(a.destroyed).toBe(true);
    expect(b.destroyed).toBe(true);
    expect(field.destroyed).toBe(true);
    expect(field.ready).toBe(false);
    expect(() => field.texture).toThrow('destroyed');
    expect(() => field.writeTexture).toThrow('destroyed');
    expect(() => field.swap()).toThrow('destroyed');
    expect(() => field.resize(32, 32)).toThrow('destroyed');
    expect(() => field.destroy()).not.toThrow();
  });

  test('detects an incorrectly destroyed borrowed surface before a read or write', () => {
    const field = new GpuField({ width: 16, height: 16 });
    field.texture.destroy();
    expect(() => field.writeTexture).toThrow('destroyed');
    field.destroy();
  });
});
