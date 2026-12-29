import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import * as physics from '@codexo/exojs/physics/2d';
import { ScriptTarget, transpileModule } from 'typescript';
import { expect, it, vi } from 'vitest';

import * as core from '../support/example-runtime';

it('compares bounce and sliding on three surfaces, replays a single lane and resets all motion', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../../examples/physics/materials-playground.ts'), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\n/gm, '')
    .split('const app = new Application(')[0]!;
  const code = transpileModule(`${source}\nMaterialsPlaygroundScene;`, {
    compilerOptions: { target: ScriptTarget.ES2022 },
  }).outputText;
  const nodes: Array<{ destroy(): void }> = [];
  let reset!: () => void;
  type PointerArgs = [{ id: number }, number, number];
  const input = {
    onPointerDown: new core.Signal<PointerArgs>(),
    onPointerUp: new core.Signal<PointerArgs>(),
    onPointerCancel: new core.Signal<PointerArgs>(),
  };
  const Scene = runInNewContext(code, {
    ...core,
    ...physics,
    Scene: class {
      app = { input, width: 1280, height: 720, fixedTimeStep: core.Time.seconds(1 / 60) };
      systems = { add: (world: physics.PhysicsWorld) => world };
      inputs = {
        onStart: vi.fn(),
        onStop: vi.fn(),
        onTrigger: (keys: number[], run: () => void) => {
          if (keys.includes(core.Keyboard.R)) {
            reset = run;
          }
        },
      };

      track<T extends { destroy(): void }>(node: T): T {
        nodes.push(node);

        return node;
      }
    },
  }) as new () => {
    init(): void;
    world: physics.PhysicsWorld;
    balls: Array<{ body: physics.PhysicsBody; startX: number; label: core.Text; stats: core.Text }>;
    update(delta: number): void;
    draw(context: { render: ReturnType<typeof vi.fn> }): void;
  };
  const scene = new Scene();
  scene.init();

  try {
    const bounces = [0, 0, 0];
    const travel = [0, 0, 0];

    const advance = (steps: number): void => {
      for (let step = 0; step < steps; step++) {
        scene.world.step(1 / 60);
        scene.update(1 / 60);
        scene.balls.forEach(({ body, startX }, index) => {
          bounces[index] = Math.max(bounces[index]!, -body.linearVelocityY);
          travel[index] = body.x - startX;
        });
      }
    };

    advance(120);
    expect(bounces[1]).toBeGreaterThan(bounces[0]!);
    expect(bounces[0]).toBeGreaterThan(bounces[2]!);
    expect(travel[1]).toBeGreaterThan(travel[0]! + 50);
    expect(travel[0]).toBeGreaterThan(travel[2]!);
    advance(480);

    for (const { body, label } of scene.balls) {
      expect(body.y).toBeCloseTo(468, 0);
      expect(Math.abs(body.x - label.x)).toBeLessThan(130);
    }

    const pointer = { id: 1 };
    const render = vi.fn();
    input.onPointerDown.dispatch(pointer, 640, 580);
    advance(20);
    scene.draw({ render });

    for (const ball of scene.balls) {
      expect(render).toHaveBeenCalledWith(ball.stats);
      expect(ball.stats.text).toContain(ball.label.text);
      expect(ball.stats.text).toContain('Friction');
      expect(ball.stats.text).toContain('Bounce');
    }

    input.onPointerUp.dispatch(pointer, 640, 580);
    render.mockClear();
    scene.draw({ render });

    for (const ball of scene.balls) {
      expect(render).toHaveBeenCalledWith(ball.label);
      expect(ball.body.y).toBeCloseTo(468, 0);
    }

    input.onPointerDown.dispatch(pointer, 640, 580);
    input.onPointerUp.dispatch(pointer, 640, 580);
    expect(scene.balls.map(({ body }) => Math.round(body.y))).toEqual([468, 146, 468]);
    advance(16);
    reset();

    for (const { body, startX } of scene.balls) {
      expect([body.x, body.y]).toEqual([startX, 146]);
      expect(body.angle).toBeCloseTo(0);
      expect([body.linearVelocityX, body.linearVelocityY, body.angularVelocity]).toEqual([90, 0, 0]);
      expect(body.isSleeping).toBe(false);
    }
  } finally {
    scene.world.destroy();
    nodes.forEach(node => node.destroy());
  }
});
