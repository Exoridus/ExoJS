import { AnimationClip, Mesh, Sprite, Texture } from '@codexo/exojs';

import { Skeleton, SkeletonData, type SkeletonDefinition } from '../src/index';
import { parseSpineAtlas, spineAtlasRegions } from '../src/spine';

describe('evaluated bone poses', () => {
  test.each(['head/rotation', 'body/rotation', null])('does not accumulate an offset with track %s', track => {
    const skeleton = new Skeleton(new SkeletonData({ bones: [{ name: 'head' }, { name: 'body' }] }));
    const head = skeleton.bone('head');
    const socket = skeleton.attach(head);
    const clip = track === null ? null : new AnimationClip({ tracks: { [track]: [[0, 0]] } });
    const controller = clip === null ? null : skeleton.animate({ states: { idle: clip } });

    skeleton.onPose.add(() => {
      head.rotation += 4;
      head.x += 2;
    });

    for (let frame = 0; frame < 4; frame++) {
      if (controller === null) {
        skeleton.updatePose();
      } else {
        controller.evaluate();
      }

      expect(head.rotation).toBe(4);
      expect(head.x).toBe(2);
      expect(socket.x).toBeCloseTo(2);
      expect(socket.rotation).toBeCloseTo(4);
    }

    if (controller !== null) {
      controller.paused = true;
      controller.update(1);
      expect(head.rotation).toBe(4);
    }

    skeleton.destroy();
  });

  test('preserves explicit writes, and setup pose clears the authored base', () => {
    const skeleton = new Skeleton(new SkeletonData({ bones: [{ name: 'head' }] }));
    const head = skeleton.bone('head');

    skeleton.onPose.add(() => {
      head.rotation += 4;
    });
    head.rotation = 20;
    skeleton.updatePose();
    expect(head.rotation).toBe(24);
    skeleton.updatePose();
    expect(head.rotation).toBe(24);
    skeleton.setToSetupPose().updatePose();
    expect(head.rotation).toBe(4);
    skeleton.destroy();
  });

  const rig = (type: 'ik' | 'chain', fixedRoot: boolean, mix: number): SkeletonDefinition => ({
    bones: [
      { name: 'root' },
      { name: 'a', parent: 'root', length: 20 },
      { name: 'b', parent: 'a', x: 20, length: 20 },
      { name: 'goal', parent: 'root', x: 10, y: 15 },
    ],
    constraints: [
      type === 'ik'
        ? { type, name: 'aim', bones: ['a'], target: 'goal', mix }
        : { type, name: 'aim', bones: ['a', 'b'], target: 'goal', fixedRoot, mix, iterations: 32 },
    ],
  });

  const constraintCases = [
    ['ik', true],
    ['chain', true],
    ['chain', false],
  ] as const;

  test.each(constraintCases)('partial %s with fixedRoot=%s does not accumulate', (type, fixedRoot) => {
    const skeleton = new Skeleton(new SkeletonData(rig(type, fixedRoot, 0.5)));
    const initial = skeleton.bones.map(bone => [bone.x, bone.y, bone.rotation]);

    for (let frame = 0; frame < 4; frame++) {
      skeleton.updatePose();
      skeleton.bones.forEach((bone, index) => {
        expect(bone.x).toBeCloseTo(initial[index]![0]!);
        expect(bone.y).toBeCloseTo(initial[index]![1]!);
        expect(bone.rotation).toBeCloseTo(initial[index]![2]!);
      });
    }

    skeleton.destroy();
  });

  test('a moving free-root chain retains its trailing solution and segment lengths', () => {
    const skeleton = new Skeleton(new SkeletonData(rig('chain', false, 1)));
    const goal = skeleton.bone('goal');
    const a = skeleton.bone('a');
    const b = skeleton.bone('b');

    for (const [x, y] of [[20, 30], [40, 10], [55, 45], [100, 0], [110, 20]] as const) {
      goal.x = x;
      goal.y = y;
      skeleton.updatePose();
      const tip = b.toSkeleton(20, 0, { x: 0, y: 0 });

      expect(tip.x).toBeCloseTo(x);
      expect(tip.y).toBeCloseTo(y);
      expect(Math.hypot(a.skeletonX - b.skeletonX, a.skeletonY - b.skeletonY)).toBeCloseTo(20);
    }

    skeleton.destroy();
  });
});

describe('packed Spine regions', () => {
  test('preserves the original pivot and maps rotated, trimmed rigid and weighted UVs', () => {
    const texture = new Texture();
    texture.setSize(256, 128);
    const atlas = parseSpineAtlas('a.png\nr\nrotate:true\nxy:10,20\nsize:40,20\norig:60,40\noffset:5,7\n\nb.png\ns\nbounds:0,0,10,20');
    const regions = spineAtlasRegions(atlas, { 'a.png': texture, 'b.png': texture });
    const mesh = {
      type: 'mesh' as const,
      region: 'r',
      vertices: [0, 0, 40, 0, 0, 20],
      uvs: [5 / 60, 13 / 40, 45 / 60, 13 / 40, 5 / 60, 33 / 40],
      triangles: [0, 1, 2],
    };
    const definition: SkeletonDefinition = {
      bones: [{ name: 'root' }],
      slots: [
        { name: 'region', bone: 'root', attachment: 'r' },
        { name: 'mesh', bone: 'root', attachment: 'm' },
        { name: 'weighted', bone: 'root', attachment: 'w' },
      ],
      skins: {
        default: {
          region: { r: { width: 60, height: 40 } },
          mesh: { m: mesh },
          weighted: { w: { ...mesh, weights: [[['root', 1]], [['root', 1]], [['root', 1]]] } },
        },
      },
    };
    const skeleton = new Skeleton(new SkeletonData(definition, { regions }));

    expect(atlas.pages).toEqual(['a.png', 'b.png']);
    expect(regions.r!.atlas?.offsetY).toBe(13);
    expect([regions.r!.frame!.width, regions.r!.frame!.height]).toEqual([20, 40]);
    const sprite = skeleton.children.find((child): child is Sprite => child instanceof Sprite)!;
    const m = sprite.getGlobalTransform();

    expect(m.x).toBeCloseTo(15);
    expect(m.y).toBeCloseTo(-7);
    expect(m.a).toBeCloseTo(0);
    expect(m.b).toBeCloseTo(-1);
    expect(m.c).toBeCloseTo(1);
    expect(m.d).toBeCloseTo(0);
    const expected = [10 / 256, 60 / 128, 10 / 256, 20 / 128, 30 / 256, 60 / 128];
    const meshes = skeleton.children.filter((child): child is Mesh => child instanceof Mesh);

    expect(meshes).toHaveLength(2);
    for (const node of meshes) {
      node.uvs!.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!));
    }

    skeleton.destroy();
  });
});
