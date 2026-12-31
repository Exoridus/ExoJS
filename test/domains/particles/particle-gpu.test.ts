/// <reference types="@webgpu/types" />

import { Color, logger, type Seconds, Time } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import type { RenderPlanBuilder } from '@codexo/exojs/rendering/sdk';
import { WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { Texture } from '@codexo/exojs/rendering';
import type { MockInstance } from 'vitest';

import { ColorGradient } from '../../../src/vfx/particles/distributions/ColorGradient';
import { Constant } from '../../../src/vfx/particles/distributions/Constant';
import { Curve } from '../../../src/vfx/particles/distributions/Curve';
import { ParticleGpuState } from '../../../src/vfx/particles/gpu/ParticleGpuState';
import { ParticleModuleKeyCollisionError } from '../../../src/vfx/particles/gpu/ParticleModuleKeyCollisionError';
import { AlphaFadeOverLifetime } from '../../../src/vfx/particles/modules/AlphaFadeOverLifetime';
import { ApplyForce } from '../../../src/vfx/particles/modules/ApplyForce';
import { AttractToPoint } from '../../../src/vfx/particles/modules/AttractToPoint';
import { BurstSpawn } from '../../../src/vfx/particles/modules/BurstSpawn';
import { colorLookupSize, ColorOverLifetime } from '../../../src/vfx/particles/modules/ColorOverLifetime';
import { ColorOverSpeed } from '../../../src/vfx/particles/modules/ColorOverSpeed';
import { ParticleDeathModule } from '../../../src/vfx/particles/modules/ParticleDeathModule';
import { Drag } from '../../../src/vfx/particles/modules/Drag';
import { OrbitalForce } from '../../../src/vfx/particles/modules/OrbitalForce';
import { RepelFromPoint } from '../../../src/vfx/particles/modules/RepelFromPoint';
import { RotateOverLifetime } from '../../../src/vfx/particles/modules/RotateOverLifetime';
import { ScaleOverLifetime } from '../../../src/vfx/particles/modules/ScaleOverLifetime';
import { SpawnOnDeath } from '../../../src/vfx/particles/modules/SpawnOnDeath';
import { Turbulence } from '../../../src/vfx/particles/modules/Turbulence';
import { ParticleUpdateModule } from '../../../src/vfx/particles/modules/ParticleUpdateModule';
import { VelocityOverLifetime } from '../../../src/vfx/particles/modules/VelocityOverLifetime';
import type { ParticleDeathContext } from '../../../src/vfx/particles/ParticleStorage';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { QuadParticles } from '../../../src/vfx/particles/renderModes/QuadParticles';

const makeTexture = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;

  return new Texture(canvas);
};

const tick = (s: number): Seconds => Time.seconds(s);

interface MockComputePass {
  setPipeline: MockInstance;
  setBindGroup: MockInstance;
  dispatchWorkgroups: MockInstance;
  end: MockInstance;
}

interface MockEncoder {
  beginComputePass: MockInstance;
  copyBufferToBuffer: MockInstance;
  finish: MockInstance;
}

const installGlobals = (): (() => void) => {
  const previous = {
    bufferUsage: Object.getOwnPropertyDescriptor(globalThis, 'GPUBufferUsage'),
    shaderStage: Object.getOwnPropertyDescriptor(globalThis, 'GPUShaderStage'),
    textureUsage: Object.getOwnPropertyDescriptor(globalThis, 'GPUTextureUsage'),
    mapMode: Object.getOwnPropertyDescriptor(globalThis, 'GPUMapMode'),
  };

  Object.defineProperty(globalThis, 'GPUBufferUsage', {
    configurable: true,
    value: {
      COPY_DST: 1,
      INDEX: 2,
      UNIFORM: 4,
      VERTEX: 8,
      STORAGE: 16,
      COPY_SRC: 32,
      MAP_READ: 64,
      MAP_WRITE: 128,
    },
  });
  Object.defineProperty(globalThis, 'GPUShaderStage', {
    configurable: true,
    value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  });
  Object.defineProperty(globalThis, 'GPUTextureUsage', {
    configurable: true,
    value: { COPY_DST: 1, TEXTURE_BINDING: 2, STORAGE_BINDING: 4, RENDER_ATTACHMENT: 8 },
  });
  Object.defineProperty(globalThis, 'GPUMapMode', {
    configurable: true,
    value: { READ: 1, WRITE: 2 },
  });

  return () => {
    if (previous.mapMode) {
      Object.defineProperty(globalThis, 'GPUMapMode', previous.mapMode);
    } else {
      Reflect.deleteProperty(globalThis, 'GPUMapMode');
    }

    if (previous.bufferUsage) {
      Object.defineProperty(globalThis, 'GPUBufferUsage', previous.bufferUsage);
    } else {
      delete (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    }

    if (previous.shaderStage) {
      Object.defineProperty(globalThis, 'GPUShaderStage', previous.shaderStage);
    } else {
      delete (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
    }

    if (previous.textureUsage) {
      Object.defineProperty(globalThis, 'GPUTextureUsage', previous.textureUsage);
    } else {
      delete (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage;
    }
  };
};

interface MockBuffer {
  destroy: MockInstance;
  bytes: ArrayBuffer;
  mapAsync: MockInstance;
  getMappedRange: MockInstance;
  unmap: MockInstance;
}

const makeMockDevice = () => {
  const buffers: MockBuffer[] = [];
  const textures: Array<{ destroy: MockInstance; createView: MockInstance }> = [];
  const pass: MockComputePass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    dispatchWorkgroups: vi.fn(),
    end: vi.fn(),
  };
  const copies: Array<{ source: unknown; sourceOffset: number; destination: MockBuffer; size: number }> = [];
  const encoder: MockEncoder = {
    beginComputePass: vi.fn(() => pass),
    copyBufferToBuffer: vi.fn(
      (source: unknown, sourceOffset: number, destination: MockBuffer, _destinationOffset: number, size: number) => {
        copies.push({ source, sourceOffset, destination, size });
      },
    ),
    finish: vi.fn(() => ({ label: 'cb' }) as unknown as GPUCommandBuffer),
  };
  const queue = {
    writeBuffer: vi.fn(),
    writeTexture: vi.fn(),
    submit: vi.fn(),
  };
  const computePipelineDescriptors: GPUComputePipelineDescriptor[] = [];
  const shaderSources: string[] = [];
  const createShaderModule = vi.fn((descriptor: GPUShaderModuleDescriptor) => {
    shaderSources.push(descriptor.code);

    return {} as GPUShaderModule;
  });
  const createComputePipeline = vi.fn((descriptor: GPUComputePipelineDescriptor) => {
    computePipelineDescriptors.push(descriptor);

    return {} as GPUComputePipeline;
  });
  const device = {
    createShaderModule,
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createComputePipeline,
    createCommandEncoder: vi.fn(() => encoder as unknown as GPUCommandEncoder),
    createBuffer: vi.fn((descriptor: GPUBufferDescriptor) => {
      // A mapped range is backed by real bytes so a test can stage death
      // records into it exactly as the compute shader would.
      const bytes = new ArrayBuffer(descriptor.size);
      const buffer: MockBuffer = {
        destroy: vi.fn(),
        bytes,
        mapAsync: vi.fn(async () => undefined),
        getMappedRange: vi.fn((offset = 0, size = descriptor.size) => bytes.slice(offset, offset + size)),
        unmap: vi.fn(),
      };
      buffers.push(buffer);

      return buffer as unknown as GPUBuffer;
    }),
    createTexture: vi.fn(() => {
      const texture = {
        destroy: vi.fn(),
        createView: vi.fn(() => ({}) as GPUTextureView),
      };
      textures.push(texture);

      return texture as unknown as GPUTexture;
    }),
    createSampler: vi.fn(() => ({}) as GPUSampler),
    queue,
  } as unknown as GPUDevice;

  return { device, encoder, pass, queue, buffers, textures, copies, computePipelineDescriptors, shaderSources };
};

/** Finds every mock GPUBuffer created with a given `label`, in creation order. */
const findBuffersByLabel = (env: ReturnType<typeof makeMockDevice>, label: string): MockBuffer[] => {
  const calls = (env.device.createBuffer as unknown as MockInstance).mock.calls as Array<[GPUBufferDescriptor]>;

  return calls.flatMap(([descriptor], index) => (descriptor.label === label ? [env.buffers[index]!] : []));
};

/** Finds the mock GPUBuffer created with a given `label`, by call order. */
const findBufferByLabel = (env: ReturnType<typeof makeMockDevice>, label: string): MockBuffer => {
  const [first] = findBuffersByLabel(env, label);

  if (first === undefined) {
    throw new Error(`No buffer created with label "${label}"`);
  }

  return first;
};

/**
 * Keeps every death readback pending until released, so a test can hold the
 * staging ring occupied the way a device that maps slower than a frame does.
 */
const holdDeathMaps = (env: ReturnType<typeof makeMockDevice>): { release: (index?: number) => void } => {
  const waiting: Array<() => void> = [];
  const create = env.device.createBuffer as unknown as MockInstance;
  const inner = create.getMockImplementation()!;

  create.mockImplementation((descriptor: GPUBufferDescriptor) => {
    const buffer = inner(descriptor) as MockBuffer;

    if (descriptor.label === 'particle-deaths-staging') {
      buffer.mapAsync = vi.fn(() => new Promise<undefined>(resolve => waiting.push(() => resolve(undefined))));
    }

    return buffer;
  });

  return {
    release: (index = 0) => waiting.splice(index, 1)[0]?.(),
  };
};

interface StagedDeath {
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  elapsed: number;
  color: number;
  slot: number;
}

/**
 * Writes death records into the staging buffer the readback maps, in the
 * 40-byte layout the compute shader appends.
 */
const stageDeathRecords = (env: ReturnType<typeof makeMockDevice>, records: readonly StagedDeath[], slot = 0): void => {
  const staging = findBuffersByLabel(env, 'particle-deaths-staging')[slot]!;
  const floats = new Float32Array(staging.bytes);
  const uints = new Uint32Array(staging.bytes);

  records.forEach((record, index) => {
    const base = index * 10;

    floats[base + 0] = record.x;
    floats[base + 1] = record.y;
    floats[base + 2] = record.velocityX;
    floats[base + 3] = record.velocityY;
    floats[base + 4] = record.rotation;
    floats[base + 5] = record.scaleX;
    floats[base + 6] = record.scaleY;
    floats[base + 7] = record.elapsed;
    uints[base + 8] = record.color;
    uints[base + 9] = record.slot;
  });
};

/** Lets the readback promise chain settle. */
const flushDeathReadback = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const makeBuilder = (device: GPUDevice | null): RenderPlanBuilder => ({ backend: { device } }) as unknown as RenderPlanBuilder;

/** Deaths still queued on the CPU because no batch has been staged for them yet. */
const pendingDeathCount = (system: ParticleSystem): number => (system as unknown as { _pendingDeathCount: number })._pendingDeathCount;

describe('ParticleSystem GPU mode — auto-routing', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('explicit CPU simulation remains available with a GPU device', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device, simulation: 'cpu' });
    system.emit()!.velocity.set(10, 0);
    system.update(tick(0.25));
    expect(system.simulationBackend).toBe('cpu');
    expect(system.gpuMode).toBe(false);
    expect(system._storage.posX[0]).toBe(2.5);
    expect(env.device.createBuffer).not.toHaveBeenCalled();
    system.destroy();
  });

  test('a failed compilation retries instead of silently running the CPU path', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });
    const compile = env.device.createComputePipeline as unknown as MockInstance;
    compile.mockImplementationOnce(() => {
      throw new Error('compile rejected');
    });
    expect(() => system.update(tick(0))).toThrow('compile rejected');
    system.update(tick(0));
    expect(system.gpuMode).toBe(true);
    system.destroy();
  });

  test('backend replacement clears device-integrated particles before CPU fallback', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4 });
    system.visible = false;
    system.collect(makeBuilder(env.device));
    system.emit()!.lifetime = 10;
    system.update(tick(0.25));
    system.collect(makeBuilder(null));
    system.update(tick(0));
    expect(system.aliveCount).toBe(0);
    expect(system.gpuMode).toBe(false);
    system.destroy();
  });

  test('clearing particles preserves the allocated simulation buffers and program', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });
    system.emit();
    system.update(tick(0));
    const state = system.gpuState;
    const allocations = env.buffers.length;
    system.clearParticles();
    system.emit();
    system.update(tick(0));
    expect(system.gpuState).toBe(state);
    expect(env.buffers).toHaveLength(allocations);
    expect(env.device.createComputePipeline).toHaveBeenCalledTimes(1);
    system.destroy();
  });

  test('CPU mode (no device passed) — first update does not allocate GPU resources', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 64 });

    system.addUpdateModule(new ApplyForce(0, 100));

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;

    system.update(tick(0.1));

    expect(system.gpuMode).toBe(false);
    expect(system.gpuState).toBeNull();
    expect(env.device.createComputePipeline).not.toHaveBeenCalled();
  });

  test('GPU mode (device passed, all modules WGSL-eligible) — compiles compute pipeline at first update', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 256, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 980));
    system.addUpdateModule(new Drag(0.5));
    system.addUpdateModule(new RotateOverLifetime(360));

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system._storage.scaleX[slot] = 1;
    system._storage.scaleY[slot] = 1;

    expect(system.gpuMode).toBe(false);
    system.update(tick(0.016));
    expect(system.gpuMode).toBe(true);

    expect(env.device.createComputePipeline).toHaveBeenCalledTimes(1);
    expect(env.shaderSources.length).toBe(1);
    // The simulate skeleton is a `.wgsl` file with three substituted holes; an
    // unresolved one would ship a literal `{{name}}` that WGSL cannot parse.
    expect(env.shaderSources[0]).toContain('@compute');
    expect(env.shaderSources[0]).toContain('workgroup_size(64)');
    expect(env.shaderSources[0]).toContain('rawFrameIndex < 1u');
    expect(env.shaderSources[0]).not.toContain('{{');
    expect(env.shaderSources[0]).toContain('u_ApplyForce');
    expect(env.shaderSources[0]).toContain('u_Drag');
    expect(env.shaderSources[0]).toContain('u_RotateOverLifetime');
  });

  test('every shipped WGSL module composes a shader that reflectComputeBindings accepts', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 256, device: env.device });
    const curve = () =>
      new Curve([
        { t: 0, v: 1 },
        { t: 1, v: 0 },
      ]);
    const gradient = () =>
      new ColorGradient([
        { t: 0, color: new Color(255, 0, 0, 1) },
        { t: 1, color: new Color(0, 0, 0, 0) },
      ]);

    system.addUpdateModule(new ApplyForce(0, 980));
    system.addUpdateModule(new Drag(0.5));
    system.addUpdateModule(new RotateOverLifetime(360));
    system.addUpdateModule(new Turbulence(10));
    system.addUpdateModule(new AttractToPoint(0, 0, 1));
    system.addUpdateModule(new RepelFromPoint(0, 0, 1));
    system.addUpdateModule(new OrbitalForce(0, 0, 1));
    system.addUpdateModule(new ScaleOverLifetime(curve()));
    system.addUpdateModule(new VelocityOverLifetime(curve()));
    system.addUpdateModule(new AlphaFadeOverLifetime(curve()));
    system.addUpdateModule(new ColorOverLifetime(gradient()));
    system.addUpdateModule(new ColorOverSpeed(gradient(), 0, 100));

    system._storage.lifetime[system._spawnSlot()] = 10;

    expect(() => system.update(tick(0.016))).not.toThrow();
    expect(system.gpuMode).toBe(true);
    expect(env.device.createComputePipeline).toHaveBeenCalledTimes(1);
  });

  test('Custom CPU-only module forces CPU mode even when device is passed', () => {
    class CpuOnly extends ParticleUpdateModule {
      apply() {
        /* no-op */
      }
    }

    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 64, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 100));
    system.addUpdateModule(new CpuOnly());

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;

    system.update(tick(0.016));

    expect(system.gpuMode).toBe(false);
    expect(env.device.createComputePipeline).not.toHaveBeenCalled();
  });

  test('Curve / ColorGradient modules trigger texture allocation in GPU mode', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 256, device: env.device });

    system.addUpdateModule(
      new ScaleOverLifetime(
        new Curve([
          { t: 0, v: 1 },
          { t: 1, v: 0 },
        ]),
      ),
    );
    system.addUpdateModule(
      new ColorOverLifetime(
        new ColorGradient([
          { t: 0, color: new Color(255, 0, 0, 1) },
          { t: 1, color: new Color(0, 0, 0, 0) },
        ]),
      ),
    );

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;

    system.update(tick(0.016));

    expect(env.device.createTexture).toHaveBeenCalledTimes(2);
    expect(env.queue.writeTexture).toHaveBeenCalledTimes(2);

    for (const [descriptor] of vi.mocked(env.device.createTexture).mock.calls) {
      expect(descriptor.size).toMatchObject({ width: colorLookupSize, height: 1 });
    }

    for (const [, , layout, size] of vi.mocked(env.queue.writeTexture).mock.calls) {
      expect(layout.bytesPerRow).toBe(colorLookupSize * 4);
      expect(size).toMatchObject({ width: colorLookupSize, height: 1 });
    }
  });

  test('GPU mode dispatches compute on every update with non-zero liveCount', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 64, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 100));

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;

    system.update(tick(0.016));

    expect(env.encoder.beginComputePass).toHaveBeenCalledTimes(1);
    expect(env.pass.setPipeline).toHaveBeenCalled();
    expect(env.pass.setBindGroup).toHaveBeenCalledTimes(2);
    expect(env.pass.dispatchWorkgroups).toHaveBeenCalledWith(1);

    system.update(tick(0.016));
    expect(env.encoder.beginComputePass).toHaveBeenCalledTimes(2);
  });

  test('adding a GPU-eligible module rebuilds the program and keeps the particles', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 64, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 100));

    const particle = system.emit()!;

    particle.lifetime = 100;
    system.update(tick(0.016));

    const pipelinesBefore = env.computePipelineDescriptors.length;

    system.addUpdateModule(new Drag(0.5));
    system.update(tick(0.016));

    expect(env.computePipelineDescriptors.length).toBe(pipelinesBefore + 1);
    expect(system.gpuMode).toBe(true);
    expect(system.slotUpperBound).toBe(1);
    // The simulation buffers survive a program swap, so the positions buffer is
    // still the one the device has been integrating into.
    expect(findBufferByLabel(env, 'particle-positions').destroy).not.toHaveBeenCalled();
  });

  test('a module without wgsl() moves the system to the CPU and clears the particles it cannot carry over', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 64, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 100));

    const particle = system.emit()!;

    particle.lifetime = 100;
    system.update(tick(0.016));
    expect(system.gpuMode).toBe(true);

    class CpuOnly extends ParticleUpdateModule {
      public override apply(): void {}
    }

    system.addUpdateModule(new CpuOnly());
    system.update(tick(0.016));

    expect(system.gpuMode).toBe(false);
    expect(system.slotUpperBound).toBe(0);
    expect(findBufferByLabel(env, 'particle-positions').destroy).toHaveBeenCalled();
  });

  test('destroy releases GPU resources', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 64, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 100));
    system._spawnSlot();
    system.update(tick(0.016));

    const buffersBefore = env.buffers.length;
    const texturesBefore = env.textures.length;

    system.destroy();

    expect(env.buffers.slice(0, buffersBefore).every(b => b.destroy.mock.calls.length > 0)).toBe(true);
    expect(env.textures.length).toBe(texturesBefore);
  });
});

describe('ParticleSystem alive-flag in GPU mode', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('spawn finds first dead slot via round-robin hint', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));

    system.update(tick(0));
    expect(system.gpuMode).toBe(true);

    const a = system._spawnSlot();
    const b = system._spawnSlot();
    const c = system._spawnSlot();

    expect(a).toBe(0);
    expect(b).toBe(1);
    expect(c).toBe(2);

    system._storage.alive[b] = 0;
    const d = system._spawnSlot();
    expect(d).toBe(3);

    system._storage.alive[3] = 0;
    const e = system._spawnSlot();
    expect([1, 3].includes(e)).toBe(true);
  });

  test('expired particle in GPU mode sets lifetime=-1 sentinel + alive=0', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 0.05;

    system.update(tick(0.1));

    expect(system._storage.alive[slot]).toBe(0);
    expect(system._storage.lifetime[slot]).toBe(-1);
    expect(system.aliveCount).toBe(0);
  });
});

describe('ParticleSystem texture configuration', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('omitted texture falls back to a 1×1 white default', () => {
    const system = new ParticleSystem({ capacity: 4 });

    expect(system.texture).toBeDefined();
    expect(system.texture.width).toBe(1);
    expect(system.texture.height).toBe(1);
    expect(system.frames.length).toBe(0);
    expect(system.hasAtlas).toBe(false);
  });

  test('frames option declares an atlas; hasAtlas reflects multi-frame', () => {
    const tex = makeTexture();
    const frames = [new Rectangle(0, 0, 8, 8), new Rectangle(8, 0, 8, 8), new Rectangle(0, 8, 8, 8)];
    const system = new ParticleSystem(tex, frames, { capacity: 4 });

    expect(system.frames.length).toBe(3);
    expect(system.hasAtlas).toBe(true);
    frames[0].set(99, 99, 99, 99);
    expect(system.frames[0].x).toBe(0);
  });
});

describe('ParticleSystem render-inject backend detection', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('render(backend) captures the backend; next update compiles GPU when backend is WebGpuBackend', () => {
    const env = makeMockDevice();
    const fakeBackend = Object.create(WebGpuBackend.prototype) as object;
    Object.defineProperty(fakeBackend, 'device', { value: env.device, configurable: true });
    // Frame-scoped batching uses these instance stacks in _beginDrawPlan/_endDrawPlan;
    // Object.create bypasses the constructor that initializes them, so seed them here.
    Object.defineProperty(fakeBackend, '_planBaseStack', { value: [], configurable: true });
    Object.defineProperty(fakeBackend, '_planHashStack', { value: [], configurable: true });

    const system = new ParticleSystem(makeTexture(), { capacity: 4 });
    system.addUpdateModule(new ApplyForce(0, 0));

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system.update(tick(0.016));
    expect(system.gpuMode).toBe(false);

    system.visible = false;
    system.render(fakeBackend as unknown as Parameters<typeof system.render>[0]);

    system.update(tick(0.016));
    expect(system.gpuMode).toBe(true);
  });
});

describe('ParticleSystem.collect backend-change detection', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('re-collecting on the same backend is a no-op; a changed backend tears down GPU state', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4 });

    // visible=false makes the inherited RenderNode.collect() return
    // immediately after ParticleSystem's own backend-tracking logic runs,
    // so we can drive `collect` directly without a full render-plan builder.
    system.visible = false;
    system.addUpdateModule(new ApplyForce(0, 0));

    const builderA = makeBuilder(env.device);

    system.collect(builderA);
    expect(system.gpuState).toBeNull();

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system.update(tick(0.016));
    expect(system.gpuMode).toBe(true);

    const gpuStateAfterCompile = system.gpuState;
    expect(gpuStateAfterCompile).not.toBeNull();

    // Same backend reference again - must not touch the existing GPU state.
    system.collect(builderA);
    expect(system.gpuState).toBe(gpuStateAfterCompile);

    // A different backend forces a teardown of the existing GPU state.
    const env2 = makeMockDevice();
    const builderB = makeBuilder(env2.device);

    system.collect(builderB);
    expect(system.gpuState).toBeNull();
  });
});

describe('ParticleSystem._compile pre-existing dead slots', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('slots killed directly (not via natural expiry) before the first update are not marked dirty at compile time', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    // Two slots spawned in dense CPU fashion before any update() call (the
    // system is still in CPU mode at this point - _compile() hasn't run).
    const a = system._spawnSlot();
    const b = system._spawnSlot();

    system._storage.lifetime[a] = 10;
    system._storage.lifetime[b] = 10;
    // Kill slot b directly, bypassing recycling - it's still within
    // [0, liveCount) when _compile() runs on the first update().
    system._storage.alive[b] = 0;

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0.016));

    expect(system.gpuMode).toBe(true);

    const positionsBuffer = findBufferByLabel(env, 'particle-positions');
    const offsets = (env.queue.writeBuffer as unknown as MockInstance).mock.calls
      .filter(([buffer]) => buffer === positionsBuffer)
      .map(([, offset]) => offset);

    // Slot a (alive) is uploaded at byte offset 0; slot b (dead pre-compile)
    // must be skipped, so its byte offset (8) never appears.
    expect(offsets).toContain(0);
    expect(offsets).not.toContain(8);
  });
});

describe('ParticleSystem._spawnGpu wrap-around search', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('wraps past the hint to find a dead slot below it, skipping still-alive slots along the way', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0));
    expect(system.gpuMode).toBe(true);

    // Fill all 4 slots - the round-robin hint wraps back to 0.
    const a = system._spawnSlot();
    const b = system._spawnSlot();
    const c = system._spawnSlot();
    const d = system._spawnSlot();

    expect([a, b, c, d]).toEqual([0, 1, 2, 3]);

    // Free slot 2 - found by the forward-scan first loop, hint becomes 3.
    system._storage.alive[2] = 0;
    expect(system._spawnSlot()).toBe(2);

    // Free slot 1 (but leave slot 0 alive). The forward-scan loop
    // (hint(3)..capacity-1) finds nothing since slot 3 is still alive, so
    // the wrap-around loop (0..hint) must run: it skips over still-alive
    // slot 0 before finding dead slot 1.
    system._storage.alive[1] = 0;
    expect(system._spawnSlot()).toBe(1);
  });

  test('returns -1 once every slot is alive and no gap exists to wrap into', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 2, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0));
    expect(system.gpuMode).toBe(true);

    expect(system._spawnSlot()).toBe(0);
    expect(system._spawnSlot()).toBe(1);
    expect(system._spawnSlot()).toBe(-1);
  });
});

describe('ParticleSystem._updateGpu dead-slot skipping', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('slots killed directly within the live range are skipped by the elapsed-increment loop', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));

    const a = system._spawnSlot();
    const b = system._spawnSlot();

    system._storage.lifetime[a] = 10;
    system._storage.lifetime[b] = 10;
    system.update(tick(0));
    expect(system.gpuMode).toBe(true);

    // Kill b directly - not via natural expiry - while it's still within
    // [0, liveCount).
    system._storage.alive[b] = 0;
    system.update(tick(0.1));

    expect(system._storage.elapsed[a]).toBeCloseTo(0.1);
    // b was skipped by the `if (alive[i] === 0) continue;` guard, so its
    // elapsed time is untouched.
    expect(system._storage.elapsed[b]).toBe(0);
  });
});

describe('ParticleSystem GPU mode — natural expiry death modules', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('reports a GPU death from the readback, carrying what the device integrated', async () => {
    const env = makeMockDevice();
    const parent = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });
    const child = new ParticleSystem(makeTexture(), { capacity: 4 });
    const deaths: ParticleDeathContext[] = [];

    parent.addUpdateModule(new ApplyForce(0, 0));
    parent.addDeathModule(new SpawnOnDeath(child, new BurstSpawn({ schedule: [{ time: 0, count: 1 }], lifetime: new Constant(5) })));
    parent.addDeathModule(
      new (class extends ParticleDeathModule {
        public override onDeath(_system: ParticleSystem, death: ParticleDeathContext): void {
          deaths.push(death);
        }
      })(),
    );

    const particle = parent.emit()!;

    particle.lifetime = 0.05;
    parent.update(tick(0));
    expect(parent.gpuMode).toBe(true);

    // elapsed (integrated in _updateGpu) reaches 0.1 >= lifetime 0.05 -> natural expiry.
    parent.update(tick(0.1));

    expect(parent._storage.alive[0]).toBe(0);
    expect(parent._storage.lifetime[0]).toBe(-1);
    // Nothing is delivered from CPU storage: the record has to come back first.
    expect(deaths).toHaveLength(0);
    expect(child.slotUpperBound).toBe(0);

    stageDeathRecords(env, [
      { x: 120, y: -40, velocityX: 55, velocityY: 5, rotation: 0.5, scaleX: 2, scaleY: 3, color: 0xff00ff00, slot: 0, elapsed: 0.1 },
    ]);
    await flushDeathReadback();

    expect(deaths).toHaveLength(1);
    expect(deaths[0]).toMatchObject({ x: 120, y: -40, velocityX: 55, rotation: 0.5, scaleX: 2, scaleY: 3, color: 0xff00ff00 });
    // The lifetime comes from the CPU: the device only ever saw the sentinel.
    expect(deaths[0]!.lifetime).toBeCloseTo(0.05, 5);
    expect(child.slotUpperBound).toBe(1);
    expect(child._storage.posX[0]).toBe(120);
    expect(child._storage.posY[0]).toBe(-40);
  });

  test('delivers several deaths from one readback in slot order, exactly once each', async () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 8, device: env.device });
    const slots: number[] = [];

    system.addUpdateModule(new ApplyForce(0, 0));
    system.addDeathModule(
      new (class extends ParticleDeathModule {
        public override onDeath(_system: ParticleSystem, death: ParticleDeathContext): void {
          slots.push(death.x);
        }
      })(),
    );

    for (let i = 0; i < 3; i++) {
      const particle = system.emit()!;

      particle.lifetime = 0.05;
    }

    system.update(tick(0));
    system.update(tick(0.1));

    // Appended in whatever order the workgroups finished.
    stageDeathRecords(env, [
      { x: 2, y: 0, velocityX: 0, velocityY: 0, rotation: 0, scaleX: 1, scaleY: 1, color: 0, slot: 2, elapsed: 0.1 },
      { x: 0, y: 0, velocityX: 0, velocityY: 0, rotation: 0, scaleX: 1, scaleY: 1, color: 0, slot: 0, elapsed: 0.1 },
      { x: 1, y: 0, velocityX: 0, velocityY: 0, rotation: 0, scaleX: 1, scaleY: 1, color: 0, slot: 1, elapsed: 0.1 },
    ]);
    await flushDeathReadback();

    expect(slots).toEqual([0, 1, 2]);

    // A further frame re-visits the dead slots without reporting them again.
    system.update(tick(0.016));
    await flushDeathReadback();

    expect(slots).toEqual([0, 1, 2]);
  });

  test('deaths reported while every staging slot is in flight reach a later readback', async () => {
    const env = makeMockDevice();
    const maps = holdDeathMaps(env);
    const system = new ParticleSystem(makeTexture(), { capacity: 8, device: env.device });
    const slots: number[] = [];

    system.addUpdateModule(new ApplyForce(0, 0));
    system.addDeathModule(
      new (class extends ParticleDeathModule {
        public override onDeath(_system: ParticleSystem, death: ParticleDeathContext): void {
          slots.push(death.x);
        }
      })(),
    );

    // One particle expires per step, so every step reports a death.
    for (let i = 0; i < 5; i++) {
      const particle = system.emit()!;

      particle.lifetime = 0.02 * (i + 1);
    }

    system.update(tick(0));

    for (let i = 0; i < 5; i++) {
      system.update(tick(0.02));
      await flushDeathReadback();
    }

    const deathBuffer = findBufferByLabel(env, 'particle-deaths');
    const resets = (env.queue.writeBuffer as unknown as MockInstance).mock.calls.filter(call => call[0] === deathBuffer);

    // Three slots take a copy each; the last two steps find the ring occupied.
    expect(findBuffersByLabel(env, 'particle-deaths-staging')).toHaveLength(3);
    expect(env.copies).toHaveLength(3);
    // The append counter is reset by every step that starts with an empty
    // buffer - the first three plus the fourth, whose records then stay put.
    // The fifth appends behind them instead of overwriting them.
    expect(resets).toHaveLength(4);

    maps.release();
    await flushDeathReadback();

    system.update(tick(0.02));

    expect(env.copies).toHaveLength(4);
    expect(env.copies.at(-1)!.size).toBe(2 * 40);
  });

  test('dropping the GPU state forgets the deaths queued against its buffers', async () => {
    const env = makeMockDevice();
    const maps = holdDeathMaps(env);
    const system = new ParticleSystem(makeTexture(), { capacity: 8, device: env.device });

    system.visible = false;
    system.addUpdateModule(new ApplyForce(0, 0));
    system.addDeathModule(
      new (class extends ParticleDeathModule {
        public override onDeath(): void {
          /* delivery is covered elsewhere; this test is about the bookkeeping */
        }
      })(),
    );

    // One particle expires per step; the staging ring fills up, so the last
    // steps leave their deaths queued on the CPU.
    for (let i = 0; i < 5; i++) {
      const particle = system.emit()!;

      particle.lifetime = 0.02 * (i + 1);
    }

    system.update(tick(0));

    for (let i = 0; i < 5; i++) {
      system.update(tick(0.02));
      await flushDeathReadback();
    }

    expect(pendingDeathCount(system)).toBeGreaterThan(0);

    // Device-loss recovery: a changed backend drops the GPU state, and with it
    // the device buffer those queued records live in.
    const env2 = makeMockDevice();

    system.collect(makeBuilder(env2.device));

    expect(system.gpuState).toBeNull();
    expect(pendingDeathCount(system)).toBe(0);

    // The rebuilt state must not stage records out of its freshly zeroed death
    // buffer - every one of them would be a zero-valued death context.
    system.emit()!.lifetime = 10;
    system.update(tick(0.016));

    expect(env2.copies).toHaveLength(0);

    maps.release();
  });

  test('batches are delivered in submission order even when their maps resolve out of order', async () => {
    const env = makeMockDevice();
    const maps = holdDeathMaps(env);
    const system = new ParticleSystem(makeTexture(), { capacity: 8, device: env.device });
    const seen: number[] = [];

    system.addUpdateModule(new ApplyForce(0, 0));
    system.addDeathModule(
      new (class extends ParticleDeathModule {
        public override onDeath(_system: ParticleSystem, death: ParticleDeathContext): void {
          seen.push(death.x);
        }
      })(),
    );

    for (let i = 0; i < 2; i++) {
      const particle = system.emit()!;

      particle.lifetime = 0.02 * (i + 1);
    }

    system.update(tick(0));
    system.update(tick(0.02));
    system.update(tick(0.02));

    expect(env.copies).toHaveLength(2);

    stageDeathRecords(
      env,
      [{ x: 10, y: 0, velocityX: 0, velocityY: 0, rotation: 0, scaleX: 1, scaleY: 1, color: 0, slot: 0, elapsed: 0.02 }],
      0,
    );
    stageDeathRecords(
      env,
      [{ x: 20, y: 0, velocityX: 0, velocityY: 0, rotation: 0, scaleX: 1, scaleY: 1, color: 0, slot: 1, elapsed: 0.04 }],
      1,
    );

    // The second batch resolves first: it still waits for the one ahead of it.
    maps.release(1);
    maps.release(0);
    await flushDeathReadback();

    expect(seen).toEqual([10, 20]);
  });

  test('a death backlog past capacity is dropped rather than stalling, and reported once', async () => {
    const env = makeMockDevice();
    const maps = holdDeathMaps(env);
    const capacity = 2;
    const system = new ParticleSystem(makeTexture(), { capacity, device: env.device });
    const warnings: string[] = [];

    logger._resetOnce();

    const removeSink = logger.addSink(entry => {
      warnings.push(entry.message);
    });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.addDeathModule(
      new (class extends ParticleDeathModule {
        public override onDeath(): void {
          // The delivery itself is covered elsewhere; this test is about the bound.
        }
      })(),
    );

    const emitDying = (): void => {
      const particle = system.emit();

      if (particle) {
        particle.lifetime = 0.02;
      }
    };

    try {
      emitDying();
      system.update(tick(0));

      // One particle expires per step and the slot is refilled right after, so
      // the backlog grows past capacity once the staging ring is occupied.
      for (let step = 0; step < 6; step++) {
        system.update(tick(0.02));
        emitDying();
      }

      expect(env.copies).toHaveLength(3);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('more than');

      const pending = (system as unknown as { _pendingDeathLifetimes: Map<number, number[]> })._pendingDeathLifetimes;
      expect([...pending.values()].reduce((count, lifetimes) => count + lifetimes.length, 0)).toBeLessThanOrEqual(capacity);

      // A second overflow on the same system stays quiet.
      system.update(tick(0.02));
      emitDying();

      expect(warnings).toHaveLength(1);

      // The simulation keeps running, and the copy never claims more than the
      // death buffer holds.
      maps.release();
      await flushDeathReadback();
      system.update(tick(0.02));

      expect(env.copies).toHaveLength(4);
      expect(env.copies.at(-1)!.size).toBe(capacity * 40);
    } finally {
      removeSink();
      logger._resetOnce();
    }
  });

  test('a system without death modules neither allocates nor reads a death buffer', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 8, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));

    const particle = system.emit()!;

    particle.lifetime = 0.05;
    system.update(tick(0));
    system.update(tick(0.1));

    expect(() => findBufferByLabel(env, 'particle-deaths')).toThrow(/No buffer created/);
    expect(env.copies).toHaveLength(0);
    expect(env.shaderSources.at(-1)).not.toContain('atomicAdd');
  });
});

describe('ParticleGpuState direct construction', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test("throws if a registered module lacks wgsl(), bypassing ParticleSystem's own eligibility guard", () => {
    const env = makeMockDevice();

    class NoWgslModule extends ParticleUpdateModule {
      public override apply(): void {
        /* no-op */
      }
    }

    expect(() => new ParticleGpuState(env.device, 4, [new NoWgslModule()], [], makeTexture(), new Rectangle(0, 0, 16, 16))).toThrow(
      /has no wgsl/,
    );
  });

  test('uploads backend-neutral texture bytes instead of invoking a legacy uploader', () => {
    const env = makeMockDevice();
    const allocation = new Float32Array(512).fill(-1);
    const values = allocation.subarray(128, 384).fill(0.375);
    let legacyCalls = 0;

    class NeutralLookup extends ParticleUpdateModule {
      public override apply(): void {}

      public override wgsl() {
        return {
          key: 'NeutralLookup',
          textures: [{ name: 'curve', format: 'r32float' as const }],
          body: 'scales[idx] = vec2<f32>(textureLoad(u_NeutralLookup_curve, 0, 0).r);',
        };
      }

      public override textureData(): ReadonlyMap<string, Float32Array<ArrayBuffer>> {
        return new Map([['curve', values]]);
      }

      public override uploadTextures(): void {
        legacyCalls++;
      }
    }

    const state = new ParticleGpuState(env.device, 4, [new NeutralLookup()], [], makeTexture(), new Rectangle(0, 0, 16, 16));
    expect(env.queue.writeTexture).toHaveBeenCalledTimes(1);
    const [, bytes, layout] = env.queue.writeTexture.mock.calls[0] as [unknown, ArrayBuffer, GPUImageDataLayout];
    expect(new Float32Array(bytes, layout.offset, 256)).toEqual(values);
    expect(legacyCalls).toBe(0);
    state.destroy();
  });

  test('uploadTextures loop tolerates a module that implements uploadTextures() without declaring any wgsl() textures', () => {
    const env = makeMockDevice();

    let uploadCalls = 0;

    class UploaderWithoutTextures extends ParticleUpdateModule {
      public override apply(): void {
        /* no-op */
      }

      public override wgsl() {
        return { key: 'NoTex', body: '// noop' };
      }

      public override uploadTextures(_device: GPUDevice, textures: ReadonlyMap<string, GPUTexture>): void {
        uploadCalls++;
        expect(textures.size).toBe(0);
      }
    }

    expect(
      () => new ParticleGpuState(env.device, 4, [new UploaderWithoutTextures()], [], makeTexture(), new Rectangle(0, 0, 16, 16)),
    ).not.toThrow();
    expect(uploadCalls).toBe(1);
  });

  test('destroy() releases every module-owned lookup texture', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(
      new ScaleOverLifetime(
        new Curve([
          { t: 0, v: 1 },
          { t: 1, v: 0 },
        ]),
      ),
    );

    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system.update(tick(0.016));

    expect(system.gpuMode).toBe(true);
    expect(env.textures.length).toBeGreaterThan(0);

    system.destroy();

    expect(env.textures.every(t => t.destroy.mock.calls.length > 0)).toBe(true);
  });
});

describe('ParticleGpuState frame-UV packing (_writeFrames)', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  const readFramesUniforms = (env: ReturnType<typeof makeMockDevice>): Float32Array => {
    const framesBuffer = findBufferByLabel(env, 'particle-frames-uniforms');
    const call = (env.queue.writeBuffer as unknown as MockInstance).mock.calls.find(([buffer]) => buffer === framesBuffer);

    if (!call) {
      throw new Error('frames uniform buffer was never written');
    }

    return new Float32Array(call[2] as ArrayBuffer);
  };

  test('atlas frames (non-flipped) pack per-frame UV bounds via the loop path', () => {
    const env = makeMockDevice();
    const tex = makeTexture(); // 16x16
    const frames = [new Rectangle(0, 0, 8, 8), new Rectangle(8, 0, 8, 8)];
    const system = new ParticleSystem(tex, frames, { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system.update(tick(0.016));

    expect(system.gpuMode).toBe(true);

    const view = readFramesUniforms(env);

    // Frame 0: (0,0)-(8,8) on a 16x16 texture -> UV (0,0)-(0.5,0.5).
    expect(view[0]).toBeCloseTo(0);
    expect(view[1]).toBeCloseTo(0);
    expect(view[2]).toBeCloseTo(0.5);
    expect(view[3]).toBeCloseTo(0.5);
    // Frame 1: (8,0)-(16,8) -> UV (0.5,0)-(1,0.5).
    expect(view[4]).toBeCloseTo(0.5);
    expect(view[5]).toBeCloseTo(0);
    expect(view[6]).toBeCloseTo(1);
    expect(view[7]).toBeCloseTo(0.5);
  });

  test('atlas frames on a flipY texture swap the V bounds via the loop path', () => {
    const env = makeMockDevice();
    const tex = makeTexture();
    tex.flipY = true;
    const frames = [new Rectangle(0, 0, 8, 8)];
    const system = new ParticleSystem(tex, frames, { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system.update(tick(0.016));

    const view = readFramesUniforms(env);

    // flipY swaps topV/bottomV: minV becomes bottomV(0), maxV becomes topV(0.5).
    expect(view[1]).toBeCloseTo(0.5);
    expect(view[3]).toBeCloseTo(0);
  });

  test('flipY texture without an atlas packs the single-frame fallback with V bounds swapped', () => {
    const env = makeMockDevice();
    const tex = makeTexture();
    tex.flipY = true;
    const system = new ParticleSystem(tex, { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    const slot = system._spawnSlot();
    system._storage.lifetime[slot] = 10;
    system.update(tick(0.016));

    const view = readFramesUniforms(env);

    expect(view[0]).toBe(0);
    expect(view[1]).toBe(1);
    expect(view[2]).toBe(1);
    expect(view[3]).toBe(0);
  });
});

describe('Out-of-range textureIndex', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('shows frame 0 on the CPU packer and in the generated compute shader alike', () => {
    const env = makeMockDevice();
    const tex = makeTexture(); // 16x16
    const frames = [new Rectangle(0, 0, 8, 8), new Rectangle(8, 0, 8, 8)];
    const system = new ParticleSystem(tex, frames, { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));

    const inRange = system._spawnSlot();
    const outOfRange = system._spawnSlot();
    const neverSet = system._spawnSlot();

    for (const slot of [inRange, outOfRange, neverSet]) {
      system._storage.lifetime[slot] = 10;
    }

    system._storage.frame[inRange] = 1;
    system._storage.frame[outOfRange] = 7;
    // `neverSet` keeps the zero-initialised default.

    system.update(tick(0.016));

    expect(system.gpuMode).toBe(true);

    // GPU side: the pack step selects frame 0 for an index past the declared
    // count, rather than clamping it to the last frame.
    const shaderSource = env.shaderSources[0]!;

    expect(shaderSource).toContain('select(0u, rawFrameIndex, rawFrameIndex < 2u)');
    expect(shaderSource).not.toContain('min(textureIndex[idx]');

    // CPU side: the same three particles packed through the render mode.
    const mode = new QuadParticles();

    mode.build(system, system._storage);

    const floats = new Float32Array(mode.data);
    const uvMinU = (instance: number): number => floats[instance * 10 + 6]!;

    // Frame 1 spans u 0.5..1 on a 16x16 texture, frame 0 spans u 0..0.5.
    expect(uvMinU(0)).toBeCloseTo(0.5);
    expect(uvMinU(1)).toBeCloseTo(0);
    // An index that was never set and one that is out of range are the same
    // particle as far as the atlas is concerned.
    expect(uvMinU(1)).toBe(uvMinU(2));
  });
});

describe('ParticleGpuState module key collisions', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  test('two modules of the same class are rejected by name instead of producing invalid WGSL', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    // A key names one struct and one uniform-block member, so two ApplyForce
    // instances used to emit `struct ApplyForceUniforms` and `u_ApplyForce`
    // twice - a raw WGSL validation failure at the first update, on WebGPU
    // only, while the CPU path ran the same scene fine.
    system.addUpdateModule(new ApplyForce(0, 980));
    system.addUpdateModule(new ApplyForce(90, 0));

    const slot = system._spawnSlot();

    system._storage.lifetime[slot] = 10;

    expect(() => system.update(tick(0.016))).toThrow(ParticleModuleKeyCollisionError);
    expect(env.device.createComputePipeline).not.toHaveBeenCalled();
  });

  test('the collision is reported before the device is asked to build anything, whatever the module class', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new Turbulence(50));
    system.addUpdateModule(new Turbulence(30));

    const slot = system._spawnSlot();

    system._storage.lifetime[slot] = 10;

    expect(() => system.update(tick(0.016))).toThrow(/Turbulence/);
    expect(env.device.createShaderModule).not.toHaveBeenCalled();
  });
});

describe('ParticleUpdateModule.uploadTextures — missing map entry', () => {
  test('ColorOverLifetime.uploadTextures no-ops when the gradient texture is absent from the map', () => {
    const module = new ColorOverLifetime(
      new ColorGradient([
        { t: 0, color: new Color(0, 0, 0, 1) },
        { t: 1, color: new Color(255, 255, 255, 1) },
      ]),
    );

    expect(() => module.uploadTextures({} as GPUDevice, new Map())).not.toThrow();
  });

  test('ScaleOverLifetime.uploadTextures no-ops when the curve texture is absent from the map', () => {
    const module = new ScaleOverLifetime(
      new Curve([
        { t: 0, v: 1 },
        { t: 1, v: 0 },
      ]),
    );

    expect(() => module.uploadTextures({} as GPUDevice, new Map())).not.toThrow();
  });
});

describe('SpawnOnDeath into a GPU-mode target system', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  /**
   * Fill a GPU-mode system to capacity, then free one slot so the next spawn
   * recycles that hole instead of extending the live range.
   */
  const makeGpuTargetWithHole = (capacity: number, hole: number): ParticleSystem => {
    const env = makeMockDevice();
    const target = new ParticleSystem(makeTexture(), { capacity, device: env.device });

    target.addUpdateModule(new ApplyForce(0, 0));
    target.update(tick(0));

    for (let i = 0; i < capacity; i++) {
      const slot = target._spawnSlot();

      target._storage.lifetime[slot] = 10;
    }

    // Mirror what the GPU death path leaves behind: a dead slot below the
    // live-range high-water mark.
    target._storage.alive[hole] = 0;
    target._storage.lifetime[hole] = -1;

    return target;
  };

  test('recycled GPU slots receive the dying particle position', () => {
    const target = makeGpuTargetWithHole(4, 1);
    const parent = new ParticleSystem(makeTexture(), { capacity: 4 });

    expect(target.gpuMode).toBe(true);

    const parentSlot = parent._spawnSlot();

    parent._storage.posX[parentSlot] = 100;
    parent._storage.posY[parentSlot] = 50;

    const death = new SpawnOnDeath(target, new BurstSpawn({ schedule: [{ time: 0, count: 1 }], lifetime: new Constant(5) }));
    const liveCountBefore = target.slotUpperBound;

    death.onDeath(parent, parent._storage.snapshot(parentSlot));

    // The spawn refilled the hole, so liveCount is unchanged - the signal the
    // old count-diff heuristic relied on never fires here.
    expect(target.slotUpperBound).toBe(liveCountBefore);
    expect(target._storage.alive[1]).toBe(1);
    expect(target._storage.posX[1]).toBe(100);
    expect(target._storage.posY[1]).toBe(50);
  });

  test('CPU-mode targets still receive the dying particle position', () => {
    const target = new ParticleSystem(makeTexture(), { capacity: 4 });
    const parent = new ParticleSystem(makeTexture(), { capacity: 4 });

    const parentSlot = parent._spawnSlot();

    parent._storage.posX[parentSlot] = -20;
    parent._storage.posY[parentSlot] = 7;

    const death = new SpawnOnDeath(target, new BurstSpawn({ schedule: [{ time: 0, count: 1 }], lifetime: new Constant(5) }));

    death.onDeath(parent, parent._storage.snapshot(parentSlot));

    expect(target.slotUpperBound).toBe(1);
    expect(target._storage.posX[0]).toBe(-20);
    expect(target._storage.posY[0]).toBe(7);
  });
});

describe('ParticleGpuState atlas UVs against a deferred texture', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  // A loader handle is 0x0 until its payload lands. Atlas UVs divide by the
  // texture size and are uploaded once when the GPU state is built, so a system
  // that reached the GPU path first holds non-finite coordinates.
  const makeDeferredTexture = () => {
    let resolve!: () => void;
    const loaded = new Promise<Texture>(res => {
      resolve = () => res(texture);
    });
    const own = (value: unknown) => ({ value, writable: true, enumerable: true, configurable: true });
    const texture = Object.create(Texture.prototype, {
      width: own(0),
      height: own(0),
      flipY: own(false),
      ready: own(false),
      loaded: own(loaded),
      destroyed: own(false),
      updateSource: own(() => undefined),
    }) as Texture;

    return {
      texture,
      finishLoad: (width: number, height: number) => {
        const stub = texture as unknown as { width: number; height: number; ready: boolean };

        stub.width = width;
        stub.height = height;
        stub.ready = true;
        resolve();
      },
    };
  };

  const framesWrites = (env: ReturnType<typeof makeMockDevice>): Float32Array[] => {
    const buffer = findBufferByLabel(env, 'particle-frames-uniforms');

    // `WebGpuUniformBuffer.write` forwards the raw ArrayBuffer plus offset and
    // size, so the payload is reconstructed from those rather than from a view.
    return (env.queue.writeBuffer as unknown as MockInstance).mock.calls
      .filter(([target]) => target === buffer)
      .map(
        ([, , data, dataOffset, size]) =>
          new Float32Array((data as ArrayBuffer).slice(dataOffset as number, (dataOffset as number) + (size as number))),
      );
  };

  test('re-uploads finite atlas UVs once the texture finishes loading', async () => {
    const env = makeMockDevice();
    const { texture, finishLoad } = makeDeferredTexture();
    const system = new ParticleSystem(texture, [new Rectangle(0, 0, 32, 32)], { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0.016));

    expect(system.gpuMode).toBe(true);

    const beforeLoad = framesWrites(env);

    expect(beforeLoad).not.toHaveLength(0);
    expect(beforeLoad.at(-1)!.every(Number.isFinite)).toBe(false);

    finishLoad(64, 64);
    await texture.loaded;
    await Promise.resolve();

    const afterLoad = framesWrites(env);

    expect(afterLoad.length).toBeGreaterThan(beforeLoad.length);
    expect([...afterLoad.at(-1)!]).toEqual([0, 0, 0.5, 0.5]);
  });

  test('a system without declared frames re-uploads its fallback UVs once the texture finishes loading', async () => {
    const env = makeMockDevice();
    const { texture, finishLoad } = makeDeferredTexture();
    const system = new ParticleSystem(texture, { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0.016));

    // The fallback covers the system's own texture frame, which is 0x0 while
    // the handle is empty - so it is divided by a 0x0 texture just like an
    // atlas frame is.
    const beforeLoad = framesWrites(env);

    expect(beforeLoad.at(-1)!.every(Number.isFinite)).toBe(false);

    finishLoad(64, 64);
    await texture.loaded;
    await Promise.resolve();

    const afterLoad = framesWrites(env);

    expect(afterLoad.length).toBeGreaterThan(beforeLoad.length);
    expect([...afterLoad.at(-1)!]).toEqual([0, 0, 1, 1]);
  });

  test('setTextureFrame re-bakes the device UVs, so the GPU path samples the frame the CPU path does', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0.016));

    expect(system.gpuMode).toBe(true);

    const before = framesWrites(env);

    expect([...before.at(-1)!]).toEqual([0, 0, 1, 1]);

    // The top-left quarter of the 16x16 texture.
    system.setTextureFrame(new Rectangle(0, 0, 8, 8));

    const after = framesWrites(env);

    expect(after.length).toBeGreaterThan(before.length);
    expect([...after.at(-1)!]).toEqual([0, 0, 0.5, 0.5]);
  });

  test('setTexture re-bakes the device UVs against the new texture size', () => {
    const env = makeMockDevice();
    const system = new ParticleSystem(makeTexture(), { capacity: 4, device: env.device });

    system.addUpdateModule(new ApplyForce(0, 0));
    system.update(tick(0.016));
    system.setTextureFrame(new Rectangle(0, 0, 8, 8));

    const before = framesWrites(env);

    expect([...before.at(-1)!]).toEqual([0, 0, 0.5, 0.5]);

    // A swap resets the frame to the whole texture, so the UVs cover it again
    // rather than staying divided by the previous texture's dimensions.
    const replacement = document.createElement('canvas');

    replacement.width = 32;
    replacement.height = 32;
    system.setTexture(new Texture(replacement));

    const after = framesWrites(env);

    expect(after.length).toBeGreaterThan(before.length);
    expect([...after.at(-1)!]).toEqual([0, 0, 1, 1]);
  });
});

describe('ParticleGpuState batched transfers', () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = installGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  const captureWrites = (env: ReturnType<typeof makeMockDevice>): void => {
    env.queue.writeBuffer.mockImplementation((buffer: MockBuffer, offset: number, data: ArrayBuffer, start: number, length: number) => {
      new Uint8Array(buffer.bytes, offset, length).set(new Uint8Array(data, start, length));
    });
  };

  test('adjacent ascending and descending runs preserve untouched GPU slots and full uint seeds', () => {
    const env = makeMockDevice();
    const texture = makeTexture();
    const system = new ParticleSystem(texture, { capacity: 16 });
    const frame = new Rectangle(0, 0, 16, 16);
    const state = new ParticleGpuState(env.device, 16, [], [], texture, frame);
    captureWrites(env);
    const positions = findBufferByLabel(env, 'particle-positions');
    new Uint8Array(positions.bytes).fill(0x5a);

    for (let i = 0; i < 16; i++) {
      system._storage.posX[i] = i * 10;
      system._storage.posY[i] = -i;
      system._storage.seed[i] = i % 2 === 0 ? 0xffffffff : 0x7f800001;
      system._storage.lifetime[i] = 3;
    }

    try {
      env.queue.writeBuffer.mockClear();
      state.uploadDirty(system, [4, 3, 2, 7, 8]);
      expect(env.queue.writeBuffer).toHaveBeenCalledTimes(14);
      const actual = new Float32Array(positions.bytes);
      const untouched = new Uint8Array(positions.bytes);
      const timing = new Float32Array(findBufferByLabel(env, 'particle-timing').bytes);

      for (const slot of [2, 3, 4, 7, 8]) {
        expect(actual[slot * 2]).toBe(slot * 10);
        expect(actual[slot * 2 + 1]).toBe(-slot);
        expect((timing[(16 + slot) * 2]! | (timing[(16 + slot) * 2 + 1]! << 16)) >>> 0).toBe(system._storage.seed[slot]);
      }

      for (const slot of [0, 1, 5, 6, 9]) {
        expect(Array.from(untouched.subarray(slot * 8, slot * 8 + 8))).toEqual(Array<number>(8).fill(0x5a));
      }
    } finally {
      state.destroy();
      system.destroy();
      texture.destroy();
      frame.destroy();
    }
  });

  test('large bursts use bounded transfer chunks and account for actual uploaded bytes', () => {
    const env = makeMockDevice();
    const texture = makeTexture();
    const system = new ParticleSystem(texture, { capacity: 600 });
    const frame = new Rectangle(0, 0, 16, 16);
    const state = new ParticleGpuState(env.device, 600, [], [], texture, frame);
    captureWrites(env);

    try {
      env.queue.writeBuffer.mockClear();
      state.uploadDirty(
        system,
        Array.from({ length: 600 }, (_, i) => i),
      );
      state.dispatch(0, 600);
      expect(state.lastUploadCount).toBe(22);
      expect(state.lastUploadBytes).toBe(600 * 60 + 16);
      expect(state.lastDispatchCount).toBe(1);
      expect(env.queue.writeBuffer.mock.calls.every(call => (call[4] as number) <= 4096)).toBe(true);
      state.dispatch(0, 600);
      expect(state.lastUploadCount).toBe(1);
      expect(state.lastUploadBytes).toBe(16);
    } finally {
      state.destroy();
      system.destroy();
      texture.destroy();
      frame.destroy();
    }
  });

  test('scatters a bounded sparse expiry batch without replacing integrated state', () => {
    const env = makeMockDevice();
    const texture = makeTexture();
    const frame = new Rectangle(0, 0, 16, 16);
    const state = new ParticleGpuState(env.device, 32, [], [], texture, frame);
    captureWrites(env);

    try {
      env.queue.writeBuffer.mockClear();

      for (let i = 0; i < 16; i++) {
        state.uploadExpiry(i * 2, i % 2 === 0);
      }

      // Marking is CPU-only; dispatch submits the complete command batch.
      expect(env.queue.writeBuffer).not.toHaveBeenCalled();
      state.dispatch(0.25, 32);
      expect(state.lastUploadCount).toBe(3);
      expect(state.lastUploadBytes).toBe(16 * 8 + 32);
      expect(state.lastDispatchCount).toBe(2);
      const commands = new Uint32Array(findBufferByLabel(env, 'particle-expiry-commands').bytes);

      for (let i = 0; i < 16; i++) {
        expect(commands[i * 2]).toBe(i * 2);
        expect(commands[i * 2 + 1]).toBe(i % 2 === 0 ? 1 : 0);
      }

      const rotations = findBufferByLabel(env, 'particle-rotInfo');
      expect(env.queue.writeBuffer.mock.calls.some(call => call[0] === rotations)).toBe(false);
      state.dispatch(0.25, 32);
      expect(state.lastDispatchCount).toBe(1);
      expect(state.lastUploadCount).toBe(1);
    } finally {
      state.destroy();
      texture.destroy();
      frame.destroy();
    }
  });

  test('clear cancels queued expiries and destruction releases lazily allocated batch resources', () => {
    const env = makeMockDevice();
    const texture = makeTexture();
    const frame = new Rectangle(0, 0, 16, 16);
    const state = new ParticleGpuState(env.device, 16, [], [], texture, frame);

    for (let i = 0; i < 16; i++) {
      state.uploadExpiry(i);
    }

    state.discardDeaths();
    state.dispatch(0.25, 16);
    expect(state.lastDispatchCount).toBe(1);

    for (let i = 0; i < 16; i++) {
      state.uploadExpiry(i);
    }

    state.dispatch(0.25, 16);
    const commands = findBufferByLabel(env, 'particle-expiry-commands');
    state.destroy();
    expect(commands.destroy).toHaveBeenCalledOnce();
    expect(state.dispatch(0.25, 16)).toBe(false);
    texture.destroy();
    frame.destroy();
  });
});
