import { type Scene, type SequenceContext, type SequenceGenerator, SystemOrder } from '@codexo/exojs';
import { AnimationClip, AnimationController } from '@codexo/exojs/animation';
import { PointLight } from '@codexo/exojs/lighting/2d';
import { Rectangle } from '@codexo/exojs/math';
import { CircleShape, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Container, Sprite, type Texture } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData, type SkeletonRegion } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton, parseSpineAtlas, spineAtlasRegions } from '@codexo/exojs/spine';

// #region guide:animate-hero
export const animateHero = (sheet: Texture) => {
  const frames = (x: number): Rectangle[] => [new Rectangle(x, 0, 32, 32), new Rectangle(x + 32, 0, 32, 32)];
  const hero = new Sprite(sheet);
  const anim = hero.addComponent(
    new AnimationController({
      parameters: { speed: 0, grounded: true },
      states: {
        idle: AnimationClip.frames(frames(0), { fps: 4 }),
        run: { clip: AnimationClip.frames(frames(64), { fps: 10 }), speed: p => Math.max(0.5, p.speed / 200) },
        jump: AnimationClip.frames(frames(128), { loop: false }),
        attack: { clip: AnimationClip.frames(frames(192), { fps: 12, loop: false }), next: 'idle', priority: 1 },
      },
      transitions: [
        { from: ['idle', 'run'], to: 'jump', when: p => !p.grounded },
        { from: 'jump', to: 'idle', when: p => p.grounded },
        { from: 'idle', to: 'run', when: p => p.speed > 10 },
        { from: 'run', to: 'idle', when: p => p.speed <= 10 },
        { from: ['idle', 'run'], to: 'attack', trigger: 'attack' },
      ],
    }),
  );

  anim.set('speed', 120);
  anim.trigger('attack');

  return hero;
};
// #endregion guide:animate-hero

// #region guide:layer-clips
export const layerClips = (walk: AnimationClip, shoot: AnimationClip, recoil: AnimationClip) => {
  const soldier = new Container();
  const anim = soldier.addComponent(
    new AnimationController({
      states: { walk },
      layers: {
        upper: { states: { shoot }, mask: ['torso', 'arms'] },
        kick: { states: { recoil }, blend: 'additive' },
      },
      fade: 0.12,
    }),
  );

  anim.play('shoot', { fade: 0.08 });
  anim.stop('upper', 0.2);
  anim.setLayerWeight('kick', 0.5);

  return soldier;
};
// #endregion guide:layer-clips

// #region guide:create-intro
export const createIntro = (boss: AnimationController<{ enraged: boolean }, 'idle' | 'roar' | 'slam'>) => {
  const intro = function* (context: SequenceContext): SequenceGenerator {
    yield* context.waitFor(boss.play('roar'));
    boss.set('enraged', true);
    yield* context.wait(0.4);
    yield* context.waitFor(boss.play('slam'));
  };

  void intro;

  return intro;
};
// #endregion guide:create-intro

// #region guide:build-knight
export const buildKnight = (parts: Texture) => {
  const rig = new SkeletonData(
    {
      bones: [
        { name: 'hip' },
        { name: 'torso', parent: 'hip', y: -40 },
        { name: 'arm', parent: 'torso', x: 14, y: -30, rotation: -80, length: 36 },
        { name: 'hand', parent: 'arm', x: 36 },
      ],
      slots: [
        { name: 'torso', bone: 'torso', attachment: 'torso' },
        { name: 'arm', bone: 'arm', attachment: 'arm' },
        { name: 'weapon', bone: 'hand', attachment: null },
      ],
      skins: {
        default: {
          torso: { torso: { y: -20 } },
          arm: { arm: { x: 18 } },
          weapon: { sword: { x: 24, rotation: 90, pivotX: 0.1 } },
        },
      },
      animations: {
        wave: {
          loop: true,
          tracks: {
            'arm/rotation': [
              [0, -80, 'sineInOut'],
              [0.5, 20, 'sineInOut'],
              [1, -80],
            ],
          },
        },
      },
    },
    { regions: { torso: parts, arm: parts, sword: parts } },
  );

  const knight = new Skeleton(rig);
  const anim = knight.animate({ states: { idle: rig.animation('wave') } });

  knight.slot('weapon').setAttachment('sword');
  anim.play('idle');

  return knight;
};
// #endregion guide:build-knight

// #region guide:attach-props
export const attachProps = (titan: Skeleton) => {
  const eye = titan.attach('head', new PointLight({ radius: 200 }), { y: -30, inheritScale: false });
  const muzzle = titan.attach('cannon', new Container(), { x: 160 });

  muzzle.destroy();
  console.log(eye.bone.name);

  return { eye, muzzle };
};
// #endregion guide:attach-props

// #region guide:schedule-hits
export const scheduleHits = (scene: Scene, rig: Skeleton) => {
  const world = scene.systems.add(new PhysicsWorld(), { order: SystemOrder.Physics });
  const socket = rig.attach('hand');
  const hitNode = new Container();
  const physics = hitNode.addComponent(
    new PhysicsBodyComponent(world, {
      type: 'kinematic',
      colliders: [{ shape: new CircleShape(8), isSensor: true, filter: { mask: 0 } }],
    }),
  );
  scene.addChild(hitNode);
  const hit = physics.body.colliders[0]!;
  const attack = new AnimationClip({
    duration: 0.1,
    tracks: {
      'hand/rotation': [
        [0, -30],
        [0.1, 30],
      ],
    },
    events: [
      { time: 0.025, name: 'open' },
      { time: 0.045, name: 'close' },
    ],
  });
  const controller = rig.animate({ states: { attack: { clip: attack, loop: false } } });
  controller.onEvent.add(event => {
    if (event.name === 'open') {
      hit.filter.mask = 0x0002;
    }

    if (event.name === 'close') {
      hit.filter.mask = 0;
    }
  });
  scene.systems.add(
    {
      fixedUpdate() {
        if (!physics.active) {
          return;
        }

        const pose = socket.getWorldTransform();
        physics.body.setTransform(pose, Math.atan2(pose.c, pose.a));
      },
    },
    { before: [world] },
  );
  world.onSensorEnter.add(event => {
    if (event.sensor === hit) {
      console.log('Hit', event.other.body);
    }
  });
};
// #endregion guide:schedule-hits

// #region guide:aim-turret
export const aimTurret = (turret: Skeleton, target: { x: number; y: number }) => {
  turret.onPose.add(skeleton => {
    skeleton.bone('aim').setGlobalPosition(target.x, target.y);
    skeleton.bone('head').rotation += 4;
  });
};
// #endregion guide:aim-turret

// #region guide:animate-face
export const animateFace = (face: SkeletonRegion) => {
  const rig = new SkeletonData(
    {
      bones: [{ name: 'root' }, { name: 'head', parent: 'root', y: -60 }],
      slots: [{ name: 'face', bone: 'head', attachment: 'face' }],
      skins: {
        default: {
          face: {
            face: {
              type: 'mesh',
              vertices: [-20, -10, 20, -10, 20, 10, -20, 10],
              uvs: [0, 0, 1, 0, 1, 1, 0, 1],
              triangles: [0, 1, 2, 0, 2, 3],
              shapes: { smile: [0, 0, 0, 0, 0, -4, 0, -4] },
            },
          },
        },
      },
    },
    { regions: { face } },
  );
  const hero = new Skeleton(rig);
  const grin = new AnimationClip({
    duration: 0.5,
    tracks: {
      'face/shape:smile': [
        [0, 0],
        [0.5, 1, 'sineOut'],
      ],
    },
  });

  hero.animate({ states: { grin } });

  return hero;
};
// #endregion guide:animate-face

// #region guide:import-spine
export const importSpine = (spineJson: unknown, atlasText: string, page: Texture) => {
  const { definition, warnings } = convertSpineSkeleton(spineJson);
  const regions = spineAtlasRegions(parseSpineAtlas(atlasText), { 'hero.png': page });
  const hero = new Skeleton(new SkeletonData(definition, { regions }));

  for (const warning of warnings) {
    console.warn(warning);
  }

  console.log(hero.bones.length);

  return { hero, warnings };
};
// #endregion guide:import-spine
