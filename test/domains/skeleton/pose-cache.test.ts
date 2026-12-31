import { Rectangle } from '@codexo/exojs/math';
import { Sprite, Texture } from '@codexo/exojs/rendering';

import { Skeleton, SkeletonData } from '../../../src/skeleton/index';

const texture = new Texture();
const regions = {
  small: { texture, frame: new Rectangle(0, 0, 10, 10) },
  wide: { texture, frame: new Rectangle(0, 0, 40, 10) },
  mesh: { texture, frame: new Rectangle(0, 0, 10, 10) },
};

const rig = (): SkeletonData =>
  new SkeletonData(
    {
      bones: [
        { name: 'root' },
        { name: 'arm', parent: 'root', x: 10, length: 20 },
        { name: 'hand', parent: 'arm', x: 20, length: 10 },
        { name: 'goal', parent: 'root', x: 0, y: 30 },
      ],
      slots: [{ name: 'hand', bone: 'hand', attachment: 'small' }],
      skins: {
        default: {
          hand: {
            small: { region: 'small', pivotX: 0, pivotY: 0 },
            wide: { region: 'wide', pivotX: 0, pivotY: 0 },
            mesh: { type: 'mesh', region: 'mesh', vertices: [0, 0, 10, 0, 0, 10], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2] },
          },
        },
      },
      constraints: [{ type: 'ik', name: 'reach', bones: ['arm'], target: 'goal', mix: 0 }],
    },
    { regions },
  );

const sprite = (skeleton: Skeleton): Sprite => skeleton.children.find(child => child instanceof Sprite) as Sprite;

describe('pose caches', () => {
  test('a frame size change made by the sprite itself is overwritten by an unchanged pose', () => {
    const skeleton = new Skeleton(rig());

    skeleton.updatePose();

    const node = sprite(skeleton);
    const placed = [node.x, node.y, node.scale.x, node.scale.y, node.rotation];

    // What a texture reload at another resolution does: the sprite keeps its pixel size by rescaling.
    node.setTextureFrame(new Rectangle(0, 0, 20, 20), false);
    expect(node.scale.x).not.toBe(placed[2]);
    skeleton.updatePose();

    expect([node.x, node.y, node.scale.x, node.scale.y, node.rotation]).toEqual(placed);
    skeleton.destroy();
  });

  test('a skin change that swaps a sprite texture rewrites the sprite transform', () => {
    const first = new Texture();
    const second = new Texture();
    const data = new SkeletonData(
      {
        bones: [{ name: 'root' }],
        slots: [{ name: 'panel', bone: 'root', attachment: 'panel' }],
        skins: {
          default: { panel: { panel: { region: 'a', x: 16, y: -16, width: 16, height: 16 } } },
          alternate: { panel: { panel: { region: 'b', x: 16, y: -16, width: 16, height: 16 } } },
        },
      },
      { regions: { a: { texture: first, frame: new Rectangle(2, 2, 4, 4) }, b: { texture: second, frame: new Rectangle(8, 2, 4, 4) } } },
    );
    const switched = new Skeleton(data);
    const fresh = new Skeleton(data, { skin: 'alternate' });

    switched.skin = 'alternate';
    switched.updatePose();

    const a = sprite(switched);
    const b = sprite(fresh);

    expect([a.x, a.y, a.scale.x, a.scale.y, a.rotation]).toEqual([b.x, b.y, b.scale.x, b.scale.y, b.rotation]);
    switched.destroy();
    fresh.destroy();
  });

  test('an unchanged child follows a parent changed in onPose, by a constraint, and back', () => {
    const skeleton = new Skeleton(rig());
    const hand = skeleton.bone('hand');
    let turn = 90;

    skeleton.onPose.add(s => {
      s.bone('arm').rotation = turn;
    });
    skeleton.updatePose();
    expect(hand.skeletonX).toBeCloseTo(10, 9);
    expect(hand.skeletonY).toBeCloseTo(-20, 9);

    turn = 0;
    skeleton.updatePose();
    expect(hand.skeletonX).toBeCloseTo(30, 9);
    expect(hand.skeletonY).toBeCloseTo(0, 9);

    // The IK aims the arm down at the goal (0, 30) only through constraint updates.
    skeleton.constraint('reach')!.mix = 1;
    skeleton.updatePose();
    expect(Math.atan2(hand.skeletonY, hand.skeletonX - 10)).toBeCloseTo(Math.atan2(30, -10), 9);

    skeleton.constraint('reach')!.mix = 0;
    skeleton.updatePose();
    expect(hand.skeletonX).toBeCloseTo(30, 9);
    expect(hand.skeletonY).toBeCloseTo(0, 9);
    skeleton.destroy();
  });

  test('slot sprites follow transform, region size and color changes, and a recreated tint target', () => {
    const skeleton = new Skeleton(rig());
    const slot = skeleton.slot('hand');

    expect(sprite(skeleton).x).toBeCloseTo(30, 9);
    expect(sprite(skeleton).getLocalBounds().width).toBe(10);

    skeleton.bone('arm').rotation = 90;
    skeleton.updatePose();
    expect(sprite(skeleton).x).toBeCloseTo(10, 9);
    expect(sprite(skeleton).y).toBeCloseTo(-20, 9);

    skeleton.bone('arm').rotation = 0;
    skeleton.updatePose();
    expect(sprite(skeleton).x).toBeCloseTo(30, 9);
    expect(sprite(skeleton).y).toBeCloseTo(0, 9);

    slot.setAttachment('wide');
    skeleton.updatePose();
    expect(sprite(skeleton).getLocalBounds().width).toBe(40);
    expect(sprite(skeleton).scale.x).toBeCloseTo(1, 9);

    slot.alpha = 0.5;
    skeleton.updatePose();
    expect(sprite(skeleton).tint.a).toBeCloseTo(0.5, 6);

    slot.setAttachment('mesh');
    skeleton.updatePose();
    const mesh = skeleton.children.find(child => 'vertices' in child) as unknown as { tint: { a: number } };

    expect(mesh.tint.a).toBeCloseTo(0.5, 6);

    slot.setAttachment('small');
    slot.alpha = 1;
    skeleton.updatePose();
    expect(sprite(skeleton).tint.a).toBeCloseTo(1, 6);
    skeleton.destroy();
  });
});
