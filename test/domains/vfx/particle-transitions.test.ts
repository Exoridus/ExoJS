import { type SceneTransitionEnvironment, Time } from '@codexo/exojs';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { type MeshMaterial, type RenderBatch, type RenderingContext, RenderTexture } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import { ParticleDissolveSceneTransition } from '../../../src/vfx/transitions/ParticleDissolveSceneTransition';
import { ParticleReconstructSceneTransition } from '../../../src/vfx/transitions/ParticleReconstructSceneTransition';
import { createParticleGeometry } from '../../../src/vfx/transitions/ParticleSceneTransition';
import type { particleTransitionShader } from '../../../src/vfx/transitions/particleTransitionShader';

const fixture = () => {
  const state = { lost: false, committed: false, requested: false, width: 800, height: 600 };
  const environment: SceneTransitionEnvironment = {
    context: { operation: 'change', hasOutgoingScene: true, hasIncomingScene: true },
    get committed() {
      return state.committed;
    },
    get commitRequested() {
      return state.requested;
    },
    commit: vi.fn(() => {
      state.requested = true;
    }),
  };
  const batches: RenderBatch[] = [];
  const context = {
    backend: {
      backendType: RenderBackendType.WebGl2,
      context: { isContextLost: () => state.lost },
    } as unknown as RenderBackend,
    screenView: { getBounds: () => ({ left: 0, top: 0, right: state.width, bottom: state.height }) },
    render: vi.fn(),
    drawBatch: vi.fn((batch: RenderBatch) => batches.push(batch)),
  } as unknown as RenderingContext;

  return { state, environment, context, batches };
};

describe('native analytic particle scene transition lifecycle', () => {
  test.each([ParticleDissolveSceneTransition, ParticleReconstructSceneTransition])(
    '%s requests commit once, holds opaque and borrows only a valid incoming capture',
    Transition => {
      const { state, environment, context, batches } = fixture();
      const definition = new Transition({ duration: Time.seconds(1), particleCount: 17 });
      const session = definition.beginSession(environment);
      const outgoing = new RenderTexture(800, 600);
      const incoming = new RenderTexture(800, 600);
      session.render(context, { outgoing, current: outgoing, committed: false });
      session.update(Time.seconds(1));
      expect(environment.commit).toHaveBeenCalledTimes(1);
      const beforeHold = batches.length;

      for (let frame = 0; frame < 3; frame++) {
        session.update(Time.seconds(10));
        session.render(context, { outgoing, current: incoming, committed: false });
        expect(session.done).toBe(false);
      }

      expect(environment.commit).toHaveBeenCalledTimes(1);
      expect(batches).toHaveLength(beforeHold);
      state.committed = true;
      session.update(Time.seconds(0.5));
      session.render(context, { outgoing, current: incoming, committed: true });
      expect(batches).toHaveLength(1);
      const batch = batches[0]!;
      expect(batch.count).toBe(1);
      expect(batch.geometry.indices).toHaveLength(17 * 6);
      expect(batch.material?.textures['uCapture']).toBe(Transition === ParticleDissolveSceneTransition ? outgoing : incoming);
      const geometryDestroy = vi.spyOn(batch.geometry, 'destroy');
      const materialDestroy = vi.spyOn(batch.material!, 'destroy');
      session.destroy();
      session.destroy();
      expect(batch.count).toBe(0);
      expect(geometryDestroy).toHaveBeenCalledTimes(1);
      expect(materialDestroy).toHaveBeenCalledTimes(1);
      expect(outgoing.destroyed).toBe(false);
      expect(incoming.destroyed).toBe(false);
      outgoing.destroy();
      incoming.destroy();
    },
  );

  test('retains static geometry during resize, isolates concurrent sessions and skips lost-device draws', () => {
    const { state, environment, context, batches } = fixture();
    const definition = new ParticleDissolveSceneTransition({ duration: Time.seconds(1), particleCount: 65 });
    const first = definition.beginSession(environment);
    const second = definition.beginSession(environment);
    const outgoing = new RenderTexture(800, 600);
    const frame = { outgoing, current: null, committed: false };
    first.render(context, frame);
    second.render(context, frame);
    expect(batches[0]?.geometry).not.toBe(batches[1]?.geometry);
    const geometry = batches[0]!.geometry;
    const revision = geometry.version;
    state.width = 1200;
    state.height = 700;
    first.update(Time.seconds(0.25));
    first.render(context, frame);
    expect(batches[2]?.geometry).toBe(geometry);
    expect(geometry.version).toBe(revision);
    const material = batches[2]!.material as MeshMaterial<typeof particleTransitionShader.uniformSchema>;
    expect(material.uniforms.motion.x).toBe(1200);
    expect(material.uniforms.motion.y).toBe(700);
    expect(material.uniforms.motion.z).toBeCloseTo(0.25);
    state.lost = true;
    first.render(context, frame);
    expect(batches).toHaveLength(3);
    first.destroy();
    second.destroy();
    outgoing.destroy();
  });

  test.each([
    [1, 1],
    [17, 1.5],
    [65, 0.1],
    [65536, 2],
  ] as const)('covers the capture exactly with %i cells at aspect %f', (count, aspect) => {
    const geometry = createParticleGeometry(count, aspect);
    const data = geometry.vertexData as Float32Array;
    let area = 0;

    for (let particle = 0; particle < count; particle++) {
      const base = particle * 16;
      const left = data[base]!;
      const top = data[base + 1]!;
      const right = data[base + 4]!;
      const bottom = data[base + 9]!;
      area += (right - left) * (bottom - top);
      expect(right).toBeGreaterThan(left);
      expect(bottom).toBeGreaterThan(top);
      expect(data[base + 2]).toBeCloseTo((left + right) / 2, 6);
      expect(data[base + 3]).toBeCloseTo((top + bottom) / 2, 6);
    }

    expect(area).toBeCloseTo(1, 6);
    expect(geometry.indices).toHaveLength(count * 6);
    expect(geometry.indices instanceof Uint32Array).toBe(count > 16384);
    geometry.destroy();
  });

  test('rejects invalid authored values before GPU resources exist', () => {
    expect(() => new ParticleDissolveSceneTransition({ particleCount: 0 })).toThrow(RangeError);
    expect(() => new ParticleDissolveSceneTransition({ particleCount: 65537 })).toThrow(RangeError);
    expect(() => new ParticleReconstructSceneTransition({ dispersion: Infinity })).toThrow(RangeError);
    expect(() => new ParticleReconstructSceneTransition({ seed: -1 })).toThrow(RangeError);
    expect(() => new ParticleDissolveSceneTransition({ duration: NaN as ReturnType<typeof Time.seconds> })).toThrow(RangeError);
  });
});
