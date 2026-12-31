import { Time } from '@codexo/exojs';
import { Mesh, Texture } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton, parseSpineAtlas, spineAtlasRegions } from '@codexo/exojs/spine';
import { describe, expect, it } from 'vitest';

import { ParticleSpawnModule } from '../../../src/vfx/particles/modules/ParticleSpawnModule';
import { SurfaceSpawn } from '../../../src/vfx/particles/modules/SurfaceSpawn';
import type { ParticleEmitter } from '../../../src/vfx/particles/ParticleStorage';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';

class Emit extends ParticleSpawnModule {
  public override apply(emitter: ParticleEmitter): void {
    for (let i = 0; i < 100; i++) {
      emitter.emit()!.lifetime = 10;
    }
  }
}

const inside = (px: number, py: number, [ax, ay, bx, by, cx, cy]: readonly number[]): boolean => {
  const d = (by! - cy!) * (ax! - cx!) + (cx! - bx!) * (ay! - cy!);
  const u = ((by! - cy!) * (px - cx!) + (cx! - bx!) * (py - cy!)) / d;
  const v = ((cy! - ay!) * (px - cx!) + (ax! - cx!) * (py - cy!)) / d;

  return u >= -1e-5 && v >= -1e-5 && 1 - u - v >= -1e-5;
};

const source = {
  skeleton: { spine: '4.2.22' },
  bones: [{ name: 'root' }],
  slots: [{ name: 'body', bone: 'root', attachment: 'part' }],
  skins: [
    {
      name: 'default',
      attachments: {
        body: { part: { type: 'mesh', path: 'cloth', vertices: [0, 0, 16, 0, 0, 8], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2] } },
      },
    },
  ],
};

describe('skinned skeleton surface emission', () => {
  it('emits on the current pose of a skeleton slot mesh', () => {
    const page = new Texture().setSize(64, 64);
    const { definition } = convertSpineSkeleton(source);
    const data = new SkeletonData(definition, {
      regions: spineAtlasRegions(parseSpineAtlas(['page.png', 'cloth', 'bounds:0,0,16,8'].join('\n')), { 'page.png': page }),
    });
    const skeleton = new Skeleton(data).setPosition(200, 100);
    const system = new ParticleSystem({ simulation: 'cpu', simulationSpace: 'world' });

    try {
      skeleton.updatePose();
      const mesh = skeleton.getSlotMesh('body');
      expect(mesh).toBeInstanceOf(Mesh);
      expect(skeleton.getSlotMesh(skeleton.slot('body'))).toBe(mesh);
      system.addSpawnModule(new SurfaceSpawn(mesh!, new Emit(), { seed: 5 }));
      system.update(Time.seconds(0));

      // Spine is y-up: the authored triangle appears as (0,0) (16,0) (0,-8) around the skeleton origin.
      for (let i = 0; i < 100; i++) {
        expect(inside(system._storage.posX[i]! - 200, system._storage.posY[i]! - 100, [0, 0, 16, 0, 0, -8])).toBe(true);
      }

      skeleton.bone('root').x = 40;
      skeleton.updatePose();
      system.update(Time.seconds(0));

      for (let i = 100; i < 200; i++) {
        expect(inside(system._storage.posX[i]! - 240, system._storage.posY[i]! - 100, [0, 0, 16, 0, 0, -8])).toBe(true);
      }
    } finally {
      system.destroy();
      skeleton.destroy();
      page.destroy();
    }
  });
});
