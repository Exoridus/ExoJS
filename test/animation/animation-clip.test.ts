import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

import { AnimationClip } from '#animation/AnimationClip';
import { AnimationPose, type AnimationTarget } from '#animation/AnimationPose';
import { Rectangle } from '#math/Rectangle';
import { Sprite } from '#rendering/sprite/Sprite';

const sampleInto = (clip: AnimationClip, target: object, time: number): void => {
  const pose = new AnimationPose(target);
  const sampler = clip.bind(pose);

  pose._begin();
  pose._beginLayer(false);
  sampler.sample(time, 1);
  pose._endLayer(1, null);
  pose._apply();
};

describe('AnimationClip', () => {
  test('interpolates linear keys and holds outside the keyed range', () => {
    const clip = new AnimationClip({
      tracks: {
        x: [
          [0.5, 10],
          [1.5, 30],
        ],
      },
    });
    const target = { x: 0 };

    expect(clip.duration).toBe(1.5);

    sampleInto(clip, target, 0);
    expect(target.x).toBe(10);
    sampleInto(clip, target, 1);
    expect(target.x).toBe(20);
    sampleInto(clip, target, 9);
    expect(target.x).toBe(30);
  });

  test('stepped keys hold and eased keys shape the segment', () => {
    const clip = new AnimationClip({
      tracks: {
        a: [
          [0, 0, 'stepped'],
          [1, 10],
        ],
        b: [
          [0, 0, 'quadIn'],
          [1, 10],
        ],
        c: [
          [0, 0, t => t * t * t],
          [1, 8],
        ],
      },
    });
    const target = { a: -1, b: -1, c: -1 };

    sampleInto(clip, target, 0.5);
    expect(target.a).toBe(0);
    expect(target.b).toBeCloseTo(2.5);
    expect(target.c).toBeCloseTo(1);
  });

  test('keys at the same time jump to the later key', () => {
    const clip = new AnimationClip({
      tracks: {
        x: [
          [0, 0],
          [1, 10],
          [1, 50],
          [2, 50],
        ],
      },
    });
    const target = { x: 0 };

    sampleInto(clip, target, 1);
    expect(target.x).toBe(50);
    sampleInto(clip, target, 0.5);
    expect(target.x).toBe(5);
  });

  test('discrete tracks hold values of any type', () => {
    const clip = new AnimationClip({
      tracks: {
        name: [
          [0, 'open'],
          [0.25, 'closed'],
        ],
        visible: [
          [0, true],
          [0.5, false],
        ],
      },
    });
    const target = { name: '', visible: true };

    sampleInto(clip, target, 0.3);
    expect(target).toEqual({ name: 'closed', visible: true });
    sampleInto(clip, target, 0.6);
    expect(target).toEqual({ name: 'closed', visible: false });
  });

  test.each(['setup', undefined])('the first discrete application writes the authored rest value %s once', rest => {
    let actual: unknown = 'edited';
    let writes = 0;
    const target: AnimationTarget = {
      resolveAnimationChannel: () => ({
        kind: 'discrete',
        rest,
        write: value => {
          writes++;
          actual = value;
        },
      }),
    };
    const pose = new AnimationPose(target);

    pose.channel('attachment');
    pose._begin();
    pose._apply();
    expect(actual).toBe(rest);
    pose._apply();
    expect(writes).toBe(1);
  });

  test('the first attachment key restores an edited skeleton slot to its setup attachment', () => {
    const skeleton = new Skeleton(
      new SkeletonData({
        bones: [{ name: 'root' }],
        slots: [{ name: 'body', bone: 'root', attachment: 'setup' }],
        skins: { default: { body: { setup: { type: 'box', vertices: [0, 0, 1, 0, 0, 1] } } } },
      }),
    );
    const clip = new AnimationClip({ tracks: { 'body/attachment': [[0, 'setup']] } });

    skeleton.slot('body').setAttachment(null);
    sampleInto(clip, skeleton, 0);

    expect(skeleton.slot('body').attachmentName).toBe('setup');
    skeleton.destroy();
  });

  test('a throwing discrete channel write is retried before it is cached', () => {
    let actual: unknown = 'edited';
    let fail = true;
    const target: AnimationTarget = {
      resolveAnimationChannel: () => ({
        kind: 'discrete',
        rest: 'setup',
        write: value => {
          if (fail) {
            fail = false;

            throw new Error('write failed');
          }

          actual = value;
        },
      }),
    };
    const pose = new AnimationPose(target);
    const channel = pose.channel('attachment');

    pose._begin();
    pose._beginLayer(false);
    pose.set(channel, 'active');
    pose._endLayer(1, null);
    expect(() => pose._apply()).toThrow('write failed');
    pose._apply();
    expect(actual).toBe('active');
  });

  test('sorts events and freezes them', () => {
    const clip = new AnimationClip({
      events: [
        { time: 0.4, name: 'b' },
        { time: 0.1, name: 'a', data: 3 },
      ],
    });

    expect(clip.events.map(event => event.name)).toEqual(['a', 'b']);
    expect(clip.duration).toBe(0.4);
    expect(Object.isFrozen(clip.events[0])).toBe(true);
  });

  test('rejects malformed definitions with the offending track', () => {
    expect(
      () =>
        new AnimationClip({
          name: 'walk',
          tracks: {
            x: [
              [1, 0],
              [0, 1],
            ],
          },
        }),
    ).toThrow(/AnimationClip "walk" track "x" key 1 .* sorted/);
    expect(() => new AnimationClip({ tracks: { x: [] } })).toThrow(/at least one key/);
    expect(
      () =>
        new AnimationClip({
          tracks: {
            x: [
              [0, 1],
              [1, 'a'],
            ],
          },
        }),
    ).toThrow(/mixes numeric/);
    expect(() => new AnimationClip({ tracks: { x: [[0, Number.NaN]] } })).toThrow(/non-finite/);
    expect(() => new AnimationClip({ tracks: { x: [[0, 1, 'nope' as never]] } })).toThrow(/unknown interpolation "nope"/);
    expect(() => new AnimationClip({ duration: 0.5, tracks: { x: [[1, 0]] } })).toThrow(/cover its last key/);
  });

  test('unknown channels fail with the path and target', () => {
    const clip = new AnimationClip({ tracks: { 'arm/rotation': [[0, 1]] } });

    expect(() => clip.bind(new AnimationPose({ x: 0 }))).toThrow('Animation channel "arm/rotation" does not exist on Object.');
  });

  test('frames() builds a looping frame track that keeps the sprite scale', () => {
    const frames = [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 32, 16)];
    const clip = AnimationClip.frames(frames, { fps: 10 });
    const sprite = new Sprite(null);

    sprite.scale.set(2, 3);
    expect(clip.duration).toBeCloseTo(0.2);
    expect(clip.loop).toBe(true);

    sampleInto(clip, sprite, 0.15);
    expect(sprite.textureFrame.width).toBe(32);
    expect(sprite.scale.x).toBe(2);
    expect(sprite.scale.y).toBe(3);

    frames[1]!.width = 99;
    sampleInto(clip, sprite, 0.15);
    expect(sprite.textureFrame.width).toBe(32);
  });

  test('numeric keys on a discrete channel hold instead of interpolating', () => {
    const clip = new AnimationClip({
      tracks: {
        order: [
          [0, 1],
          [1, 5],
        ],
      },
    });
    const target = { order: 0 };
    const pose = new AnimationPose({
      resolveAnimationChannel: () => ({
        kind: 'discrete' as const,
        rest: 0,
        write: (value: unknown) => {
          target.order = value as number;
        },
      }),
    });
    const sampler = clip.bind(pose);

    pose._begin();
    pose._beginLayer(false);
    sampler.sample(0.9, 1);
    pose._endLayer(1, null);
    pose._apply();
    expect(target.order).toBe(1);
  });

  test('frames() validates durations', () => {
    expect(() => AnimationClip.frames([])).toThrow(/at least one frame/);
    expect(() => AnimationClip.frames([new Rectangle()], { durations: [0.1, 0.2] })).toThrow(/2 durations for 1 frames/);
    expect(() => AnimationClip.frames([new Rectangle()], { durations: [0] })).toThrow(/frame 0 has an invalid duration/);
  });
});
