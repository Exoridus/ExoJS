/**
 * WebGPU retained instruction-set record/replay.
 *
 * Drives the REAL WebGpuBackend + sprite renderer + plan pipeline against a
 * mock device that counts queue submits, captures writeBuffer payloads by
 * buffer label, and records drawIndexed instance counts. Pins:
 *
 * - the fallback ladder end-to-end on the real backend: dirty collect →
 *   clean entry-replay frame records → next clean frame replays O(batches),
 * - a cached frame with N retained groups submits exactly ONCE (the
 *   uncached path splits at every distinct group matrix, i.e. >= N),
 * - replay reuses only group-owned resources: zero instance-arena and zero
 *   shared transform-storage uploads on cached frames,
 * - node indices in the recorded bytes are rebased group-local (immune to
 *   frame-global index shifts from dynamic siblings),
 * - the per-group 128-byte UBO is written once on first replay, skipped on
 *   static frames, and rewritten exactly once per camera/group-matrix change,
 * - grow-only bundle reuse: a same-size recapture keeps the generation, a
 *   growing recapture bumps it (stale outer references fail validation),
 * - texture resize invalidates captured geometry before recording resumes,
 * - texture-view identity validation: a recreated GPU view drops the
 *   recording, the same frame falls back to entry replay AND re-records,
 *   and the next frame replays again,
 * - the poison veto: a capture window that saw unrecordable work never
 *   yields a replayable set.
 */

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import { SpriteMaterial } from '#rendering/material/SpriteMaterial';
import type { RetainedGroupFragment } from '#rendering/plan/RetainedGroupFragment';
import { RetainedInstructionKind, RetainedInstructionSet } from '#rendering/plan/RetainedInstructionSet';
import type { RenderNode } from '#rendering/RenderNode';
import { createRenderStats } from '#rendering/RenderStats';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Shader } from '#rendering/shader/Shader';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import { BlendModes } from '#rendering/types';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { WebGpuRetainedGroupBundle } from '#rendering/webgpu/WebGpuRetainedGroupBundle';

interface LabeledBuffer {
  readonly label: string;
  destroy(): void;
}

interface CapturedWrite {
  readonly label: string;
  readonly bufferOffset: number;
  readonly bytes: Uint8Array;
}

interface CapturedDraw {
  readonly instanceCount: number;
}

interface MockWebGpuEnvironment {
  readonly canvas: HTMLCanvasElement;
  submitCount(): number;
  nativeBuildCount(): number;
  nativeReplayCount(): number;
  writes(): readonly CapturedWrite[];
  draws(): readonly CapturedDraw[];
  restore(): void;
}

const globalStubs: ReadonlyArray<readonly [string, unknown]> = [
  ['GPUBufferUsage', { COPY_DST: 1, INDEX: 2, UNIFORM: 4, VERTEX: 8, STORAGE: 16, COPY_SRC: 32 }],
  ['GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 }],
  ['GPUColorWrite', { ALL: 0xf }],
  ['GPUTextureUsage', { COPY_DST: 1, TEXTURE_BINDING: 2, RENDER_ATTACHMENT: 4, COPY_SRC: 8 }],
];

const captureWriteBytes = (data: ArrayBuffer | ArrayBufferView, dataOffset?: number, size?: number): Uint8Array => {
  if (data instanceof ArrayBuffer) {
    const byteOffset = dataOffset ?? 0;
    const byteLength = size ?? data.byteLength - byteOffset;

    return new Uint8Array(data.slice(byteOffset, byteOffset + byteLength));
  }

  // ArrayBufferView variant: dataOffset/size are in ELEMENTS of the view type.
  const view = data as unknown as { buffer: ArrayBuffer; byteOffset: number; byteLength: number; BYTES_PER_ELEMENT?: number };
  const elementBytes = view.BYTES_PER_ELEMENT ?? 1;
  const start = view.byteOffset + (dataOffset ?? 0) * elementBytes;
  const length = size !== undefined ? size * elementBytes : view.byteLength - (dataOffset ?? 0) * elementBytes;

  return new Uint8Array(view.buffer.slice(start, start + length));
};

const createMockWebGpuEnvironment = (): MockWebGpuEnvironment => {
  const previousGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  const previousGlobals = globalStubs.map(([name]) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

  let submitCount = 0;
  let nativeBuildCount = 0;
  let nativeReplayCount = 0;
  const writes: CapturedWrite[] = [];
  const draws: CapturedDraw[] = [];

  const pass = {
    executeBundles: (bundles: ReadonlyArray<{ instanceCounts: readonly number[] }>): void => {
      nativeReplayCount += bundles.length;

      for (const bundle of bundles) {
        for (const instanceCount of bundle.instanceCounts) {
          draws.push({ instanceCount });
        }
      }
    },
    setPipeline: (): void => {},
    setBindGroup: (): void => {},
    setVertexBuffer: (): void => {},
    setIndexBuffer: (): void => {},
    setScissorRect: (): void => {},
    pushDebugGroup: (): void => {},
    popDebugGroup: (): void => {},
    draw: (): void => {},
    drawIndexed: (_indexCount: number, instanceCount: number): void => {
      draws.push({ instanceCount });
    },
    end: (): void => {},
  };
  const encoder = {
    beginRenderPass: () => pass,
    finish: () => ({ label: 'command-buffer' }) as unknown as GPUCommandBuffer,
  };
  const queue = {
    writeBuffer: (
      buffer: LabeledBuffer,
      bufferOffset: number,
      data: ArrayBuffer | ArrayBufferView,
      dataOffset?: number,
      size?: number,
    ): void => {
      writes.push({ label: buffer.label, bufferOffset, bytes: captureWriteBytes(data, dataOffset, size) });
    },
    submit: (): void => {
      submitCount++;
    },
    copyExternalImageToTexture: (): void => {},
    writeTexture: (): void => {},
  };
  const device = {
    createRenderBundleEncoder: (): object => {
      nativeBuildCount++;
      const instanceCounts: number[] = [];

      return {
        setPipeline: (): void => {},
        setBindGroup: (): void => {},
        setVertexBuffer: (): void => {},
        setIndexBuffer: (): void => {},
        drawIndexed: (_indexCount: number, instanceCount: number): void => {
          instanceCounts.push(instanceCount);
        },
        finish: (): object => ({ instanceCounts }),
      };
    },
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createBindGroup: () => ({}) as GPUBindGroup,
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    createCommandEncoder: () => encoder as unknown as GPUCommandEncoder,
    createBuffer: (descriptor: GPUBufferDescriptor): GPUBuffer =>
      ({
        label: descriptor.label ?? '',
        destroy: (): void => {},
      }) as unknown as GPUBuffer,
    createTexture: (): GPUTexture => {
      // A stable view per GPU texture, matching the backend's cached-view
      // contract (a fresh view identity means "texture was recreated").
      const view = {} as GPUTextureView;

      return {
        destroy: (): void => {},
        createView: () => view,
      } as unknown as GPUTexture;
    },
    createSampler: () => ({}) as GPUSampler,
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    queue,
  } as unknown as GPUDevice;
  const context = {
    configure: (): void => {},
    unconfigure: (): void => {},
    getCurrentTexture: () =>
      ({
        createView: () => ({}) as GPUTextureView,
      }) as unknown as GPUTexture,
  } as unknown as GPUCanvasContext;
  const gpu = {
    requestAdapter: async () =>
      ({
        requestDevice: async () => device,
      }) as unknown as GPUAdapter,
    getPreferredCanvasFormat: () => 'bgra8unorm' as GPUTextureFormat,
  } as unknown as GPU;
  const canvas = document.createElement('canvas');

  Object.defineProperty(navigator, 'gpu', { configurable: true, value: gpu });

  for (const [name, value] of globalStubs) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }

  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: (contextType: string) => (contextType === 'webgpu' ? context : null),
  });

  return {
    canvas,
    submitCount: () => submitCount,
    nativeBuildCount: () => nativeBuildCount,
    nativeReplayCount: () => nativeReplayCount,
    writes: () => writes,
    draws: () => draws,
    restore: (): void => {
      if (previousGpu) {
        Object.defineProperty(navigator, 'gpu', previousGpu);
      } else {
        Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
      }

      for (const [name, descriptor] of previousGlobals) {
        if (descriptor) {
          Object.defineProperty(globalThis, name, descriptor);
        } else {
          Object.defineProperty(globalThis, name, { configurable: true, value: undefined });
        }
      }
    },
  };
};

const createBackend = async (environment: MockWebGpuEnvironment): Promise<WebGpuBackend> => {
  const app = {
    canvas: environment.canvas,
    options: {
      canvas: { width: 128, height: 128 },
      clearColor: Color.black,
    },
  } as unknown as Application;
  const backend = new WebGpuBackend(app);

  materializeRendererBindings(backend, buildCoreRendererBindings({}));
  await backend.initialize();

  return backend;
};

const createCanvasTexture = (size = 16): Texture => {
  const sourceCanvas = document.createElement('canvas');

  sourceCanvas.width = size;
  sourceCanvas.height = size;

  const texture = new Texture(sourceCanvas);

  // Keep the frame to pure content passes (mipmap generation opens its own).
  texture.generateMipMap = false;
  texture.updateSource();

  return texture;
};

const renderFrame = (backend: WebGpuBackend, root: RenderNode): void => {
  backend.resetStats();
  backend.clear(Color.black);
  root.render(backend);
  backend.flush();
};

interface FragmentCarrier {
  _fragment: RetainedGroupFragment;
}

const fragmentOf = (group: RetainedContainer): RetainedGroupFragment => (group as unknown as FragmentCarrier)._fragment;

const retainedInstanceLabel = 'sprite:retained-instance-buffer';
const retainedTransformLabel = 'sprite:retained-transform-buffer';
const retainedUniformLabel = 'sprite:retained-uniform-buffer';
const arenaInstanceLabel = 'sprite:instance-buffer';
const sharedTransformLabel = 'transform:storage-buffer';
const materialUniformLabel = 'sprite:material-user-uniform-buffer';

const retainedMaterialFragment = `
struct UserUniforms { color: vec4<f32> };
@group(2) @binding(0) var<uniform> u_user: UserUniforms;

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return sampleBase(input.textureSlot, input.texcoord) * u_user.color;
}
`.trim();

const createRetainedSpriteMaterial = (): SpriteMaterial =>
  new SpriteMaterial({
    shader: new Shader({ wgsl: retainedMaterialFragment }),
    uniforms: { u_userColor: new Float32Array([1, 0, 0, 1]) },
  });

const countLabel = (writes: readonly CapturedWrite[], label: string, from = 0): number => {
  let count = 0;

  for (let index = from; index < writes.length; index++) {
    if (writes[index]!.label === label) {
      count++;
    }
  }

  return count;
};

/** Build `groupCount` retained groups (2 sprites each) at DISTINCT positions. */
const buildGroupScene = (texture: Texture, groupCount: number): { root: Container; groups: RetainedContainer[] } => {
  const root = new Container();
  const groups: RetainedContainer[] = [];

  for (let i = 0; i < groupCount; i++) {
    const group = new RetainedContainer();

    group.setPosition(8 + i * 24, 8);

    for (let s = 0; s < 2; s++) {
      const sprite = new Sprite(texture);

      sprite.setPosition(s * 8, 0);
      group.addChild(sprite);
    }

    groups.push(group);
    root.addChild(group);
  }

  return { root, groups };
};

describe('WebGPU retained record/replay: fallback ladder + submit collapse', () => {
  test('native promotion waits for stability, limits build work, and resets after recording replacement', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const group = new RetainedContainer();
      group.preserveDrawOrder = true;

      for (let i = 0; i < 64; i++) {
        const sprite = new Sprite(texture);
        sprite.blendMode = i % 2 === 0 ? BlendModes.Normal : BlendModes.Multiply;
        group.addChild(sprite);
      }

      renderFrame(backend, group);
      renderFrame(backend, group);

      for (let i = 0; i < 30; i++) {
        renderFrame(backend, group);
      }

      expect(environment.nativeBuildCount()).toBe(0);
      renderFrame(backend, group);
      expect(environment.nativeBuildCount()).toBe(32);
      expect(backend.stats.drawCalls).toBe(64);
      renderFrame(backend, group);
      expect(environment.nativeBuildCount()).toBe(64);
      const replayBefore = environment.nativeReplayCount();
      renderFrame(backend, group);
      expect(environment.nativeReplayCount() - replayBefore).toBe(64);
      expect(environment.nativeBuildCount()).toBe(64);
      group.invalidateContent();
      const invalidatedBefore = environment.nativeReplayCount();
      renderFrame(backend, group);
      expect(environment.nativeReplayCount()).toBe(invalidatedBefore);

      for (let i = 0; i < 30; i++) {
        renderFrame(backend, group);
      }

      expect(environment.nativeBuildCount()).toBe(64);
      group.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });
  test('mixed scalable geometry uses one batch through live, record and replay frames', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const group = new RetainedContainer();

      group.addChild(
        new NineSliceSprite(texture, { slices: 4, width: 16, height: 16 }),
        new RepeatingSprite(new TextureRegion(texture, { x: 0, y: 0, width: 16, height: 16 }), { width: 16, height: 16 }),
      );

      for (let frame = 0; frame < 4; frame++) {
        const before = environment.draws().length;

        renderFrame(backend, group);
        expect(environment.draws().slice(before)).toEqual([{ instanceCount: 10 }]);
        expect(backend.stats.batches).toBe(1);
        expect(backend.stats.drawCalls).toBe(1);
        expect(backend.stats.submittedNodes).toBe(2);
      }

      expect(fragmentOf(group).instructions?.hasRecording).toBe(true);
      group.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('destroyed replay resources count submitted nodes but no batches or draws', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const { root, groups } = buildGroupScene(texture, 1);

      renderFrame(backend, root);
      renderFrame(backend, root);
      const set = fragmentOf(groups[0]!).instructions!;
      const batch = set.instructions.find(instruction => instruction.kind === RetainedInstructionKind.Batch)!;

      if (batch.kind !== RetainedInstructionKind.Batch) {
        throw new Error('Expected a recorded batch');
      }

      set.ownedBundle!.destroy!();
      backend.resetStats();
      const before = environment.draws().length;

      backend.replayRetainedBatch({ ...batch, nodeCount: 2 });
      backend.replayRetainedBatch({ ...batch, nodeCount: 0 });
      expect(environment.draws()).toHaveLength(before);
      expect(backend.stats.submittedNodes).toBe(2);
      expect(backend.stats.batches).toBe(0);
      expect(backend.stats.drawCalls).toBe(0);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('SpriteMaterial values stay live on instruction replay and structural state re-records recoverably', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const material = createRetainedSpriteMaterial();
      const group = new RetainedContainer();

      const blends = [BlendModes.Normal, BlendModes.Additive, BlendModes.Multiply] as const;

      for (let i = 0; i < blends.length; i++) {
        const sprite = new Sprite(texture);

        sprite.material = material;
        sprite.blendMode = blends[i]!;
        sprite.setPosition(i * 12, 0);
        group.addChild(sprite);
      }

      renderFrame(backend, group); // fragment capture
      renderFrame(backend, group); // entry replay + instruction recording

      const set = fragmentOf(group).instructions;

      expect(set?.hasRecording).toBe(true);

      renderFrame(backend, group); // first instruction replay

      const instanceMark = environment.writes().length;
      const submitMark = environment.submitCount();
      const values = material.uniforms.u_userColor as Float32Array;

      values[0] = 0;
      values[2] = 1;
      renderFrame(backend, group);

      // Value mutation remains on the instruction tier: no instance recapture,
      // exactly one live material upload for the shared material.
      expect(fragmentOf(group).instructions).toBe(set);
      expect(countLabel(environment.writes(), retainedInstanceLabel, instanceMark)).toBe(0);
      expect(countLabel(environment.writes(), materialUniformLabel, instanceMark)).toBe(1);
      expect(environment.submitCount() - submitMark).toBe(1);

      const staticMark = environment.writes().length;

      renderFrame(backend, group);
      expect(countLabel(environment.writes(), materialUniformLabel, staticMark)).toBe(0);

      // Blend participates in batch/pipeline structure. Preflight invalidates
      // before replay, entry-replays once, and records a replacement set.
      material.blendMode = BlendModes.Additive;
      const structuralMark = environment.writes().length;

      renderFrame(backend, group);

      expect(fragmentOf(group).instructions).toBe(set);
      expect(set?.hasRecording).toBe(true);
      // Normal now resolves to the material's Additive blend and merges with
      // the explicitly-Additive sprite; the live fallback therefore records
      // two real batches (Additive + Multiply), not the old three-way split.
      expect(countLabel(environment.writes(), retainedInstanceLabel, structuralMark)).toBe(2);

      const recoveredMark = environment.writes().length;

      renderFrame(backend, group);
      expect(countLabel(environment.writes(), retainedInstanceLabel, recoveredMark)).toBe(0);

      group.destroy();
      material.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('N cached groups replay in one submit; the uncached path splits at every distinct group matrix', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const { root, groups } = buildGroupScene(texture, 3);

      // F1: dirty collect + fragment capture (no recording yet - record
      // arms on the first CLEAN frame).
      renderFrame(backend, root);

      expect(fragmentOf(groups[0]!).instructions).toBeNull();

      // F2: clean entry replay + record. The uncached path pays one pass
      // split per distinct group matrix - this is the uncached cost.
      const submitsBeforeRecord = environment.submitCount();

      renderFrame(backend, root);

      const recordSubmits = environment.submitCount() - submitsBeforeRecord;

      expect(recordSubmits).toBeGreaterThanOrEqual(3);
      expect(fragmentOf(groups[0]!).instructions?.hasRecording).toBe(true);
      expect(fragmentOf(groups[2]!).instructions?.hasRecording).toBe(true);
      // Each group's bundle received its instance bytes + transform rows.
      expect(countLabel(environment.writes(), retainedInstanceLabel)).toBe(3);
      expect(countLabel(environment.writes(), retainedTransformLabel)).toBe(3);

      // F3: cached path - all three groups replay into ONE open pass, ONE
      // submit, with the recorded instance counts.
      const submitsBeforeReplay = environment.submitCount();
      const writesBeforeReplay = environment.writes().length;
      const drawsBeforeReplay = environment.draws().length;

      renderFrame(backend, root);

      expect(environment.submitCount() - submitsBeforeReplay).toBe(1);

      const replayDraws = environment.draws().slice(drawsBeforeReplay);

      expect(replayDraws).toHaveLength(3);
      expect(replayDraws.every(draw => draw.instanceCount === 2)).toBe(true);

      // Replay reads only group-owned buffers: no instance-arena upload, no
      // shared transform-storage upload, no re-record.
      expect(countLabel(environment.writes(), arenaInstanceLabel, writesBeforeReplay)).toBe(0);
      expect(countLabel(environment.writes(), sharedTransformLabel, writesBeforeReplay)).toBe(0);
      expect(countLabel(environment.writes(), retainedInstanceLabel, writesBeforeReplay)).toBe(0);
      // Each bundle's 128-byte UBO is written once on its first replay.
      expect(countLabel(environment.writes(), retainedUniformLabel, writesBeforeReplay)).toBe(3);

      // F4: static cached frame - zero uniform writes, still one submit.
      const submitsBeforeStatic = environment.submitCount();
      const writesBeforeStatic = environment.writes().length;

      renderFrame(backend, root);

      expect(environment.submitCount() - submitsBeforeStatic).toBe(1);
      expect(countLabel(environment.writes(), retainedUniformLabel, writesBeforeStatic)).toBe(0);

      // Stats parity on the cached frame: 3 batches / 3 draw calls / 6 nodes.
      expect(backend.stats.batches).toBe(3);
      expect(backend.stats.drawCalls).toBe(3);
      expect(backend.stats.submittedNodes).toBe(6);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('recorded node indices are rebased group-local despite a dynamic sibling shifting frame-global slots', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const root = new Container();
      const sibling = new Sprite(texture);
      const group = new RetainedContainer();

      sibling.setPosition(100, 100);
      root.addChild(sibling); // collected BEFORE the group: shifts the group's frame-global rows

      for (let s = 0; s < 2; s++) {
        const sprite = new Sprite(texture);

        sprite.setPosition(s * 8, 0);
        group.addChild(sprite);
      }

      root.addChild(group);

      renderFrame(backend, root); // F1: capture
      renderFrame(backend, root); // F2: record

      const instanceWrites = environment.writes().filter(write => write.label === retainedInstanceLabel);

      expect(instanceWrites).toHaveLength(1);

      // Two 32-byte instances (8 words each); the last word of each is the
      // (rebased) node index - tint is read from its own shared buffer.
      const words = new Uint32Array(
        instanceWrites[0]!.bytes.buffer,
        instanceWrites[0]!.bytes.byteOffset,
        instanceWrites[0]!.bytes.byteLength / 4,
      );

      expect(words).toHaveLength(16);
      expect(words[7]).toBe(0);
      expect(words[15]).toBe(1);

      // The group-owned transform copy covers exactly the group's 2 rows.
      const transformWrites = environment.writes().filter(write => write.label === retainedTransformLabel);

      expect(transformWrites).toHaveLength(1);
      expect(transformWrites[0]!.bufferOffset).toBe(0);
      expect(transformWrites[0]!.bytes.byteLength).toBe(2 * 32);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('a group move and a camera pan rewrite the group UBO exactly once each — without recapture', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const { root, groups } = buildGroupScene(texture, 1);
      const group = groups[0]!;

      renderFrame(backend, root); // F1: capture
      renderFrame(backend, root); // F2: record
      renderFrame(backend, root); // F3: replay (first UBO write)

      const recordedSet = fragmentOf(group).instructions;

      expect(recordedSet?.hasRecording).toBe(true);

      // Group move: replay continues (no recapture), UBO rewritten once.
      group.setPosition(40, 40);

      let mark = environment.writes().length;

      renderFrame(backend, root);

      expect(fragmentOf(group).instructions).toBe(recordedSet);
      expect(fragmentOf(group).instructions?.hasRecording).toBe(true);
      expect(countLabel(environment.writes(), retainedInstanceLabel, mark)).toBe(0); // no re-record
      expect(countLabel(environment.writes(), retainedUniformLabel, mark)).toBe(1);

      // Camera pan: same story - live view, one UBO rewrite, no recapture.
      backend.view.setCenter(backend.view.center.x + 16, backend.view.center.y);
      mark = environment.writes().length;

      renderFrame(backend, root);

      expect(countLabel(environment.writes(), retainedInstanceLabel, mark)).toBe(0);
      expect(countLabel(environment.writes(), retainedUniformLabel, mark)).toBe(1);

      // And a static frame after both: zero UBO writes.
      mark = environment.writes().length;

      renderFrame(backend, root);

      expect(countLabel(environment.writes(), retainedUniformLabel, mark)).toBe(0);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('a child move patches ONE transform row in place (O(k)) — no re-record, no generation bump (WebGL2 parity)', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const { root, groups } = buildGroupScene(texture, 1);
      const group = groups[0]!;
      const mover = group.children[0] as Sprite;

      renderFrame(backend, root); // F1: capture
      renderFrame(backend, root); // F2: record
      renderFrame(backend, root); // F3: replay (bundle finalized, rows stored)

      const recordedSet = fragmentOf(group).instructions;
      const bundle = recordedSet?.ownedBundle as WebGpuRetainedGroupBundle;

      expect(recordedSet?.hasRecording).toBe(true);
      expect(bundle).toBeInstanceOf(WebGpuRetainedGroupBundle);
      // The rebase base is now exposed (undefined before 4c → plan fell back).
      expect(bundle.transformRowBase).toBeTypeOf('number');

      const generation = bundle.generation;
      const mark = environment.writes().length;
      const drawsBefore = environment.draws().length;
      const submitsBefore = environment.submitCount();

      // Move a DIRECT CHILD (not the group). The recorded instance bytes still
      // reference its row by index, so the fast path patches that one row in
      // place instead of dropping the recording and re-recording (the pre-4c
      // WebGPU behaviour: entry-replay + re-record).
      mover.setPosition(4, 4);
      renderFrame(backend, root);

      // No re-record: the instance buffer is untouched.
      expect(countLabel(environment.writes(), retainedInstanceLabel, mark)).toBe(0);
      // The group matrix did not change, so its UBO is not rewritten either.
      expect(countLabel(environment.writes(), retainedUniformLabel, mark)).toBe(0);

      // Exactly one transform sub-range write, aligned to a slot boundary and
      // clamped to the two recorded rows - the headline O(k) property vs. the
      // O(rows) full-range re-upload of a recapture. The count is per dirty
      // REGION, not per moved node, so it stays at one however many rows move.
      const patchWrites = environment
        .writes()
        .slice(mark)
        .filter(write => write.label === retainedTransformLabel);

      expect(patchWrites).toHaveLength(1);
      expect(patchWrites[0]!.bytes.byteLength).toBe(2 * 32);
      expect(patchWrites[0]!.bufferOffset).toBe(0);

      // Recording stayed valid (no generation bump) and still replays in one submit.
      expect(bundle.generation).toBe(generation);
      expect(fragmentOf(group).instructions).toBe(recordedSet);
      expect(fragmentOf(group).instructions?.hasRecording).toBe(true);
      expect(environment.submitCount() - submitsBefore).toBe(1);
      expect(environment.draws().slice(drawsBefore)).toEqual([{ instanceCount: 2 }]);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('grow-only bundle: a same-size recapture keeps the generation, growth bumps it, replay resumes after both', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const { root, groups } = buildGroupScene(texture, 1);
      const group = groups[0]!;
      const mover = group.children[0] as Sprite;

      renderFrame(backend, root); // F1: capture
      renderFrame(backend, root); // F2: record

      const bundle = fragmentOf(group).instructions?.ownedBundle;

      expect(bundle).toBeInstanceOf(WebGpuRetainedGroupBundle);

      const initialGeneration = (bundle as WebGpuRetainedGroupBundle).generation;

      renderFrame(backend, root); // F3: replay

      // Child move: this fast-patches the row in place rather
      // than recapturing - either way the bundle is reused and its generation
      // stays put (a patch never bumps it, a same-size recapture reuses buffers).
      mover.setPosition(4, 4);
      renderFrame(backend, root); // patch (reconcile) + replay
      renderFrame(backend, root); // static replay

      expect(fragmentOf(group).instructions?.ownedBundle).toBe(bundle);
      expect((bundle as WebGpuRetainedGroupBundle).generation).toBe(initialGeneration);

      // Growing recapture: 12 instances (432 B) exceed the initial 256 B
      // instance capacity - the buffer is recreated and the generation bumps.
      for (let i = 0; i < 10; i++) {
        const sprite = new Sprite(texture);

        sprite.setPosition(i, i);
        group.addChild(sprite);
      }

      renderFrame(backend, root); // dirty collect
      renderFrame(backend, root); // re-record (growth)

      expect((bundle as WebGpuRetainedGroupBundle).generation).toBeGreaterThan(initialGeneration);
      expect(fragmentOf(group).instructions?.isValidFor(backend)).toBe(true);

      // And the grown set replays: one submit, one batch of 12.
      const drawsBefore = environment.draws().length;
      const submitsBefore = environment.submitCount();

      renderFrame(backend, root);

      expect(environment.submitCount() - submitsBefore).toBe(1);
      expect(environment.draws().slice(drawsBefore)).toEqual([{ instanceCount: 12 }]);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('texture resize invalidates captured UV data before recording and replay resume', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const sourceCanvas = document.createElement('canvas');

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;

      const texture = new Texture(sourceCanvas);

      texture.generateMipMap = false;
      texture.updateSource();

      const { root, groups } = buildGroupScene(texture, 1);
      const group = groups[0]!;

      renderFrame(backend, root); // F1: capture
      renderFrame(backend, root); // F2: record
      renderFrame(backend, root); // F3: replay

      const recordedSet = fragmentOf(group).instructions;

      expect(recordedSet?.hasRecording).toBe(true);

      // A source update invalidates every consumer's cached UV data. The
      // selected pixel-space frame remains fixed while normalization changes.
      sourceCanvas.width = 32;
      sourceCanvas.height = 32;
      texture.updateSource();

      const mark = environment.writes().length;
      const drawsBefore = environment.draws().length;

      renderFrame(backend, root);

      expect(countLabel(environment.writes(), arenaInstanceLabel, mark)).toBeGreaterThan(0);
      expect(countLabel(environment.writes(), retainedInstanceLabel, mark)).toBe(0);
      expect(environment.draws().length).toBeGreaterThan(drawsBefore);
      expect(texture).toMatchObject({ width: 32, height: 32 });
      expect(group.children[0]).toMatchObject({ width: 16, height: 16 });
      expect(fragmentOf(group).instructions?.hasRecording).toBe(false);

      const recordMark = environment.writes().length;

      renderFrame(backend, root);

      expect(countLabel(environment.writes(), retainedInstanceLabel, recordMark)).toBe(1);
      expect(fragmentOf(group).instructions?.hasRecording).toBe(true);

      // Next frame: replay again, one submit, no live uploads.
      const replayMark = environment.writes().length;
      const submitsBefore = environment.submitCount();

      renderFrame(backend, root);

      expect(environment.submitCount() - submitsBefore).toBe(1);
      expect(countLabel(environment.writes(), arenaInstanceLabel, replayMark)).toBe(0);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('a recreated managed texture view falls back and re-records in the same frame', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const texture = createCanvasTexture();
      const { root, groups } = buildGroupScene(texture, 1);
      const group = groups[0]!;

      renderFrame(backend, root);
      renderFrame(backend, root);
      renderFrame(backend, root);

      const recordedSet = fragmentOf(group).instructions;
      const previousView = backend.getTextureBinding(texture).view;

      expect(recordedSet?.hasRecording).toBe(true);

      // GPU storage can be recreated without changing the source or its node
      // geometry. Only backend validation can reject the recorded old view.
      texture.releaseGpu();
      expect(backend.getTextureBinding(texture).view).not.toBe(previousView);
      expect(recordedSet?.hasRecording).toBe(true);

      const mark = environment.writes().length;
      const drawsBefore = environment.draws().length;

      renderFrame(backend, root);

      expect(countLabel(environment.writes(), arenaInstanceLabel, mark)).toBeGreaterThan(0);
      expect(countLabel(environment.writes(), retainedInstanceLabel, mark)).toBe(1);
      expect(environment.draws().length).toBeGreaterThan(drawsBefore);
      expect(fragmentOf(group).instructions?.hasRecording).toBe(true);

      const replayMark = environment.writes().length;
      const submitsBefore = environment.submitCount();

      renderFrame(backend, root);

      expect(environment.submitCount() - submitsBefore).toBe(1);
      expect(countLabel(environment.writes(), arenaInstanceLabel, replayMark)).toBe(0);

      root.destroy();
      texture.destroy();
      backend.destroy();
    } finally {
      environment.restore();
    }
  });

  test('a poisoned capture window never yields a replayable set (defensive veto)', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const backend = await createBackend(environment);
      const set = new RetainedInstructionSet();

      set.beginRecording(backend);
      backend._beginRetainedCapture(set);
      backend._poisonActiveRetainedCaptures();
      backend._endRetainedCapture(set);
      set.commitRecording();

      // The plan-level key considers the set valid; the backend veto must not.
      expect(set.isValidFor(backend)).toBe(true);
      expect(backend._validateRetainedInstructionSet(set)).toBe(false);

      backend.destroy();
    } finally {
      environment.restore();
    }
  });
});

describe('WebGpuRetainedGroupBundle: resource lifecycle', () => {
  // The bundle reads the GPUBufferUsage flags global (no full mock backend here).
  let previousGlobals: ReadonlyArray<readonly [string, PropertyDescriptor | undefined]> = [];

  beforeEach(() => {
    previousGlobals = globalStubs.map(([name]) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

    for (const [name, value] of globalStubs) {
      Object.defineProperty(globalThis, name, { configurable: true, value });
    }
  });

  afterEach(() => {
    for (const [name, descriptor] of previousGlobals) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        Object.defineProperty(globalThis, name, { configurable: true, value: undefined });
      }
    }
  });

  const createFakeDevice = (): { device: GPUDevice; created: string[]; destroyed: string[]; writes: CapturedWrite[] } => {
    const created: string[] = [];
    const destroyed: string[] = [];
    const writes: CapturedWrite[] = [];
    const device = {
      createBuffer: (descriptor: GPUBufferDescriptor): GPUBuffer => {
        created.push(descriptor.label ?? '');

        return {
          label: descriptor.label ?? '',
          destroy: (): void => {
            destroyed.push(descriptor.label ?? '');
          },
        } as unknown as GPUBuffer;
      },
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: (
          buffer: LabeledBuffer,
          bufferOffset: number,
          data: ArrayBuffer | ArrayBufferView,
          dataOffset?: number,
          size?: number,
        ): void => {
          writes.push({ label: buffer.label, bufferOffset, bytes: captureWriteBytes(data, dataOffset, size) });
        },
      },
    } as unknown as GPUDevice;

    return { device, created, destroyed, writes };
  };

  test('mixed retained layouts reuse bind groups and discard every cached layout after growth or device loss', () => {
    const bundle = new WebGpuRetainedGroupBundle(new GpuResourceAccountant(createRenderStats()), () => {});
    const { device } = createFakeDevice();
    const spriteLayout = {} as GPUBindGroupLayout;
    const geometryLayout = {} as GPUBindGroupLayout;
    bundle.ensureCapacity(device, 100, 96, 12);

    const invalidations = vi.spyOn(bundle.nativeReplay, 'invalidate');
    bundle.ensureCapacity(device, 200, 96, 12);
    expect(invalidations).not.toHaveBeenCalled();

    let spriteGroup = bundle.getBindGroup(device, spriteLayout, true);
    let geometryGroup = bundle.getBindGroup(device, geometryLayout, false);

    const checkReuse = (): void => {
      expect(bundle.getBindGroup(device, spriteLayout, true)).toBe(spriteGroup);
      expect(bundle.getBindGroup(device, spriteLayout, true)).toBe(spriteGroup);
      expect(bundle.getBindGroup(device, geometryLayout, false)).toBe(geometryGroup);
    };

    checkReuse();

    for (const [instanceBytes, transformBytes, tintBytes] of [
      [512, 96, 12],
      [512, 512, 12],
      [512, 512, 512],
    ] as const) {
      bundle.ensureCapacity(device, instanceBytes, transformBytes, tintBytes);
      const nextSprite = bundle.getBindGroup(device, spriteLayout, true);
      const nextGeometry = bundle.getBindGroup(device, geometryLayout, false);
      expect(nextSprite).not.toBe(spriteGroup);
      expect(nextGeometry).not.toBe(geometryGroup);
      spriteGroup = nextSprite;
      geometryGroup = nextGeometry;
      checkReuse();
    }

    bundle.invalidateDeviceState(false);
    expect(invalidations).toHaveBeenCalledTimes(4);
    const restored = createFakeDevice().device;
    bundle.ensureCapacity(restored, 100, 96, 12);
    expect(bundle.getBindGroup(restored, spriteLayout, true)).not.toBe(spriteGroup);
    expect(bundle.getBindGroup(restored, geometryLayout, false)).not.toBe(geometryGroup);
    expect(invalidations).toHaveBeenCalledTimes(5);
    bundle.destroy();
    expect(invalidations).toHaveBeenCalledTimes(6);
  });

  test('device loss invalidates: buffers dropped without destroy, generation bumped, accounting freed', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, destroyed } = createFakeDevice();

    bundle.ensureCapacity(device, 100, 96, 12);

    const generation = bundle.generation;

    expect(bundle.isReady).toBe(true);
    expect(stats.gpuMemoryBytes).toBeGreaterThan(0);

    bundle.invalidateDeviceState(false);

    expect(destroyed).toEqual([]); // dead-device buffers are not destroyed
    expect(bundle.isReady).toBe(false);
    expect(bundle.generation).toBeGreaterThan(generation);
    expect(stats.gpuMemoryBytes).toBe(0);
  });

  test('destroy releases buffers, bumps the generation, and unregisters once', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    let released = 0;
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {
      released++;
    });
    const { device, destroyed } = createFakeDevice();

    bundle.ensureCapacity(device, 100, 96, 12);

    const generation = bundle.generation;

    bundle.destroy();

    expect(destroyed).toHaveLength(4); // instance + transform + tint + uniform
    expect(bundle.generation).toBeGreaterThan(generation);
    expect(released).toBe(1);
    expect(stats.gpuMemoryBytes).toBe(0);

    bundle.destroy(); // idempotent: no double release

    expect(released).toBe(1);
  });

  test('destroy immediately invalidates replay and defers buffer destruction until the encoded pass is retired', () => {
    const stats = createRenderStats();
    const retire = vi.fn<(resource: { destroy(): void }) => void>();
    const release = vi.fn();
    const bundle = new WebGpuRetainedGroupBundle(new GpuResourceAccountant(stats), release, retire);
    const { device, destroyed } = createFakeDevice();

    bundle.ensureCapacity(device, 100, 96, 12);
    const generation = bundle.generation;
    bundle.destroy();
    bundle.destroy();

    expect(bundle.generation).toBeGreaterThan(generation);
    expect(release).toHaveBeenCalledTimes(1);
    expect(retire).toHaveBeenCalledTimes(1);
    expect(destroyed).toHaveLength(0);

    retire.mock.calls[0]![0].destroy();

    expect(destroyed).toHaveLength(4);
    expect(stats.gpuMemoryBytes).toBe(0);
  });

  test('growth recreates only the outgrown buffer and bumps the generation once per ensure', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, created } = createFakeDevice();

    bundle.ensureCapacity(device, 100, 96, 12);

    const generation = bundle.generation;
    const createdAfterFirst = created.length;

    // Within capacity: nothing recreated, generation stable.
    bundle.ensureCapacity(device, 200, 96, 12);

    expect(created.length).toBe(createdAfterFirst);
    expect(bundle.generation).toBe(generation);

    // Instance growth only: one new buffer, one generation bump.
    bundle.ensureCapacity(device, 4096, 96, 12);

    expect(created.length).toBe(createdAfterFirst + 1);
    expect(bundle.generation).toBe(generation + 1);
  });

  test('transformRowBase defaults to 0 before any capture is finalized', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});

    expect(bundle.transformRowBase).toBe(0);
  });

  test('patched rows reach the GPU only at the flush, as one write over the dirty span', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, writes } = createFakeDevice();

    // Finalize a 3-row transform range rebased from shared row 5.
    bundle.ensureCapacity(device, 256, 3 * 32, 3 * 4);
    bundle._recordTransformRowRange(device, 5, 3);

    expect(bundle.transformRowBase).toBe(5);

    const generation = bundle.generation;
    const mark = writes.length;
    const floats = new Float32Array(8);

    floats[4] = 42; // tx

    bundle.patchTransformRow!(1, floats);

    const patchLabel = 'sprite:retained-transform-buffer';

    // Staged, not sent: the patch pass decides when the rows go up.
    expect(writes.slice(mark).filter(write => write.label === patchLabel)).toHaveLength(0);

    bundle.flushRowPatches!();

    const patchWrites = writes.slice(mark).filter(write => write.label === patchLabel);

    expect(patchWrites).toHaveLength(1);
    expect(patchWrites[0]!.bufferOffset).toBe(0);
    expect(patchWrites[0]!.bytes.byteLength).toBe(3 * 32);
    // Row 1's tx, at its group-local offset inside the uploaded span.
    expect(new Float32Array(patchWrites[0]!.bytes.buffer)[8 + 4]).toBe(42);
    // A patch keeps the recorded instance bytes valid: never bump.
    expect(bundle.generation).toBe(generation);
  });

  test('a second flush with nothing patched uploads nothing', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, writes } = createFakeDevice();

    bundle.ensureCapacity(device, 256, 3 * 32, 3 * 4);
    bundle._recordTransformRowRange(device, 0, 3);
    bundle.patchTransformRow!(0, new Float32Array(8));
    bundle.flushRowPatches!();

    const mark = writes.length;

    bundle.flushRowPatches!();

    expect(writes.slice(mark)).toHaveLength(0);
  });

  test('transform and tint patches upload independently', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, writes } = createFakeDevice();

    bundle.ensureCapacity(device, 256, 3 * 32, 3 * 4);
    bundle._recordTransformRowRange(device, 0, 3);

    const mark = writes.length;
    const tint = new Uint8Array([1, 2, 3, 4]);

    bundle.patchTintRow!(2, tint);
    bundle.flushRowPatches!();

    const flushed = writes.slice(mark);

    expect(flushed.filter(write => write.label === 'sprite:retained-transform-buffer')).toHaveLength(0);

    const tintWrites = flushed.filter(write => write.label === 'sprite:retained-tint-buffer');

    expect(tintWrites).toHaveLength(1);
    expect(tintWrites[0]!.bufferOffset).toBe(0);
    expect([...new Uint8Array(tintWrites[0]!.bytes.buffer).subarray(8, 12)]).toEqual([1, 2, 3, 4]);
  });

  test('patch ignores out-of-range rows and no-ops before a range is recorded', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, writes } = createFakeDevice();

    // Before any range is recorded: row count is 0 → every patch is a no-op.
    bundle.patchTransformRow!(0, new Float32Array(8));

    expect(writes).toHaveLength(0);

    bundle.ensureCapacity(device, 256, 2 * 32, 2 * 4);
    bundle._recordTransformRowRange(device, 0, 2);

    const mark = writes.length;

    bundle.patchTransformRow!(2, new Float32Array(8)); // == rowCount, out of range
    bundle.patchTransformRow!(-1, new Float32Array(8));
    bundle.flushRowPatches!();

    expect(writes.slice(mark)).toHaveLength(0);
  });

  test('scattered patches collapse to one span write, clustered ones stay per run', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, writes } = createFakeDevice();
    const rows = 1024;
    const rowsPerBlock = 64;
    const patchLabel = 'sprite:retained-transform-buffer';

    bundle.ensureCapacity(device, 256, rows * 32, rows * 4);
    bundle._recordTransformRowRange(device, 0, rows);

    // Two well-separated blocks: two runs, so two tight writes.
    let mark = writes.length;

    bundle.patchTransformRow!(0, new Float32Array(8));
    bundle.patchTransformRow!(10 * rowsPerBlock, new Float32Array(8));
    bundle.flushRowPatches!();

    const clustered = writes.slice(mark).filter(write => write.label === patchLabel);

    expect(clustered).toHaveLength(2);
    expect(clustered.every(write => write.bytes.byteLength === rowsPerBlock * 32)).toBe(true);

    // Eight separated blocks: past the run cap, so one write over the span.
    mark = writes.length;

    for (let block = 0; block < 16; block += 2) {
      bundle.patchTransformRow!(block * rowsPerBlock, new Float32Array(8));
    }

    bundle.flushRowPatches!();

    const scattered = writes.slice(mark).filter(write => write.label === patchLabel);

    expect(scattered).toHaveLength(1);
    expect(scattered[0]!.bufferOffset).toBe(0);
    expect(scattered[0]!.bytes.byteLength).toBe(15 * rowsPerBlock * 32);
  });

  test('device loss clears the patch range so a stale patch cannot write a dead buffer', () => {
    const stats = createRenderStats();
    const accountant = new GpuResourceAccountant(stats);
    const bundle = new WebGpuRetainedGroupBundle(accountant, () => {});
    const { device, writes } = createFakeDevice();

    bundle.ensureCapacity(device, 256, 2 * 32, 2 * 4);
    bundle._recordTransformRowRange(device, 0, 2);
    bundle.invalidateDeviceState(false);

    const mark = writes.length;

    bundle.patchTransformRow!(0, new Float32Array(8));
    bundle.flushRowPatches!();

    expect(bundle.transformRowBase).toBe(0);
    expect(writes.slice(mark)).toHaveLength(0);
  });
});

test('a fully clipped geometry capture still records content for a visible replay', async () => {
  const environment = createMockWebGpuEnvironment();

  try {
    const backend = await createBackend(environment);
    const texture = createCanvasTexture();
    const group = new RetainedContainer();

    group.addChild(new NineSliceSprite(texture, { slices: 4, width: 16, height: 16 }));
    renderFrame(backend, group);
    const clipped = vi.spyOn(backend, 'getScissorRect').mockReturnValue({ x: 0, y: 0, width: 0, height: 0 });

    renderFrame(backend, group);
    clipped.mockRestore();
    const before = environment.draws().length;

    renderFrame(backend, group);
    expect(environment.draws().slice(before)).toEqual([{ instanceCount: 9 }]);
    expect(backend.stats.submittedNodes).toBe(1);
    group.destroy();
    texture.destroy();
    backend.destroy();
  } finally {
    environment.restore();
  }
});
