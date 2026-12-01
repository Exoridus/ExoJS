// The packed consumer suite compiles this same fixture without workspace aliases.
import { type Destroyable, DestroyScope, Scene, Signal, type SignalSubscribeOptions, type SignalSubscription } from '@codexo/exojs';

const signal = new Signal<[value: number, label: string]>();
const options = { once: true } satisfies SignalSubscribeOptions;
const unsubscribe = signal.subscribe((value, label) => {
  const numeric: number = value;
  const text: string = label;

  void numeric;
  void text;
}, options);

const cleanup: () => void = unsubscribe;
const subscription: SignalSubscription = unsubscribe;
const resource: Destroyable = unsubscribe;
const scope = new DestroyScope();
const scene = new Scene();

scope.track(unsubscribe)();
scene.track(signal.subscribe(() => {})).destroy();
const has: boolean = scope.has(unsubscribe);
const removed: boolean = scope.untrack(unsubscribe);
const namedResource = { name: 'resource', destroy(): void {} };
const resourceName: string = scope.track(namedResource).name;
const sceneResourceName: string = scene.track(namedResource).name;

// Existing public extension signatures remain valid.
class CustomScope extends DestroyScope {
  public override track<T extends Destroyable>(item: T): T {
    return super.track(item);
  }

  public override has(item: Destroyable): boolean {
    return super.has(item);
  }

  public override untrack(item: Destroyable): boolean {
    return super.untrack(item);
  }
}

class CustomScene extends Scene {
  public override track<T extends Destroyable>(item: T): T {
    return super.track(item);
  }
}

const customScope: DestroyScope = new CustomScope();
const customScene: Scene = new CustomScene();
customScope.track(signal.subscribe(() => {}))();
customScene.track(signal.subscribe(() => {})).destroy();

// @ts-expect-error - payloads retain the signal's number/string tuple.
signal.subscribe((value: string) => value.toUpperCase());

// @ts-expect-error - the second payload is a string.
signal.subscribe((_value: number, label: number) => label.toFixed());

// @ts-expect-error - once is a boolean configuration value.
signal.subscribe(() => {}, { once: 'yes' });

// @ts-expect-error - ordinary callbacks remain outside the existing Destroyable contract.
scope.track(() => {});

// @ts-expect-error - scene ownership also requires Destroyable resources.
scene.track(() => {});

// @ts-expect-error - disposal-shaped objects are not Destroyable.
scope.track({ dispose(): void {} });

// @ts-expect-error - a non-callable object needs a callable destroy method.
scope.untrack({ destroy: 'metadata' });

void cleanup;
void subscription;
void resource;
void has;
void removed;
void resourceName;
void sceneResourceName;
