import { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { createRenderStats, resetRenderStats } from '#rendering/RenderStats';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';
import { WebGpuRetainedGroupBundle } from '#rendering/webgpu/WebGpuRetainedGroupBundle';

import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('WebGPU resource lifetime and upload accounting', () => {
  test.each(['single', 'multiple'] as const)('destroying inactive %s targets frees their depth attachments exactly once', async kind => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const initialBytes = backend.stats.gpuMemoryBytes;
    const createTexture = backend.device.createTexture.bind(backend.device);
    const destructions: string[] = [];

    vi.spyOn(backend.device, 'createTexture').mockImplementation(descriptor => {
      const texture = createTexture(descriptor);
      const destroy = texture.destroy.bind(texture);

      vi.spyOn(texture, 'destroy').mockImplementation(() => {
        destructions.push(descriptor.label ?? '');
        destroy();
      });

      return texture;
    });

    try {
      for (let cycle = 0; cycle < 4; cycle++) {
        const target =
          kind === 'single'
            ? new RenderTexture(32, 32, { depth: true })
            : new MultiRenderTarget(32, 32, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba8], depth: true });

        backend.setRenderTarget(target);
        backend._getDepthAttachmentView(target);
        expect(backend.stats.gpuMemoryBytes).toBe(initialBytes + 32 * 32 * 4);
        backend.setRenderTarget(null);
        target.destroy();
        target.destroy();

        expect(backend.stats.gpuMemoryBytes).toBe(initialBytes);
        expect(destructions.filter(label => label === 'backend:depth-attachment')).toHaveLength(cycle + 1);
      }
    } finally {
      backend.destroy();
      environment.restore();
    }
  });

  test('destroying a bound target submits its open pass before releasing the depth attachment', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(16, 16, { depth: true });
    const events: string[] = [];
    const createTexture = backend.device.createTexture.bind(backend.device);
    const submit = backend.device.queue.submit.bind(backend.device.queue);

    vi.spyOn(backend.device, 'createTexture').mockImplementation(descriptor => {
      const texture = createTexture(descriptor);

      if (descriptor.label === 'backend:depth-attachment') {
        const destroy = texture.destroy.bind(texture);
        vi.spyOn(texture, 'destroy').mockImplementation(() => {
          events.push('destroy depth');
          destroy();
        });
      }

      return texture;
    });
    vi.spyOn(backend.device.queue, 'submit').mockImplementation(commands => {
      events.push('submit');
      submit(commands);
    });

    try {
      backend.setRenderTarget(target);
      backend.clear();
      backend.passCoordinator.acquirePass();
      target.destroy();
      expect(events).toEqual(['submit', 'destroy depth']);
      expect(backend.renderTarget.root).toBe(true);
      expect(backend.passCoordinator.hasActivePass).toBe(false);
    } finally {
      target.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('logical backend invocations, encoder passes and submissions are independent counters', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const submit = vi.spyOn(backend.device.queue, 'submit');
    const passStart = environment.renderPassLabels().length;

    try {
      backend.resetStats();
      backend.execute({ execute: () => {} });
      expect(backend.stats.backendPassInvocations).toBe(1);
      expect(backend.stats.encoderRenderPasses).toBe(0);
      expect(backend.stats.queueSubmissions).toBe(0);

      backend.execute({
        execute: current => {
          current.clear().flush();
        },
      });
      expect(backend.stats.backendPassInvocations).toBe(2);
      expect(backend.stats.encoderRenderPasses).toBe(1);
      expect(backend.stats.encoderRenderPasses).toBe(environment.renderPassLabels().length - passStart);
      expect(backend.stats.queueSubmissions).toBe(submit.mock.calls.length);
      expect(backend.stats.renderPasses).toBe(3);

      backend.resetStats();
      expect(backend.stats.backendPassInvocations).toBe(0);
      expect(backend.stats.encoderRenderPasses).toBe(0);
      expect(backend.stats.queueSubmissions).toBe(0);
      const webgl = createRenderStats();
      resetRenderStats(webgl);
      expect(webgl.encoderRenderPasses).toBeNull();
      expect(webgl.queueSubmissions).toBeNull();
    } finally {
      backend.destroy();
      environment.restore();
    }
  });

  test('retained initial rows and sparse patches report the bytes actually sent to the queue', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const stats = createRenderStats();
    const bundle = new WebGpuRetainedGroupBundle(new GpuResourceAccountant(stats), () => {});
    const writes: number[] = [];
    const writeBuffer = backend.device.queue.writeBuffer.bind(backend.device.queue);

    vi.spyOn(backend.device.queue, 'writeBuffer').mockImplementation((buffer, offset, data, dataOffset, size) => {
      const elementBytes = ArrayBuffer.isView(data) && 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1;

      writes.push(size === undefined ? data.byteLength - (dataOffset ?? 0) * elementBytes : size * elementBytes);
      writeBuffer(buffer, offset, data, dataOffset, size);
    });

    const uploaded = (): number => writes.reduce((sum, bytes) => sum + bytes, 0);

    try {
      const rows = 1025;

      bundle.ensureCapacity(backend.device, 32, rows * 32, rows * 4);
      bundle._recordTransformRowRange(backend.device, 0, rows);
      bundle._uploadTransformRows(new Float32Array(rows * 8), new Uint8Array(rows * 4));
      expect(stats.bufferUploadBytes).toBe(rows * 36);
      expect(stats.bufferUploadBytes).toBe(uploaded());

      for (const indices of [[0], [1, 128], [0, 128, 256, 384, 512], [1024]]) {
        resetRenderStats(stats);
        writes.length = 0;

        for (const index of indices) {
          bundle.patchTransformRow(index, new Float32Array(8));
        }

        bundle.flushRowPatches();
        expect(stats.bufferUploadBytes).toBeGreaterThan(0);
        expect(stats.bufferUploadBytes).toBe(uploaded());
        bundle.flushRowPatches();
        expect(stats.bufferUploadBytes).toBe(uploaded());
      }

      resetRenderStats(stats);
      writes.length = 0;
      bundle.patchTintRow(1024, new Uint8Array([255, 0, 0, 128]));
      bundle.flushRowPatches();
      expect(stats.bufferUploadBytes).toBe(4);
      expect(stats.bufferUploadBytes).toBe(uploaded());

      bundle.invalidateDeviceState(false);
      resetRenderStats(stats);
      writes.length = 0;
      bundle.patchTransformRow(0, new Float32Array(8));
      bundle.flushRowPatches();
      expect(stats.bufferUploadBytes).toBe(0);
      expect(uploaded()).toBe(0);
    } finally {
      bundle.destroy();
      backend.destroy();
      environment.restore();
    }
  });
});
