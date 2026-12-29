import { type RenderBackend, type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { RenderBackendType } from '@codexo/exojs/rendering';

/** Ordinary rendering pauses during recovery; strict field preparation remains an advanced error boundary. */
export const isVfxBackendAvailable = (backend: RenderBackend): boolean =>
  backend.backendType === RenderBackendType.WebGpu
    ? !(backend as WebGpuBackend).deviceLost
    : !(backend as WebGl2Backend).context.isContextLost();
