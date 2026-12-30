/**
 * Scene-owned lighting: a system built from options alone takes its renderer,
 * application and scene from the registry it is added to, and lights and
 * occluder components join it through scene membership.
 */
import { LightmapLighting, OccluderComponent, PointLight } from '@codexo/exojs/lighting/2d';

import type { Application } from '#core/Application';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { SystemRegistry } from '#core/SystemRegistry';
import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { RenderPipeline } from '#rendering/RenderPipeline';
import { RenderTexture } from '#rendering/texture/RenderTexture';

const createApp = (): Application => {
  const app = {
    framePasses: new RenderPipeline(),
    frameTexture: new RenderTexture(64, 64),
    onResize: new Signal(),
    rendering: {
      supportsColorFormat: (): boolean => true,
      view: {
        center: { x: 32, y: 32 },
        width: 64,
        height: 64,
        rotation: 0,
        getBounds: (): Rectangle => new Rectangle(0, 0, 64, 64),
        getTransform: (): Matrix => new Matrix(),
        getInverseTransform: (): Matrix => new Matrix(),
      },
    },
    width: 64,
    height: 64,
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application & { systems: SystemRegistry };

  (app as { systems: SystemRegistry }).systems = new SystemRegistry({
    app,
    scene: null,
    reportError: error => {
      throw error;
    },
  });

  return app;
};

const lightmapPasses = 6;

const prepared = async (init: (scene: Scene) => void, app = createApp()): Promise<{ app: Application; scope: SceneScope<void> }> => {
  class Lit extends Scene {
    public override init(): void {
      init(this);
    }
  }

  const scope = new SceneScope<void>(app, new Lit());

  await scope.prepare(undefined);

  return { app, scope };
};

describe('options-only lighting in scene.systems', () => {
  test('is in the frame while its scene is active, out of it while retained, and gone after teardown', async () => {
    let lighting: LightmapLighting | null = null;
    const { app, scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
    });

    expect(lighting!.quality).toBe('lightmap');
    expect(app.framePasses.size).toBe(0);

    scope.activate();
    expect(app.framePasses.size).toBe(lightmapPasses);

    scope.suspend();
    expect(app.framePasses.size).toBe(0);

    scope.restore();
    expect(app.framePasses.size).toBe(lightmapPasses);

    await scope.destroy();
    expect(app.framePasses.size).toBe(0);
  });

  test('reading the renderer before the system is added says how to fix it', () => {
    expect(() => new LightmapLighting().quality).toThrow(/not registered with app\.systems or a scene's systems/);
  });
});

describe('lights join through scene membership', () => {
  test('a light in the scene is registered on activation and released when it leaves', async () => {
    const light = new PointLight();
    let lighting: LightmapLighting | null = null;
    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(light);
    });

    expect(lighting!.lights).toEqual([]);

    scope.activate();
    expect(lighting!.lights).toEqual([light]);

    light.parent!.removeChild(light);
    expect(lighting!.lights).toEqual([]);
  });

  test('a system added to an active scene takes in the lights already there', async () => {
    const light = new PointLight();
    const { scope } = await prepared(scene => {
      scene.root.addChild(light);
    });

    scope.activate();

    const lighting = scope.systems.add(new LightmapLighting());

    expect(lighting.lights).toEqual([light]);
  });

  test('an explicit registration is kept when the light leaves, and when the system is removed', async () => {
    const auto = new PointLight();
    const pinned = new PointLight();
    let lighting: LightmapLighting | null = null;
    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(auto);
      scene.root.addChild(lighting.add(pinned));
    });

    scope.activate();
    expect(lighting!.lights).toEqual([pinned, auto]);

    scope.scene.root.removeChild(pinned);
    expect(lighting!.lights).toEqual([pinned, auto]);

    scope.systems.remove(lighting!);
    expect(lighting!.lights).toEqual([pinned]);
  });

  test('with two lighting systems nothing is guessed', async () => {
    const light = new PointLight();
    let first: LightmapLighting | null = null;
    let second: LightmapLighting | null = null;
    const { scope } = await prepared(scene => {
      first = scene.systems.add(new LightmapLighting());
      second = scene.systems.add(new LightmapLighting());
      scene.root.addChild(light);
    });

    scope.activate();

    expect(first!.lights).toEqual([]);
    expect(second!.lights).toEqual([]);
  });

  test('a scene without lighting falls back to the only one in app.systems', async () => {
    const app = createApp();
    const global = (app as unknown as { systems: SystemRegistry }).systems.add(new LightmapLighting());
    const light = new PointLight();
    const { scope } = await prepared(scene => {
      scene.root.addChild(light);
    }, app);

    scope.activate();

    expect(global.lights).toEqual([light]);
  });
});

describe('OccluderComponent', () => {
  test('registers its source while active and collects the node bounds as a closed outline', async () => {
    const wall = new Container();
    let lighting: LightmapLighting | null = null;

    wall.getLocalBounds = (): Rectangle => new Rectangle(0, 0, 10, 4);

    const occluder = wall.addComponent(new OccluderComponent());
    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(wall);
    });

    expect(lighting!.occluders).toEqual([]);

    scope.activate();
    expect(lighting!.occluders).toEqual([occluder.source]);

    const segments: number[][] = [];

    occluder.source.collect(new Rectangle(0, 0, 64, 64), {
      addSegment: () => {},
      addPolyline: (points, closed) => segments.push([...Array.from(points), closed ? 1 : 0]),
      addDrawable: () => false,
    });
    expect(segments).toEqual([[0, 0, 10, 0, 10, 4, 0, 4, 1]]);

    occluder.enabled = false;
    expect(lighting!.occluders).toEqual([]);
  });

  test('an explicit lighting option wins over scene membership', async () => {
    const wall = new Container();
    const chosen = new LightmapLighting(createApp());
    const occluder = wall.addComponent(new OccluderComponent('bounds', { lighting: chosen }));
    const { scope } = await prepared(scene => {
      scene.systems.add(new LightmapLighting());
      scene.systems.add(new LightmapLighting());
      scene.root.addChild(wall);
    });

    scope.activate();

    expect(chosen.occluders).toEqual([occluder.source]);
  });
});

const appSystems = (app: Application): SystemRegistry => (app as unknown as { systems: SystemRegistry }).systems;

/** Lets `app.systems` members see `scope`'s scene as the one on screen. */
const showing = (app: Application, scope: SceneScope<void>): void => {
  (app as unknown as { scenes: { currentScene: Scene } }).scenes = { currentScene: scope.scene };
};

describe('options-only lighting in app.systems', () => {
  test('is in the frame while registered, leaves it on removal, and builds a new renderer when added again', () => {
    const app = createApp();
    const lighting = new LightmapLighting();

    appSystems(app).add(lighting);
    expect(app.framePasses.size).toBe(lightmapPasses);
    expect(lighting.quality).toBe('lightmap');

    appSystems(app).remove(lighting);
    expect(app.framePasses.size).toBe(0);
    expect(() => lighting.quality).toThrow(/not registered with app\.systems/);

    const other = createApp();

    appSystems(other).add(lighting);
    expect(other.framePasses.size).toBe(lightmapPasses);
    expect(app.framePasses.size).toBe(0);

    expect(() => appSystems(app).add(lighting)).toThrow('already belongs to another system registry');
    appSystems(other).destroy();
    expect(other.framePasses.size).toBe(0);
  });

  test('a buffered add cancelled in the same frame leaves no frame passes or renderer behind', () => {
    const app = createApp();
    const lighting = new LightmapLighting();
    const systems = appSystems(app);

    systems._beginFrame();
    systems.add(lighting);
    systems.remove(lighting);
    systems._endFrame();

    expect(app.framePasses.size).toBe(0);
    expect(() => lighting.quality).toThrow(/not registered with app\.systems/);
  });
});

describe('automatic association follows registry changes', () => {
  test('app lighting added while a scene is on screen takes in its lights', async () => {
    const app = createApp();
    const light = new PointLight();
    const { scope } = await prepared(scene => scene.root.addChild(light), app);

    scope.activate();
    showing(app, scope);

    const global = appSystems(app).add(new LightmapLighting());

    expect(global.lights).toEqual([light]);
  });

  test('scene lighting added later takes over lights that joined app lighting, and hands them back when removed', async () => {
    const app = createApp();
    const global = appSystems(app).add(new LightmapLighting());
    const light = new PointLight();
    const { scope } = await prepared(scene => scene.root.addChild(light), app);

    scope.activate();
    showing(app, scope);
    expect(global.lights).toEqual([light]);

    const local = scope.systems.add(new LightmapLighting());

    expect(local.lights).toEqual([light]);
    expect(global.lights).toEqual([]);

    scope.systems.remove(local);
    expect(local.lights).toEqual([]);
    expect(global.lights).toEqual([light]);
  });

  test('a second scene lighting makes the choice ambiguous; removing one leaves the other in charge', async () => {
    const light = new PointLight();
    const wall = new Container();

    wall.getLocalBounds = (): Rectangle => new Rectangle(0, 0, 10, 4);

    const occluder = wall.addComponent(new OccluderComponent());
    let first: LightmapLighting | null = null;
    const { scope } = await prepared(scene => {
      first = scene.systems.add(new LightmapLighting());
      scene.root.addChild(light, wall);
    });

    scope.activate();
    expect(first!.lights).toEqual([light]);
    expect(first!.occluders).toEqual([occluder.source]);

    const second = scope.systems.add(new LightmapLighting());

    expect(first!.lights).toEqual([]);
    expect(second.lights).toEqual([]);
    expect(first!.occluders).toEqual([]);

    scope.systems.remove(first!);
    expect(second.lights).toEqual([light]);
    expect(second.occluders).toEqual([occluder.source]);
  });

  test('an explicit registration is never moved by registry changes', async () => {
    const app = createApp();
    const global = appSystems(app).add(new LightmapLighting());
    const light = new PointLight();
    const { scope } = await prepared(scene => scene.root.addChild(global.add(light)), app);

    scope.activate();
    showing(app, scope);
    scope.systems.add(new LightmapLighting());

    expect(global.lights).toEqual([light]);
  });

  test('tearing a scene down leaves none of its lights with app lighting', async () => {
    const app = createApp();
    const global = appSystems(app).add(new LightmapLighting());
    const light = new PointLight();
    const { scope } = await prepared(scene => {
      scene.systems.add(new LightmapLighting());
      scene.root.addChild(light);
    }, app);

    scope.activate();
    showing(app, scope);
    await scope.destroy();

    expect(global.lights).toEqual([]);
  });
});

describe('OccluderComponent reattachment', () => {
  test('a component moved to another node registers a source for the new node only', async () => {
    const first = new Container();
    const second = new Container();

    first.getLocalBounds = (): Rectangle => new Rectangle(0, 0, 10, 4);
    second.getLocalBounds = (): Rectangle => new Rectangle(0, 0, 2, 2);
    second.x = 20;

    const occluder = first.addComponent(new OccluderComponent());
    let lighting: LightmapLighting | null = null;
    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(first, second);
    });

    scope.activate();

    const old = occluder.source;

    first.removeComponent(occluder);
    expect(lighting!.occluders).toEqual([]);
    expect(() => occluder.source).toThrow(/attached to a node/);

    second.addComponent(occluder);
    expect(occluder.source).not.toBe(old);
    expect(lighting!.occluders).toEqual([occluder.source]);

    const segments: number[][] = [];

    occluder.source.collect(new Rectangle(0, 0, 64, 64), {
      addSegment: () => {},
      addPolyline: (points, closed) => segments.push([...Array.from(points), closed ? 1 : 0]),
      addDrawable: () => false,
    });
    expect(segments).toEqual([[20, 0, 22, 0, 22, 2, 20, 2, 1]]);
  });

  test('a source passed as the shape is reused, not rebuilt, across nodes', async () => {
    const source = { collect: vi.fn() };
    const first = new Container();
    const second = new Container();
    const occluder = first.addComponent(new OccluderComponent(source));

    first.removeComponent(occluder);
    second.addComponent(occluder);
    expect(occluder.source).toBe(source);
  });
});

describe('OccluderComponent bounds of nodes without an extent of their own', () => {
  test('a container uses the world box around its content', () => {
    const group = new Container();
    const child = new Container();

    child.getLocalBounds = (): Rectangle => new Rectangle(0, 0, 10, 4);
    child.x = 5;
    group.addChild(child);
    group.y = 2;

    const occluder = group.addComponent(new OccluderComponent());
    const segments: number[][] = [];

    occluder.source.collect(new Rectangle(0, 0, 64, 64), {
      addSegment: () => {},
      addPolyline: (points, closed) => segments.push([...Array.from(points), closed ? 1 : 0]),
      addDrawable: () => false,
    });
    expect(segments).toEqual([[5, 2, 15, 2, 15, 6, 5, 6, 1]]);
  });
});

describe('lighting registrations that outlive scene membership', () => {
  test('a registered system destroyed by hand can still be removed and torn down', async () => {
    const app = createApp();
    const lighting = appSystems(app).add(new LightmapLighting());

    lighting.destroy();
    expect(() => appSystems(app).remove(lighting)).not.toThrow();
    expect(app.framePasses.size).toBe(0);
  });

  test('a source registered explicitly stays registered when a component using it leaves', async () => {
    const source = { collect: vi.fn() };
    const wall = new Container();
    let lighting: LightmapLighting | null = null;

    wall.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      lighting.occludeFrom(source);
      scene.root.addChild(wall);
    });

    scope.activate();
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(wall);
    expect(lighting!.occluders).toEqual([source]);
  });

  test('a source registered explicitly after a component registered it stays registered when the component leaves', async () => {
    const source = { collect: vi.fn() };
    const wall = new Container();
    let lighting: LightmapLighting | null = null;

    wall.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(wall);
    });

    scope.activate();
    lighting!.occludeFrom(source);
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(wall);
    expect(lighting!.occluders).toEqual([source]);

    expect(lighting!.stopOccluding(source)).toBe(true);
    expect(lighting!.occluders).toEqual([]);
  });

  test('two components sharing a source keep it registered until the last one leaves', async () => {
    const source = { collect: vi.fn() };
    const first = new Container();
    const second = new Container();
    let lighting: LightmapLighting | null = null;

    first.addComponent(new OccluderComponent(source));
    second.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(first, second);
    });

    scope.activate();
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(first);
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(second);
    expect(lighting!.occluders).toEqual([]);
  });

  test('stopOccluding releases only the explicit registration of a source a component still uses', async () => {
    const source = { collect: vi.fn() };
    const wall = new Container();
    let lighting: LightmapLighting | null = null;

    wall.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      lighting.occludeFrom(source);
      scene.root.addChild(wall);
    });

    scope.activate();
    expect(lighting!.stopOccluding(source)).toBe(true);
    expect(lighting!.stopOccluding(source)).toBe(false);
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(wall);
    expect(lighting!.occluders).toEqual([]);
  });

  test('cleared components can leave safely and the remaining component rejoins on scene restoration', async () => {
    const source = { collect: (): void => {} };
    const first = new Container();
    const second = new Container();
    let lighting: LightmapLighting | null = null;

    first.addComponent(new OccluderComponent(source));
    second.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      lighting.occludeFrom(source);
      scene.root.addChild(first, second);
    });

    scope.activate();
    expect(lighting!.clearOccluders()).toBe(lighting);
    expect(lighting!.occluders).toEqual([]);
    expect(lighting!.stopOccluding(source)).toBe(false);

    expect(() => scope.scene.root.removeChild(first)).not.toThrow();
    expect(lighting!.occluders).toEqual([]);

    scope.suspend();
    scope.restore();
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(second);
    expect(lighting!.occluders).toEqual([]);
    await scope.destroy();
  });

  test('a cleared component leaving does not release a later explicit registration of its source', async () => {
    const source = { collect: (): void => {} };
    const wall = new Container();
    let lighting: LightmapLighting | null = null;

    wall.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(wall);
    });

    scope.activate();
    lighting!.clearOccluders();
    lighting!.occludeFrom(source);

    scope.scene.root.removeChild(wall);
    expect(lighting!.occluders).toEqual([source]);
    expect(lighting!.stopOccluding(source)).toBe(true);
    expect(lighting!.occluders).toEqual([]);
    await scope.destroy();
  });

  test('a cleared component with an explicit lighting option rejoins when re-enabled', async () => {
    const chosen = new LightmapLighting(createApp());
    const wall = new Container();
    const component = wall.addComponent(new OccluderComponent('bounds', { lighting: chosen }));
    const { scope } = await prepared(scene => scene.root.addChild(wall));

    scope.activate();
    chosen.clearOccluders();
    scope.systems.add(new LightmapLighting());
    expect(chosen.occluders).toEqual([]);

    component.enabled = false;
    component.enabled = true;
    expect(chosen.occluders).toEqual([component.source]);

    component.enabled = false;
    expect(chosen.occluders).toEqual([]);
    await scope.destroy();
    chosen.destroy();
  });

  test("a component moving between systems preserves the first system's explicit source registration", async () => {
    const app = createApp();
    const global = appSystems(app).add(new LightmapLighting());
    const source = { collect: (): void => {} };
    const wall = new Container();
    const component = wall.addComponent(new OccluderComponent(source));
    const { scope } = await prepared(scene => scene.root.addChild(wall), app);

    global.occludeFrom(source);
    scope.activate();
    showing(app, scope);

    const local = scope.systems.add(new LightmapLighting());

    expect(global.occluders).toEqual([source]);
    expect(local.occluders).toEqual([source]);

    component.enabled = false;
    expect(local.occluders).toEqual([]);
    expect(global.occluders).toEqual([source]);

    component.enabled = true;
    scope.systems.remove(local);
    expect(local.occluders).toEqual([]);
    expect(global.occluders).toEqual([source]);
    expect(global.stopOccluding(source)).toBe(true);
    expect(global.occluders).toEqual([source]);

    scope.scene.root.removeChild(wall);
    expect(global.occluders).toEqual([]);
    await scope.destroy();
    appSystems(app).destroy();
  });

  test('the same source has independent explicit and component claims on different systems', async () => {
    const source = { collect: (): void => {} };
    const first = new LightmapLighting(createApp());
    const second = new LightmapLighting(createApp());
    const firstWall = new Container();
    const secondWall = new Container();

    firstWall.addComponent(new OccluderComponent(source, { lighting: first }));
    secondWall.addComponent(new OccluderComponent(source, { lighting: second }));
    first.occludeFrom(source);
    second.occludeFrom(source);

    const { scope } = await prepared(scene => scene.root.addChild(firstWall, secondWall));

    scope.activate();
    expect(first.occluders).toEqual([source]);
    expect(second.occluders).toEqual([source]);

    expect(first.stopOccluding(source)).toBe(true);
    scope.scene.root.removeChild(firstWall);
    expect(first.occluders).toEqual([]);
    expect(second.occluders).toEqual([source]);

    scope.scene.root.removeChild(secondWall);
    expect(second.occluders).toEqual([source]);
    first.clearOccluders();
    expect(second.stopOccluding(source)).toBe(true);
    expect(second.occluders).toEqual([]);

    await scope.destroy();
    first.destroy();
    second.destroy();
  });

  test("repeated component adoption and release do not create or consume another owner's claim", async () => {
    const source = { collect: (): void => {} };
    const first = new Container();
    const second = new Container();
    const component = first.addComponent(new OccluderComponent(source));
    let lighting: LightmapLighting | null = null;

    second.addComponent(new OccluderComponent(source));

    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(first, second);
    });

    scope.activate();
    lighting!._adoptOccluder(component);
    scope.scene.root.removeChild(first);
    lighting!._releaseOccluder(component);
    expect(lighting!.occluders).toEqual([source]);

    scope.scene.root.removeChild(second);
    expect(lighting!.occluders).toEqual([]);
    await scope.destroy();
  });

  test('clearing and destroying a system repeatedly leaves component teardown safe', async () => {
    const wall = new Container();
    const component = wall.addComponent(new OccluderComponent());
    let lighting: LightmapLighting | null = null;
    const { scope } = await prepared(scene => {
      lighting = scene.systems.add(new LightmapLighting());
      scene.root.addChild(wall);
    });

    scope.activate();
    lighting!.clearOccluders().clearOccluders();
    lighting!.destroy();
    lighting!.destroy();
    scope.systems.remove(lighting!);
    component.enabled = false;
    expect(lighting!.occluders).toEqual([]);
    await expect(scope.destroy()).resolves.toBeUndefined();
  });
});
