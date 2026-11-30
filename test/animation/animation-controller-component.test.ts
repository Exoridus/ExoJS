import { AnimationClip } from '#animation/AnimationClip';
import { AnimationController } from '#animation/AnimationController';
import { AnimationPhase, AnimationSystem } from '#animation/AnimationSystem';
import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';
import { Container } from '#rendering/Container';

const createApp = (): Application =>
  ({
    animations: new AnimationSystem(),
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  }) as unknown as Application;

const activeScope = async (scene: Scene, app: Application): Promise<SceneScope<void>> => {
  const scope = new SceneScope<void>(app, scene);

  await scope.prepare(undefined);
  scope.activate();

  return scope;
};

const slide = new AnimationClip({
  duration: 1,
  loop: true,
  tracks: {
    x: [
      [0, 0],
      [1, 100],
    ],
  },
});

describe('AnimationController as a component', () => {
  test('animates its node and is advanced by the application while in an active scene', async () => {
    const app = createApp();
    const scene = new Scene();
    const node = new Container();
    const anim = node.addComponent(new AnimationController({ states: { slide } }));

    await activeScope(scene, app);
    expect(app.animations.has(anim)).toBe(false);

    scene.root.addChild(node);
    expect(app.animations.has(anim)).toBe(true);

    app.animations.preFrame(seconds(0.25));
    expect(node.x).toBeCloseTo(25);

    scene.root.removeChild(node);
    expect(app.animations.has(anim)).toBe(false);
  });

  test('a paused scene freezes it unless it asked to run always', async () => {
    const app = createApp();
    const scene = new Scene();
    const frozen = new Container();
    const always = new Container();

    frozen.addComponent(new AnimationController({ states: { slide } }));
    always.addComponent(new AnimationController({ states: { slide }, when: SceneAvailability.Always }));
    scene.root.addChild(frozen, always);

    const scope = await activeScope(scene, app);

    scope.pause();
    app.animations.preFrame(seconds(0.5));
    expect(frozen.x).toBe(0);
    expect(always.x).toBeCloseTo(50);
  });

  test('finalize participants run after every evaluating one', () => {
    const system = new AnimationSystem();
    const order: string[] = [];

    system.add({ destroyed: false, animationPhase: AnimationPhase.Finalize, update: () => order.push('finalize') });
    system.add({ destroyed: false, update: () => order.push('evaluate') });
    system.preFrame(seconds(0.1));
    expect(order).toEqual(['evaluate', 'finalize']);
    expect(system.size).toBe(2);
  });
});
