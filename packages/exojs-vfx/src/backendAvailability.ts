import { type RenderBackend, RenderBackendType, type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';

/** Ordinary rendering pauses during recovery; strict field preparation remains an advanced error boundary. */
export const isVfxBackendAvailable = (backend: RenderBackend): boolean =>
  backend.backendType === RenderBackendType.WebGpu
    ? !(backend as WebGpuBackend).deviceLost
    : !(backend as WebGl2Backend).context.isContextLost();
