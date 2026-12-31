import { type Application, Scene, SceneDirector, type Seconds, Signal, Time } from '@codexo/exojs';
import { type PointLike } from '@codexo/exojs/math';
import { Container } from '@codexo/exojs/rendering';
import { vi } from 'vitest';

import type { NavigationAgentComponent, NavigationAgentOptions } from '../../../src/navigation/2d/agents/NavigationAgentComponent';
import { NavigationDomain } from '../../../src/navigation/2d/agents/NavigationDomain';
import type { NavigationMovement } from '../../../src/navigation/2d/agents/NavigationMovement';
import { NavigationScheduler } from '../../../src/navigation/2d/agents/NavigationScheduler';
import { Pathfinder } from '../../../src/navigation/2d/Pathfinder';
import { GridSpace } from '../../../src/navigation/2d/spaces/GridSpace';
import type { NavigationSpace } from '../../../src/navigation/types';

export const NAVIGATION_STEP = Time.seconds(1 / 60);

export class NavigationTestScene extends Scene {}
export class OtherNavigationTestScene extends Scene {}

export class TestNavigationMovement implements NavigationMovement {
  public moves = 0;
  public stops = 0;
  public frozen = false;

  public constructor(
    private readonly node: Container,
    public maxSpeed = 1,
  ) {}

  public move(direction: Readonly<PointLike>, distance: number, step: Seconds): void {
    this.moves++;

    if (!this.frozen) {
      const travel = Math.min(this.maxSpeed * step, distance);

      this.node.x += direction.x * travel;
      this.node.y += direction.y * travel;
    }
  }

  public stop(): void {
    this.stops++;
  }
}

/** Real scene/component/system phases; only application services unused by navigation are stubbed. */
export const createNavigationHarness = async (maxQueriesPerStep = 1, register = true) => {
  const errors: Error[] = [];
  const onError = new Signal<[Error]>();

  onError.add(error => errors.push(error));

  const app = {
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError,
  } as unknown as Application;
  const director = new SceneDirector(app, { main: NavigationTestScene, other: OtherNavigationTestScene });

  await director.change(NavigationTestScene);

  const scene = director.currentScene as NavigationTestScene;
  const scheduler = new NavigationScheduler({ maxQueriesPerStep });
  const space = new GridSpace(30, 4);
  const pathfinder = new Pathfinder();

  if (register) {
    scene.systems.add(scheduler);
  }

  const attachAgent = <Payload>(start: PointLike, create: (movement: TestNavigationMovement) => NavigationAgentComponent<Payload>) => {
    const node = new Container();

    node.setPosition(start.x, start.y);

    const movement = new TestNavigationMovement(node);
    const agent = node.addComponent(create(movement));

    scene.addChild(node);

    return { node, movement, agent };
  };

  const addAgent = <Payload = unknown>(start: PointLike = { x: 0.5, y: 0.5 }, options: Partial<NavigationAgentOptions<Payload>> = {}) => {
    const settings = { space, scheduler, ...options };
    const domain = new NavigationDomain<NavigationSpace<Payload>>(settings.space, { scheduler: settings.scheduler, query: pathfinder });

    return attachAgent(start, movement => domain.createAgent(movement, settings));
  };

  const frame = (fixedSteps = 1): void => {
    director._beginFrame();

    try {
      for (let index = 0; index < fixedSteps; index++) {
        director.fixedUpdate(NAVIGATION_STEP);
      }

      director.update(NAVIGATION_STEP);
    } finally {
      director._endFrame();
    }
  };

  return { app, director, scene, scheduler, space, pathfinder, errors, addAgent, attachAgent, frame };
};
