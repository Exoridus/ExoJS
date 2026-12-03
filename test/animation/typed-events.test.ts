import { Skeleton, SkeletonData, type SkeletonDefinition, skeletonType } from '@codexo/exojs/skeleton';

import { AnimationClip, type AnimationClipDefinition, type AnimationEvent } from '#animation/AnimationClip';
import { AnimationSystem } from '#animation/AnimationSystem';
import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';

type RigEvent =
  | { name: 'hit-open' | 'hit-close'; time: number; data: { attackId: string; window: number; damageScale: number } }
  | { name: 'chain' | 'recover'; time: number; data: { attackId: string } }
  | { name: 'footstep'; time: number; data: { foot: 'front' | 'back' } }
  | {
      name: 'jump' | 'land' | 'dash-open' | 'dash-close' | 'parry-open' | 'parry-close' | 'recover' | 'body-fall' | 'death-settled';
      time: number;
      data?: undefined;
    };

const rigDefinition: SkeletonDefinition<RigEvent> = {
  bones: [{ name: 'root' }, { name: 'hand', parent: 'root', x: 10 }],
  animations: {
    attack: {
      duration: 1,
      tracks: {
        'root/x': [
          [0, 0],
          [1, 100],
        ],
      },
      events: [
        { name: 'hit-open', time: 0.125, data: { attackId: 'swing', window: 0, damageScale: 1.5 } },
        { name: 'hit-close', time: 0.375, data: { attackId: 'swing', window: 0, damageScale: 1.5 } },
        { name: 'chain', time: 0.5, data: { attackId: 'swing' } },
        { name: 'recover', time: 0.75, data: { attackId: 'swing' } },
      ],
    },
    movement: {
      duration: 1,
      events: [
        { name: 'footstep', time: 0.1, data: { foot: 'front' } },
        { name: 'jump', time: 0.2 },
        { name: 'land', time: 0.3 },
        { name: 'dash-open', time: 0.4 },
        { name: 'dash-close', time: 0.5 },
        { name: 'parry-open', time: 0.6 },
        { name: 'parry-close', time: 0.7 },
        { name: 'recover', time: 0.8 },
        { name: 'body-fall', time: 0.9 },
        { name: 'death-settled', time: 1 },
      ],
    },
  },
};

const mountRig = async () => {
  const animations = new AnimationSystem();
  const app = {
    animations,
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scene = new Scene();
  const scope = new SceneScope<void>(app, scene);
  const data = new SkeletonData(rigDefinition);
  const skeleton = new Skeleton(data, { clock: 'fixed' });
  const socket = skeleton.attach('hand');
  const controller = skeleton.animate({
    clock: 'fixed',
    parameters: { speed: 1 },
    states: { attack: { clip: data.animation('attack'), speed: p => p.speed }, movement: data.animation('movement') },
  });

  scene.root.addChild(skeleton);
  await scope.prepare(undefined);
  scope.activate();

  return { animations, scope, skeleton, socket, controller };
};

describe('typed native animation events', () => {
  test('an attached fixed-clock rig emits its authored payload after finalizing the pose and before scene systems', async () => {
    const { animations, scope, skeleton, socket, controller } = await mountRig();
    const observed: Array<{ phase: string; x: number; window: number }> = [];
    let activeWindow = -1;

    controller.onEvent.add((event, state) => {
      if (event.name === 'hit-open' && state === 'attack') {
        activeWindow = event.data.window;
        observed.push({ phase: event.name, x: socket.x, window: activeWindow });
      }
    });
    scope.systems.add({
      fixedUpdate: () => {
        observed.push({ phase: 'fixed', x: socket.x, window: activeWindow });
      },
    });

    expect(controller.node).toBe(skeleton);
    expect(animations.has(controller)).toBe(true);
    animations.preFrame(seconds(0.25));
    expect(observed).toEqual([]);
    animations.fixedUpdate(seconds(0.25));
    scope.fixedUpdate(seconds(0.25));

    expect(observed).toEqual([
      { phase: 'hit-open', x: 35, window: 0 },
      { phase: 'fixed', x: 35, window: 0 },
    ]);
    await scope.destroy();
    animations.destroy();
  });

  test.each(['node', 'scene'] as const)('tearing down the owning %s stops typed event delivery and settles its playback', async owner => {
    const { animations, scope, skeleton, controller } = await mountRig();
    const events: RigEvent[] = [];
    const playback = controller.play('attack');

    controller.onEvent.add(event => events.push(event));
    animations.fixedUpdate(seconds(0.25));
    expect(events.map(event => event.name)).toEqual(['hit-open']);

    if (owner === 'node') {
      skeleton.destroy();
    } else {
      await scope.destroy();
    }

    expect(controller.destroyed).toBe(true);
    expect(animations.has(controller)).toBe(false);
    expect(playback.outcome).toEqual({ status: 'cancelled' });
    animations.fixedUpdate(seconds(1));
    expect(events.map(event => event.name)).toEqual(['hit-open']);
    await scope.destroy();
    animations.destroy();
  });

  test('typed skeletal attachment preserves clock mismatch rejection', () => {
    const data = new SkeletonData(rigDefinition);
    const skeleton = new Skeleton(data, { clock: 'fixed' });

    expect(() => skeleton.animate({ clock: 'frame', states: { attack: data.animation('attack') } })).toThrow(/clock must match/);
    skeleton.destroy();
  });

  test('the complete authored event union retains its serialized shape through compilation and playback', async () => {
    const { animations, scope, controller } = await mountRig();
    const events: RigEvent[] = [];

    controller.onEvent.add(event => events.push(event));
    animations.fixedUpdate(seconds(1));
    controller.play('movement');
    animations.fixedUpdate(seconds(1));

    expect(events).toEqual([
      { name: 'hit-open', time: 0.125, data: { attackId: 'swing', window: 0, damageScale: 1.5 } },
      { name: 'hit-close', time: 0.375, data: { attackId: 'swing', window: 0, damageScale: 1.5 } },
      { name: 'chain', time: 0.5, data: { attackId: 'swing' } },
      { name: 'recover', time: 0.75, data: { attackId: 'swing' } },
      { name: 'footstep', time: 0.1, data: { foot: 'front' } },
      { name: 'jump', time: 0.2 },
      { name: 'land', time: 0.3 },
      { name: 'dash-open', time: 0.4 },
      { name: 'dash-close', time: 0.5 },
      { name: 'parry-open', time: 0.6 },
      { name: 'parry-close', time: 0.7 },
      { name: 'recover', time: 0.8 },
      { name: 'body-fall', time: 0.9 },
      { name: 'death-settled', time: 1 },
    ]);
    await scope.destroy();
    animations.destroy();
  });

  test('typed clip events retain the native sorted snapshot and payload identity', () => {
    const payload = { attackId: 'swing', window: 0, damageScale: 1 };
    const events: RigEvent[] = [
      { name: 'hit-close', time: 0.5, data: payload },
      { name: 'hit-open', time: 0.25, data: payload },
    ];
    const clip = new AnimationClip<RigEvent>({ events });

    events[1]!.time = 0.75;
    events.reverse();
    expect(clip.events.map(event => [event.name, event.time])).toEqual([
      ['hit-open', 0.25],
      ['hit-close', 0.5],
    ]);
    expect(clip.events[0]!.data).toBe(payload);
    expect(Object.isFrozen(clip.events)).toBe(true);
    expect(Object.isFrozen(clip.events[0])).toBe(true);
  });

  test('imported payloads require a game schema check independently of skeleton format validation', async () => {
    const definition = await skeletonType.codec.decode(
      JSON.stringify({
        bones: [{ name: 'root' }],
        animations: { attack: { events: [{ name: 'hit-open', time: 0, data: { window: 'unchecked' } }] } },
      }),
      { locator: 'memory:unchecked-rig' },
    );
    const data = new SkeletonData(definition);
    const event: AnimationEvent = data.animation('attack').events[0]!;

    expect(event.data).toEqual({ window: 'unchecked' });

    interface WindowEvent {
      name: 'hit-open';
      time: number;
      data: { window: number };
    }

    const isWindowEvent = (candidate: AnimationEvent): candidate is WindowEvent => {
      const payload = candidate.data;

      return (
        candidate.name === 'hit-open' &&
        typeof payload === 'object' &&
        payload !== null &&
        'window' in payload &&
        typeof payload.window === 'number'
      );
    };

    const checkedClip = (input: AnimationClipDefinition): AnimationClip<WindowEvent> => {
      const events: WindowEvent[] = [];

      for (const candidate of input.events ?? []) {
        if (!isWindowEvent(candidate)) {
          throw new Error('Invalid hit window payload');
        }

        events.push(candidate);
      }

      return new AnimationClip({ ...input, events });
    };

    expect(() => checkedClip(definition.animations!.attack!)).toThrow('Invalid hit window payload');
    expect(checkedClip({ events: [{ name: 'hit-open', time: 0, data: { window: 2 } }] }).events[0]!.data.window).toBe(2);
  });
});
