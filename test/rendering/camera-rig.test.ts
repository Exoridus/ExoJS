import { Time } from '#core/units';
import { Rectangle } from '#math/Rectangle';
import { CameraAutoFrame } from '#rendering/camera/CameraAutoFrame';
import { CameraAxisLock } from '#rendering/camera/CameraAxisLock';
import type { CameraBehavior } from '#rendering/camera/CameraBehavior';
import { CameraBounds } from '#rendering/camera/CameraBounds';
import { CameraDamping } from '#rendering/camera/CameraDamping';
import { CameraDeadZone } from '#rendering/camera/CameraDeadZone';
import { CameraEffect } from '#rendering/camera/CameraEffect';
import { CameraLookAhead } from '#rendering/camera/CameraLookAhead';
import { CameraOffset } from '#rendering/camera/CameraOffset';
import { CameraRig } from '#rendering/camera/CameraRig';
import { CameraScreenAnchor } from '#rendering/camera/CameraScreenAnchor';
import { CameraSpring } from '#rendering/camera/CameraSpring';
import type { CameraState } from '#rendering/camera/CameraState';
import { CameraTargets } from '#rendering/camera/CameraTargets';
import { CameraZoomLimits } from '#rendering/camera/CameraZoomLimits';
import { Container } from '#rendering/Container';
import { View } from '#rendering/View';

const pose = (x = 0, y = 0, rotation = 0, zoom = 1): CameraState => ({ x, y, rotation, zoom });

const step = (rig: ReturnType<CameraRig['_createEvaluator']>, base: CameraState, delta: number): CameraState => {
  const out = pose();

  rig.move(rig.resolve(base, 200, 100, Time.seconds(delta)), base, out);
  rig.constrain(out, base, 200, 100);

  return out;
};

describe('CameraRig', () => {
  test('resolves transformed scene origins, live positions and custom providers by weight', () => {
    const parent = new Container();
    const child = new Container();
    parent.setPosition(100, 20);
    child.setPosition(20, 0);
    parent.addChild(child);
    const position = { x: 0, y: 20 };
    const rig = new CameraRig({
      target: CameraTargets.group([
        { target: child, weight: 2 },
        { target: position },
        {
          target: out => {
            out.x = 0;
            out.y = 60;

            return true;
          },
        },
        { target: () => false, weight: 10 },
        { target: { x: -1000, y: 0 }, weight: 0 },
      ]),
    })._createEvaluator();

    const grouped = step(rig, pose(), 1);
    expect(grouped.x).toBeCloseTo(60);
    expect(grouped.y).toBeCloseTo(30);
    position.x = 40;
    child.destroy();
    expect(step(rig, pose(), 1)).toEqual(pose(20, 40));
  });

  test('retains the current center and clears look-ahead history across missing samples', () => {
    let x: number | undefined = 0;
    const rig = new CameraRig({
      target: out => {
        if (x === undefined) {
          return false;
        }

        out.x = x;
        out.y = 0;

        return true;
      },
      behaviors: [new CameraLookAhead(Time.seconds(0.5), 8)],
    })._createEvaluator();

    expect(step(rig, pose(), 1)).toEqual(pose());
    x = 10;
    expect(step(rig, pose(), 0.1)).toEqual(pose(18));
    x = undefined;
    expect(step(rig, pose(18), 0.1)).toEqual(pose(18));
    x = 50;
    expect(step(rig, pose(18), 0.1)).toEqual(pose(50));
    x = 60;
    rig.reset();
    expect(step(rig, pose(50), 0)).toEqual(pose(60));
  });

  test('shares a look-ahead configuration across rigs with independent target histories', () => {
    const lookAhead = new CameraLookAhead(Time.seconds(1));
    const firstTarget = { x: 0, y: 0 };
    const secondTarget = { x: 100, y: 0 };
    const first = new CameraRig({ target: firstTarget, behaviors: [lookAhead] })._createEvaluator();
    const second = new CameraRig({ target: secondTarget, behaviors: [lookAhead] })._createEvaluator();

    expect(step(first, pose(), 1)).toEqual(pose());
    expect(step(second, pose(), 1)).toEqual(pose(100));
    firstTarget.x = 5;
    secondTarget.x = 90;
    expect(step(first, pose(), 1)).toEqual(pose(10));
    expect(step(second, pose(), 1)).toEqual(pose(80));
  });

  test('composes a world offset and normalized screen anchor with zoom and rotation', () => {
    const rig = new CameraRig({
      target: { x: 30, y: 50 },
      behaviors: [new CameraOffset(10, 0), new CameraScreenAnchor(0.25, 0.75)],
    })._createEvaluator();
    const framed = step(rig, pose(0, 0, 90, 2), 1);
    const view = new View(framed.x, framed.y, 200, 100).setZoom(framed.zoom).setRotation(framed.rotation);

    const screen = view.worldToScreen(40, 50);
    expect(screen.x).toBeCloseTo(50);
    expect(screen.y).toBeCloseTo(75);
  });

  test('dead zone moves only enough to keep the target inside its screen-space extent', () => {
    const target = { x: 0, y: 15 };
    const rig = new CameraRig({ target, behaviors: [new CameraDeadZone(40, 20)] })._createEvaluator();
    const base = pose(0, 0, 90, 2);

    expect(step(rig, base, 1).y).toBeCloseTo(5);
    target.y = 5;
    expect(step(rig, base, 1).y).toBeCloseTo(0);
  });

  test('auto-frame fits every valid target around the weighted center with world padding', () => {
    const rig = new CameraRig({
      target: CameraTargets.group([{ target: { x: -15, y: 0 }, weight: 3 }, { target: { x: 45, y: 0 } }]),
      behaviors: [new CameraAutoFrame(5, 3)],
    })._createEvaluator();

    expect(step(rig, pose(), 1)).toEqual(pose(0, 0, 0, 2));
    expect(step(rig, pose(0, 0, 90), 1).zoom).toBeCloseTo(1);
  });

  test('damping crosses the shortest rotation arc and is invariant under time subdivision', () => {
    const rig = new CameraRig({ state: { x: 100, rotation: 10, zoom: 3 }, behaviors: [new CameraDamping(Time.seconds(0.5))] });
    const initial = pose(0, 0, 350);
    const whole = step(rig._createEvaluator(), initial, 0.5);
    const split = rig._createEvaluator();

    expect(whole).toEqual(pose(50, 0, 360, 2));
    expect(step(split, step(split, initial, 0.25), 0.25)).toEqual(whole);
  });

  test('spring uses independent velocities and stays stable across long frames', () => {
    const rig = new CameraRig({ target: { x: 100, y: 0 }, behaviors: [new CameraSpring(2)] });
    const first = rig._createEvaluator();
    const second = rig._createEvaluator();
    const partial = step(first, pose(), 0.1);
    const full = step(first, partial, 0.1);

    expect(full.x).toBeGreaterThan(partial.x);
    expect(full.x).toBeLessThan(100);
    expect(step(second, pose(), 0.2).x).toBeCloseTo(full.x);
    first.reset();
    expect(step(first, pose(), 0.1).x).toBeCloseTo(partial.x);
    expect(step(first, partial, 1e6)).toEqual(pose(100));
  });

  test('hard constraints apply the zoom before rotated bounds and keep the locked coordinate', () => {
    const rig = new CameraRig({
      state: { x: 500, y: 500, rotation: 90, zoom: 5 },
      behaviors: [new CameraZoomLimits(1, 2), new CameraAxisLock('x'), new CameraBounds(new Rectangle(0, 0, 200, 180))],
    })._createEvaluator();

    expect(step(rig, pose(80, 100), 1)).toEqual(pose(80, 130, 90, 2));
    expect(step(rig, pose(10, 100), 1).x).toBeCloseTo(25);
  });

  test('runs custom phases in order and recomputes each additive effect from zero', () => {
    const phases: string[] = [];
    const motion: CameraBehavior = {
      phase: 'motion',
      create: () => (out, context) => {
        phases.push('motion');
        out.x += context.base.x;
      },
    };
    const rig = new CameraRig({
      target: { x: 30, y: 0 },
      behaviors: [
        motion,
        new CameraEffect((offset, context) => {
          phases.push('effect');
          offset.x = context.elapsed;
          offset.zoom = 0.25;
        }),
        new CameraEffect(offset => {
          offset.x = 3;
          offset.y = 2;
        }),
        {
          phase: 'framing',
          create: () => out => {
            phases.push('framing');
            out.x += 5;
          },
        },
        {
          phase: 'constraint',
          create: () => () => {
            phases.push('constraint');
          },
        },
      ],
    })._createEvaluator();
    const base = step(rig, pose(5), 1);
    const rendered = pose();

    rig.effect(base, rendered, Time.seconds(1));
    expect(phases).toEqual(['framing', 'motion', 'constraint', 'effect']);
    expect(base).toEqual(pose(40));
    expect(rendered).toEqual(pose(44, 2, 0, 1.25));
    rig.effect(base, rendered, Time.seconds(1));
    expect(rendered).toEqual(pose(45, 2, 0, 1.25));
  });
});
