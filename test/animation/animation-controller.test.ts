import type { AnimationSource } from '#animation/AnimationClip';
import { AnimationClip } from '#animation/AnimationClip';
import { AnimationController } from '#animation/AnimationController';

const ramp = (to: number, duration = 1, loop = false, events: Array<{ time: number; name: string }> = []): AnimationClip =>
  new AnimationClip({
    duration,
    loop,
    tracks: {
      x: [
        [0, 0],
        [duration, to],
      ],
    },
    events,
  });
const hold = (value: number, loop = true): AnimationClip => new AnimationClip({ duration: 1, loop, tracks: { x: [[0, value]] } });

describe('AnimationController', () => {
  test('enters the first state on the first update and writes the pose', () => {
    const target = { x: -1 };
    const anim = new AnimationController({ target, states: { idle: hold(5), run: hold(9) } });

    expect(anim.state()).toBeNull();
    anim.update(0);
    expect(anim.state()).toBe('idle');
    expect(target.x).toBe(5);
  });

  test('parameter-driven transitions fire in declaration order', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      parameters: { speed: 0 },
      states: { idle: hold(0), walk: hold(1), run: hold(2) },
      transitions: [
        { to: 'run', when: p => p.speed > 5 },
        { from: 'idle', to: 'walk', when: p => p.speed > 0 },
        { from: ['walk', 'run'], to: 'idle', when: p => p.speed === 0 },
      ],
    });

    anim.update(0.1);
    anim.set('speed', 1).update(0.1);
    expect(anim.state()).toBe('walk');
    anim.set('speed', 10).update(0.1);
    expect(anim.state()).toBe('run');
    expect(target.x).toBe(2);
    anim.set('speed', 0).update(0.1);
    expect(anim.state()).toBe('idle');
  });

  test('set() rejects unknown parameters and wrong types', () => {
    const anim = new AnimationController({ target: {}, parameters: { speed: 0 }, states: { idle: hold(0) } });

    expect(() => anim.set('nope' as 'speed', 1)).toThrow(/no parameter "nope"/);
    expect(() => anim.set('speed', true as unknown as number)).toThrow(/is a number, not a boolean/);
  });

  test('triggers are consumed by the transition that uses them and expire after one update', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      states: { idle: hold(0), attack: { clip: ramp(10), next: 'idle' } },
      transitions: [{ from: 'idle', to: 'attack', trigger: 'attack' }],
    });

    anim.update(0);
    anim.trigger('attack').update(0.25);
    expect(anim.state()).toBe('attack');
    anim.update(1);
    expect(anim.state()).toBe('idle');
    anim.trigger('unused').update(0.1);
    anim.update(0.1);
    expect(anim.state()).toBe('idle');
  });

  test('cross-fades numeric channels by weight and drops the old state when done', () => {
    const target = { x: 0 };
    const anim = new AnimationController({ target, states: { a: hold(0), b: hold(10) } });

    anim.update(0);
    anim.play('b', { fade: 0.5 });
    anim.update(0.25);
    expect(target.x).toBeCloseTo(5);
    anim.update(0.25);
    expect(target.x).toBe(10);
  });

  test('a fade interrupted by a third state keeps the blended pose continuous', () => {
    const target = { x: 0 };
    const anim = new AnimationController({ target, states: { a: hold(0), b: hold(10), c: hold(100) } });

    anim.update(0);
    anim.play('b', { fade: 1 });
    anim.update(0.5);
    expect(target.x).toBeCloseTo(5);
    anim.play('c', { fade: 1 });
    anim.update(0);
    expect(target.x).toBeCloseTo(5);
    anim.update(0.5);
    // c at 0.5, a and b keep their 50/50 split of the remaining half.
    expect(target.x).toBeCloseTo(0.5 * 100 + 0.25 * 10 + 0.25 * 0);
    anim.update(0.5);
    expect(target.x).toBe(100);
  });

  test('channels a newer state does not animate fade back to their rest value', () => {
    const target = { x: 7, y: 3 };
    const anim = new AnimationController({
      target,
      states: { a: new AnimationClip({ loop: true, tracks: { x: [[0, 0]], y: [[0, 30]] } }), b: hold(10) },
    });

    anim.update(0);
    expect(target).toEqual({ x: 0, y: 30 });
    anim.play('b', { fade: 1 });
    anim.update(0.5);
    expect(target.y).toBeCloseTo(16.5);
    anim.update(0.5);
    expect(target).toEqual({ x: 10, y: 3 });
  });

  test('repeated play() returns the running playback; restart starts over', () => {
    const target = { x: 0 };
    const anim = new AnimationController({ target, states: { idle: hold(0), swing: ramp(10, 1) } });

    anim.update(0);
    const first = anim.play('swing');
    anim.update(0.5);
    expect(anim.play('swing')).toBe(first);
    expect(anim.info()!.time).toBe(0.5);

    const second = anim.play('swing', { restart: true });
    expect(second).not.toBe(first);
    expect(first.outcome).toEqual({ status: 'cancelled' });
    anim.update(0.25);
    expect(target.x).toBeCloseTo(2.5);
  });

  test('priorities refuse lower requests until the running state completes', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      states: {
        idle: hold(0),
        attack: { clip: ramp(10), priority: 1 },
        hurt: { clip: ramp(20), priority: 2, interruptible: false },
        hurtAgain: { clip: ramp(30), priority: 2 },
      },
    });

    anim.update(0);
    anim.play('attack');
    expect(anim.play('idle').outcome).toEqual({ status: 'cancelled' });
    expect(anim.state()).toBe('attack');
    anim.play('hurt');
    expect(anim.state()).toBe('hurt');
    expect(anim.play('hurtAgain').outcome?.status).toBe('cancelled');
    expect(anim.play('idle', { force: true }).outcome).toBeUndefined();
    expect(anim.state()).toBe('idle');

    anim.play('attack');
    anim.update(1);
    expect(anim.info()!.completed).toBe(true);
    anim.play('idle');
    expect(anim.state()).toBe('idle');
  });

  test('completion settles the playback and chains next, carrying the leftover time', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      states: { idle: hold(0), jump: { clip: ramp(10, 0.5), next: 'fall' }, fall: { clip: ramp(100, 1), loop: false } },
    });
    const completedStates: string[] = [];

    anim.onStateComplete.add(state => completedStates.push(state));
    anim.update(0);
    const jump = anim.play('jump');
    anim.update(0.75);
    expect(jump.outcome).toEqual({ status: 'completed', value: undefined });
    expect(anim.state()).toBe('fall');
    expect(anim.info()!.time).toBeCloseTo(0.25);
    expect(target.x).toBeCloseTo(25);
    expect(completedStates).toEqual(['jump']);
  });

  test.each([0.01, 0.16])('preserves hit windows across short next states with %s second updates', delta => {
    const anim = new AnimationController({
      target: { x: 0 },
      states: {
        attack: {
          clip: ramp(10, 0.05, false, [
            { time: 0.01, name: 'hit' },
            { time: 0.05, name: 'attack-end' },
          ]),
          next: 'recover',
        },
        recover: { clip: ramp(0, 0.05, false, [{ time: 0.02, name: 'recover' }]), next: 'idle' },
        idle: hold(0),
      },
    });
    const events: string[] = [];

    anim.onEvent.add((event, state) => events.push(`${state}:${event.name}`));

    for (let elapsed = 0; elapsed < 0.16; elapsed += delta) {
      anim.update(delta);
    }

    expect(events).toEqual(['attack:hit', 'attack:attack-end', 'recover:recover']);
    expect(anim.state()).toBe('idle');
  });

  test.each(['play', 'restart'] as const)('an event callback %s discards the rest of its old chain', action => {
    const anim = new AnimationController({
      target: { x: 0 },
      states: {
        attack: {
          clip: ramp(10, 0.05, false, [
            { time: 0.01, name: 'hit' },
            { time: 0.04, name: 'late-hit' },
          ]),
          next: 'recover',
        },
        recover: { clip: ramp(0, 0.05, false, [{ time: 0.02, name: 'recover' }]), next: 'idle' },
        idle: hold(0),
      },
      layers: { upper: { states: { pulse: ramp(0, 1, false, [{ time: 0.01, name: 'upper' }]) }, initial: 'pulse' } },
    });
    const events: string[] = [];

    anim.onEvent.add(event => {
      events.push(event.name);

      if (event.name === 'hit') {
        anim.play(action === 'play' ? 'attack' : 'idle', { restart: true });
      }
    });
    anim.update(0.16);

    expect(events).toEqual(['hit', 'upper']);
    expect(anim.state()).toBe(action === 'play' ? 'attack' : 'idle');
  });

  test('stopping a layer from an event discards queued events and its fading state cannot chain', () => {
    const anim = new AnimationController({
      target: { x: 0 },
      states: { idle: hold(0) },
      layers: {
        upper: {
          states: {
            attack: {
              clip: ramp(10, 0.5, false, [
                { time: 0.1, name: 'hit' },
                { time: 0.2, name: 'late-hit' },
              ]),
              next: 'recover',
            },
            recover: ramp(0, 0.1, false, [{ time: 0, name: 'recover' }]),
          },
          initial: 'attack',
        },
      },
    });
    const events: string[] = [];

    anim.onEvent.add(event => {
      events.push(event.name);

      if (event.name === 'hit') {
        anim.stop('upper', 0.5);
      }
    });
    anim.update(0.3);
    anim.update(0.3);
    anim.update(0.3);

    expect(events).toEqual(['hit']);
    expect(anim.state('upper')).toBeNull();
  });

  test('playback.done resolves and cancel() returns the base layer to its initial state', async () => {
    const anim = new AnimationController({ target: { x: 0 }, states: { idle: hold(0), spin: hold(1) } });

    anim.update(0);
    const spin = anim.play('spin');
    spin.cancel();
    expect(anim.state()).toBe('idle');
    await expect(spin.done).resolves.toEqual({ status: 'cancelled' });
  });

  test('events fire once each, across loop boundaries and large steps', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      states: {
        walk: ramp(1, 1, true, [
          { time: 0, name: 'left' },
          { time: 0.5, name: 'right' },
        ]),
      },
    });
    const names: string[] = [];

    anim.onEvent.add(event => names.push(event.name));
    anim.update(0.25);
    expect(names).toEqual(['left']);
    anim.update(0.25);
    expect(names).toEqual(['left']);
    anim.update(0.01);
    expect(names).toEqual(['left', 'right']);
    anim.update(2.49);
    expect(names).toEqual(['left', 'right', 'left', 'right', 'left', 'right']);
    expect(anim.info()!.loops).toBe(3);
  });

  test('an event at the very end of a one-shot fires on completion', () => {
    const anim = new AnimationController({
      target: { x: 0 },
      states: { idle: hold(0), shot: ramp(1, 0.5, false, [{ time: 0.5, name: 'end' }]) },
    });
    const names: string[] = [];

    anim.onEvent.add(event => names.push(event.name));
    anim.update(0);
    anim.play('shot');
    anim.update(5);
    expect(names).toEqual(['end']);
  });

  test('a fading-out state fires no events, and events of a state a handler replaced are skipped', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      states: {
        idle: hold(0),
        attack: ramp(1, 1, false, [
          { time: 0.2, name: 'hit' },
          { time: 0.3, name: 'late' },
        ]),
        stagger: hold(0),
      },
    });
    const names: string[] = [];

    anim.onEvent.add(event => {
      names.push(event.name);

      if (event.name === 'hit') {
        anim.play('stagger', { fade: 0.5 });
      }
    });
    anim.update(0);
    anim.play('attack');
    anim.update(0.5);
    expect(names).toEqual(['hit']);
    expect(anim.state()).toBe('stagger');
    anim.update(0.4);
    expect(names).toEqual(['hit']);
  });

  test('event handlers observe the pose of the frame that crossed the event', () => {
    const target = { x: 0 };
    const anim = new AnimationController({ target, states: { swing: ramp(10, 1, true, [{ time: 0.5, name: 'mid' }]) } });
    let seen = -1;

    anim.onEvent.add(() => {
      seen = target.x;
    });
    anim.update(0.6);
    expect(seen).toBeCloseTo(6);
  });

  test('seek() moves without dispatching skipped events', () => {
    const anim = new AnimationController({ target: { x: 0 }, states: { walk: ramp(1, 1, true, [{ time: 0.5, name: 'step' }]) } });
    const names: string[] = [];

    anim.onEvent.add(event => names.push(event.name));
    anim.update(0.1);
    anim.seek(0.9);
    anim.update(0.05);
    expect(names).toEqual([]);
    anim.seek(2.25);
    expect(anim.info()!.time).toBeCloseTo(0.25);
  });

  test('speed functions read the parameters every update; controller speed and pause apply on top', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      parameters: { rate: 2 },
      states: { run: { clip: ramp(100, 10, true), speed: p => p.rate } },
    });

    anim.update(1);
    expect(target.x).toBeCloseTo(20);
    anim.speed = 0.5;
    anim.update(1);
    expect(target.x).toBeCloseTo(30);
    anim.paused = true;
    anim.update(1);
    expect(target.x).toBeCloseTo(30);
  });

  test('a masked override layer drives only its channels and fades in and out', () => {
    const target = { legs: 0, arms: 0 };
    const walk = new AnimationClip({ loop: true, tracks: { legs: [[0, 1]], arms: [[0, 1]] } });
    const shoot = new AnimationClip({ duration: 1, tracks: { legs: [[0, 50]], arms: [[0, 50]] } });
    const anim = new AnimationController({
      target,
      states: { walk },
      layers: { upper: { states: { shoot }, mask: ['arms'] } },
    });

    anim.update(0);
    expect(anim.state('upper')).toBeNull();
    anim.play('shoot', { fade: 0.2 });
    anim.update(0.1);
    expect(target.legs).toBe(1);
    expect(target.arms).toBeCloseTo(25.5);
    anim.update(0.1);
    expect(target.arms).toBe(50);
    anim.stop('upper', 0.2);
    anim.update(0.2);
    expect(target.arms).toBe(1);
    expect(anim.state('upper')).toBeNull();
  });

  test('an additive layer offsets the layers below', () => {
    const target = { rotation: 0, x: 0 };
    const anim = new AnimationController({
      target,
      states: { aim: new AnimationClip({ loop: true, tracks: { rotation: [[0, 350]], x: [[0, 10]] } }) },
      layers: {
        recoil: {
          blend: 'additive',
          weight: 0.5,
          states: { kick: new AnimationClip({ duration: 1, tracks: { rotation: [[0, 20]], x: [[0, 4]] } }) },
        },
      },
    });

    anim.update(0);
    anim.play('kick');
    anim.update(0);
    expect(((target.rotation % 360) + 360) % 360).toBeCloseTo(0);
    expect(target.x).toBe(12);
  });

  test('angles blend along the shortest arc', () => {
    const target = { rotation: 0 };
    const anim = new AnimationController({
      target,
      states: {
        a: new AnimationClip({ loop: true, tracks: { rotation: [[0, 350]] } }),
        b: new AnimationClip({ loop: true, tracks: { rotation: [[0, 10]] } }),
      },
    });

    anim.update(0);
    anim.play('b', { fade: 1 });
    anim.update(0.5);
    expect(((target.rotation % 360) + 360) % 360).toBeCloseTo(0);
  });

  test('discrete channels switch to the new state immediately', () => {
    const target = { mood: 'calm', x: 0 };
    const anim = new AnimationController({
      target,
      states: {
        a: new AnimationClip({ loop: true, tracks: { mood: [[0, 'calm']], x: [[0, 0]] } }),
        b: new AnimationClip({ loop: true, tracks: { mood: [[0, 'angry']], x: [[0, 10]] } }),
      },
    });

    anim.update(0);
    anim.play('b', { fade: 1 });
    anim.update(0.1);
    expect(target.mood).toBe('angry');
    expect(target.x).toBeCloseTo(1);
  });

  test('procedural sources are bound once and sampled with their own time', () => {
    const target = { rotation: 0 };
    const bind = vi.fn();
    const wave: AnimationSource = {
      duration: Infinity,
      loop: true,
      events: [],
      bind(pose) {
        bind();
        const channel = pose.channel('rotation');

        return { sample: (time, weight) => pose.add(channel, time * 10, weight) };
      },
    };
    const anim = new AnimationController({ target, states: { wave } });

    anim.update(1);
    anim.update(1.5);
    expect(target.rotation).toBe(25);
    expect(bind).toHaveBeenCalledTimes(1);
  });

  test('state-change notifications arrive after the pose and in order', () => {
    const target = { x: 0 };
    const anim = new AnimationController({
      target,
      states: { idle: hold(0), run: hold(1) },
      parameters: { go: false },
      transitions: [{ to: 'run', when: p => p.go }],
    });
    const log: string[] = [];

    anim.onStateEnter.add(state => log.push(`enter ${state} x=${target.x}`));
    anim.onStateExit.add(state => log.push(`exit ${state}`));
    anim.update(0);
    anim.set('go', true).update(0.1);
    expect(log).toEqual(['enter idle x=0', 'exit idle', 'enter run x=1']);
  });

  test('evaluates a new state inside a callback without repeating notifications', () => {
    const target = { x: 0 };
    const anim = new AnimationController({ target, states: { idle: hold(0), run: hold(1) } });
    const log: string[] = [];

    anim.onStateEnter.add(state => {
      log.push(`enter ${state} x=${target.x}`);

      if (state === 'idle' && log.length === 1) {
        anim.play('run');
        anim.evaluate();
      }
    });
    anim.onStateExit.add(state => log.push(`exit ${state}`));
    anim.update(0);

    expect(log).toEqual(['enter idle x=0', 'exit idle', 'enter run x=1']);
    expect(target.x).toBe(1);
  });

  test('consumes a throwing event once and resumes the remaining notifications', () => {
    const anim = new AnimationController({
      target: { x: 0 },
      states: {
        attack: ramp(10, 1, false, [
          { time: 0.1, name: 'hit' },
          { time: 0.2, name: 'follow' },
          { time: 0.7, name: 'late' },
        ]),
      },
    });
    const events: string[] = [];
    const failure = new Error('event handler failed');

    anim.onEvent.add(event => {
      events.push(event.name);

      if (events.length === 1) {
        throw failure;
      }
    });

    expect(() => anim.update(0.5)).toThrow(failure);
    expect(events).toEqual(['hit']);
    anim.update(0.3);
    expect(events).toEqual(['hit', 'follow', 'late']);
  });

  test('validates states, transitions, layers and fades with actionable messages', () => {
    const clip = hold(0);

    expect(() => new AnimationController({ target: {}, states: {} })).toThrow(/at least one state/);
    expect(() => new AnimationController({ target: {}, states: { a: clip }, transitions: [{ to: 'b' as 'a' }] })).toThrow(
      /transition 0 to: unknown state "b". Known states: a/,
    );
    expect(() => new AnimationController({ target: {}, states: { a: clip }, layers: { top: { states: { a: clip } } } })).toThrow(
      /declared twice/,
    );
    expect(() => new AnimationController({ target: {}, states: { a: { clip, fade: -1 } } })).toThrow(/invalid fade/);
    expect(() => new AnimationController({ target: {}, states: { a: { clip: {} as AnimationSource } } })).toThrow(/needs a clip/);
    expect(() => new AnimationController({ states: { a: clip } }).update(0)).toThrow(/no target/);
    expect(() => new AnimationController({ target: {}, states: { a: clip } }).state('nope')).toThrow(/no layer "nope"/);
  });

  test('destroy cancels running playbacks and stops updating', () => {
    const target = { x: 0 };
    const anim = new AnimationController({ target, states: { idle: hold(0), run: hold(1) } });

    anim.update(0);
    const run = anim.play('run');
    anim.destroy();
    expect(run.outcome).toEqual({ status: 'cancelled' });
    anim.update(1);
    expect(target.x).toBe(0);
  });

  test('independent controllers share one clip without sharing playback state', () => {
    const clip = ramp(10, 1, true);
    const a = { x: 0 };
    const b = { x: 0 };
    const first = new AnimationController({ target: a, states: { go: clip } });
    const second = new AnimationController({ target: b, states: { go: clip } });

    first.update(0.25);
    second.update(0.75);
    first.update(0.25);
    expect(a.x).toBeCloseTo(5);
    expect(b.x).toBeCloseTo(7.5);
  });
});
