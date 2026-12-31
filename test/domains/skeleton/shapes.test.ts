import { AnimationClip } from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { Texture } from '@codexo/exojs/rendering';

import { Skeleton, SkeletonData, type SkeletonDefinition, SkeletonFormatError } from '../../../src/skeleton/index';

const texture = new Texture();
const regions = { face: { texture, frame: new Rectangle(0, 0, 10, 10) } };

const rig = (extra: Partial<SkeletonDefinition> = {}): SkeletonDefinition => ({
  bones: [{ name: 'root' }, { name: 'head', parent: 'root', x: 100 }, { name: 'jaw', parent: 'head', x: 10 }],
  slots: [
    { name: 'face', bone: 'head', attachment: 'face' },
    { name: 'skin', bone: 'root', attachment: 'skin' },
  ],
  skins: {
    default: {
      face: {
        face: {
          type: 'mesh',
          region: 'face',
          vertices: [0, 0, 10, 0, 0, 10],
          uvs: [0, 0, 1, 0, 0, 1],
          triangles: [0, 1, 2],
          shapes: { smile: [0, 2, 0, -2, 4, 0], blink: [1, 1, 1, 1, 1, 1] },
        },
        plain: { type: 'mesh', region: 'face', vertices: [0, 0, 20, 0, 0, 20], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2] },
      },
      skin: {
        skin: {
          type: 'mesh',
          region: 'face',
          vertices: [100, 0, 110, 0, 110, 10],
          uvs: [0, 0, 1, 0, 0, 1],
          triangles: [0, 1, 2],
          weights: [
            [['head', 1]],
            [['jaw', 1]],
            [
              ['head', 0.5],
              ['jaw', 0.5],
            ],
          ],
          shapes: { bulge: [0, -5, 0, -5, 2, 2] },
        },
      },
    },
  },
  ...extra,
});

const meshes = (skeleton: Skeleton): Float32Array[] =>
  skeleton.children.filter(child => 'vertices' in child).map(child => (child as unknown as { vertices: Float32Array }).vertices);
const rounded = (values: Float32Array): number[] => Array.from(values, value => Math.round(value * 1e4) / 1e4 + 0);

describe('mesh shapes', () => {
  test('a rigid mesh shows its setup geometry plus every weighted offset in its bone space', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));
    const face = skeleton.slot('face');

    expect(face.data.shapes).toEqual(['smile', 'blink']);
    expect(rounded(meshes(skeleton)[0]!)).toEqual([100, 0, 110, 0, 100, 10]);

    face.setShapeWeight('smile', 1).setShapeWeight('blink', 0.5);
    skeleton.bone('head').rotation = 90;
    skeleton.updatePose();

    // Local (0.5, 2.5), (10.5, -1.5), (4.5, 10.5) turned 90 degrees counter-clockwise on screen: (x, y) -> (y, -x).
    expect(rounded(meshes(skeleton)[0]!)).toEqual([102.5, -0.5, 98.5, -10.5, 110.5, -4.5]);
    skeleton.destroy();
  });

  test('a weighted mesh applies setup-space offsets that then follow the influencing bones', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));
    const slot = skeleton.slot('skin');

    slot.setShapeWeight('bulge', 1);
    skeleton.updatePose();
    expect(rounded(meshes(skeleton)[1]!)).toEqual([100, -5, 110, -5, 112, 12]);

    skeleton.bone('jaw').rotation = 90;
    skeleton.updatePose();
    // Vertex 1 is fully on the jaw (origin 110, 0): its setup-space offset (0, -5) turns with it to (-5, 0).
    const [, , x1, y1] = rounded(meshes(skeleton)[1]!);

    expect([x1, y1]).toEqual([105, 0]);
    skeleton.destroy();
  });

  test('repeated poses recompute from the setup geometry instead of accumulating', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));

    skeleton.slot('face').setShapeWeight('smile', 1);

    for (let i = 0; i < 5; i++) {
      skeleton.updatePose();
    }

    expect(rounded(meshes(skeleton)[0]!)).toEqual([100, 2, 110, -2, 104, 10]);

    skeleton.slot('face').setShapeWeight('smile', 0);
    skeleton.updatePose();
    expect(rounded(meshes(skeleton)[0]!)).toEqual([100, 0, 110, 0, 100, 10]);
    skeleton.destroy();
  });

  test('animations weight shapes, cross-fade linearly and release them back to setup', () => {
    const data = new SkeletonData(
      rig({
        animations: {
          smile: { duration: 1, tracks: { 'face/shape:smile': [[0, 1]] } },
          idle: { duration: 1, tracks: { 'head/x': [[0, 100]] } },
        },
      }),
      { regions },
    );
    const skeleton = new Skeleton(data);
    const controller = skeleton.animate({ states: { smile: data.animation('smile'), idle: data.animation('idle') }, fade: 1 });

    controller.update(0);
    expect(skeleton.slot('face').shapeWeight('smile')).toBe(1);

    controller.play('idle');
    controller.update(0.5);
    expect(skeleton.slot('face').shapeWeight('smile')).toBeCloseTo(0.5, 9);
    expect(rounded(meshes(skeleton)[0]!)).toEqual([100, 1, 110, -1, 102, 10]);

    controller.update(1);
    expect(skeleton.slot('face').shapeWeight('smile')).toBe(0);
    expect(rounded(meshes(skeleton)[0]!)).toEqual([100, 0, 110, 0, 100, 10]);
    skeleton.destroy();
  });

  test('an additive layer adds shape weights to the base layer', () => {
    const data = new SkeletonData(
      rig({
        animations: {
          base: { duration: 1, tracks: { 'face/shape:blink': [[0, 0.25]] } },
          extra: { duration: 1, tracks: { 'face/shape:blink': [[0, 0.5]] } },
        },
      }),
      { regions },
    );
    const skeleton = new Skeleton(data);
    const controller = skeleton.animate({
      states: { base: data.animation('base') },
      layers: { overlay: { states: { extra: data.animation('extra') }, blend: 'additive', initial: 'extra' } },
    });

    controller.update(0);
    expect(skeleton.slot('face').shapeWeight('blink')).toBeCloseTo(0.75, 9);
    skeleton.destroy();
  });

  test('a weight applies only to the shown attachment that defines the shape', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));
    const face = skeleton.slot('face');

    face.setShapeWeight('smile', 1).setAttachment('plain');
    skeleton.updatePose();
    expect(rounded(meshes(skeleton).find(vertices => vertices.length === 6 && vertices[2] === 120)!)).toEqual([100, 0, 120, 0, 100, 20]);

    face.setAttachment('face');
    skeleton.updatePose();
    expect(rounded(meshes(skeleton)[0]!)).toEqual([100, 2, 110, -2, 104, 10]);

    face.setToSetupPose();
    expect(face.shapeWeight('smile')).toBe(0);
    skeleton.destroy();
  });

  test('rejects malformed shapes and unknown names', () => {
    const withShapes = (shapes: unknown): SkeletonDefinition =>
      rig({
        skins: {
          default: {
            face: {
              face: {
                type: 'mesh',
                region: 'face',
                vertices: [0, 0, 1, 0, 0, 1],
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                shapes,
              } as never,
            },
          },
        },
        slots: [{ name: 'face', bone: 'head', attachment: 'face' }],
      });

    expect(() => new SkeletonData(withShapes({ smile: [0, 0] }), { regions })).toThrow(SkeletonFormatError);
    expect(() => new SkeletonData(withShapes({ smile: [0, 0, 0, 0, 0, Number.NaN] }), { regions })).toThrow(SkeletonFormatError);
    expect(() => new SkeletonData(withShapes([1, 2]), { regions })).toThrow(/shapes/);

    expect(
      () => new SkeletonData(rig({ animations: { bad: { duration: 1, tracks: { 'face/shape:frown': [[0, 1]] } } } }), { regions }),
    ).toThrow(/shape:<name>/);

    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));

    expect(() => skeleton.slot('face').setShapeWeight('frown', 1)).toThrow(/no mesh shape "frown"/);
    expect(() =>
      skeleton.animate({ states: { bad: new AnimationClip({ duration: 1, tracks: { 'face/shape:frown': [[0, 1]] } }) } }).update(0),
    ).toThrow(/face\/shape:frown/);
    skeleton.destroy();
  });
});
