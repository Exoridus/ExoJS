import { AnimationClip } from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { Container, RetainedContainer, Sprite, Texture } from '@codexo/exojs/rendering';

import {
  type ChainConstraint,
  type IkConstraint,
  Skeleton,
  SkeletonData,
  type SkeletonDefinition,
  SkeletonFormatError,
} from '../../../src/skeleton/index';

const texture = new Texture();
const regions = {
  body: { texture, frame: new Rectangle(0, 0, 40, 20) },
  arm: { texture, frame: new Rectangle(40, 0, 30, 10) },
  sword: { texture, frame: new Rectangle(0, 20, 60, 8) },
  skin: { texture, frame: new Rectangle(0, 0, 64, 64) },
};

const armRig = (extra: Partial<SkeletonDefinition> = {}): SkeletonDefinition => ({
  name: 'arm',
  bones: [
    { name: 'root' },
    { name: 'upper', parent: 'root', x: 10, length: 50 },
    { name: 'lower', parent: 'upper', x: 50, length: 40 },
    { name: 'hand', parent: 'lower', x: 40 },
    { name: 'target', parent: 'root', x: 60, y: 30 },
  ],
  slots: [
    { name: 'body', bone: 'root', attachment: 'body' },
    { name: 'arm', bone: 'upper', attachment: 'arm' },
    { name: 'weapon', bone: 'hand', attachment: null },
  ],
  skins: {
    default: {
      body: { body: {} },
      arm: { arm: { x: 25, pivotX: 0.5, pivotY: 0.5 } },
      weapon: { sword: { x: 30 }, hitbox: { type: 'box', vertices: [0, -4, 60, -4, 60, 4, 0, 4] } },
    },
    gold: { arm: { arm: { region: 'sword', x: 25 } } },
  },
  ...extra,
});

const close = (actual: number, expected: number, digits = 6): void => {
  expect(actual).toBeCloseTo(expected, digits);
};

describe('SkeletonData', () => {
  test('a constraint can share a bone and slot name without crossing their animation channels', () => {
    const data = new SkeletonData({
      bones: [{ name: 'root' }, { name: 'reach', parent: 'root', length: 10 }, { name: 'goal', parent: 'root', x: 10 }],
      slots: [{ name: 'reach', bone: 'reach' }],
      constraints: [{ type: 'ik', name: 'reach', bones: ['reach'], target: 'goal', mix: 0 }],
      animations: {
        move: {
          tracks: {
            'reach/x': [[0, 3]],
            'reach/alpha': [[0, 0.25]],
            'reach/mix': [[0, 0.5]],
          },
        },
      },
    });
    const skeleton = new Skeleton(data);

    skeleton.animate({ states: { move: data.animation('move') } }).update(0);
    expect(skeleton.bone('reach').x).toBe(3);
    expect(skeleton.slot('reach').alpha).toBe(0.25);
    expect(skeleton.constraint('reach')!.mix).toBe(0.5);
    skeleton.destroy();
  });

  test('sorts bones parents-first and computes the setup pose', () => {
    const data = new SkeletonData(
      {
        bones: [
          { name: 'child', parent: 'root', x: 10, rotation: 90 },
          { name: 'root', x: 100 },
        ],
      },
      { regions },
    );

    expect(data.bones.map(bone => bone.name)).toEqual(['root', 'child']);
    expect(data.bones[1]!.parent).toBe(0);
    close(data.setupWorld[6 + 4]!, 110);
  });

  test('setup attachments can be supplied by the selected skin', () => {
    const data = new SkeletonData(
      {
        bones: [{ name: 'root' }],
        slots: [{ name: 'part', bone: 'root', attachment: 'image' }],
        skins: { blue: { part: { image: { region: 'body' } } } },
      },
      { regions },
    );
    const skeleton = new Skeleton(data, { skin: 'blue' });

    expect(skeleton.slot('part').attachmentName).toBe('image');
    expect(skeleton.children).toHaveLength(1);
    skeleton.destroy();
  });

  test.each<[string, SkeletonDefinition, RegExp]>([
    ['duplicate bones', { bones: [{ name: 'a' }, { name: 'a' }] }, /bones\[1\]\.name: duplicate bone "a"/],
    [
      'duplicate constraints',
      {
        bones: [
          { name: 'a', length: 10 },
          { name: 'goal', x: 10 },
        ],
        constraints: [
          { type: 'ik', name: 'reach', bones: ['a'], target: 'goal' },
          { type: 'ik', name: 'reach', bones: ['a'], target: 'goal' },
        ],
      },
      /constraints\[1\]\.name: duplicate constraint "reach"/,
    ],
    ['unknown parents', { bones: [{ name: 'a', parent: 'ghost' }] }, /bones\[0\]\.parent: unknown bone "ghost"/],
    [
      'cycles',
      {
        bones: [
          { name: 'a', parent: 'b' },
          { name: 'b', parent: 'a' },
        ],
      },
      /cycle: a -> b -> a/,
    ],
    ['names with a slash', { bones: [{ name: 'a/b' }] }, /without '\/'/],
    ['non-finite numbers', { bones: [{ name: 'a', rotation: Number.NaN }] }, /bones\.a\.rotation: must be a finite number/],
    ['slots on unknown bones', { bones: [{ name: 'a' }], slots: [{ name: 's', bone: 'b' }] }, /slots\[0\]\.bone: unknown bone "b"/],
    [
      'missing regions',
      { bones: [{ name: 'a' }], slots: [{ name: 's', bone: 'a', attachment: 'x' }], skins: { default: { s: { x: {} } } } },
      /region "x" is not provided/,
    ],
    [
      'unknown setup attachments',
      { bones: [{ name: 'a' }], slots: [{ name: 's', bone: 'a', attachment: 'nope' }] },
      /"nope" is not an attachment of slot "s"/,
    ],
    [
      'out-of-range mesh indices',
      {
        bones: [{ name: 'a' }],
        slots: [{ name: 's', bone: 'a' }],
        skins: { default: { s: { skin: { type: 'mesh', vertices: [0, 0, 1, 0, 0, 1], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 3] } } } },
      },
      /triangles: must be a non-empty multiple of 3 indices below 3/,
    ],
    [
      'weights on unknown bones',
      {
        bones: [{ name: 'a' }],
        slots: [{ name: 's', bone: 'a' }],
        skins: {
          default: {
            s: {
              skin: {
                type: 'mesh',
                vertices: [0, 0, 1, 0, 0, 1],
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                weights: [[['a', 1]], [['b', 1]], [['a', 1]]],
              },
            },
          },
        },
      },
      /weights\[1\]: unknown bone "b"/,
    ],
    [
      'chains that skip a bone',
      {
        bones: [{ name: 'a' }, { name: 'b', parent: 'a' }, { name: 'c', parent: 'b' }, { name: 't' }],
        constraints: [{ type: 'chain', name: 'k', bones: ['a', 'c'], target: 't' }],
      },
      /"c" must be a child of "a"/,
    ],
    [
      'targets inside their own chain',
      { bones: [{ name: 'a' }, { name: 'b', parent: 'a' }], constraints: [{ type: 'ik', name: 'k', bones: ['a'], target: 'b' }] },
      /constrained by its own chain/,
    ],
    [
      'animations on unknown channels',
      { bones: [{ name: 'a' }], animations: { wave: { tracks: { 'a/spin': [[0, 1]] } } } },
      /animations\.wave\.tracks\["a\/spin"\]: not a channel/,
    ],
    ['unsupported versions', { version: 2 as 1, bones: [{ name: 'a' }] }, /unsupported version 2/],
  ])('rejects %s with the offending path', (_label, definition, message) => {
    expect(() => new SkeletonData(definition, { regions })).toThrow(SkeletonFormatError);
    expect(() => new SkeletonData(definition, { regions })).toThrow(message);
  });
});

describe('Skeleton', () => {
  test('propagates rotation and scale down the hierarchy', () => {
    const skeleton = new Skeleton(new SkeletonData(armRig(), { regions }));
    const upper = skeleton.bone('upper');
    const lower = skeleton.bone('lower');

    upper.rotation = 90;
    skeleton.updatePose();
    // +90 degrees turns counter-clockwise on screen: the arm points up (negative y).
    close(lower.skeletonX, 10);
    close(lower.skeletonY, -50);
    close(lower.skeletonRotation, 90);

    skeleton.bone('root').scaleX = -1;
    skeleton.updatePose();
    close(lower.skeletonX, -10);
    close(lower.skeletonY, -50);
  });

  test('a translation-only bone keeps its own orientation', () => {
    const skeleton = new Skeleton(
      new SkeletonData({ bones: [{ name: 'root' }, { name: 'head', parent: 'root', x: 20, inherit: 'translation' }] }),
    );

    skeleton.bone('root').rotation = 90;
    skeleton.updatePose();
    close(skeleton.bone('head').skeletonX, 0);
    close(skeleton.bone('head').skeletonY, -20);
    close(skeleton.bone('head').skeletonRotation, 0);
  });

  test('places region sprites at their bone with the attachment pivot', () => {
    const skeleton = new Skeleton(new SkeletonData(armRig(), { regions }));
    const sprite = skeleton.children.filter((child): child is Sprite => child instanceof Sprite)[1]!;

    skeleton.bone('upper').rotation = 90;
    skeleton.updatePose();

    const m = sprite.getTransform();
    // The arm image's center sits 25 px along the rotated upper bone.
    close(m.a * 15 + m.b * 5 + m.x, 10);
    close(m.c * 15 + m.d * 5 + m.y, -25);
  });

  test('keeps sprites correct under non-uniform scale and mirroring', () => {
    const skeleton = new Skeleton(new SkeletonData(armRig(), { regions }));
    const sprite = skeleton.children.filter((child): child is Sprite => child instanceof Sprite)[1]!;

    skeleton.bone('root').scaleX = -2;
    skeleton.bone('upper').rotation = 30;
    skeleton.updatePose();

    const m = sprite.getTransform();
    const expected = { x: 0, y: 0 };

    skeleton.bone('upper').toSkeleton(25, 0, expected);
    close(m.a * 15 + m.b * 5 + m.x, expected.x);
    close(m.c * 15 + m.d * 5 + m.y, expected.y);
  });

  test('instances of one rig pose independently', () => {
    const data = new SkeletonData(armRig(), { regions });
    const first = new Skeleton(data);
    const second = new Skeleton(data);

    first.bone('upper').rotation = 45;
    first.updatePose();
    second.updatePose();
    close(second.bone('lower').skeletonX, 60);
    expect(first.bone('lower').skeletonX).not.toBeCloseTo(60);
  });

  test('slots switch attachments, skins and visibility', () => {
    const skeleton = new Skeleton(new SkeletonData(armRig(), { regions }));
    const weapon = skeleton.slot('weapon');

    expect(weapon.attachment).toBeNull();
    weapon.setAttachment('sword');
    expect(weapon.attachmentName).toBe('sword');
    expect(() => weapon.setAttachment('axe')).toThrow(/no attachment "axe"/);

    skeleton.skin = 'gold';
    expect(skeleton.slot('arm').attachment?.type === 'region' && skeleton.slot('arm').attachment).toMatchObject({ region: regions.sword });
    expect(() => {
      skeleton.skin = 'silver';
    }).toThrow(/no skin "silver"/);
  });

  test('slot colors tint the rendered sprite through the engine Color contract', () => {
    const data = new SkeletonData(
      {
        bones: [{ name: 'root' }],
        slots: [{ name: 'body', bone: 'root', attachment: 'body', color: 0xff8040, alpha: 0.5 }],
        skins: { default: { body: { body: {} } } },
      },
      { regions },
    );
    const skeleton = new Skeleton(data);
    const sprite = skeleton.children.find((child): child is Sprite => child instanceof Sprite)!;

    expect([sprite.tint.r, sprite.tint.g, sprite.tint.b, sprite.tint.a]).toEqual([255, 128, 64, 0.5]);
    skeleton.slot('body').red = 10;
    skeleton.updatePose();
    expect(sprite.tint.r).toBe(10);
  });

  test('box attachments report their polygon in skeleton space', () => {
    const skeleton = new Skeleton(new SkeletonData(armRig(), { regions }));

    skeleton.slot('weapon').setAttachment('hitbox');
    skeleton.updatePose();

    expect(skeleton.getBoxPolygon('weapon')).toEqual([100, -4, 160, -4, 160, 4, 100, 4]);
    skeleton.slot('weapon').visible = false;
    expect(skeleton.getBoxPolygon('weapon')).toBeNull();
  });

  test('sockets follow the evaluated pose and can drop their scale', () => {
    const skeleton = new Skeleton(new SkeletonData(armRig(), { regions }));
    const effect = new Sprite(null);
    const socket = skeleton.attach('hand', effect, { x: 5, inheritScale: false });

    skeleton.bone('root').scaleX = 3;
    skeleton.bone('upper').rotation = 90;
    skeleton.updatePose();

    expect(effect.parent).toBe(socket);
    // scaleX stretches the root's x axis only; the raised arm runs along y.
    close(socket.x, 30);
    close(socket.y, -(50 + 40 + 5));
    close(socket.scale.x, 1);
    close(socket.rotation, 90);
  });

  test('removing a socket leaves the rest of the skeleton animating', () => {
    const data = new SkeletonData(armRig(), { regions });
    const skeleton = new Skeleton(data);
    const anim = skeleton.animate({
      states: {
        swing: new AnimationClip({
          loop: true,
          tracks: {
            'upper/rotation': [
              [0, 0],
              [1, 90],
            ],
          },
        }),
      },
    });
    const first = skeleton.attach('hand');
    const second = skeleton.attach('lower');

    anim.update(0.5);
    first.destroy();
    anim.update(0.25);
    expect(skeleton.sockets).toEqual([second]);
    close(skeleton.bone('upper').rotation, 67.5);
    close(second.rotation, 67.5);
  });

  test('controllers drive bone and slot channels and events see the finished pose', () => {
    const data = new SkeletonData(
      armRig({
        animations: {
          slash: {
            duration: 1,
            tracks: {
              'upper/rotation': [
                [0, 0],
                [1, 90],
              ],
              'weapon/attachment': [
                [0, null],
                [0.5, 'sword'],
              ],
              'weapon/order': [
                [0, 0],
                [0.5, 9],
              ],
            },
            events: [{ time: 0.5, name: 'hit' }],
          },
        },
      }),
      { regions },
    );
    const skeleton = new Skeleton(data);
    const tip = skeleton.attach('hand');
    const anim = skeleton.animate({ states: { idle: new AnimationClip({ loop: true }), slash: data.animation('slash') } });
    const seen: number[] = [];

    anim.onEvent.add(() => seen.push(tip.x, tip.y));
    anim.update(0);
    anim.play('slash');
    anim.update(0.6);

    expect(skeleton.slot('weapon').attachmentName).toBe('sword');
    expect(skeleton.slot('weapon').order).toBe(9);
    const expected = skeleton.bone('hand');
    close(seen[0]!, expected.skeletonX);
    close(seen[1]!, expected.skeletonY);
    close(skeleton.bone('upper').rotation, 54);
  });

  test('onPose adjustments run after animation and before constraints', () => {
    const data = new SkeletonData(armRig({ animations: { aim: { loop: true, tracks: { 'upper/rotation': [[0, 10]] } } } }), { regions });
    const skeleton = new Skeleton(data);
    const anim = skeleton.animate({ states: { aim: data.animation('aim') } });

    skeleton.onPose.add(target => {
      target.bone('upper').rotation += 5;
    });
    anim.update(0.1);
    anim.update(0.1);
    close(skeleton.bone('upper').rotation, 15);
  });
});

describe('constraints', () => {
  const ikRig = (bend: 1 | -1 = 1): SkeletonData =>
    new SkeletonData(armRig({ constraints: [{ type: 'ik', name: 'reach', bones: ['upper', 'lower'], target: 'target', bend }] }), {
      regions,
    });

  const tip = (skeleton: Skeleton): { x: number; y: number } => skeleton.bone('lower').toSkeleton(40, 0, { x: 0, y: 0 });

  test('two-bone IK places the tip on a reachable target', () => {
    const skeleton = new Skeleton(ikRig());
    const end = tip(skeleton);

    close(end.x, 60, 4);
    close(end.y, 30, 4);
  });

  test('bend picks the side of the elbow', () => {
    const up = new Skeleton(ikRig(1));
    const down = new Skeleton(ikRig(-1));

    expect(Math.sign(up.bone('lower').skeletonY - 15)).not.toBe(Math.sign(down.bone('lower').skeletonY - 15));
    close(tip(down).x, 60, 4);
    close(tip(down).y, 30, 4);
  });

  test('an unreachable target straightens the limb toward it', () => {
    const skeleton = new Skeleton(ikRig());

    skeleton.bone('target').x = 500;
    skeleton.bone('target').y = 0;
    skeleton.updatePose();
    close(skeleton.bone('lower').skeletonY, 0, 4);
    close(tip(skeleton).x, 100, 4);
  });

  test('mix blends between the animated pose and the solution', () => {
    const skeleton = new Skeleton(ikRig());
    const ik = skeleton.constraint<IkConstraint>('reach')!;

    ik.mix = 0;
    skeleton.setToSetupPose();
    ik.mix = 0;
    skeleton.updatePose();
    close(tip(skeleton).x, 100);
    close(tip(skeleton).y, 0);
  });

  const chainRig = (fixedRoot: boolean): SkeletonData =>
    new SkeletonData({
      bones: [
        { name: 'root' },
        { name: 's0', parent: 'root', length: 20 },
        { name: 's1', parent: 's0', x: 20, length: 20 },
        { name: 's2', parent: 's1', x: 20, length: 20 },
        { name: 's3', parent: 's2', x: 20, length: 20 },
        { name: 'goal', parent: 'root', x: 30, y: 40 },
      ],
      constraints: [{ type: 'chain', name: 'tentacle', bones: ['s0', 's1', 's2', 's3'], target: 'goal', fixedRoot, iterations: 32 }],
    });

  test('a fixed-root chain reaches a target within its length and keeps segment lengths', () => {
    const skeleton = new Skeleton(chainRig(true));
    const end = skeleton.bone('s3').toSkeleton(20, 0, { x: 0, y: 0 });

    close(end.x, 30, 1);
    close(end.y, 40, 1);
    close(skeleton.bone('s0').skeletonX, 0);
    close(
      Math.hypot(
        skeleton.bone('s2').skeletonX - skeleton.bone('s1').skeletonX,
        skeleton.bone('s2').skeletonY - skeleton.bone('s1').skeletonY,
      ),
      20,
      4,
    );
  });

  test('a free-root chain trails behind its tip', () => {
    const skeleton = new Skeleton(chainRig(false));

    skeleton.bone('goal').x = 300;
    skeleton.bone('goal').y = 0;
    skeleton.updatePose();

    const end = skeleton.bone('s3').toSkeleton(20, 0, { x: 0, y: 0 });

    close(end.x, 300, 4);
    close(end.y, 0, 4);

    // The body trails from where the previous update left it, segment lengths intact.
    const bones = ['s0', 's1', 's2', 's3'].map(name => skeleton.bone(name));

    for (let i = 1; i < bones.length; i++) {
      close(Math.hypot(bones[i]!.skeletonX - bones[i - 1]!.skeletonX, bones[i]!.skeletonY - bones[i - 1]!.skeletonY), 20, 4);
    }

    close(Math.hypot(end.x - bones[3]!.skeletonX, end.y - bones[3]!.skeletonY), 20, 4);
    expect(skeleton.constraint<ChainConstraint>('tentacle')!.fixedRoot).toBe(false);
  });
});

describe('weighted meshes', () => {
  const meshRig = (): SkeletonData =>
    new SkeletonData(
      {
        bones: [{ name: 'root' }, { name: 'tail', parent: 'root', x: 100 }],
        slots: [{ name: 'body', bone: 'root', attachment: 'skin' }],
        skins: {
          default: {
            body: {
              skin: {
                type: 'mesh',
                vertices: [0, 0, 100, 0, 200, 0, 100, 50],
                uvs: [0, 0, 0.5, 0, 1, 0, 0.5, 1],
                triangles: [0, 1, 3, 1, 2, 3],
                weights: [
                  [['root', 1]],
                  [
                    ['root', 0.5],
                    ['tail', 0.5],
                  ],
                  [['tail', 1]],
                  [
                    ['root', 2],
                    ['tail', 2],
                  ],
                ],
              },
            },
          },
        },
      },
      { regions },
    );

  test('blends bone transforms per vertex', () => {
    const skeleton = new Skeleton(meshRig());
    const mesh = skeleton.children.find(child => 'vertices' in child) as unknown as { vertices: Float32Array };

    expect(Array.from(mesh.vertices)).toEqual([0, 0, 100, 0, 200, 0, 100, 50]);

    skeleton.bone('tail').rotation = 90;
    skeleton.updatePose();

    const v = mesh.vertices;
    // Full tail influence: (200, 0) rotates about the tail origin to (100, -100).
    close(v[4]!, 100, 4);
    close(v[5]!, -100, 4);
    // Half influence: halfway between the rigid and the rotated position.
    close(v[2]!, 100, 4);
    close(v[3]!, 0, 4);
    close(v[6]!, (100 + 150) / 2, 4);
    close(v[7]!, (50 + 0) / 2, 4);
  });
});

test('scene queries cross retained groups without changing local rendering or pose coordinates', () => {
  const group = new RetainedContainer().setPosition(100, 0);
  const rig = new Skeleton(new SkeletonData({ bones: [{ name: 'root' }] })).setPosition(10, 0);
  group.addChild(rig);
  const point = { x: 0, y: 0 };
  expect(rig.getGlobalTransform().x).toBe(10);
  expect(rig.skeletonToGlobal(0, 0, point)).toBe(point);
  expect(point.x).toBe(110);
  expect(rig.globalToSkeleton(110, 0, point)).toBe(point);
  expect(point.x).toBe(0);
  const bone = rig.bone('root');
  expect(bone.toGlobal(2, 0, point).x).toBe(112);
  expect(bone.toSkeleton(2, 0, point).x).toBe(2);
  bone.setGlobalPosition(113, 0);
  expect(bone.x).toBe(3);
  group.setPosition(130, 0);
  expect(rig.skeletonToGlobal(0, 0, point).x).toBe(140);
  new Container().setPosition(100, 0).addChild(rig);
  expect(rig.skeletonToGlobal(0, 0, point).x).toBe(110);
  const outer = new RetainedContainer().setPosition(100, 40).setScale(2, -3);
  outer.addChild(group.setPosition(5, 2));
  group.addChild(rig);
  expect(rig.skeletonToGlobal(2, 1, point)).toEqual({ x: 134, y: 31 });
  expect(rig.globalToSkeleton(134, 31, point)).toEqual({ x: 2, y: 1 });
  outer.setScale(0, 1);
  expect(rig.globalToSkeleton(134, 31, point)).toEqual({ x: 0, y: 0 });
  outer.setScale(1);
  rig.setScale(0, 1);
  expect(rig.globalToSkeleton(134, 31, point)).toEqual({ x: 0, y: 0 });
});
