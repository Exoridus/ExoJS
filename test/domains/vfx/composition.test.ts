import { Color, type SystemContext, Time } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import { Container, type Graphics } from '@codexo/exojs/rendering';
import { ParticleSystem } from '@codexo/exojs/vfx';
import { describe, expect, expectTypeOf, test, vi } from 'vitest';

import type { EffectLayerType } from '../../../src/vfx/composition/EffectLayerType';
import { EffectTimeline } from '../../../src/vfx/composition/EffectTimeline';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';
import { VisualEffectSystem } from '../../../src/vfx/composition/VisualEffectSystem';

const ring = () =>
  new VisualEffect({
    id: 'pulse',
    timeline: [{ id: 'ring', at: 0, duration: 1, layer: { type: 'ring', radius: 10 } }],
  });

const particles = () =>
  new VisualEffect({
    id: 'sparks',
    parameters: {
      intensity: { type: 'number', default: 10, min: 0, max: 100 },
      color: { type: 'color', default: '#ff8800' },
      enabled: { type: 'boolean', default: true },
    },
    timeline: [
      {
        id: 'sparks',
        at: 0,
        duration: 0.1,
        layer: { type: 'particles', simulation: 'cpu', capacity: 64, burst: 8, rate: 10, lifetime: 0.25, speed: [20, 40], size: [1, 3] },
        bindings: [
          { parameter: 'intensity', property: 'rate' },
          { parameter: 'color', property: 'tint' },
          { parameter: 'enabled', property: 'enabled' },
        ],
      },
    ],
  });

const tick = (system: VisualEffectSystem, seconds: number): void => system.update(Time.seconds(seconds));

describe('native reusable visual effect playback', () => {
  test('keeps canonical class and array timelines equivalent without duplicate registration', () => {
    const timeline = new EffectTimeline()
      .at(0.1, { type: 'ring' }, { id: 'late', duration: 1, renderOrder: -1 })
      .at(0, { type: 'ring' }, { id: 'early', duration: 1, renderOrder: 20 });
    const effect = new VisualEffect({ id: 'timeline', timeline });
    const copy = new VisualEffect({ id: 'timeline', timeline: timeline.entries });
    expect(effect.toJSON()).toEqual(copy.toJSON());
    expect(effect.document.timeline.map(entry => entry.id)).toEqual(['early', 'late']);
    const instance = new VisualEffectInstance(effect);
    instance.update(0.2);
    expect(instance.children).toHaveLength(2);
    expect(instance.layer('early')?.zIndex).toBe(20);
    expect(instance.layer('late')?.zIndex).toBe(-1);
    instance.destroy();
  });

  test('uses independent native systems, deterministic replay, typed live values and copied colors', async () => {
    const effect = particles();
    const root = new Container();
    const system = new VisualEffectSystem({ root });
    const first = system.play(effect, { seed: 42 });
    const second = system.play(effect, { seed: 42 });
    expectTypeOf(first.parameters.intensity).toEqualTypeOf<number>();
    expectTypeOf(first.parameters.color).toEqualTypeOf<Color>();
    expectTypeOf(first.parameters.enabled).toEqualTypeOf<boolean>();
    const firstNode = first.layer('sparks') as ParticleSystem;
    const secondNode = second.layer('sparks') as ParticleSystem;
    expect(firstNode).toBeInstanceOf(ParticleSystem);
    expect(firstNode).not.toBe(secondNode);
    expect(firstNode.aliveCount).toBe(8);
    const initialVelocity = Array.from(firstNode._storage.velX.slice(0, 8));
    expect(initialVelocity).toEqual(Array.from(secondNode._storage.velX.slice(0, 8)));
    const color = Color.blue.clone();
    first.setParameters({ intensity: 30, color });
    color.r = 255;
    tick(system, 0.01);
    expect(firstNode.tint.toRgba8()).toBe(Color.blue.toRgba8());
    expect(second.parameters.intensity).toBe(10);
    const previous = first.finished;
    first.replay();
    expect(await previous).toEqual({ status: 'cancelled' });
    expect(first.finished).not.toBe(previous);
    expect(firstNode.destroyed).toBe(true);
    expect(Array.from((first.layer('sparks') as ParticleSystem)._storage.velX.slice(0, 8))).toEqual(initialVelocity);
    expect(first.parameters.intensity).toBe(30);
    tick(system, 0.5);
    expect((await first.finished).status).toBe('completed');
    expect((await second.finished).status).toBe('completed');
    expect(system.activeCount).toBe(0);
    expect(root.children).toHaveLength(0);
    first.replay();
    expect(system.activeCount).toBe(1);
    system.destroy();
    expect(first.destroyed).toBe(true);
    root.destroy();
  });

  test('validates parameter batches atomically and observes in-place native Color edits', () => {
    const instance = new VisualEffectInstance(particles());
    instance.update(0);
    expect(() => instance.setParameters({ intensity: 20, color: 'wrong' } as never)).toThrow('native Color');
    expect(instance.parameters.intensity).toBe(10);
    expect(() => {
      instance.parameters.intensity = 101;
    }).toThrow('declared range');
    expect(() => instance.setParameters({ missing: 2 } as never)).toThrow('unknown parameter');
    instance.parameters.color.r = 33;
    instance.update(0);
    expect((instance.layer('sparks') as ParticleSystem).tint.r).toBe(33);
    instance.destroy();
  });

  test('publishes copied drawable tint with independent noncompounding opacity and leaves particle colors unchanged', () => {
    const definition = new VisualEffect({
      id: 'tint-opacity',
      parameters: {
        color: { type: 'color', default: '#33669980' },
        opacity: { type: 'number', default: 0.5, min: 0, max: 1 },
      },
      timeline: [
        {
          id: 'particle',
          at: 0,
          duration: 1,
          layer: { type: 'particles', simulation: 'cpu', capacity: 1, burst: 1, lifetime: 10 },
          bindings: [
            { parameter: 'color', property: 'tint' },
            { parameter: 'opacity', property: 'opacity' },
          ],
        },
      ],
    });
    const instance = new VisualEffectInstance(definition);
    instance.update(0);
    const node = instance.layer('particle') as ParticleSystem;
    const particleColor = node._storage.color[0];
    expect(node.tint).not.toBe(instance.parameters.color);
    expect(instance.parameters.color.a).toBeCloseTo(128 / 255);
    expect(node.tint.a).toBeCloseTo((128 / 255) * 0.5);
    instance.parameters.opacity = 0.25;
    instance.update(0);
    expect(node.tint.a).toBeCloseTo((128 / 255) * 0.25);
    instance.parameters.opacity = 0.75;
    instance.update(0);
    expect(node.tint.a).toBeCloseTo((128 / 255) * 0.75);
    const color = new Color(255, 32, 8, 0.4);
    instance.parameters.color = color;
    color.a = 0.9;
    instance.update(0);
    expect(node.tint.r).toBe(255);
    expect(node.tint.g).toBe(32);
    expect(node.tint.a).toBeCloseTo(0.3);
    expect(instance.parameters.color.a).toBeCloseTo(0.4);
    instance.parameters.color.a = 0.2;
    instance.update(0);
    expect(node.tint.a).toBeCloseTo(0.15);
    expect(node._storage.color[0]).toBe(particleColor);
    instance.destroy();
  });

  test.each(['assignment', 'mutation'] as const)('preserves continuous color alpha through %s and both native layer bindings', change => {
    const definition = new VisualEffect({
      id: 'continuous-alpha',
      parameters: { color: { type: 'color', default: '#ff2008' } },
      timeline: [
        {
          id: 'particle',
          at: 0,
          duration: 1,
          layer: { type: 'particles', simulation: 'cpu', capacity: 1, burst: 1, lifetime: 10 },
          bindings: [{ parameter: 'color', property: 'tint' }],
        },
        { id: 'ring', at: 0, duration: 1, layer: { type: 'ring' }, bindings: [{ parameter: 'color', property: 'tint' }] },
      ],
    });
    const initial = new Color(255, 32, 8, 0.5);
    const instance = new VisualEffectInstance(definition, { parameters: { color: initial } });
    instance.update(0);
    const particle = instance.layer('particle') as ParticleSystem;
    const ring = instance.layer('ring') as Graphics;
    expect(particle.tint.a).toBe(0.5);
    expect(ring.lineColor.a).toBe(0.5);

    if (change === 'assignment') {
      instance.parameters.color = new Color(255, 32, 8, 0.501);
    } else {
      instance.parameters.color.a = 0.501;
    }

    // Both alpha values pack to the same texture byte, but are distinct native colors.
    expect(instance.parameters.color.toRgba8()).toBe(initial.toRgba8());
    expect(instance.parameters.color.a).toBe(0.501);
    instance.update(0);
    expect(particle.tint.a).toBe(0.501);
    expect(ring.lineColor.a).toBe(0.501);
    const child = ring.children[0];
    instance.update(0);
    expect(ring.children[0]).toBe(child);
    expect(initial.a).toBe(0.5);
    instance.destroy();
  });

  test('drains residual output, cancels future layers and distinguishes immediate cancellation', async () => {
    const system = new VisualEffectSystem({ root: new Container() });
    const first = system.play(particles());
    const node = first.layer('sparks') as ParticleSystem;
    first.stop();
    expect(first.state).toBe('draining');
    expect(node.aliveCount).toBe(8);
    expect(node.spawnModules).toHaveLength(0);
    first.pause();
    tick(system, 0.5);
    expect(node.aliveCount).toBe(8);
    first.resume();
    tick(system, 0.3);
    expect((await first.finished).status).toBe('completed');
    const second = system.play(particles());
    const next = second.layer('sparks')!;
    second.cancel();
    expect(next.destroyed).toBe(true);
    expect((await second.finished).status).toBe('cancelled');
    expect(system.activeCount).toBe(0);
    system.destroy();
  });

  test('tracks have explicit precedence over live parameters and analytic seeking works while paused', () => {
    const effect = new VisualEffect({
      id: 'track',
      parameters: { radius: { type: 'number', default: 12, min: 0, max: 200 } },
      timeline: [
        {
          id: 'ring',
          at: 0,
          duration: 1,
          layer: { type: 'ring', thickness: 0 },
          bindings: [{ parameter: 'radius', property: 'radius' }],
          tracks: [
            {
              property: 'radius',
              keys: [
                { t: 0, v: 10 },
                { t: 1, v: 100 },
              ],
            },
          ],
        },
      ],
    });
    const instance = new VisualEffectInstance(effect);
    instance.update(0);
    instance.pause().seek(0.5);
    expect(instance.state).toBe('paused');
    expect(instance.elapsed).toBe(0.5);
    expect(instance.layer('ring')).toBeDefined();
    instance.parameters.radius = 200;
    instance.resume().update(0);
    expect(instance.outcome).toBeUndefined();
    instance.seek(0.25);
    expect(instance.elapsed).toBe(0.25);
    const stateful = new VisualEffectInstance(particles());
    stateful.seek(0.05);
    expect(stateful.elapsed).toBeCloseTo(0.05);
    instance.destroy();
    stateful.destroy();
  });

  test('bounds catch-up without dropping elapsed time and respects playback rate and pause', () => {
    const instance = new VisualEffectInstance(ring(), { maxStepsPerUpdate: 2, playbackRate: 2 });
    instance.update(0.1);
    expect(instance.elapsed).toBeCloseTo(2 / 60);
    expect(instance.pendingTime).toBeCloseTo(0.2 - 2 / 60);
    instance.pause().update(1);
    expect(instance.elapsed).toBeCloseTo(2 / 60);
    instance.resume().update(0);
    expect(instance.elapsed).toBeCloseTo(4 / 60);
    expect(() => {
      instance.playbackRate = -1;
    }).toThrow(RangeError);
    instance.destroy();
  });

  test('survives moving, rotated, scaled, reparented and destroyed attachments with world residuals', async () => {
    const root = new Container();
    const parent = new Container().setPosition(10, 20).setScale(2, 3).setRotation(20);
    const target = new Container().setPosition(30, 40).setRotation(15);
    root.addChild(parent);
    parent.addChild(target);
    const system = new VisualEffectSystem({ root });
    const instance = system.play(particles(), { attachment: target, position: { x: 4, y: 7 } });
    const expected = target.getWorldTransform();
    const world = instance.getWorldTransform();
    expect(world.x).toBeCloseTo(expected.x + 4 * expected.a + 7 * expected.b);
    expect(world.y).toBeCloseTo(expected.y + 4 * expected.c + 7 * expected.d);
    expect(world.a).toBeCloseTo(expected.a);
    expect(world.b).toBeCloseTo(expected.b);
    expect(world.c).toBeCloseTo(expected.c);
    expect(world.d).toBeCloseTo(expected.d);
    root.addChild(target);
    target.setPosition(300, 400);
    tick(system, 0);
    expect(instance.getWorldTransform().x).toBeCloseTo(
      target.getWorldTransform().x + 4 * target.getWorldTransform().a + 7 * target.getWorldTransform().b,
    );
    const lastX = instance.getWorldTransform().x;
    target.destroy();
    tick(system, 0.01);
    expect(instance.state).toBe('draining');
    expect(instance.getWorldTransform().x).toBeCloseTo(lastX);
    tick(system, 0.5);
    expect((await instance.finished).status).toBe('completed');
    system.destroy();
    root.destroy();
  });

  test('can suppress attachment scale and rotation inheritance, and rejects cycles', () => {
    const root = new Container().setPosition(30, 40).setScale(0.7);
    const target = new Container().setPosition(100, 200).setRotation(45).setScale(3);
    const system = new VisualEffectSystem({ root });
    const instance = system.play(ring(), {
      attachment: target,
      attachmentOptions: { inheritRotation: false, inheritScale: false },
      scale: 2,
    });
    const matrix = instance.getWorldTransform();
    expect(matrix.a).toBeCloseTo(2);
    expect(matrix.d).toBeCloseTo(2);
    expect(matrix.b).toBeCloseTo(0);
    expect(matrix.c).toBeCloseTo(0);
    expect(matrix.x).toBeCloseTo(100);
    expect(matrix.y).toBeCloseTo(200);
    const child = new Container();
    instance.addChild(child);
    expect(() => instance.attachTo(child)).toThrow('descendant');
    instance.detachAttachment();
    target.move(100, 100);
    tick(system, 0);
    expect(instance.getWorldTransform().x).toBeCloseTo(100);
    system.destroy();
    root.destroy();
    target.destroy();
  });

  test('registry detach releases active resources while suspension does not change playback state', async () => {
    const root = new Container();
    const system = new VisualEffectSystem();
    expect(() => system.play(ring())).toThrow('Attach');
    system.onAttach({ scene: { root } } as SystemContext);
    const instance = system.play(ring());
    tick(system, 0.1);
    const elapsed = instance.elapsed;
    expect(instance.state).toBe('playing');
    expect(instance.elapsed).toBe(elapsed);
    system.onDetach();
    expect((await instance.finished).status).toBe('cancelled');
    expect(root.destroyed).toBe(false);
    expect(root.children).toHaveLength(0);
    system.destroy();
    root.destroy();
  });

  test('loops recreate a bounded native population only after residual completion', () => {
    const original = particles();
    const effect = VisualEffect.fromJSON({ ...original.toJSON(), loop: true });
    const system = new VisualEffectSystem({ root: new Container() });
    const instance = system.play(effect);
    const first = instance.layer('sparks')!;
    tick(system, 0.5);
    expect(instance.cycle).toBeGreaterThan(0);
    expect(first.destroyed).toBe(true);
    expect(instance.children.length).toBeLessThanOrEqual(1);
    instance.stop();
    tick(system, 0.5);
    expect(instance.state).toBe('completed');
    system.destroy();
  });

  test('continuous emission is explicitly stopped and disabled bindings suppress the initial burst', async () => {
    const original = particles().toJSON();
    const effect = VisualEffect.fromJSON({
      ...original,
      timeline: original.timeline.map(entry => ({ ...entry, duration: 'continuous' })),
    });
    expect(effect.duration).toBe(Infinity);
    expect(() => VisualEffect.fromJSON({ ...effect.toJSON(), loop: true })).toThrow('finite timeline');
    const system = new VisualEffectSystem({ root: new Container() });
    const instance = system.play(effect, { parameters: { enabled: false } });
    const node = instance.layer('sparks') as ParticleSystem;
    expect(node.aliveCount).toBe(0);
    tick(system, 0.3);
    expect(node.aliveCount).toBe(0);
    expect(instance.state).toBe('playing');
    instance.parameters.enabled = true;
    tick(system, 0.2);
    expect(node.aliveCount).toBeGreaterThan(0);
    instance.stop();
    tick(system, 0.5);
    expect((await instance.finished).status).toBe('completed');
    system.destroy();
  });

  test('short analytic loops consume exact authored periods and retain bounded catch-up backlog', () => {
    const effect = new VisualEffect({
      id: 'short-loop',
      loop: true,
      timeline: [{ id: 'ring', at: 0, duration: 1 / 600, layer: { type: 'ring' } }],
    });
    const instance = new VisualEffectInstance(effect);
    instance.update(0.1);
    expect(instance.cycle).toBe(60);
    expect(instance.elapsed).toBeCloseTo(0);
    expect(instance.layer('ring')).toBeDefined();
    expect(instance.pendingTime).toBeCloseTo(0);
    const bounded = new VisualEffectInstance(effect, { maxStepsPerUpdate: 2 });
    bounded.update(0.1);
    expect(bounded.cycle).toBe(2);
    expect(bounded.pendingTime).toBeCloseTo(0.1 - 2 / 600);
    expect(bounded.layer('ring')).toBeDefined();
    instance.destroy();
    bounded.destroy();
  });

  test('system dispatch defers new and replayed instances and ignores recursive update calls', () => {
    const system = new VisualEffectSystem({ root: new Container() });
    let armed = false;
    let created: VisualEffectInstance | undefined;
    const callback: EffectLayerType = {
      type: 'custom:dispatch',
      analytic: false,
      validate() {},
      instantiate() {
        const node = new Container();

        return {
          node,
          complete: false,
          advance(delta) {
            if (armed && delta > 0) {
              armed = false;
              second.replay();
              created = system.play(ring());
              tick(system, 10);
            }
          },
          set() {},
          destroy: () => node.destroy(),
        };
      },
    };
    system.play(
      new VisualEffect({
        id: 'dispatch',
        layerTypes: [callback],
        timeline: [{ id: 'callback', at: 0, duration: 1, layer: { type: 'custom:dispatch', data: {} } }],
      }),
    );
    const second = system.play(ring());
    armed = true;
    tick(system, 0.1);
    expect(second.elapsed).toBe(0);
    expect(created?.elapsed).toBe(0);
    tick(system, 0.1);
    expect(second.elapsed).toBeCloseTo(0.1);
    expect(created?.elapsed).toBeCloseTo(0.1);
    system.destroy();
  });

  test('bounds simultaneous instances and rejects replay after system destruction', () => {
    const system = new VisualEffectSystem({ root: new Container(), capacity: 1 });
    const instance = system.play(ring());
    expect(() => system.play(ring())).toThrow('capacity');
    instance.cancel();
    system.destroy();
    expect(() => instance.replay()).toThrow('Attach');
    expect(instance.state).toBe('cancelled');
  });

  test('loads the versioned constructor-addressed asset through the existing native Loader', async () => {
    const loader = new Loader();
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(ring().toJSON())));

    try {
      const effect = await loader.load({ type: VisualEffect, source: 'effects/pulse.vfx.json' });
      expect(effect).toBeInstanceOf(VisualEffect);
      expect(effect.id).toBe('pulse');
      expect(fetch).toHaveBeenCalledTimes(1);
      const instance = new VisualEffectInstance(effect);
      instance.update(1.1);
      expect((await instance.finished).status).toBe('completed');
      instance.destroy();
    } finally {
      fetch.mockRestore();
      loader.destroy();
    }
  });

  test('custom layers are explicit registered code and scheduling uses independent overlap accounting', () => {
    const records: Array<{ id: string; emitting: number; tail: number; destroyed: boolean }> = [];
    const type: EffectLayerType = {
      type: 'custom:probe',
      analytic: false,
      validate(data) {
        expect(typeof data['id']).toBe('string');
      },
      instantiate(layer) {
        const record = { id: String(layer.data['id']), emitting: 0, tail: 0, destroyed: false };
        records.push(record);
        const node = new Container();
        let stopped = false;

        return {
          node,
          get complete() {
            return stopped && record.tail >= 0.02 - 1e-10;
          },
          advance(delta, _elapsed, emitting) {
            if (emitting) {
              record.emitting += delta;
            } else {
              stopped = true;
              record.tail += delta;
            }
          },
          set() {},
          destroy() {
            record.destroyed = true;
            node.destroy();
          },
        };
      },
    };
    const effect = new VisualEffect({
      id: 'overlap',
      layerTypes: [type],
      timeline: [
        { id: 'second', at: 0.025, duration: 0.03, layer: { type: 'custom:probe', data: { id: 'second' } }, dependencies: ['first'] },
        { id: 'first', at: 0.01, duration: 0.04, layer: { type: 'custom:probe', data: { id: 'first' } } },
      ],
    });
    const instance = new VisualEffectInstance(effect);
    instance.update(0.2);
    expect(records.map(record => record.id)).toEqual(['first', 'second']);
    expect(records[0]!.emitting).toBeCloseTo(0.04, 8);
    expect(records[1]!.emitting).toBeCloseTo(0.03, 8);
    expect(records.every(record => record.destroyed)).toBe(true);
    expect(instance.state).toBe('completed');
    instance.destroy();
  });
});
