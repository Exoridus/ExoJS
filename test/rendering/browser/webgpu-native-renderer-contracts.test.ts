import { createWebGpuTestBackend } from './_backendSetup';
import {
  qualifyDepthClear,
  qualifyMultisampleDepth,
  qualifyMultiTargetMultisampleDepth,
  qualifyRenderTextureSources,
} from './_nativeRendererContracts';

describe('WebGPU native renderer SDK contracts', () => {
  test('render texture DataView sources upload in each supported color storage format', async () => {
    const backend = await createWebGpuTestBackend(16);

    try {
      await qualifyRenderTextureSources(backend);
    } finally {
      backend.destroy();
    }
  });

  test('clear-only and ordinary passes initialize depth, including sampled target reuse', async () => {
    const backend = await createWebGpuTestBackend(16);

    backend.device.pushErrorScope('validation');

    try {
      await qualifyDepthClear(backend);
      expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    } finally {
      backend.destroy();
    }
  });

  test('attachment-only depth tests correctly with changing multisample counts', async () => {
    const backend = await createWebGpuTestBackend(16);

    backend.device.pushErrorScope('validation');

    try {
      await qualifyMultisampleDepth(backend);
      expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    } finally {
      backend.destroy();
    }
  });

  test('multi-attachment targets keep owned depth single-sample', async () => {
    const backend = await createWebGpuTestBackend(16);

    backend.device.pushErrorScope('validation');

    try {
      await qualifyMultiTargetMultisampleDepth(backend);
      expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    } finally {
      backend.destroy();
    }
  });
});
