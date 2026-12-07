import type { Application } from '#core/Application';
import { Component } from '#core/Component';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { Container } from '#rendering/Container';

const createApp = (): Application =>
  ({
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  }) as unknown as Application;

class SceneObserver extends Component {
  public readonly changes: Array<readonly [Scene | null, Scene | null]> = [];
  public changed: (() => void) | null = null;

  protected override onSceneChange(previous: Scene | null): void {
    this.changes.push([previous, this.scene]);
    this.changed?.();
  }
}

describe('Component scene membership hooks', () => {
  test('reports dormant ownership changes without requiring an active component', async () => {
    const first = new Scene();
    const second = new Scene();
    const app = createApp();
    const firstScope = new SceneScope<void>(app, first);
    const secondScope = new SceneScope<void>(app, second);
    const node = new Container();
    const observer = node.addComponent(new SceneObserver());

    await firstScope.prepare(undefined);
    await secondScope.prepare(undefined);
    first.root.addChild(node);
    expect(observer.active).toBe(false);
    expect(observer.changes).toHaveLength(1);
    expect(observer.changes[0]?.[0]).toBeNull();
    expect(observer.changes[0]?.[1] === first).toBe(true);

    second.root.addChild(node);
    expect(observer.changes.map(([from, to]) => [from === first, to === second])).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);
    second.root.removeChild(node);
    expect(observer.changes.at(-1)?.[0] === second).toBe(true);
    expect(observer.changes.at(-1)?.[1]).toBeNull();
    node.destroy();
    await firstScope.destroy();
    await secondScope.destroy();
  });

  test('does not republish a component moved again by its scene-change hook', async () => {
    const app = createApp();
    const errors: Error[] = [];

    app.onError.add(error => errors.push(error));

    const first = new Scene();
    const second = new Scene();
    const firstScope = new SceneScope<void>(app, first);
    const secondScope = new SceneScope<void>(app, second);
    const node = new Container();
    const observer = node.addComponent(new SceneObserver());

    await firstScope.prepare(undefined);
    await secondScope.prepare(undefined);

    observer.changed = () => {
      if (observer.scene === first) {
        second.root.addChild(node);
      }
    };

    first.root.addChild(node);
    expect(errors).toEqual([]);
    expect(observer.scene === second).toBe(true);
    expect([...first.query(SceneObserver)]).toHaveLength(0);
    expect([...second.query(SceneObserver)]).toHaveLength(1);
    expect(observer.changes.map(([from, to]) => [from === first, to === second])).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);

    node.destroy();
    await firstScope.destroy();
    await secondScope.destroy();
  });
});
