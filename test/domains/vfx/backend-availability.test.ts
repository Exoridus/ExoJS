import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test } from 'vitest';

import { isVfxBackendAvailable } from '../../../src/vfx/backendAvailability';

describe('ordinary VFX recovery boundary', () => {
  test('reads live WebGL context availability before any resource has subscribed to loss', () => {
    let lost = true;
    const backend = {
      backendType: RenderBackendType.WebGl2,
      context: { isContextLost: () => lost },
    } as unknown as RenderBackend;
    expect(isVfxBackendAvailable(backend)).toBe(false);
    lost = false;
    expect(isVfxBackendAvailable(backend)).toBe(true);
    lost = true;
    expect(isVfxBackendAvailable(backend)).toBe(false);
  });

  test('reads WebGPU recovery state without requiring a previous field preparation', () => {
    const state = { backendType: RenderBackendType.WebGpu, deviceLost: true };
    const backend = state as unknown as RenderBackend;
    expect(isVfxBackendAvailable(backend)).toBe(false);
    state.deviceLost = false;
    expect(isVfxBackendAvailable(backend)).toBe(true);
    state.deviceLost = true;
    expect(isVfxBackendAvailable(backend)).toBe(false);
  });
});
