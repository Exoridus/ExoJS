import type { RenderBackend } from '#rendering/RenderBackend';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';

/** Ordinary rendering pauses during recovery; strict field preparation remains an advanced error boundary. */
export const isVfxBackendAvailable = (backend: RenderBackend): boolean =>
  backend.backendType === RenderBackendType.WebGpu
    ? !(backend as WebGpuBackend).deviceLost
    : !(backend as WebGl2Backend).context.isContextLost();
