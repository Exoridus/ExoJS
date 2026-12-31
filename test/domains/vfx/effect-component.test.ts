import { type Application, Color, Prefab, Scene, SceneDirector, SerializationRegistry, Signal, Time } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import { Container } from '@codexo/exojs/rendering';
import { MapObjectSpawner, ObjectLayer, TileMap } from '@codexo/exojs/tilemap';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { defaultSerializationRegistry } from '../../../src/core/serialization/SerializationRegistry';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectComponent, visualEffectComponentType } from '../../../src/vfx/composition/VisualEffectComponent';
import { VisualEffectSystem } from '../../../src/vfx/composition/VisualEffectSystem';

class EffectScene extends Scene {}

const sparks = () =>
  new VisualEffect({
    id: 'sparks',
    parameters: {
      intensity: { type: 'number', default: 10, min: 0, max: 100 },
      color: { type: 'color', default: '#ff8800' },
    },
    timeline: [
      {
        id: 'sparks',
        at: 0,
        duration: 0.1,
        layer: { type: 'particles', simulation: 'cpu', space: 'world', capacity: 64, burst: 8, lifetime: 0.25, speed: [20, 40] },
        bindings: [
          { parameter: 'intensity', property: 'rate' },
          { parameter: 'color', property: 'tint' },
        ],
      },
    ],
  });

const pulse = () => new VisualEffect({ id: 'pulse', timeline: [{ id: 'ring', at: 0, duration: 0.1, layer: { type: 'ring' } }] });

const harness = async () => {
  const app = {
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const director = new SceneDirector(app, { main: EffectScene });
  await director.change(EffectScene);
  const scene = director.currentScene as EffectScene;
  const system = scene.systems.add(new VisualEffectSystem());

  const frame = (seconds = 1 / 60): void => {
    director._beginFrame();

    try {
      director.update(Time.seconds(seconds));
    } finally {
      director._endFrame();
    }
  };

  return { app, scene, system, frame };
};

const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index++) {
    await Promise.resolve();
  }
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('VisualEffectComponent', () => {
  test('plays attached to its node and drains residuals at the last transform when the node is destroyed', async () => {
    const { scene, system, frame } = await harness();
    const torch = new Container().setPosition(100, 50);
    const component = torch.addComponent(new VisualEffectComponent(sparks(), { seed: 4, parameters: { intensity: 0 } }));
    expect(component.instance).toBeNull();
    scene.addChild(torch);
    const instance = component.instance!;
    expect(system.activeCount).toBe(1);
    expect(instance.seed).toBe(4);
    expect(instance.parameters.intensity).toBe(0);
    torch.setPosition(300, 80);
    frame();
    expect(instance.getWorldTransform().x).toBeCloseTo(300);
    torch.destroy();
    expect(instance.state).toBe('draining');
    frame();
    expect(instance.getWorldTransform().x).toBeCloseTo(300);
    expect(instance.destroyed).toBe(false);
    frame(0.5);
    await settle();
    expect(instance.destroyed).toBe(true);
    expect(system.activeCount).toBe(0);
  });

  test('replays fresh runs on re-enable and when looping, and uses an explicit system', async () => {
    const { scene, frame } = await harness();
    const explicit = new VisualEffectSystem({ root: new Container() });
    const node = new Container();
    const component = node.addComponent(new VisualEffectComponent(pulse(), { loop: true, system: explicit }));
    scene.addChild(node);
    const first = component.instance!;
    explicit.update(Time.seconds(0.2));
    await settle();
    expect(component.instance).toBe(first);
    expect(first.state).toBe('playing');
    component.enabled = false;
    expect(component.instance).toBeNull();
    expect(first.destroyed).toBe(true);
    component.enabled = true;
    expect(component.instance).not.toBe(first);
    expect(explicit.activeCount).toBe(1);
    frame();
    explicit.destroy();
  });

  test('attaches to a named target resolved from the node or the scene root and fails explicitly when unresolved', async () => {
    const { app, scene, frame } = await harness();
    const torch = new Container();
    const arm = new Container();
    const socket = new Container().setPosition(30, 0);
    const beacon = new Container().setPosition(500, 20);
    arm.name = 'arm';
    socket.name = 'socket';
    beacon.name = 'beacon';
    arm.addChild(socket);
    // A same-named branch deeper in another child must not capture the path.
    const decoy = new Container();
    const decoyArm = new Container();
    const decoySocket = new Container().setPosition(999, 0);
    decoyArm.name = 'arm';
    decoySocket.name = 'socket';
    decoyArm.addChild(decoySocket);
    decoy.addChild(decoyArm);
    torch.addChild(decoy, arm);
    scene.addChild(beacon);
    const relative = torch.addComponent(new VisualEffectComponent(pulse(), { attachment: 'arm/socket' }));
    const absolute = arm.addComponent(new VisualEffectComponent(pulse(), { attachment: '/beacon' }));
    scene.addChild(torch.setPosition(100, 0));
    frame();
    expect(relative.instance!.getWorldTransform().x).toBeCloseTo(130);
    expect(absolute.instance!.getWorldTransform().x).toBeCloseTo(500);

    const holder = new Container();
    const missing = holder.addComponent(new VisualEffectComponent(pulse(), { attachment: 'arm/missing' }));
    const errors: Error[] = [];
    app.onError.add(error => errors.push(error));
    scene.addChild(holder);
    expect(missing.instance).toBeNull();
    expect(errors.map(error => error.message)).toEqual(['VisualEffectComponent attachment "arm/missing" does not resolve.']);
    const empty = new Container();
    empty.addComponent(new VisualEffectComponent(pulse(), { attachment: 'arm//socket' }));
    scene.addChild(empty);
    expect(errors.at(-1)?.message).toContain('empty path segment');
  });

  test('attaches to a spawned map object by its stable id and finds it again after a respawn', async () => {
    const { scene, frame } = await harness();
    const map = new TileMap({
      name: 'level',
      width: 4,
      height: 4,
      tileWidth: 16,
      tileHeight: 16,
      objectLayers: [
        new ObjectLayer({
          id: 1,
          name: 'entities',
          objects: [
            {
              kind: 'point',
              id: 7,
              name: 'brazier',
              type: 'Brazier',
              x: 120,
              y: 40,
              width: 0,
              height: 0,
              visible: true,
              rotation: 0,
              properties: {},
            },
          ],
        }),
      ],
    });
    const spawner = new MapObjectSpawner({
      Brazier: object => {
        const node = new Container().setPosition(object.x, object.y);
        scene.addChild(node);

        return node;
      },
    });
    let session = await spawner.spawn(map);
    const system = new VisualEffectSystem({ root: scene.root, resolveObject: id => session.get(id) ?? null });
    const holder = new Container();
    const component = holder.addComponent(new VisualEffectComponent(pulse(), { system, attachment: { object: '7' } }));
    scene.addChild(holder);
    frame();
    expect(component.instance!.getWorldTransform().x).toBeCloseTo(120);

    // A level reload spawns a new node for the same map object; re-enabling resolves it again.
    holder.removeComponent(component);
    session.destroy();
    session = await spawner.spawn(map);
    (session.get('7') as Container).setPosition(200, 40);
    holder.addComponent(component);
    frame();
    expect(component.instance!.getWorldTransform().x).toBeCloseTo(200);

    const errors: Error[] = [];
    const app = scene.app as Application;
    app.onError.add(error => errors.push(error));
    const unknown = new Container();
    unknown.addComponent(new VisualEffectComponent(pulse(), { system, attachment: { object: 'nope' } }));
    scene.addChild(unknown);
    expect(errors.map(error => error.message)).toEqual(['VisualEffectComponent attachment object "nope" does not resolve.']);
    session.destroy();
    system.destroy();
  });

  test('round-trips through prefabs with a loaded definition and validates untrusted data', async () => {
    const loader = new Loader();
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(sparks().toJSON())));
    const registry = new SerializationRegistry(defaultSerializationRegistry);
    registry.components.register(VisualEffectComponent, visualEffectComponentType);

    try {
      const definition = await loader.load({ type: VisualEffect, source: 'effects/sparks.vfx.json' });
      const node = new Container();
      node.addComponent(
        new VisualEffectComponent(definition, {
          seed: 9,
          inheritScale: false,
          loop: true,
          attachment: 'socket',
          parameters: { intensity: 5, color: new Color(0, 255, 0, 0.5) },
        }),
      );
      const json = Prefab.from(node, loader, registry).toJSON();
      expect(json.root.components).toEqual([
        {
          $type: 'exojs.vfx.effect',
          $version: 1,
          effect: { $type: 'exojs.vfx', source: 'effects/sparks.vfx.json' },
          seed: 9,
          inheritScale: false,
          loop: true,
          attachment: 'socket',
          parameters: { intensity: 5, color: '#00ff007f' },
        },
      ]);
      const copy = Prefab.fromJSON(json).instantiate(loader, registry);
      const restored = copy.getComponent(VisualEffectComponent)!;
      expect(restored.definition).toBe(definition);
      expect(restored.options.seed).toBe(9);
      expect(restored.options.attachment).toBe('socket');
      expect(restored.options.parameters?.color).toBeInstanceOf(Color);

      const withBody = (body: Record<string, unknown>) => {
        const effect = { $type: 'exojs.vfx', source: 'effects/sparks.vfx.json' };
        const document = { ...json, root: { ...json.root, components: [{ $type: 'exojs.vfx.effect', $version: 1, effect, ...body }] } };

        return () => Prefab.fromJSON(document).instantiate(loader, registry);
      };

      expect(withBody({ parameters: { missing: 1 } })).toThrow('unknown parameter');
      expect(withBody({ parameters: { intensity: 500 } })).toThrow('declared range');
      expect(withBody({ parameters: { color: 'red' } })).toThrow('parameters.color');
      expect(withBody({ seed: -1 })).toThrow('seed');
      expect(withBody({ loop: 'yes' })).toThrow('loop');
      expect(withBody({ attachment: '' })).toThrow('attachment');
      expect(withBody({ attachment: 3 })).toThrow('attachment');
      expect(withBody({ attachment: { object: '' } })).toThrow('attachment');
      expect(withBody({ attachment: { object: '7', extra: 1 } })).toThrow('attachment');
      const referenced = Prefab.fromJSON({
        ...json,
        root: { ...json.root, components: [{ ...(json.root.components![0] as object), attachment: { object: '7' } }] },
      }).instantiate(loader, registry);
      expect(referenced.getComponent(VisualEffectComponent)!.options.attachment).toEqual({ object: '7' });
      expect(Prefab.from(referenced, loader, registry).toJSON().root.components![0]).toMatchObject({ attachment: { object: '7' } });
      referenced.destroy();
      expect(() => Prefab.from(new Container().addComponent(new VisualEffectComponent(sparks())).node, loader, registry)).toThrow(
        'loaded through the loader',
      );
      node.destroy();
      copy.destroy();
    } finally {
      fetch.mockRestore();
      loader.destroy();
    }
  });
});
