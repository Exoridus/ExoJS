import { describe, expect, it } from 'vitest';

import { type SpatialCpuProfile, summarizeCpuProfile } from '../src/spatial/cpuProfile';
import { forcesSoftware, validateAdapter, validateObservation } from '../src/spatial/evidence';
import { observeUploads } from '../src/spatial/observe';
import { parseSpatialOptions, scheduled, workloadHash } from '../src/spatial/plan';
import type { AdapterIdentity, Observation } from '../src/spatial/types';
import { validateImage } from '../src/spatial/visual';
import { baseX, baseY, expected, geometry, layout, mutator, type Population, translationBuffer } from '../src/spatial/workload';

const workload = { scenario: 'sparse', count: 1000, width: 960, height: 600 } as const;
const board = layout(workload);
const adapter: AdapterIdentity = {
  backend: 'webgl2',
  vendor: 'Google Inc. (NVIDIA)',
  renderer: 'ANGLE (NVIDIA GeForce RTX 5070 Ti)',
  device: '',
  architecture: '',
  fallback: null,
};
const hardware = { model: 'NVIDIA GeForce RTX 5070 Ti', driver: '621.47', device: '2c05' };

describe('competitive Spatial workloads', () => {
  it('uses deterministic matrices and disjoint one-percent writes, with a matching closed-form oracle', () => {
    const matrices = translationBuffer(workload);
    expect(translationBuffer(workload)).toEqual(matrices);
    expect(matrices.slice(0, 16)).toEqual(new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, baseX(0, board), baseY(0, board), 0, 1]));
    expect(workloadHash(workload)).toBe(workloadHash({ ...workload }));
    expect(workloadHash({ ...workload, width: 961 })).not.toBe(workloadHash(workload));

    const seen = new Map<number, number>();

    const fail = (): never => {
      throw new Error('Unexpected mutation.');
    };

    const population: Population = {
      move: (id, x) => seen.set(id, x),
      commit: (first, end, stride) => {
        expect(stride).toBe(100);
        expect(end).toBe(1000);
        expect(first).toBeGreaterThanOrEqual(0);
        expect(first).toBeLessThan(100);
      },
      moveCamera: fail,
      moveGroup: fail,
      show: fail,
      replace: fail,
      reattach: fail,
      appearance: fail,
    };
    const mutate = mutator(workload, population);
    mutate(1);
    expect(seen.size).toBe(10);

    for (let frame = 2; frame <= 151; frame++) {
      mutate(frame);
    }

    expect(seen.size).toBe(workload.count);

    for (const [id, x] of seen) {
      expect(x).toBeCloseTo(baseX(id, board) + expected('sparse', workload.count, id, 151).dx);
    }
  });

  it('keeps representations separate and rotates engine order between repetitions', () => {
    const { plan } = parseSpatialOptions(['--domain=spatial', '--scenario=static', '--load=1000', '--backend=webgl2']);
    const cells = scheduled(plan);
    expect(cells).toHaveLength(12);
    expect(cells.slice(0, 4).map(cell => cell.engine)).toEqual(['exojs', 'three', 'babylon', 'playcanvas']);
    expect(cells.slice(4, 8).map(cell => cell.engine)).toEqual(['three', 'babylon', 'playcanvas', 'exojs']);
    expect(() => parseSpatialOptions(['--engine=pixi'])).toThrow('Invalid spatial --engine');
    expect(() => parseSpatialOptions(['--frames=3'])).toThrow('Physical acquisition requires');
    expect(() => parseSpatialOptions(['--instrumentation=gpu,uploads'])).toThrow('separate campaigns');
  });

  it('expects sparse colors, paired depth and two disjoint native views', () => {
    expect(expected('sparse-appearance', 1000, 0, 1)).toMatchObject({ rgb: 0x00ff00, dx: 0 });
    expect(expected('sparse-appearance', 1000, 4, 1)).toMatchObject({ rgb: 0xffffff, dx: 0 });
    expect(expected('graph-sorted', 1000, 0, 1)).toMatchObject({ visible: true, rgb: 0xbc0089, contributors: 2 });
    expect(expected('graph-sorted', 1000, 1, 1)).toMatchObject({ visible: false });
    expect(layout({ ...workload, scenario: 'graph-multi-view' }).viewHeight).toBeGreaterThan(board.viewHeight);
    const { plan } = parseSpatialOptions(['--smoke', '--scenario=sparse-appearance']);
    expect(scheduled(plan).find(cell => cell.engine === 'playcanvas')?.unsupported).toContain('per-instance color shader');
  });

  it('rejects a missing rendered object and a surplus pixel', () => {
    const input = { ...workload, scenario: 'static', count: 2 } as const;
    const { viewHeight, ...grid } = layout(input);
    const scale = input.height / viewHeight;
    const rgb = new Uint8Array(input.width * input.height * 3);
    const image = { width: input.width, height: input.height, rgb };

    for (let id = 0; id < input.count; id++) {
      const px = input.width / 2 + baseX(id, { ...grid, viewHeight }) * scale;
      const py = input.height / 2 - baseY(id, { ...grid, viewHeight }) * scale;

      for (let y = Math.ceil(py - (geometry.edge * scale) / 2 - 0.5); y + 0.5 < py + (geometry.edge * scale) / 2; y++) {
        for (let x = Math.ceil(px - (geometry.edge * scale) / 2 - 0.5); x + 0.5 < px + (geometry.edge * scale) / 2; x++) {
          const index = (y * input.width + x) * 3;
          rgb.fill(255, index, index + 3);
        }
      }
    }

    expect(validateImage(image, input, 1)).toMatchObject({ passed: true, expectedVisible: 2 });
    rgb[0] = 255;
    expect(validateImage(image, input, 1)).toMatchObject({ passed: false, unexpectedPixels: 1 });
    rgb.fill(0);
    expect(validateImage(image, input, 1)).toMatchObject({ passed: false, missingObjects: 2 });
  });
});

describe('competitive Spatial evidence admission', () => {
  it('rejects fallback, software and unidentified physical devices', () => {
    expect(forcesSoftware('--use-angle=swiftshader')).toBe(true);
    expect(forcesSoftware('--use-vulkan=swiftshader')).toBe(true);
    expect(forcesSoftware('--enable-unsafe-swiftshader')).toBe(false);
    expect(() => validateAdapter(adapter, 'webgl2', hardware)).not.toThrow();
    expect(() => validateAdapter(adapter, 'webgpu', hardware)).toThrow('backend');
    expect(() => validateAdapter({ ...adapter, renderer: 'ANGLE SwiftShader' }, 'webgl2', hardware)).toThrow('adapter mismatch');
    const gpu = { ...adapter, backend: 'webgpu', vendor: 'nvidia', renderer: '', device: '0x2c05' } as const;
    expect(() => validateAdapter(gpu, 'webgpu', hardware)).not.toThrow();
    expect(() => validateAdapter({ ...gpu, device: '0x1234' }, 'webgpu', hardware)).toThrow('adapter mismatch');
    expect(() => validateAdapter({ ...gpu, fallback: true }, 'webgpu', hardware)).toThrow('adapter mismatch');
  });

  it('round-trips observations, rejects interrupted cells and keeps measurement boundaries separate', () => {
    const { plan } = parseSpatialOptions(['--smoke', '--scenario=static', '--load=1000', '--frames=1']);
    const cell = scheduled(plan)[0]!;
    const obs: Observation = {
      identity: { ...adapter, renderer: 'ANGLE SwiftShader' },
      surface: { width: 960, height: 600, dpr: 1 },
      status: 'complete',
      error: null,
      samples: [{ frame: 3, cpuMs: 3, mutationMs: 1, renderMs: 2, rafMs: 16 }],
      gpuSamples: [],
      gpuStatus: 'disabled',
      uploads: [],
      initializationMs: 1,
      firstRenderMs: 1,
      queueDrainMs: 1,
      destructionMs: 1,
    };
    const receipt = { observation: obs, errors: [] };
    const manifest = { plan, hardware: null };
    expect(() => validateObservation(JSON.parse(JSON.stringify(receipt)), cell, manifest)).not.toThrow();
    expect(() => validateObservation({ ...receipt, observation: { ...obs, status: 'running' } }, cell, manifest)).toThrow('Incomplete');
    expect(() => validateObservation({ ...receipt, observation: { ...obs, samples: [] } }, cell, manifest)).toThrow('frame observations');
    const [frame] = obs.samples;
    expect(() => validateObservation({ ...receipt, observation: { ...obs, samples: [{ ...frame!, cpuMs: 2 }] } }, cell, manifest)).toThrow(
      'frame observations',
    );
    expect(() => validateObservation({ ...receipt, observation: { ...obs, gpuSamples: [{ frame: 3, ms: 1 }] } }, cell, manifest)).toThrow(
      'GPU samples',
    );
    obs.initializationMs = Number.NaN;
    expect(() => validateObservation(JSON.parse(JSON.stringify(receipt)), cell, manifest)).toThrow('lifecycle');
  });
});

it('attributes sampled self and inclusive JavaScript costs independently of idle and GC', () => {
  const node = (id: number, functionName: string, children?: number[]) => ({
    id,
    callFrame: { functionName, url: 'http://localhost/bundles/exojs-webgl2/main.js', lineNumber: 0 },
    ...(children && { children }),
  });
  const profile: SpatialCpuProfile = {
    startTime: 500,
    endTime: 1_500,
    nodes: [node(1, '(root)', [2, 4, 5]), node(2, 'render', [3]), node(3, 'upload'), node(4, '(idle)'), node(5, '(garbage collector)')],
    samples: [2, 3, 4, 5],
    timeDeltas: [100, 400, 300, 200],
  };
  const lookup = () => 'adapter.ts:10';
  const analysis = summarizeCpuProfile(profile, lookup);
  expect(analysis).toMatchObject({ wallMs: 1, sampledJsMs: 0.5, idleMs: 0.3, gcMs: 0.2 });
  expect(analysis.self[0]).toMatchObject({ functionName: 'upload', source: 'adapter.ts:10', selfMs: 0.4, inclusiveMs: 0.4 });
  expect(analysis.inclusive[0]).toMatchObject({ functionName: 'render', selfMs: 0.1, inclusiveMs: 0.5 });
  const reordered = summarizeCpuProfile({ ...profile, timeDeltas: [100, 400, -10, 510] }, lookup);
  expect(reordered).toMatchObject({ reorderedSamples: 1, sampledJsMs: 0.11, idleMs: 0.39, gcMs: 0.5 });
  expect(() => summarizeCpuProfile({ ...profile, timeDeltas: [100, 400, -251, 751] }, lookup)).toThrow('invalid sample');
  expect(() => summarizeCpuProfile({ ...profile, timeDeltas: [100] }, lookup)).toThrow('aligned samples');
  expect(() => summarizeCpuProfile({ ...profile, samples: [2, 3, 4, 10] }, lookup)).toThrow('invalid sample');
});

it('accounts for floating-point instance texture transfers independently from buffers', () => {
  const sink = () => undefined;
  const gl = {
    FLOAT: 5126,
    RGBA: 6408,
    TEXTURE_2D: 3553,
    texSubImage2D: sink,
  } as unknown as WebGL2RenderingContext;
  const observer = observeUploads(gl);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 24, 8, gl.RGBA, gl.FLOAT, new Float32Array(24 * 8 * 4));
  expect(observer.sample(61)).toMatchObject({
    frame: 61,
    bufferBytes: 0,
    textureCalls: 1,
    textureBytes: 24 * 8 * 4 * 4,
    uncountedTextureCalls: 0,
  });
});

it.each(['sparse-changing', 'sparse-contiguous'] as const)('changes the actual slot value on each %s revisit', scenario => {
  const { plan } = parseSpatialOptions([`--scenario=${scenario}`, '--load=100000', '--engine=exojs', '--backend=webgl2']);
  const input = plan.workloads[0]!;
  const writes = new Map<number, number>();
  const noOp = () => undefined;
  const mutate = mutator(input, {
    move: (id, x) => writes.set(id, x),
    commit: noOp,
    moveCamera: noOp,
    moveGroup: noOp,
    show: noOp,
    replace: noOp,
    reattach: noOp,
    appearance: noOp,
  });

  mutate(1);
  expect(writes.size).toBe(1000);
  const firstOffset = writes.get(0)! - baseX(0, layout(input));
  writes.clear();
  mutate(101);
  expect(writes.size).toBe(1000);
  expect(writes.has(1)).toBe(scenario === 'sparse-contiguous');

  for (const [id, x] of writes) {
    expect(x).toBeCloseTo(baseX(id, layout(input)) - firstOffset);
    expect(x).toBeCloseTo(baseX(id, layout(input)) + expected(scenario, input.count, id, 101).dx);
  }
});
