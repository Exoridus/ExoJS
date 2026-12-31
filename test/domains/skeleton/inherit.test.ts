import { AnimationClip } from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { Container, Texture } from '@codexo/exojs/rendering';

import { convertSpineSkeleton } from '../../../src/importers/spine/index';
import { type BoneDefinition, type BoneInherit, Skeleton, SkeletonData, SkeletonFormatError } from '../../../src/skeleton/index';

// Expected values come from explicit 2x2 algebra in the engine convention:
// [a, b, c, d] maps (x, y) to (a x + b y, c x + d y); rotation turns the +x
// axis to (cos, -sin), counter-clockwise on screen.
type M = [number, number, number, number];

const rad = Math.PI / 180;
const rot = (degrees: number): M => [Math.cos(degrees * rad), Math.sin(degrees * rad), -Math.sin(degrees * rad), Math.cos(degrees * rad)];
const diag = (x: number, y: number): M => [x, 0, 0, y];
const mul = (p: M, q: M): M => [p[0] * q[0] + p[1] * q[2], p[0] * q[1] + p[1] * q[3], p[2] * q[0] + p[3] * q[2], p[2] * q[1] + p[3] * q[3]];
const transpose = (m: M): M => [m[0], m[2], m[1], m[3]];
const local = (rotation: number, scaleX: number, scaleY: number): M => mul(rot(rotation), diag(scaleX, scaleY));

/** Parent stretch without rotation, shear or reflection, from the QR decomposition P = R(theta) * upper-triangular. */
const stretchOf = (p: M): M => {
  const n = Math.hypot(p[0], p[2]);
  const theta = Math.atan2(-p[2], p[0]) / rad;
  const r = rot(theta);

  return mul(mul(r, diag(n, Math.abs(p[0] * p[3] - p[1] * p[2]) / n)), transpose(r));
};

const parentChild = (parent: Partial<BoneDefinition>, child: Partial<BoneDefinition>, inherit: BoneInherit): SkeletonData =>
  new SkeletonData({
    bones: [
      { name: 'root', ...parent },
      { name: 'child', parent: 'root', x: 12, y: -7, rotation: 25, scaleX: 1.5, scaleY: 0.75, ...child, inherit },
    ],
  });

const basisOf = (skeleton: Skeleton, bone: string): { m: M; x: number; y: number } => {
  const origin = skeleton.bone(bone).toSkeleton(0, 0, { x: 0, y: 0 });
  const ax = skeleton.bone(bone).toSkeleton(1, 0, { x: 0, y: 0 });
  const ay = skeleton.bone(bone).toSkeleton(0, 1, { x: 0, y: 0 });

  return { m: [ax.x - origin.x, ay.x - origin.x, ax.y - origin.y, ay.y - origin.y], x: origin.x, y: origin.y };
};

const expectMatrix = (actual: M, expected: M): void => {
  for (let i = 0; i < 4; i++) {
    expect(Number.isFinite(actual[i])).toBe(true);
    expect(actual[i]).toBeCloseTo(expected[i]!, 9);
  }
};

const expectOrigin = (skeleton: Skeleton, parent: M, tx: number, ty: number): void => {
  const { x, y } = basisOf(skeleton, 'child');

  expect(x).toBeCloseTo(parent[0] * 12 + parent[1] * -7 + tx, 9);
  expect(y).toBeCloseTo(parent[2] * 12 + parent[3] * -7 + ty, 9);
};

const parents: Array<[string, number, number, number]> = [
  ['rotated', 30, 1, 1],
  ['uniformly scaled', 30, 2, 2],
  ['nonuniformly scaled', 90, 2, 0.5],
  ['reflected along x', -45, -1, 1],
  ['reflected along y', 120, 1.5, -1],
  ['reflected on both axes', 200, -2, -3],
];

describe('bone inheritance', () => {
  test.each(parents)('noRotationOrReflection keeps the stretch of a %s parent', (_, rotation, scaleX, scaleY) => {
    const skeleton = new Skeleton(parentChild({ x: 5, y: 3, rotation, scaleX, scaleY }, {}, 'noRotationOrReflection'));
    const parent = local(rotation, scaleX, scaleY);

    expectMatrix(basisOf(skeleton, 'child').m, mul(stretchOf(parent), local(25, 1.5, 0.75)));
    expectOrigin(skeleton, parent, 5, 3);
    // Rotation, reflection and shear are gone: the stretch is symmetric positive semi-definite.
    const stretch = stretchOf(parent);

    expect(stretch[1]).toBeCloseTo(stretch[2], 12);
    expect(stretch[0] * stretch[3] - stretch[1] * stretch[2]).toBeGreaterThanOrEqual(0);
    skeleton.destroy();
  });

  test('noRotationOrReflection drops the shear a rotated child of a nonuniform parent carries', () => {
    const data = new SkeletonData({
      bones: [
        { name: 'root', scaleX: 2, scaleY: 1 },
        { name: 'arm', parent: 'root', rotation: 35 },
        { name: 'child', parent: 'arm', x: 12, y: -7, rotation: 25, scaleX: 1.5, scaleY: 0.75, inherit: 'noRotationOrReflection' },
      ],
    });
    const skeleton = new Skeleton(data);
    const parent = mul(diag(2, 1), rot(35));

    expect(Math.abs(parent[0] * parent[1] + parent[2] * parent[3])).toBeGreaterThan(0.1);
    expectMatrix(basisOf(skeleton, 'child').m, mul(stretchOf(parent), local(25, 1.5, 0.75)));
    skeleton.destroy();
  });

  test('noRotationOrReflection is the full inheritance of a parent without rotation or reflection', () => {
    const full = new Skeleton(parentChild({ scaleX: 2, scaleY: 3 }, {}, 'all'));
    const partial = new Skeleton(parentChild({ scaleX: 2, scaleY: 3 }, {}, 'noRotationOrReflection'));

    expectMatrix(basisOf(partial, 'child').m, basisOf(full, 'child').m);
    full.destroy();
    partial.destroy();
  });

  test('noRotationOrReflection keeps the stretch along the y axis when the parent x axis collapses', () => {
    const skeleton = new Skeleton(parentChild({ rotation: 30, scaleX: 0, scaleY: 2 }, {}, 'noRotationOrReflection'));
    const r = rot(30);

    expectMatrix(basisOf(skeleton, 'child').m, mul(mul(mul(r, diag(0, 2)), transpose(r)), local(25, 1.5, 0.75)));
    skeleton.destroy();
  });

  test.each<BoneInherit>(['all', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'])(
    '%s stays finite under a zero-scale parent',
    inherit => {
      const skeleton = new Skeleton(parentChild({ x: 4, y: 9, rotation: 30, scaleX: 0, scaleY: 0 }, { rotation: 0 }, inherit));
      const { m, x, y } = basisOf(skeleton, 'child');

      expect(m.every(value => Number.isFinite(value))).toBe(true);
      expect([x, y]).toEqual([4, 9]);
      skeleton.destroy();
    },
  );

  test.each(parents)('noScale follows the direction a %s parent maps the local x axis to', (_, rotation, scaleX, scaleY) => {
    const skeleton = new Skeleton(parentChild({ x: 5, y: 3, rotation, scaleX, scaleY }, {}, 'noScale'));
    const parent = local(rotation, scaleX, scaleY);
    const direction = mul(parent, rot(25));
    const length = Math.hypot(direction[0], direction[2]);
    const ux = direction[0] / length;
    const uy = direction[2] / length;
    const side = parent[0] * parent[3] - parent[1] * parent[2] < 0 ? -1 : 1;
    const m = basisOf(skeleton, 'child').m;

    expectMatrix(m, [1.5 * ux, -0.75 * side * uy, 1.5 * uy, 0.75 * side * ux]);
    expectOrigin(skeleton, parent, 5, 3);
    skeleton.destroy();
  });

  test('noScale is the full inheritance of a parent without scale, including its reflection', () => {
    const full = new Skeleton(parentChild({ rotation: 70, scaleX: 1, scaleY: -1 }, {}, 'all'));
    const noScale = new Skeleton(parentChild({ rotation: 70, scaleX: 1, scaleY: -1 }, {}, 'noScale'));
    const noReflection = new Skeleton(parentChild({ rotation: 70, scaleX: 1, scaleY: -1 }, {}, 'noScaleOrReflection'));
    const expected = basisOf(full, 'child').m;
    const m = basisOf(noReflection, 'child').m;

    expectMatrix(basisOf(noScale, 'child').m, expected);
    // Same x axis, y axis on the unreflected side.
    expect([m[0], m[2]]).toEqual([expect.closeTo(expected[0], 9), expect.closeTo(expected[2], 9)]);
    expect([m[1], m[3]]).toEqual([expect.closeTo(-expected[1], 9), expect.closeTo(-expected[3], 9)]);
    expect(m[0] * m[3] - m[1] * m[2]).toBeGreaterThan(0);
    full.destroy();
    noScale.destroy();
    noReflection.destroy();
  });

  test('full and translation-only inheritance are unchanged', () => {
    const parent = local(40, 2, -0.5);
    const full = new Skeleton(parentChild({ x: 5, y: 3, rotation: 40, scaleX: 2, scaleY: -0.5 }, {}, 'all'));
    const translation = new Skeleton(parentChild({ x: 5, y: 3, rotation: 40, scaleX: 2, scaleY: -0.5 }, {}, 'translation'));

    expectMatrix(basisOf(full, 'child').m, mul(parent, local(25, 1.5, 0.75)));
    expectMatrix(basisOf(translation, 'child').m, local(25, 1.5, 0.75));
    expectOrigin(full, parent, 5, 3);
    expectOrigin(translation, parent, 5, 3);
    full.destroy();
    translation.destroy();
  });

  test.each<BoneInherit>(['all', 'translation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'])(
    '%s evaluates the setup pose like the runtime',
    inherit => {
      const data = new SkeletonData({
        bones: [
          { name: 'root', x: 3, rotation: -20, scaleX: 1.25, scaleY: -2 },
          { name: 'arm', parent: 'root', x: 8, rotation: 50, scaleX: 0.5 },
          { name: 'child', parent: 'arm', x: 6, y: 2, rotation: 15, scaleX: 1.1, inherit },
          { name: 'tip', parent: 'child', x: 4, rotation: 5 },
        ],
      });
      const skeleton = new Skeleton(data);

      skeleton.bone('root').rotation = 0;
      skeleton.updatePose();
      skeleton.bone('root').rotation = -20;
      skeleton.updatePose();

      for (const name of ['child', 'tip']) {
        const index = data.findBone(name)!.index * 6;
        const { m, x, y } = basisOf(skeleton, name);

        expectMatrix(m, [data.setupWorld[index]!, data.setupWorld[index + 1]!, data.setupWorld[index + 2]!, data.setupWorld[index + 3]!]);
        expect(x).toBeCloseTo(data.setupWorld[index + 4]!, 9);
        expect(y).toBeCloseTo(data.setupWorld[index + 5]!, 9);
      }

      skeleton.destroy();
    },
  );

  test('an animated parent turns and scales a noRotationOrReflection child consistently with its setup pose', () => {
    const data = new SkeletonData({
      bones: [
        { name: 'leg', rotation: 0 },
        { name: 'foot', parent: 'leg', x: 20, rotation: 10, inherit: 'noRotationOrReflection' },
      ],
    });
    const skeleton = new Skeleton(data);
    const clip = new AnimationClip({
      duration: 1,
      tracks: {
        'leg/rotation': [
          [0, 0],
          [1, 80],
        ],
        'leg/scaleX': [
          [0, 1],
          [1, 2],
        ],
        'leg/scaleY': [
          [0, 1],
          [1, 2],
        ],
      },
    });
    const controller = skeleton.animate({ states: { walk: clip } });

    controller.update(1);
    expect(skeleton.bone('foot').skeletonRotation).toBeCloseTo(10, 9);
    expect(skeleton.bone('foot').skeletonScaleX).toBeCloseTo(2, 9);
    expect(skeleton.bone('foot').skeletonX).toBeCloseTo(40 * Math.cos(80 * rad), 9);
    expect(skeleton.bone('foot').skeletonY).toBeCloseTo(-40 * Math.sin(80 * rad), 9);
    skeleton.destroy();
  });

  test.each<BoneInherit>(['noRotationOrReflection', 'noScale', 'translation'])(
    'IK aims a %s bone under a rotated nonuniform parent',
    inherit => {
      const data = new SkeletonData({
        bones: [
          { name: 'root' },
          { name: 'leg', parent: 'root', rotation: 60, scaleX: 2, scaleY: 0.5 },
          { name: 'foot', parent: 'leg', x: 10, length: 10, inherit },
          { name: 'goal', parent: 'root', x: -30, y: 40 },
        ],
        constraints: [{ type: 'ik', name: 'aim', bones: ['foot'], target: 'goal' }],
      });
      const skeleton = new Skeleton(data);
      const foot = skeleton.bone('foot');
      const goal = skeleton.bone('goal');
      const tip = foot.toSkeleton(1, 0, { x: 0, y: 0 });

      expect(Math.atan2(tip.y - foot.skeletonY, tip.x - foot.skeletonX)).toBeCloseTo(
        Math.atan2(goal.skeletonY - foot.skeletonY, goal.skeletonX - foot.skeletonX),
        9,
      );
      skeleton.destroy();
    },
  );

  test.each<[BoneInherit, number]>([
    ['noScale', 0.5],
    ['noScale', -0.5],
    ['noScaleOrReflection', -0.5],
  ])('two-bone IK reaches with a %s upper bone and an off-axis lower bone (parent scaleY %d)', (inherit, scaleY) => {
    const data = new SkeletonData({
      bones: [
        { name: 'root' },
        { name: 'leg', parent: 'root', rotation: 60, scaleX: 2, scaleY },
        { name: 'upper', parent: 'leg', x: 10, inherit },
        { name: 'lower', parent: 'upper', x: 10, y: 6, length: 12 },
        { name: 'goal', parent: 'root', x: 22, y: -9.32 },
      ],
      constraints: [{ type: 'ik', name: 'limb', bones: ['upper', 'lower'], target: 'goal' }],
    });
    const skeleton = new Skeleton(data);
    const tip = skeleton.bone('lower').toSkeleton(12, 0, { x: 0, y: 0 });

    expect(tip.x).toBeCloseTo(22, 6);
    expect(tip.y).toBeCloseTo(-9.32, 6);
    skeleton.destroy();
  });

  test('weighted vertices and sockets on a noRotationOrReflection bone ignore parent rotation', () => {
    const texture = new Texture();
    const data = new SkeletonData(
      {
        bones: [
          { name: 'root' },
          { name: 'leg', parent: 'root', length: 20 },
          { name: 'foot', parent: 'leg', x: 20, inherit: 'noRotationOrReflection' },
        ],
        slots: [{ name: 'sole', bone: 'root', attachment: 'sole' }],
        skins: {
          default: {
            sole: {
              sole: {
                type: 'mesh',
                vertices: [20, 0, 30, 0, 20, 10],
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                weights: [[['foot', 1]], [['foot', 1]], [['foot', 1]]],
              },
            },
          },
        },
      },
      { regions: { sole: { texture, frame: new Rectangle(0, 0, 10, 10) } } },
    );
    const skeleton = new Skeleton(data);
    const mesh = skeleton.children.find(child => 'vertices' in child) as unknown as { vertices: Float32Array };
    const node = new Container();

    const socket = skeleton.attach('foot', node);
    skeleton.bone('leg').rotation = 90;
    skeleton.updatePose();

    // The foot origin swings to (0, -20); its basis and the sole's shape do not turn.
    expect(Array.from(mesh.vertices, value => Math.round(value * 1e6) / 1e6)).toEqual([0, -20, 10, -20, 0, -10]);
    expect(socket.rotation).toBeCloseTo(0, 9);
    expect(socket.x).toBeCloseTo(0, 9);
    expect(socket.y).toBeCloseTo(-20, 9);
    expect(node.parent).toBe(socket);
    skeleton.destroy();
  });

  test('the format accepts every mode and rejects others with the valid list', () => {
    expect(() => parentChild({}, {}, 'sideways' as BoneInherit)).toThrow(SkeletonFormatError);
    expect(() => parentChild({}, {}, 'sideways' as BoneInherit)).toThrow(/"noRotationOrReflection", "noScale", "noScaleOrReflection"/);
  });
});

describe('Spine inheritance modes', () => {
  const footRig = (transform: string): unknown => ({
    skeleton: { spine: '4.2.40' },
    bones: [
      { name: 'root' },
      { name: 'leg', parent: 'root', rotation: 45, length: 10 },
      { name: 'foot', parent: 'leg', x: 10, inherit: transform },
    ],
    slots: [{ name: 'sole', bone: 'root', attachment: 'sole' }],
    skins: [
      {
        name: 'default',
        attachments: {
          sole: {
            sole: { type: 'mesh', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], vertices: [1, 2, 5, 0, 1, 1, 2, 9, 0, 1, 1, 2, 0, 3, 1] },
          },
        },
      },
    ],
  });

  test.each(['noRotationOrReflection', 'noScale', 'noScaleOrReflection'])('converts %s without a warning', mode => {
    const { definition, warnings } = convertSpineSkeleton(footRig(mode));

    expect(definition.bones.find(bone => bone.name === 'foot')!.inherit).toBe(mode);
    expect(warnings.filter(warning => warning.includes('transform mode'))).toEqual([]);
  });

  test('binds weighted vertices with the inheritance of their bone', () => {
    const { definition } = convertSpineSkeleton(footRig('noRotationOrReflection'));
    const mesh = definition.skins!.default!.sole!.sole as { vertices: number[] };
    const ox = 10 * Math.cos(45 * rad);
    const oy = -10 * Math.sin(45 * rad);

    // Spine is y-up: the foot origin sits on the turned leg, its offsets stay axis-aligned.
    expect(mesh.vertices.map(value => Math.round(value * 1e6) / 1e6)).toEqual(
      [ox + 5, oy, ox + 9, oy, ox, oy - 3].map(value => Math.round(value * 1e6) / 1e6),
    );
  });

  test.each(['noRotationOrReflection', 'noScale', 'noScaleOrReflection'])(
    'binds %s weighted vertices under a rotated, nonuniform, reflecting parent like the y-up source',
    mode => {
      // Expected values in Spine's own y-up convention: R(t) turns +x toward +y.
      const up = (t: number): M => [Math.cos(t * rad), -Math.sin(t * rad), Math.sin(t * rad), Math.cos(t * rad)];
      const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[1] * y, m[2] * x + m[3] * y];
      const parent = mul(up(30), diag(2, -0.5));
      const det = parent[0] * parent[3] - parent[1] * parent[2];
      let basis: M;

      if (mode === 'noRotationOrReflection') {
        const n = Math.hypot(parent[0], parent[2]);
        const q = up(Math.atan2(parent[2], parent[0]) / rad);

        basis = mul(mul(mul(q, diag(n, Math.abs(det) / n)), transpose(q)), mul(up(20), diag(1.5, 1)));
      } else {
        const [vx, vy] = apply(parent, Math.cos(20 * rad), Math.sin(20 * rad));
        const length = Math.hypot(vx, vy);
        const side = mode === 'noScale' && det < 0 ? -1 : 1;

        basis = [(1.5 * vx) / length, (-side * vy) / length, (1.5 * vy) / length, (side * vx) / length];
      }

      const [ox, oy] = apply(parent, 10, 4);
      const points = [
        [5, 3],
        [0, 0],
        [-4, 7],
      ].flatMap(([x, y]) => {
        const [wx, wy] = apply(basis, x!, y!);

        return [ox + wx, -(oy + wy)];
      });
      const { definition } = convertSpineSkeleton({
        skeleton: { spine: '4.2.40' },
        bones: [
          { name: 'root' },
          { name: 'leg', parent: 'root', rotation: 30, scaleX: 2, scaleY: -0.5 },
          { name: 'foot', parent: 'leg', x: 10, y: 4, rotation: 20, scaleX: 1.5, inherit: mode },
        ],
        slots: [{ name: 'sole', bone: 'root', attachment: 'sole' }],
        skins: [
          {
            name: 'default',
            attachments: {
              sole: {
                sole: {
                  type: 'mesh',
                  uvs: [0, 0, 1, 0, 0, 1],
                  triangles: [0, 1, 2],
                  vertices: [1, 2, 5, 3, 1, 1, 2, 0, 0, 1, 1, 2, -4, 7, 1],
                },
              },
            },
          },
        ],
      });
      const mesh = definition.skins!.default!.sole!.sole as { vertices: number[] };

      for (let i = 0; i < points.length; i++) {
        expect(mesh.vertices[i]).toBeCloseTo(points[i]!, 9);
      }
    },
  );

  test('still reports unknown transform modes', () => {
    const { definition, warnings } = convertSpineSkeleton(footRig('sideways'));

    expect(definition.bones.find(bone => bone.name === 'foot')!.inherit).toBe('all');
    expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining('transform mode "sideways"')]));
  });
});
