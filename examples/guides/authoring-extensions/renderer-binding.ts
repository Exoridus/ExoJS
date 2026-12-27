// #region guide:renderer-binding
import type { RendererBinding } from '@codexo/exojs/extensions';
import { defineRendererBinding, type Renderer, type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { Drawable, RenderBackendType } from '@codexo/exojs/rendering';

export class Confetti extends Drawable {}

export const createConfettiBinding = (
  createWebGl2Renderer: () => Renderer<WebGl2Backend, Confetti>,
  createWebGpuRenderer: () => Renderer<WebGpuBackend, Confetti>,
): RendererBinding =>
  defineRendererBinding([Confetti], backend => {
    if (backend.backendType === RenderBackendType.WebGl2) {
      return createWebGl2Renderer();
    }

    if (backend.backendType === RenderBackendType.WebGpu) {
      return createWebGpuRenderer();
    }

    throw new Error(`Unsupported render backend: ${String(backend.backendType satisfies never)}`);
  });
// #endregion guide:renderer-binding
