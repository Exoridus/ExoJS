import { Rectangle, Texture } from '@codexo/exojs';

import { Skeleton, SkeletonData } from '../src/index';
import { convertSpineSkeleton } from '../src/spine';

// Hand-written fixtures in the documented export format; no Spine example assets.
const texture = new Texture();
const regions = { flag: { texture, frame: new Rectangle(0, 0, 10, 10) } };
const flagMesh = { type: 'mesh', path: 'flag', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], vertices: [0, 0, 10, 0, 0, 10] };
const keys = [{ time: 0 }, { time: 0.5, offset: 2, vertices: [5, 5] }, { time: 1, vertices: [1, 1, 1, 1, 1, 1], curve: 'stepped' }];

const rig = (animation: Record<string, unknown>, attachments: Record<string, unknown> = {}): unknown => ({
  skeleton: { spine: '4.2.40' },
  bones: [{ name: 'root' }, { name: 'pole', parent: 'root', x: 20 }],
  slots: [{ name: 'flag', bone: 'pole', attachment: 'flag' }],
  skins: [{ name: 'default', attachments: { flag: { flag: flagMesh, ...attachments } } }],
  animations: { wave: animation },
});

const vertices = (skeleton: Skeleton): number[] =>
  Array.from(
    (skeleton.children.find(child => 'vertices' in child) as unknown as { vertices: Float32Array }).vertices,
    value => Math.round(value * 1e4) / 1e4 + 0,
  );

describe('Spine deform timelines', () => {
  test.each([
    ['4.x', { attachments: { default: { flag: { flag: { deform: keys } } } } }],
    ['3.8', { deform: { default: { flag: { flag: keys } } } }],
  ])('become cross-fading mesh shapes (%s layout)', (_, animation) => {
    const { definition, warnings } = convertSpineSkeleton(rig(animation));
    const mesh = definition.skins!.default!.flag!.flag as { shapes: Record<string, number[]> };
    const tracks = definition.animations!.wave!.tracks!;

    expect(warnings.filter(warning => warning.includes('deform'))).toEqual([]);
    // Key 0 has no offsets: it is the setup geometry and needs no shape.
    expect(Object.keys(mesh.shapes)).toEqual(['wave#1', 'wave#2']);
    expect(mesh.shapes['wave#1']).toEqual([0, 0, 5, -5, 0, 0]);
    expect(mesh.shapes['wave#2']).toEqual([1, -1, 1, -1, 1, -1]);
    expect(tracks['flag/shape:wave#1']).toEqual([
      [0, 0, 'linear'],
      [0.5, 1, 'linear'],
      [1, 0],
    ]);
    expect(tracks['flag/shape:wave#2']).toEqual([
      [0.5, 0, 'linear'],
      [1, 1],
    ]);

    const data = new SkeletonData(definition, { regions });
    const skeleton = new Skeleton(data);
    const controller = skeleton.animate({ states: { wave: data.animation('wave') } });

    controller.update(0.75);
    // Halfway from key 1 to key 2: setup + 0.5 * shape 1 + 0.5 * shape 2, on the pole at x 20.
    expect(vertices(skeleton)).toEqual([20.5, -0.5, 33, -3, 20.5, -10.5]);
    skeleton.destroy();
  });

  test('a delayed first key holds the setup geometry and a stepped key holds its shape', () => {
    const { definition } = convertSpineSkeleton(
      rig({
        attachments: {
          default: {
            flag: {
              flag: {
                deform: [
                  { time: 0.25, vertices: [2, 0], curve: 'stepped' },
                  { time: 0.75, vertices: [4, 0] },
                ],
              },
            },
          },
        },
      }),
    );
    const tracks = definition.animations!.wave!.tracks!;

    expect(tracks['flag/shape:wave#0']).toEqual([
      [0, 0, 'stepped'],
      [0.25, 1, 'stepped'],
      [0.75, 0],
    ]);
    expect(tracks['flag/shape:wave#1']).toEqual([
      [0.25, 0, 'stepped'],
      [0.75, 1],
    ]);
  });

  test('linked meshes share the timeline unless they opt out', () => {
    const { definition } = convertSpineSkeleton(
      rig(
        { attachments: { default: { flag: { flag: { deform: keys } } } } },
        {
          shared: { type: 'linkedmesh', parent: 'flag', path: 'flag' },
          own: { type: 'linkedmesh', parent: 'flag', path: 'flag', timelines: false },
        },
      ),
    );
    const skin = definition.skins!.default!.flag! as Record<string, { shapes?: Record<string, number[]> }>;

    expect(skin.shared!.shapes).toEqual(skin.flag!.shapes);
    expect(skin.own!.shapes).toBeUndefined();
  });

  test('weighted offsets become setup-space offsets per vertex', () => {
    const weightedRig = (deform: number[]): unknown => ({
      skeleton: { spine: '4.2.40' },
      bones: [{ name: 'root' }, { name: 'a', parent: 'root', x: 10, rotation: 90 }, { name: 'b', parent: 'root', x: 10, rotation: 90 }],
      slots: [{ name: 'flag', bone: 'root', attachment: 'flag' }],
      skins: [
        {
          name: 'default',
          attachments: {
            flag: {
              flag: {
                type: 'mesh',
                path: 'flag',
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                // Per vertex: influence count, then bone, x, y, weight per influence.
                vertices: [2, 1, 0, 0, 0.5, 2, 0, 0, 0.5, 1, 1, 5, 0, 1, 1, 2, 0, 5, 1],
              },
            },
          },
        },
      ],
      animations: { wave: { attachments: { default: { flag: { flag: { deform: [{ time: 0, vertices: deform }] } } } } } },
    });
    const agreeing = convertSpineSkeleton(weightedRig([3, 0, 3, 0, 0, 0, 0, 0]));
    const shape = (agreeing.definition.skins!.default!.flag!.flag as { shapes: Record<string, number[]> }).shapes['wave#0']!;

    // Both influences of vertex 0 move 3 px along their +x axis, which points up (y-up 90 degrees): -3 in y-down space.
    expect(shape.map(value => Math.round(value * 1e9) / 1e9 + 0)).toEqual([0, -3, 0, 0, 0, 0]);
    expect(agreeing.warnings.filter(warning => warning.includes('deform'))).toEqual([]);

    const disagreeing = convertSpineSkeleton(weightedRig([4, 0, 0, 0, 0, 0, 0, 0]));
    const averaged = (disagreeing.definition.skins!.default!.flag!.flag as { shapes: Record<string, number[]> }).shapes['wave#0']!;

    expect(averaged.map(value => Math.round(value * 1e9) / 1e9 + 0)).toEqual([0, -2, 0, 0, 0, 0]);
    expect(disagreeing.warnings).toEqual(expect.arrayContaining([expect.stringContaining('weighted deform of "flag"')]));
  });

  test('reports deform timelines without a converted mesh and other attachment timelines', () => {
    const { warnings } = convertSpineSkeleton(
      rig({ attachments: { default: { flag: { missing: { deform: keys }, flag: { sequence: [{ time: 0 }] } } } } }),
    );

    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('deform of "missing"'),
        expect.stringContaining('sequence timelines are not supported'),
      ]),
    );
  });
});
