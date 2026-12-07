import { Color, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs';
import type { WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { expect, test } from 'vitest';

import { ParticleDissolveSceneTransition } from '../../../packages/exojs-vfx/src/transitions/ParticleDissolveSceneTransition';
import { ParticleReconstructSceneTransition } from '../../../packages/exojs-vfx/src/transitions/ParticleReconstructSceneTransition';
import densityFragment from '../fixtures/density-seed.frag';
import densityWgsl from '../fixtures/density-seed.wgsl';
import { type ContactBackend, createContactHost } from './_lightmapContact';

export const testParticleTransitions = (kind: ContactBackend): void => {
  test('native capture particles preserve HDR/orientation, move sampled colors, and exactly reconstruct a prime-cell population', async () => {
    const host = await createContactHost(kind, 64);
    const backend = host.context.backend;
    const source = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const target = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const empty = new RenderTexture(1, 1);
    const sourceFilter = new ShaderFilter({
      glsl: { fragment: densityFragment },
      wgsl: densityWgsl,
      autoUpgrade: false,
      uniforms: { uDensity: new Float32Array([1, 3, 0, 0]) },
    });
    const errors: string[] = [];
    backend.onRenderError.add(error => errors.push(error.message));

    try {
      sourceFilter.apply(backend, empty, source);
      const reference = await backend.readPixels(source, 0, 0, 64, 64, 'float32');

      for (const phase of ['exit', 'enter'] as const) {
        const definition =
          phase === 'exit'
            ? new ParticleDissolveSceneTransition({ particleCount: 65, dispersion: 32, seed: 42 })
            : new ParticleReconstructSceneTransition({ particleCount: 65, dispersion: 32, seed: 42 });
        const state = definition._createPhaseStateForSession();

        const render = async (presence: number, committed = true) => {
          const device = kind === 'webgpu' ? (backend as WebGpuBackend).device : null;
          device?.pushErrorScope('validation');
          backend.setRenderTarget(target);
          backend.clear(Color.black);
          definition.runPhase(
            phase,
            {
              phase,
              progress: phase === 'exit' ? 1 - presence : presence,
              easedProgress: presence,
              presence,
              frame: { outgoing: source, current: source, committed },
              rendering: host.context,
            },
            state,
          );
          backend.flush();

          const pixels = await backend.readPixels(target, 0, 0, 64, 64, 'float32');
          const validation = await device?.popErrorScope();
          expect(validation?.message ?? null).toBeNull();

          return pixels;
        };

        try {
          const revealed = await render(1);
          expect(errors).toEqual([]);

          for (let index = 0; index < revealed.length; index++) {
            expect(Math.abs(revealed[index]! - reference[index]!)).toBeLessThan(0.02);
          }

          expect(Math.max(...revealed)).toBeGreaterThan(3.9);
          const middle = await render(0.5);
          let holes = 0;
          let transported = 0;

          for (let pixel = 0; pixel < 4096; pixel++) {
            const red = middle[pixel * 4]!;

            if (red === 0) {
              holes++;
            }

            if (red > reference[pixel * 4]! + 0.05) {
              transported++;
            }

            expect(Number.isFinite(red)).toBe(true);
          }

          expect(holes).toBeGreaterThan(50);
          expect(transported).toBeGreaterThan(10);
          const covered = await render(0);
          expect(covered.every((value, index) => value === (index % 4 === 3 ? 1 : 0))).toBe(true);

          if (phase === 'enter') {
            const uncommitted = await render(1, false);
            expect(uncommitted.every((value, index) => value === (index % 4 === 3 ? 1 : 0))).toBe(true);
          }
        } finally {
          definition._destroyPhaseStateForSession(state);
        }
      }

      expect(errors).toEqual([]);
      expect(source.destroyed).toBe(false);
    } finally {
      sourceFilter.destroy();
      source.destroy();
      target.destroy();
      empty.destroy();
      host.destroy();
    }
  });
};
