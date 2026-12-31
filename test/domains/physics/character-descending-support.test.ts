import { Scene, SceneDirector, SystemOrder, Time } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';
import { describe, expect, it } from 'vitest';

import {
  BoxShape,
  CapsuleShape,
  ChainShape,
  CharacterMovementComponent,
  KinematicMovementComponent,
  PhysicsBody,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '../../../src/physics/2d/index';
import { createAppStub } from './sceneHarness';

const STEP = Time.seconds(1 / 120);

interface LandingOptions {
  readonly shape: 'chain' | 'box';
  readonly velocityY: number;
  readonly angle?: number;
}

class LandingScene extends Scene<LandingOptions> {
  public world!: PhysicsWorld;
  public support!: PhysicsBody;
  public physics!: PhysicsBodyComponent;
  public character!: CharacterMovementComponent;
  public supportOffset = 0;

  public override init(options: LandingOptions): void {
    const world = this.systems.add(new PhysicsWorld({ interpolation: false }), { order: SystemOrder.Physics });
    const box = options.shape === 'box';
    const angle = options.angle ?? 0;
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);

    this.world = world;
    this.supportOffset = box ? 10 : 0;
    this.support = world.add(
      new PhysicsBody({
        type: 'kinematic',
        position: { x: sin * (box ? 40 : 50), y: -cos * (box ? 40 : 50) },
        angle,
        colliders: [
          {
            shape: box
              ? new BoxShape(1200, 20)
              : new ChainShape([
                  { x: -600, y: 0 },
                  { x: 600, y: 0 },
                ]),
          },
        ],
      }),
    );
    this.support.linearVelocityX = -sin * options.velocityY;
    this.support.linearVelocityY = cos * options.velocityY;

    // The capsule's bottom is the node's origin, initially three units above the support.
    const node = new Container().setPosition(sin * 53, -cos * 53);

    this.physics = node.addComponent(
      new PhysicsBodyComponent({
        type: 'kinematic',
        colliders: [{ shape: new CapsuleShape(sin * 49, -cos * 49, sin * 12, -cos * 12, 12) }],
      }),
    );
    node.addComponent(new KinematicMovementComponent({ maxSpeed: 490 }));
    this.character = node.addComponent(
      new CharacterMovementComponent({
        up: { x: sin, y: -cos },
        gravity: 1850,
        maxFallSpeed: 1050,
        maxStepHeight: 12,
        maxSlopeAngle: Math.PI / 3,
      }),
    );
    this.root.addChild(node);
  }

  public override fixedUpdate(): void {
    this.character.move(0);
  }

  public get gap(): number {
    const body = this.physics.body;
    const up = this.character.up;

    return (body.x - this.support.x) * up.x + (body.y - this.support.y) * up.y - this.supportOffset;
  }
}

const setup = async (options: LandingOptions) => {
  const { app, errors } = createAppStub();
  const director = new SceneDirector(app, { landing: LandingScene });

  await director.change(LandingScene, { data: options });

  const scene: unknown = director.currentScene;

  if (!(scene instanceof LandingScene)) {
    throw new Error('The landing scene did not become current.');
  }

  const step = (count = 1): void => {
    for (let i = 0; i < count; i++) {
      director.preFrame(STEP);
      director.fixedUpdate(STEP);
      director.update(STEP);
    }
  };

  return { scene, step, director, errors };
};

describe('character landing on moving supports', () => {
  it.each([
    { shape: 'chain', velocityY: 0 },
    { shape: 'box', velocityY: 0 },
    { shape: 'chain', velocityY: -10 },
    { shape: 'box', velocityY: -10 },
    { shape: 'chain', velocityY: 10 },
    { shape: 'box', velocityY: 10 },
  ] as const)('grounds after landing on a $shape moving at $velocityY', async options => {
    const { scene, step, director, errors } = await setup(options);

    try {
      step(30);

      let groundedTicks = 0;

      for (let i = 0; i < 90; i++) {
        step();
        expect(scene.gap).toBeGreaterThanOrEqual(0);
        expect(scene.gap).toBeLessThan(0.2);
        expect(scene.character.velocity.y).toBeCloseTo(options.velocityY, 6);
        groundedTicks += Number(scene.character.grounded);
      }

      expect(groundedTicks).toBe(90);
      expect(scene.character.groundBody).toBe(scene.support);
    } finally {
      director.destroy();
      expect(errors).toEqual([]);
    }
  });

  it.each([Math.PI / 2, Math.PI, -Math.PI / 4])('grounds on a descending support with up rotated by %s radians', async angle => {
    const { scene, step, director, errors } = await setup({ shape: 'box', velocityY: 10, angle });

    try {
      step(30);

      for (let i = 0; i < 90; i++) {
        step();
        expect(scene.character.grounded).toBe(true);
        expect(scene.character.groundBody).toBe(scene.support);
        expect(scene.gap).toBeGreaterThanOrEqual(0);
        expect(scene.gap).toBeLessThan(0.2);
      }
    } finally {
      director.destroy();
      expect(errors).toEqual([]);
    }
  });

  it.each([-10, 10])('lands again after hitting a ceiling moving at %i', async velocityY => {
    const { scene, step, director, errors } = await setup({ shape: 'box', velocityY: 0 });

    try {
      const ceiling = scene.world.add(
        new PhysicsBody({ type: 'kinematic', position: { x: 0, y: -140 }, colliders: [{ shape: new BoxShape(400, 20) }] }),
      );

      ceiling.linearVelocityY = velocityY;
      step(30);
      scene.character.launch({ x: 0, y: -600 });

      let touchedCeiling = false;

      for (let i = 0; i < 60; i++) {
        step();
        touchedCeiling ||= scene.character.onCeiling;
        expect(scene.character.groundBody).not.toBe(ceiling);
        expect(scene.physics.body.y - 61).toBeGreaterThan(ceiling.y + 10 - 0.2);
      }

      expect(touchedCeiling).toBe(true);
      expect(scene.character.grounded).toBe(true);
      expect(scene.character.groundBody).toBe(scene.support);
    } finally {
      director.destroy();
      expect(errors).toEqual([]);
    }
  });

  it.each([-10, 10])('lands again after hitting a wall moving at %i', async velocityX => {
    const { scene, step, director, errors } = await setup({ shape: 'box', velocityY: 0 });

    try {
      const wall = scene.world.add(
        new PhysicsBody({ type: 'kinematic', position: { x: 40, y: -70 }, colliders: [{ shape: new BoxShape(20, 200) }] }),
      );

      wall.linearVelocityX = velocityX;
      step(30);
      scene.character.launch({ x: 300, y: -300 });

      let touchedWall = false;

      for (let i = 0; i < 60; i++) {
        step();
        touchedWall ||= scene.character.onWall;
        expect(scene.character.groundBody).not.toBe(wall);
        expect(scene.physics.body.x + 12).toBeLessThan(wall.x - 10 + 0.2);

        if (touchedWall && scene.character.grounded) {
          wall.linearVelocityX = 0;
        }
      }

      expect(touchedWall).toBe(true);
      expect(scene.character.grounded).toBe(true);
      expect(scene.character.groundBody).toBe(scene.support);
    } finally {
      director.destroy();
      expect(errors).toEqual([]);
    }
  });

  it.each(['chain', 'box'] as const)('keeps an existing grounded attachment when a %s starts descending', async shape => {
    const { scene, step, director, errors } = await setup({ shape, velocityY: 0 });

    try {
      step(30);
      expect(scene.character.grounded).toBe(true);
      scene.support.linearVelocityY = 10;

      for (let i = 0; i < 90; i++) {
        step();
        expect(scene.character.grounded).toBe(true);
        expect(scene.character.groundBody).toBe(scene.support);
        expect(scene.gap).toBeGreaterThanOrEqual(0);
        expect(scene.gap).toBeLessThan(0.2);
      }
    } finally {
      director.destroy();
      expect(errors).toEqual([]);
    }
  });

  it.each(['chain', 'box'] as const)('does not reattach an upward launch to a descending %s', async shape => {
    const { scene, step, director, errors } = await setup({ shape, velocityY: 0 });

    try {
      step(30);
      scene.support.linearVelocityY = 10;
      step(5);
      expect(scene.character.grounded).toBe(true);

      scene.character.launch({ x: 0, y: -300 });
      step();

      expect(scene.character.grounded).toBe(false);
      expect(scene.character.groundBody).toBeNull();
      expect(scene.character.velocity.y).toBeLessThan(-270);
      expect(scene.gap).toBeGreaterThan(2);
    } finally {
      director.destroy();
      expect(errors).toEqual([]);
    }
  });
});
