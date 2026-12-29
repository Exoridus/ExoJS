import { Color } from '@codexo/exojs';
import type { WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import { ParticleDissolveSceneTransition } from '../../../packages/exojs-vfx/src/transitions/ParticleDissolveSceneTransition';
import { ParticleMorphSceneTransition } from '../../../packages/exojs-vfx/src/transitions/ParticleMorphSceneTransition';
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

  test('two-capture morphs start on the outgoing pixels, land on the incoming ones and mix in between', async () => {
    const host = await createContactHost(kind, 64);
    const backend = host.context.backend;
    const outgoing = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const incoming = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const target = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
    const empty = new RenderTexture(1, 1);
    const control = new Float32Array([1, 0, 0, 0]);
    const fill = new ShaderFilter({
      glsl: { fragment: densityFragment },
      wgsl: densityWgsl,
      autoUpgrade: false,
      uniforms: { uDensity: control },
    });
    const morph = new ParticleMorphSceneTransition({ particleCount: 97, arc: 16, seed: 5 });
    const state = morph._createState();

    try {
      fill.apply(backend, empty, outgoing);
      control.set([3, 2, 0, 0]);
      fill.apply(backend, empty, incoming);
      const before = await backend.readPixels(outgoing, 0, 0, 64, 64, 'float32');
      const after = await backend.readPixels(incoming, 0, 0, 64, 64, 'float32');

      const render = async (progress: number) => {
        const device = kind === 'webgpu' ? (backend as WebGpuBackend).device : null;
        device?.pushErrorScope('validation');
        backend.setRenderTarget(target);
        backend.clear(Color.black);
        morph._render(host.context, outgoing, incoming, progress, state);
        backend.flush();
        const pixels = await backend.readPixels(target, 0, 0, 64, 64, 'float32');
        expect((await device?.popErrorScope())?.message ?? null).toBeNull();

        return pixels;
      };

      const start = await render(0);
      const end = await render(1);

      for (let index = 0; index < start.length; index++) {
        expect(Math.abs(start[index]! - before[index]!)).toBeLessThan(0.02);
        expect(Math.abs(end[index]! - after[index]!)).toBeLessThan(0.02);
      }

      const middle = await render(0.5);
      let blended = 0;

      for (let pixel = 0; pixel < 4096; pixel++) {
        const red = middle[pixel * 4]!;
        expect(Number.isFinite(red)).toBe(true);

        if (red > 1.2 && red < 2.8) {
          blended++;
        }
      }

      expect(blended).toBeGreaterThan(50);
    } finally {
      morph._destroyState(state);
      fill.destroy();
      outgoing.destroy();
      incoming.destroy();
      target.destroy();
      empty.destroy();
      host.destroy();
    }
  });
};
