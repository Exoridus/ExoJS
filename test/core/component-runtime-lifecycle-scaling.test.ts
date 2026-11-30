import type { Application } from '#core/Application';
import { BehaviorComponent } from '#core/BehaviorComponent';
import { Scene } from '#core/scene/Scene';
import { SceneScope } from '#core/scene/SceneScope';
import { Signal } from '#core/Signal';
import { seconds } from '#core/units';
import { Container } from '#rendering/Container';

class Ticker extends BehaviorComponent {
  public updates = 0;
  public fixedUpdates = 0;
  public disables = 0;
  public onDisabled: (() => void) | null = null;
  public onUpdated: (() => void) | null = null;

  public override update(): void {
    this.updates++;
    this.onUpdated?.();
  }

  public override fixedUpdate(): void {
    this.fixedUpdates++;
  }

  protected override onDisable(): void {
    this.disables++;
    this.onDisabled?.();
  }
}

const scopes: Array<SceneScope<void>> = [];
const roots: Container[] = [];

const activeScope = async (): Promise<SceneScope<void>> => {
  const app = {
    loader: { _releaseScope: () => {} },
    interaction: {
      attachRoot: () => {},
      detachRoot: () => {},
      attachUIRoot: () => {},
      detachUIRoot: () => {},
    },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scope = new SceneScope<void>(app, new Scene());

  scopes.push(scope);
  await scope.prepare(undefined);
  scope.activate();

  return scope;
};

const populate = (count: number): { root: Container; tickers: Ticker[] } => {
  const root = new Container();
  const tickers: Ticker[] = [];

  roots.push(root);

  for (let i = 0; i < count; i++) {
    const node = new Container();

    tickers.push(node.addComponent(new Ticker()));
    root.addChild(node);
  }

  return { root, tickers };
};

/** Count actual scheduling-state work without relying on wall-clock timing. */
const countSchedulingReads = (tickers: readonly Ticker[]): (() => number) => {
  let reads = 0;

  for (const ticker of tickers) {
    let ticking = ticker._ticking;

    Object.defineProperty(ticker, '_ticking', {
      configurable: true,
      get: () => {
        reads++;

        return ticking;
      },
      set: (value: boolean) => {
        ticking = value;
      },
    });
  }

  return () => reads;
};

afterEach(async () => {
  for (const scope of scopes.splice(0)) {
    await scope.destroy();
  }

  for (const root of roots.splice(0)) {
    root.destroy();
  }
});

describe('ComponentRuntime bulk lifecycle scaling', () => {
  test('suspending a scene visits scheduled state linearly', async () => {
    const scope = await activeScope();
    const { root, tickers } = populate(128);

    scope.scene.addChild(root);

    const reads = countSchedulingReads(tickers);

    scope.suspend();

    expect(tickers.every(ticker => !ticker.active && ticker.disables === 1)).toBe(true);
    expect(scope.scene.query(Ticker).size).toBe(128);
    expect(reads()).toBeLessThanOrEqual(128 * 8);

    scope.restore();
    scope.update(seconds(1 / 60));
    scope.fixedUpdate(seconds(1 / 60));

    expect(tickers.every(ticker => ticker.updates === 1 && ticker.fixedUpdates === 1)).toBe(true);
  });

  test('detaching a populated subtree visits scheduled state linearly', async () => {
    const scope = await activeScope();
    const { root, tickers } = populate(128);

    scope.scene.addChild(root);

    const reads = countSchedulingReads(tickers);

    scope.scene.root.removeChild(root);

    expect(tickers.every(ticker => !ticker.active && ticker.scene === null && ticker.disables === 1)).toBe(true);
    expect(scope.scene.query(Ticker).size).toBe(0);
    expect(reads()).toBeLessThanOrEqual(128 * 8);

    scope.scene.addChild(root);
    scope.update(seconds(1 / 60));
    scope.fixedUpdate(seconds(1 / 60));

    expect(tickers.every(ticker => ticker.updates === 1 && ticker.fixedUpdates === 1)).toBe(true);
  });

  test('disposing a runtime visits scheduled state linearly', async () => {
    const scope = await activeScope();
    const { root, tickers } = populate(128);

    scope.scene.addChild(root);

    const runtime = scope.componentRuntime(false)!;
    const reads = countSchedulingReads(tickers);

    runtime.dispose();

    expect(runtime.disposed).toBe(true);
    expect(tickers.every(ticker => !ticker.active && ticker.scene === null && ticker.disables === 1)).toBe(true);
    expect(reads()).toBeLessThanOrEqual(128 * 8);
  });

  test('callback reactivation during subtree removal follows existing survivors', async () => {
    const scope = await activeScope();
    const {
      root: survivors,
      tickers: [reactivated, survivor],
    } = populate(2);
    const {
      root: removed,
      tickers: [trigger],
    } = populate(1);
    const log: string[] = [];

    reactivated!.onUpdated = () => log.push('reactivated');

    reactivated!.onDisabled = () => {
      reactivated!.enabled = true;
    };

    survivor!.onUpdated = () => log.push('survivor');

    trigger!.onDisabled = () => {
      reactivated!.enabled = false;
    };

    scope.scene.root.addChild(survivors, removed);

    scope.scene.root.removeChild(removed);
    scope.update(seconds(1 / 60));

    expect(log).toEqual(['survivor', 'reactivated']);
    expect(reactivated!.active).toBe(true);
    expect(trigger!.scene).toBeNull();
  });

  test('nested subtree removal preserves surviving dispatch and completes every disable', async () => {
    const scope = await activeScope();
    const { root: first, tickers: firstTickers } = populate(3);
    const { root: nested, tickers: nestedTickers } = populate(3);
    const {
      root: survivor,
      tickers: [last],
    } = populate(1);

    firstTickers[0]!.onDisabled = () => scope.scene.root.removeChild(nested);
    scope.scene.root.addChild(first, nested, survivor);

    scope.scene.root.removeChild(first);
    scope.update(seconds(1 / 60));
    scope.fixedUpdate(seconds(1 / 60));

    expect([...firstTickers, ...nestedTickers].every(ticker => ticker.disables === 1 && ticker.updates === 0)).toBe(true);
    expect(last!.updates).toBe(1);
    expect(last!.fixedUpdates).toBe(1);
    expect(scope.scene.query(Ticker).size).toBe(1);
  });
});
