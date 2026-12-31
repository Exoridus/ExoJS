import { Vector3 } from '@codexo/exojs/math';
import { Node3D } from '@codexo/exojs/rendering/3d';

import type { Application } from '#core/Application';
import { BehaviorComponent } from '#core/BehaviorComponent';
import { Component } from '#core/Component';
import type { ComponentNode } from '#core/ComponentNode';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';
import { Container } from '#rendering/Container';
import type { RenderingContext } from '#rendering/RenderingContext';

const createAppStub = (): Application =>
  ({
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  }) as unknown as Application;

const activate = async (scene = new Scene()): Promise<SceneScope<void>> => {
  const scope = new SceneScope(createAppStub(), scene);

  await scope.prepare(undefined);
  scope.activate();

  return scope;
};

class SpatialTag extends Component<Node3D> {}
class SpatialValue extends Component<Node3D> {
  public value = 0;
}
class OrdinaryTag extends Component {}
class SharedTag extends Component<ComponentNode> {}

class Recorder extends Component<Node3D> {
  public constructor(public readonly log: string[]) {
    super();
  }

  protected override onAttach(): void {
    this.log.push('attach');
  }

  protected override onEnable(): void {
    this.log.push('enable');
  }

  protected override onDisable(): void {
    this.log.push('disable');
  }

  protected override onDetach(): void {
    this.log.push('detach');
  }

  protected override onDestroy(): void {
    this.log.push('destroy');
  }

  protected override onSceneChange(): void {
    this.log.push(this.scene === null ? 'leave' : 'enter');
  }
}

describe('spatial component ownership', () => {
  test('components keep exact-class lookup and reusable detached instances', () => {
    const node = new Node3D();
    const other = new Node3D();
    const component = new SpatialTag();

    expect(node.components).toBe(other.components);
    expect(node.addComponent(component)).toBe(component);
    expect(node.addComponent(component)).toBe(component);
    expect(node.getComponent(SpatialTag)).toBe(component);
    expect(node.getComponent(SpatialValue)).toBeNull();
    expect(() => node.addComponent(new SpatialTag())).toThrow(/already has/);
    expect(() => other.addComponent(component)).toThrow(/one node/);
    const snapshot = node.components;
    node.addComponent(new SpatialValue());
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot).toEqual([component]);
    expect(node.removeComponent(new SpatialTag())).toBeNull();
    expect(node.removeComponent(SpatialTag)).toBe(component);
    expect(component.attached).toBe(false);
    expect(component.destroyed).toBe(false);
    expect(other.addComponent(component)).toBe(component);
    other.destroy();
    expect(component.destroyed).toBe(true);
    expect(() => node.addComponent(component)).toThrow(/destroyed/);
    node.destroy();
  });

  test('counts track component-bearing nodes across nested moves and final removal', () => {
    const root = new Node3D();
    const a = new Node3D();
    const b = new Node3D();
    const child = new Node3D();
    root.addChild(a, b);
    a.addChild(child);
    child.addComponent(new SpatialTag());
    child.addComponent(new SpatialValue());
    expect([root._componentNodes, a._componentNodes, b._componentNodes, child._componentNodes]).toEqual([1, 1, 0, 1]);
    b.addChild(child);
    expect([root._componentNodes, a._componentNodes, b._componentNodes, child._componentNodes]).toEqual([1, 0, 1, 1]);
    child.removeComponent(SpatialTag);
    expect(root._componentNodes).toBe(1);
    child.removeComponent(SpatialValue);
    expect([root._componentNodes, b._componentNodes, child._componentNodes]).toEqual([0, 0, 0]);
    root.destroy();
  });

  test('failed or self-cancelled attachment restores empty membership', () => {
    class Failed extends Component<Node3D> {
      protected override onAttach(): void {
        throw new Error('attach failure');
      }
    }
    class Cancelled extends Component<Node3D> {
      protected override onAttach(): void {
        this.node.removeComponent(this);
      }
    }
    const root = new Node3D();
    const child = new Node3D();
    root.addChild(child);
    const failed = new Failed();
    expect(() => child.addComponent(failed)).toThrow('attach failure');
    expect(failed.attached).toBe(false);
    expect(child.components).toEqual([]);
    expect(root._componentNodes).toBe(0);
    const cancelled = child.addComponent(new Cancelled());
    expect(cancelled.attached).toBe(false);
    expect(root._componentNodes).toBe(0);
    root.destroy();
  });

  test('destruction completes all component and observer steps after hook failures', () => {
    const log: string[] = [];
    class Failed extends Recorder {
      protected override onDestroy(): void {
        super.onDestroy();

        throw new Error('component failure');
      }
    }
    class Following extends Component<Node3D> {
      protected override onDestroy(): void {
        log.push('following');
      }
    }
    const root = new Node3D();
    root.addComponent(new Failed(log));
    root.addComponent(new Following());
    root.onDestroy.add(() => {
      log.push('observer');

      throw new Error('observer failure');
    });
    root.onDestroy.add(() => {
      log.push('last observer');
    });
    expect(() => root.destroy()).toThrow('component failure');
    expect(log).toEqual(['attach', 'detach', 'destroy', 'following', 'observer', 'last observer']);
    expect(root.destroyed).toBe(true);
    expect(root.components).toEqual([]);
    expect(root._componentNodes).toBe(0);
    expect(() => root.addComponent(new SpatialTag())).toThrow(/destroyed/);
    expect(() => root.position.set(1, 2, 3)).toThrow(/destroyed/);
    expect(() => root.destroy()).not.toThrow();
  });
});

describe('explicit shared scene runtime', () => {
  test('pre-activation roots join the same runtime and query index as ordinary 2D nodes', async () => {
    const scene = new Scene();
    const root = new Node3D();
    const child = new Node3D();
    const ordinary = new Container();
    root.addChild(child);
    const spatial = child.addComponent(new SpatialTag());
    const neutralSpatial = child.addComponent(new SharedTag());
    const neutralOrdinary = ordinary.addComponent(new SharedTag());
    ordinary.addComponent(new OrdinaryTag());
    scene.root.addChild(ordinary);
    expect(scene.attachComponentRoot(root)).toBe(root);
    expect(scene.attachComponentRoot(root)).toBe(root);
    expect(spatial.scene).toBeNull();
    const scope = await activate(scene);
    expect(spatial.active).toBe(true);
    expect(neutralSpatial.scene).toBe(scene);
    expect(neutralOrdinary.scene).toBe(scene);
    expect([...scene.query(SpatialTag)].map(([node]) => node)).toEqual([child]);
    expect([...scene.query(OrdinaryTag)].map(([node]) => node)).toEqual([ordinary]);
    expect(new Set([...scene.query(SharedTag)].map(([node]) => node))).toEqual(new Set([ordinary, child]));
    expect(spatial._runtime).toBe(neutralOrdinary._runtime);
    await scope.destroy();
    expect(root.destroyed).toBe(false);
    expect(spatial.scene).toBeNull();
    expect(spatial.active).toBe(false);
    expect(spatial.attached).toBe(true);
    root.destroy();
  });

  test('empty attached roots create no runtime until a component is added', async () => {
    const scene = new Scene();
    const root = scene.attachComponentRoot(new Node3D());
    const scope = await activate(scene);
    expect(scope.componentRuntime(false)).toBeNull();
    const tag = root.addComponent(new SpatialTag());
    expect(scope.componentRuntime(false)).not.toBeNull();
    expect(tag.scene).toBe(scene);
    expect(scene.query(SpatialTag).size).toBe(1);
    await scope.destroy();
    root.destroy();
  });

  test('attachment and detachment report ownership and activation once', async () => {
    const log: string[] = [];
    const root = new Node3D();
    const recorder = root.addComponent(new Recorder(log));
    const scene = new Scene();
    const scope = await activate(scene);
    scene.attachComponentRoot(root);
    scene.attachComponentRoot(root);
    expect(log).toEqual(['attach', 'enter', 'enable']);
    scene.detachComponentRoot(root);
    scene.detachComponentRoot(root);
    expect(log).toEqual(['attach', 'enter', 'enable', 'disable', 'leave']);
    expect(scene.query(Recorder).size).toBe(0);
    expect(recorder.attached).toBe(true);
    scene.attachComponentRoot(root);
    expect(log.slice(-2)).toEqual(['enter', 'enable']);
    await scope.destroy();
    root.destroy();
  });

  test('same-scene reparenting preserves activation; leaving and joining another scene changes it', async () => {
    const log: string[] = [];
    const scene = new Scene();
    const otherScene = new Scene();
    const root = scene.attachComponentRoot(new Node3D());
    const otherRoot = otherScene.attachComponentRoot(new Node3D());
    const a = new Node3D();
    const b = new Node3D();
    const child = new Node3D();
    root.addChild(a, b);
    a.addChild(child);
    const recorder = child.addComponent(new Recorder(log));
    const scope = await activate(scene);
    const otherScope = await activate(otherScene);
    log.length = 0;
    b.addChild(child);
    expect(log).toEqual([]);
    expect(recorder.scene).toBe(scene);
    expect(scene.query(Recorder).size).toBe(1);
    otherRoot.addChild(child);
    expect(log).toEqual(['disable', 'leave', 'enter', 'enable']);
    expect(recorder.scene).toBe(otherScene);
    expect(scene.query(Recorder).size).toBe(0);
    expect(otherScene.query(Recorder).size).toBe(1);
    expect([root._componentNodes, otherRoot._componentNodes]).toEqual([0, 1]);
    await scope.destroy();
    await otherScope.destroy();
    root.destroy();
    otherRoot.destroy();
  });

  test('a departure callback can supersede an in-flight reparent without duplicate ownership', async () => {
    const destination = new Node3D();
    class Redirect extends Component<Node3D> {
      protected override onDisable(): void {
        destination.addChild(this.node);
      }
    }
    const scene = new Scene();
    const root = scene.attachComponentRoot(new Node3D());
    const moving = new Node3D();
    root.addChild(moving);
    moving.addComponent(new Redirect());
    const requested = new Node3D();
    const scope = await activate(scene);
    requested.addChild(moving);
    expect(moving.parent).toBe(destination);
    expect(requested.children).toEqual([]);
    expect(root.children).toEqual([]);
    expect(destination.children).toEqual([moving]);
    expect(scene.query(Redirect).size).toBe(0);
    await scope.destroy();
    root.destroy();
    requested.destroy();
    destination.destroy();
  });

  test('scene anchoring rejects parented, dead, and multiply-owned roots', async () => {
    const scene = new Scene();
    const other = new Scene();
    const parent = new Node3D();
    const root = new Node3D();
    parent.addChild(root);
    expect(() => scene.attachComponentRoot(root)).toThrow(/unparented/);
    root.removeFromParent();
    scene.attachComponentRoot(root);
    expect(() => other.attachComponentRoot(root)).toThrow(/already belongs/);
    expect(() => parent.addChild(root)).toThrow(/Detach/);
    expect(root.parent).toBeNull();
    scene.detachComponentRoot(root);
    other.attachComponentRoot(root);
    root.destroy();
    expect(() => scene.attachComponentRoot(root)).toThrow(/live/);
    const scope = await activate(scene);
    await scope.destroy();
    expect(() => scene.attachComponentRoot(new Node3D())).toThrow(/live/);
    parent.destroy();
  });

  test('destroying a borrowed root releases scene membership and permits a fresh root', async () => {
    const scene = new Scene();
    const root = scene.attachComponentRoot(new Node3D());
    const component = root.addComponent(new SpatialTag());
    const scope = await activate(scene);
    root.destroy();
    expect(component.destroyed).toBe(true);
    expect(component.scene).toBeNull();
    expect(scene.query(SpatialTag).size).toBe(0);
    const replacement = scene.attachComponentRoot(new Node3D());
    replacement.addComponent(new SpatialTag());
    expect(scene.query(SpatialTag).size).toBe(1);
    await scope.destroy();
    replacement.destroy();
  });

  test('scene.track makes spatial tree destruction explicit', async () => {
    const scene = new Scene();
    const root = scene.attachComponentRoot(scene.track(new Node3D()));
    const tag = root.addComponent(new SpatialTag());
    const scope = await activate(scene);
    await scope.destroy();
    expect(root.destroyed).toBe(true);
    expect(tag.destroyed).toBe(true);
    expect(tag.scene).toBeNull();
  });

  test('component disable hooks read live world transforms before spatial resources are released', async () => {
    const read = new Vector3();
    class ReadTransform extends Component<Node3D> {
      protected override onDisable(): void {
        expect(this.node.destroyed).toBe(true);
        this.node.transform.toWorld(new Vector3(), read);
        expect(() => this.node.position.set(0, 0, 0)).toThrow(/destroyed/);
      }
    }
    const scene = new Scene();
    const root = scene.attachComponentRoot(new Node3D().setPosition(3, 5, 7));
    const child = new Node3D().setPosition(11, 13, 17);
    root.addChild(child);
    child.addComponent(new ReadTransform());
    const scope = await activate(scene);
    child.destroy();
    expect(read).toEqual(new Vector3(14, 18, 24));
    await scope.destroy();
    root.destroy();
  });

  test('the original scheduler ticks spatial behavior once per frame regardless of views', async () => {
    class Tick extends BehaviorComponent<Node3D> {
      public updates = 0;
      public fixed = 0;

      public override update(): void {
        this.updates++;
      }

      public override fixedUpdate(): void {
        this.fixed++;
      }
    }
    const scene = new Scene();
    const root = scene.attachComponentRoot(new Node3D());
    const tick = root.addComponent(new Tick());
    const scope = await activate(scene);
    scope._beginFrame();
    scope.fixedUpdate(seconds(1 / 60));
    scope.fixedUpdate(seconds(1 / 60));
    scope.update(seconds(1 / 60));
    const context = { render() {} } as unknown as RenderingContext;
    scope.draw(context);
    scope.draw(context);
    scope._endFrame();
    expect([tick.updates, tick.fixed]).toEqual([1, 2]);
    tick.enabled = false;
    scope.update(seconds(1 / 60));
    expect(tick.updates).toBe(1);
    await scope.destroy();
    root.destroy();
  });

  test('spatial joins during a frame use the same publication boundary and changed queries', async () => {
    const scene = new Scene();
    const root = scene.attachComponentRoot(new Node3D());
    const scope = await activate(scene);
    const query = scene.query(SpatialValue).changed();
    scope._beginFrame();
    const component = root.addComponent(new SpatialValue());
    expect(component.scene).toBe(scene);
    expect(component.active).toBe(false);
    expect(query.size).toBe(0);
    scope._endFrame();
    expect(component.active).toBe(true);
    expect([...query].map(([, value]) => value)).toEqual([component]);
    expect([...query]).toEqual([]);
    component.value = 42;
    component.markChanged();
    expect([...query].map(([, value]) => value.value)).toEqual([42]);
    root.removeComponent(component);
    expect(scene.query(SpatialValue).size).toBe(0);
    await scope.destroy();
    root.destroy();
  });
});

describe.each(['2D', '3D'] as const)('%s reentrant component ownership', dimension => {
  const createNode = () => (dimension === '2D' ? new Container() : new Node3D());

  test('a failed outer attach cannot undo a replacement or a successful transfer', () => {
    const source = createNode();
    const destination = createNode();
    class Transfer extends Component<ComponentNode> {
      protected override onAttach(): void {
        if (this === original && this.node === source) {
          source.removeComponent(this);
          source.addComponent(replacement);
          destination.addComponent(original);

          throw new Error('outer attach');
        }
      }
    }
    const original = new Transfer();
    const replacement = new Transfer();

    expect(() => source.addComponent(original)).toThrow('outer attach');
    expect(source.getComponent(Transfer)).toBe(replacement);
    expect(destination.getComponent(Transfer)).toBe(original);
    expect(original.node).toBe(destination);
    expect(replacement.node).toBe(source);
    source.destroy();
    destination.destroy();
  });

  test('an earlier destroy hook can rescue a sibling from the node snapshot', () => {
    const source = createNode();
    const destination = createNode();
    const sibling = new SharedTag();
    class Rescue extends Component<ComponentNode> {
      protected override onDestroy(): void {
        source.removeComponent(sibling);
        destination.addComponent(sibling);
      }
    }
    source.addComponent(new Rescue());
    source.addComponent(sibling);
    source.destroy();
    expect(sibling.destroyed).toBe(false);
    expect(sibling.node).toBe(destination);
    destination.destroy();
    expect(sibling.destroyed).toBe(true);
  });

  test('a nested detach and reattach to the same live node supersedes the outer removal', async () => {
    const scene = new Scene();
    const scope = await activate(scene);
    const node = createNode();

    if (node instanceof Container) {
      scene.root.addChild(node);
    } else {
      scene.attachComponentRoot(node);
    }

    let detaches = 0;
    class Rejoin extends Component<ComponentNode> {
      protected override onDisable(): void {
        if (!this.destroyed) {
          node.removeComponent(this);
          node.addComponent(component);
        }
      }

      protected override onDetach(): void {
        detaches++;
      }
    }
    const component = new Rejoin();
    node.addComponent(component);

    for (let i = 1; i <= 20; i++) {
      node.removeComponent(component);
      expect(detaches).toBe(i);
      expect(node.getComponent(Rejoin)).toBe(component);
      expect(component.scene).toBe(scene);
      expect(component.active).toBe(true);
      expect(node._componentNodes).toBe(1);
    }

    component.destroy();
    expect(node._componentNodes).toBe(0);
    await scope.destroy();
    node.destroy();
  });
});

test('a sibling transfer from a disable hook disables the old binding before activating the next', async () => {
  const scene = new Scene();
  const scope = await activate(scene);
  const a = new Container();
  const b = new Container();
  scene.root.addChild(a);
  scene.root.addChild(b);
  const log: string[] = [];
  class Sibling extends Component<ComponentNode> {
    protected override onDisable(): void {
      log.push(this.node === a ? 'leave a' : 'leave b');
    }

    protected override onEnable(): void {
      log.push(this.node === a ? 'enter a' : 'enter b');
    }
  }
  const sibling = a.addComponent(new Sibling());
  class Mover extends Component<ComponentNode> {
    protected override onDisable(): void {
      a.removeComponent(sibling);
      b.addComponent(sibling);
    }
  }
  const mover = a.addComponent(new Mover());
  mover.enabled = false;
  expect(sibling.active).toBe(true);
  expect(log).toEqual(['enter a', 'leave a', 'enter b']);
  await scope.destroy();
});

test('a failed enable does not roll back a successful activation in a new scene', async () => {
  const first = await activate();
  const second = await activate();
  const node = new Container();
  first.scene.root.addChild(node);
  class Migrating extends Component<ComponentNode> {
    protected override onEnable(): void {
      if (this.scene === first.scene) {
        second.scene.root.addChild(node);

        throw new Error('first activation failed');
      }
    }
  }
  const component = node.addComponent(new Migrating());
  expect(component.scene).toBe(second.scene);
  expect(component.active).toBe(true);
  await first.destroy();
  await second.destroy();
});
