import { AnimationClip } from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { type Mesh, Texture } from '@codexo/exojs/rendering';

import { convertSpineSkeleton } from '../../../src/importers/spine/index';
import { Skeleton, SkeletonData, type SkeletonDefinition, SkeletonFormatError } from '../../../src/skeleton/index';

const inherit = 'noRotationOrReflection';

describe('rotation-free stretch at the scale boundary', () => {
  // At a quarter turn the two stretch factors exchange axes. Only the
  // origin follows the signed parent frame, including the parent offset.
  test.each([
    [2, -3],
    [-2, 3],
    [-2, -3],
    [0, -3],
    [-2, 0],
    [0, 0],
    [-1e-7, 3],
    [1e-7, -1e-7],
  ])('quarter turn at scales (%d, %d)', (sx, sy) => {
    const data = new SkeletonData({
      bones: [
        { name: 'base', x: 8, y: 5, rotation: 90, scaleX: sx, scaleY: sy },
        { name: 'tool', parent: 'base', x: 3, y: 2, inherit, scaleX: -2 },
      ],
    });
    const rig = new Skeleton(data);
    const socket = rig.attach('tool', null, { x: 2, y: 4 });
    const x = 8 + 2 * sy;
    const y = 5 - 3 * sx;

    expect(data.setupWorld[6]).toBeCloseTo(-2 * Math.abs(sy), 12);
    expect(data.setupWorld[9]).toBeCloseTo(Math.abs(sx), 12);
    expect(socket.x).toBeCloseTo(x - 4 * Math.abs(sy), 12);
    expect(socket.y).toBeCloseTo(y + 4 * Math.abs(sx), 12);
    rig.destroy();
  });

  test.each([4, 128])('a quarter turn below a collapsed ancestor preserves the remaining axis at scale %d', scaleX => {
    const data = new SkeletonData({
      bones: [
        { name: 'base', scaleX: -3, scaleY: 0 },
        { name: 'pivot', parent: 'base', rotation: 90, scaleX },
        { name: 'tool', parent: 'pivot', inherit },
      ],
    });

    expect(data.setupWorld[12]).toBeCloseTo(3, 12);
    expect(data.setupWorld[15]).toBeCloseTo(0, 12);
  });

  test('IK projects onto the surviving direction and respects the tool mirror', () => {
    const rig = new Skeleton(
      new SkeletonData({
        bones: [
          { name: 'root' },
          { name: 'frame', parent: 'root', scaleX: 0, scaleY: -2 },
          { name: 'tool', parent: 'frame', inherit, scaleX: -1 },
          { name: 'goal', parent: 'root', x: 3, y: -4 },
        ],
        constraints: [{ type: 'ik', name: 'aim', bones: ['tool'], target: 'goal' }],
      }),
    );
    expect(rig.bone('tool').toSkeleton(1, 0, { x: 0, y: 0 }).y).toBeCloseTo(-2, 10);
    rig.destroy();
  });

  test.each([45, -135])('a perpendicular target gives no IK direction at %d degrees', rotation => {
    const rig = new Skeleton(
      new SkeletonData({
        bones: [
          { name: 'root' },
          { name: 'frame', parent: 'root', rotation, scaleX: 0, scaleY: 2 },
          { name: 'tool', parent: 'frame', inherit },
          { name: 'goal', parent: 'root', x: 3, y: -3 },
        ],
        constraints: [{ type: 'ik', name: 'aim', bones: ['tool'], target: 'goal' }],
      }),
    );
    // With no reachable component the solver should keep the authored pose.
    expect(rig.bone('tool').toSkeleton(1, 0, { x: 0, y: 0 }).y).toBeCloseTo(1, 10);
    rig.destroy();
  });

  test('a tiny invertible parent still lets IK aim along its short axis', () => {
    const rig = new Skeleton(
      new SkeletonData({
        bones: [
          { name: 'root' },
          { name: 'frame', parent: 'root', scaleX: -1e-7, scaleY: 2 },
          { name: 'tool', parent: 'frame', inherit },
          { name: 'goal', parent: 'root', x: 3, y: -4 },
        ],
        constraints: [{ type: 'ik', name: 'aim', bones: ['tool'], target: 'goal' }],
      }),
    );
    expect(rig.bone('tool').skeletonRotation).toBeCloseTo(53.130102354, 5);
    rig.destroy();
  });

  test('weighted bind and shape keep the surviving axis when a reflected frame opens up', () => {
    const definition: SkeletonDefinition = {
      format: 'exojs-skeleton',
      version: 1,
      bones: [
        { name: 'root' },
        { name: 'frame', parent: 'root', x: 10, y: 6, scaleX: 0, scaleY: -2 },
        { name: 'tool', parent: 'frame', x: 2, y: 1, inherit },
      ],
      slots: [{ name: 'panel', bone: 'root', attachment: 'panel' }],
      skins: {
        default: {
          panel: {
            panel: {
              type: 'mesh',
              vertices: [10, 8, 10, 6, 10, 4],
              uvs: [0, 0, 1, 0, 0, 1],
              triangles: [0, 1, 2],
              weights: [
                [['tool', 1]],
                [
                  ['tool', 1],
                  ['root', 1],
                ],
                [['tool', 1]],
              ],
              shapes: { lift: [0, 2, 0, 0, 0, 0] },
            },
          },
        },
      },
    };
    const rig = new Skeleton(
      new SkeletonData(definition, { regions: { panel: { texture: new Texture(), frame: new Rectangle(0, 0, 8, 8) } } }),
    );
    const mesh = rig.children[0] as Mesh;
    const socket = rig.attach('tool', null, { y: 2 });

    expect([...mesh.vertices]).toEqual([10, 8, 10, 6, 10, 4]);
    expect([socket.x, socket.y]).toEqual([10, 8]);
    const clip = new AnimationClip({
      duration: 1,
      tracks: {
        'frame/x': [
          [0, 10],
          [1, 12],
        ],
        'frame/scaleX': [
          [0, 0],
          [1, -3],
        ],
        'frame/scaleY': [
          [0, -2],
          [1, 4],
        ],
        'panel/shape:lift': [
          [0, 0],
          [1, 1],
        ],
      },
    });
    rig.animate({ states: { open: clip } }).update(1);
    // New origin (6,10), stretch (3,4). The middle point blends
    // (6,14) with (10,6). The shape adds one local unit along y.
    expect([...mesh.vertices]).toEqual([6, 22, 8, 10, 6, 10]);
    expect([socket.x, socket.y]).toEqual([6, 18]);
    rig.destroy();
  });

  test.each([0, 0.01])('aligned local axes do not amplify a collapsed bind or shape at scale %d', scaleY => {
    const data = new SkeletonData(
      {
        bones: [
          { name: 'frame', rotation: 36, scaleX: 0, scaleY: -2 },
          { name: 'tool', parent: 'frame', rotation: 36, scaleY, inherit },
        ],
        slots: [{ name: 'panel', bone: 'tool', attachment: 'panel' }],
        skins: {
          default: {
            panel: {
              panel: {
                type: 'mesh',
                vertices: [5, 7, 0, 0, 0, 0],
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                weights: [[['tool', 1]], [['tool', 1]], [['tool', 1]]],
                shapes: { shift: [0, 0, 5, 7, 0, 0] },
              },
            },
          },
        },
      },
      { regions: { panel: { texture: new Texture(), frame: new Rectangle(0, 0, 8, 8) } } },
    );
    const rig = new Skeleton(data);
    rig.bone('frame').scaleX = 1;
    rig.slot('panel').setShapeWeight('shift', 1);
    rig.updatePose();
    const mesh = rig.children[0] as Mesh;
    // Both offsets project onto the frame's surviving Y axis. Opening X cannot restore a lost component.
    const x = Math.sin(Math.PI / 5);
    const y = Math.cos(Math.PI / 5);
    const length = scaleY === 0 ? 0 : 5 * x + 7 * y;

    for (const i of [0, 2]) {
      expect(mesh.vertices[i]).toBeCloseTo(x * length, 5);
      expect(mesh.vertices[i + 1]).toBeCloseTo(y * length, 5);
    }

    rig.destroy();
  });

  test('a rotated and scaled child retains a rank-one bind despite determinant roundoff', () => {
    // Project the rotated local point (7,10) onto the reflected parent's
    // surviving line. A second rotation makes the computed determinant nonzero.
    const expected = [15.529890194972374, 23.913933803125573];
    const data = new SkeletonData(
      {
        bones: [
          { name: 'frame', rotation: 33, scaleX: 0, scaleY: -2 },
          { name: 'tool', parent: 'frame', rotation: 24, scaleX: 4, inherit },
        ],
        slots: [{ name: 'panel', bone: 'tool', attachment: 'panel' }],
        skins: {
          default: {
            panel: {
              panel: {
                type: 'mesh',
                vertices: [...expected, 0, 0, 0, 0],
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                weights: [[['tool', 1]], [['tool', 1]], [['tool', 1]]],
              },
            },
          },
        },
      },
      { regions: { panel: { texture: new Texture(), frame: new Rectangle(0, 0, 8, 8) } } },
    );
    const rig = new Skeleton(data);
    const mesh = rig.children[0] as Mesh;

    expect(mesh.vertices[0]).toBeCloseTo(expected[0]!, 5);
    expect(mesh.vertices[1]).toBeCloseTo(expected[1]!, 5);
    rig.destroy();
  });

  test.each(['transform', 'inherit'])('a converted %s survives a v1 JSON round trip and a rotated rank-one bind', field => {
    const { definition, warnings } = convertSpineSkeleton({
      skeleton: { spine: field === 'transform' ? '3.8.55' : '4.2.22' },
      bones: [
        { name: 'root', rotation: 45, scaleX: 0, scaleY: -2 },
        { name: 'blade', parent: 'root', [field]: inherit },
      ],
      slots: [{ name: 'surface', bone: 'blade', attachment: 'surface' }],
      skins: [
        {
          name: 'default',
          attachments: {
            surface: {
              surface: {
                type: 'mesh',
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                vertices: [1, 1, 2, -2, 1, 1, 1, 1, -1, 1, 1, 1, 0, 0, 1],
              },
            },
          },
        },
      ],
    });
    const doc = JSON.parse(JSON.stringify(definition)) as SkeletonDefinition;
    expect(doc.version).toBe(1);
    expect(doc.bones[1]!.inherit).toBe(inherit);
    expect(warnings).toEqual([]);
    const rig = new Skeleton(new SkeletonData(doc, { regions: { surface: { texture: new Texture(), frame: new Rectangle(0, 0, 8, 8) } } }));
    const mesh = rig.children[0] as Mesh;

    // In y-down coordinates the surviving diagonal maps (x,y) to (x+y,x+y).
    expect([...mesh.vertices]).toEqual([4, 4, 2, 2, 0, 0]);
    rig.bone('root').scaleX = 2;
    rig.updatePose();
    expect([...mesh.vertices]).toEqual([4, 4, 2, 2, 0, 0]);
    expect(() => new SkeletonData({ ...doc, version: 2 } as unknown as SkeletonDefinition)).toThrow(SkeletonFormatError);
    rig.destroy();
  });
});
