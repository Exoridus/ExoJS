import { type SceneTransitionEnvironment, Time } from '@codexo/exojs';
import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { type RenderingContext, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { BurnAwaySceneTransition } from '../../../src/vfx/transitions/BurnAwaySceneTransition';
import { PixelDissolveSceneTransition } from '../../../src/vfx/transitions/PixelDissolveSceneTransition';
import { PortalSceneTransition } from '../../../src/vfx/transitions/PortalSceneTransition';
import { StarIrisSceneTransition } from '../../../src/vfx/transitions/StarIrisSceneTransition';

const fixture = () => {
  const state = { lost: false, committed: false, requested: false, width: 800, height: 600 };
  const commit = vi.fn(() => {
    state.requested = true;
  });
  const environment: SceneTransitionEnvironment = {
    context: { operation: 'change', hasOutgoingScene: true, hasIncomingScene: true },
    get committed() {
      return state.committed;
    },
    get commitRequested() {
      return state.requested;
    },
    commit,
  };
  const context = {
    backend: { backendType: RenderBackendType.WebGl2, context: { isContextLost: () => state.lost } } as unknown as RenderBackend,
    screenView: { getBounds: () => ({ left: 0, top: 0, right: state.width, bottom: state.height }) },
    render: vi.fn(),
  } as unknown as RenderingContext;
  const calls: Array<{ source: RenderTexture; target: RenderTexture; presence: number; viewport: number[] }> = [];
  vi.spyOn(ShaderFilter.prototype, 'apply').mockImplementation(function (this: ShaderFilter, _backend, source, target) {
    calls.push({
      source,
      target,
      presence: (this.uniforms['uControl'] as Float32Array)[1]!,
      viewport: Array.from(this.uniforms['uViewport'] as Float32Array),
    });
  });

  return { state, environment, context, commit, calls };
};

afterEach(() => vi.restoreAllMocks());

describe('native procedural transition lifecycle', () => {
  test.each([BurnAwaySceneTransition, PixelDissolveSceneTransition, StarIrisSceneTransition, PortalSceneTransition])(
    '%s requests commit once, holds opaque, and reveals only a committed current capture',
    Transition => {
      const { state, environment, context, commit, calls } = fixture();
      const definition = new Transition({ duration: Time.seconds(1) });
      const session = definition.beginSession(environment);
      const outgoing = new RenderTexture(800, 600);
      const incoming = new RenderTexture(800, 600);
      expect(definition.getRequirements(environment.context)).toEqual({ outgoingFrame: 'snapshot', currentFrame: 'texture' });
      session.render(context, { outgoing, current: outgoing, committed: false });
      expect(calls.at(-1)?.presence).toBe(1);
      session.update(Time.seconds(1));
      expect(commit).toHaveBeenCalledTimes(1);
      expect(session.done).toBe(false);

      for (let frame = 0; frame < 3; frame++) {
        session.update(Time.seconds(10));
        session.render(context, { outgoing, current: incoming, committed: false });
        expect(calls.at(-1)?.source).toBe(outgoing);
        expect(calls.at(-1)?.presence).toBe(0);
      }

      expect(commit).toHaveBeenCalledTimes(1);
      state.committed = true;
      session.update(Time.seconds(0.25));
      session.render(context, { outgoing, current: incoming, committed: true });
      expect(calls.at(-1)?.source).toBe(incoming);
      expect(calls.at(-1)?.presence).toBe(0.25);
      session.update(Time.seconds(0.75));
      expect(session.done).toBe(true);
      session.destroy();
      expect(outgoing.destroyed).toBe(false);
      expect(incoming.destroyed).toBe(false);
      expect(calls.every(call => call.target.destroyed)).toBe(true);
      outgoing.destroy();
      incoming.destroy();
    },
  );

  test('keeps sessions independent, preserves HDR, and follows a resized viewport', () => {
    const { state, environment, context, calls } = fixture();
    const transition = new PortalSceneTransition({ duration: Time.seconds(1) });
    const first = transition.beginSession(environment);
    const second = transition.beginSession(environment);
    const source = new RenderTexture(640, 480, { format: TextureFormat.Rgba16F });
    first.update(Time.seconds(0.2));
    first.render(context, { outgoing: source, current: source, committed: false });
    second.render(context, { outgoing: source, current: source, committed: false });
    expect(calls[0]!.target).not.toBe(calls[1]!.target);
    expect(calls[0]!.target.format).toBe(TextureFormat.Rgba16F);
    expect(calls[0]!.presence).toBeCloseTo(0.8);
    expect(calls[1]!.presence).toBe(1);
    state.width = 1200;
    state.height = 700;
    source.setSize(1200, 700);
    first.render(context, { outgoing: source, current: source, committed: false });
    expect(calls[2]!.viewport.slice(0, 2)).toEqual([1200, 700]);
    expect(calls[2]!.target.width).toBe(1200);
    expect(calls[2]!.target).toBe(calls[0]!.target);
    first.destroy();
    second.destroy();
    source.destroy();
  });

  test('stays covered when captures are absent and skips submission during recovery', () => {
    const { state, environment, context, calls } = fixture();
    const session = new BurnAwaySceneTransition().beginSession(environment);
    session.render(context, { outgoing: null, current: null, committed: false });
    expect(calls[0]!.presence).toBe(0);
    state.lost = true;
    session.render(context, { outgoing: null, current: null, committed: false });
    expect(calls).toHaveLength(1);
    state.lost = false;
    session.render(context, { outgoing: null, current: null, committed: false });
    expect(calls).toHaveLength(2);
    session.destroy();
    session.destroy();
  });

  test('validates definitions before resources are allocated', () => {
    expect(() => new BurnAwaySceneTransition({ seed: -1 })).toThrow(RangeError);
    expect(() => new BurnAwaySceneTransition({ seed: 0x100000000 })).toThrow(RangeError);
    expect(() => new BurnAwaySceneTransition({ cellSize: Number.NaN })).toThrow(RangeError);
    expect(() => new BurnAwaySceneTransition({ edgeColor: [0, -1, 0] })).toThrow(RangeError);
    expect(() => new BurnAwaySceneTransition({ duration: Number.NaN as ReturnType<typeof Time.seconds> })).toThrow(RangeError);
  });
});
