import type { AssetOwner } from '#assets/ApplicationAssets';
import type { Application } from '#core/Application';
import type { ComponentToken } from '#core/Component';
import type { ComponentRoot } from '#core/ComponentNode';
import type { ComponentQuery } from '#core/ComponentQuery';
import type { ComponentRuntime } from '#core/ComponentRuntime';
import { DestroyScope } from '#core/DestroyScope';
import { destroyFailedRead } from '#core/serialization/deserializeOwnership';
import { deserializeSceneInto, migrate, serializeSceneTrees } from '#core/serialization/serialize';
import type { DeserializeOptions, SerializedScene, SerializeOptions } from '#core/serialization/types';
import { Signal, type SignalSubscription } from '#core/Signal';
import type { SystemRegistry } from '#core/SystemRegistry';
import type { Destroyable, Synchronous } from '#core/types';
import type { Seconds } from '#core/units';
import { Container } from '#rendering/Container';
import type { RenderingContext } from '#rendering/RenderingContext';
import type { RenderNode } from '#rendering/RenderNode';
import { UIRoot } from '#ui/UIRoot';

import type { SceneAnimations } from './SceneAnimations';
import type { SceneAudio } from './SceneAudio';
import type { SceneCoroutines } from './SceneCoroutines';
import type { SceneInputs } from './SceneInputs';
import type { SceneInteraction } from './SceneInteraction';
import type { SceneLoader } from './SceneLoader';
import type { SceneScope } from './SceneScope';
import type { SceneState } from './SceneState';
import type { SceneTweens } from './SceneTweens';
import type { ApplicationLike, ApplicationOf } from './sceneTypes';

/**
 * A scene's lifecycle host. Subclass to define scene behavior:
 *
 *   class GameScene extends Scene {
 *       override init(): void { ... }
 *       override update(delta: Seconds): void { ... }
 *       override draw(context: RenderingContext): void { ... }
 *   }
 *
 * `Data` is this scene's activation-data type - the value passed to
 * {@link Scene.load} and {@link Scene.init}. Scenes that need no activation
 * data use the default:
 *
 *   class TitleScene extends Scene { ... }
 *
 * A scene that needs typed data declares it through the generic:
 *
 *   interface GameData { readonly level: number; }
 *   class GameScene extends Scene<GameData> { ... }
 *
 * `AppLike` (second generic, default {@link Application}) types
 * {@link Scene.app} as the concrete {@link Application} subclass the scene
 * runs under, so a project's own `Application` members are visible inside
 * scene code, not just at the call site that constructs it:
 *
 *   class AppScene<Data = void> extends Scene<Data, GameApplication> {}
 *   class TitleScene extends AppScene { ... } // this.app: GameApplication
 *
 * For a project whose own base scene needs `typeof app` (an already-
 * constructed `Application` instance) rather than a named subclass, see
 * {@link ApplicationOf}'s doc for the explicit-fixed-point pattern required
 * to avoid an unresolvable inference cycle.
 *
 * Scene-bound facilities ({@link Scene.systems}, {@link Scene.loader},
 * {@link Scene.inputs}, {@link Scene.interaction}, {@link Scene.tweens},
 * {@link Scene.coroutines},
 * {@link Scene.audio}, {@link Scene.animations}) are unavailable during
 * construction and class-field initialization - they become available once
 * the scene is attached and
 * remain available through {@link Scene.load}, {@link Scene.init}, the frame
 * hooks, {@link Scene.unload}, and {@link Scene.destroy}.
 * @stable
 */
export class Scene<Data = void, AppLike extends ApplicationLike = Application> {
  /**
   * Type-only brand that keeps `Data` in the class's *emitted* type, so
   * {@link SceneConstructor} inference can recover a scene's activation data
   * from `typeof Subclass` and `Application.start` keeps its conditional arity.
   * `declare`d - erased at runtime, never assigned, and not part of authored
   * code or autocomplete.
   *
   * The member is `protected` under a non-exported `unique symbol` rather than
   * `private` for a reason that is invisible in the source and decisive in the
   * emit: declaration output drops the declared type of a `private` member
   * (`private readonly _sceneData?;` with no `: Data`), which removes `Data` from
   * the shipped class shape. `InferSceneData<typeof AnyScene>` then collapses to
   * `never` for every consumer, so correct code such as `app.start(BareScene)`
   * is rejected against the published `.d.ts` while the source still compiles.
   * A `protected` member keeps its type through the emit, and the symbol key
   * keeps the brand invisible to subclasses and to autocomplete alike.
   */
  declare protected readonly [sceneDataBrand]?: Data;

  protected _app: ApplicationOf<AppLike> | null = null;
  protected readonly _root: Container = this._anchorComponents(new Container());

  /**
   * Dispatched after this scene becomes `Active` - a fresh activation
   * (`Ready` → `Active`) or a retention restore (`Suspended` → `Active`).
   * Exceptions thrown by a listener are isolated: reported through
   * {@link Application.onError}, never propagated back to whatever
   * triggered the activation, and never able to block the remaining
   * listeners or the activation itself.
   */
  public readonly onActivate = new Signal();
  /**
   * Dispatched after this scene is suspended for retention
   * (`Active` → `Suspended`). Same exception-isolation contract as
   * {@link Scene.onActivate}.
   */
  public readonly onSuspend = new Signal();
  /**
   * Dispatched after this scene's {@link Scene.paused} flag is set. Same
   * event as {@link SceneDirector.onPause}, exposed directly on the scene for
   * convenience, and the same exception-isolation contract as
   * {@link Scene.onActivate}.
   */
  public readonly onPause = new Signal();
  /**
   * Dispatched after this scene's {@link Scene.paused} flag is cleared. Same
   * event as {@link SceneDirector.onResume}, exposed directly on the scene
   * for convenience, and the same exception-isolation contract as
   * {@link Scene.onActivate}.
   */
  public readonly onResume = new Signal();

  private _scope: SceneScope<Data> | null = null;
  declare private _componentRoots: Map<ComponentRoot, SignalSubscription> | undefined;
  private readonly _destroyScope = new DestroyScope();
  private readonly _lifecycle = new AbortController();

  /**
   * Aborted the moment this scene's permanent teardown begins - before
   * {@link Scene.unload} is called, and also on the paths where `unload()`
   * never runs at all (preparation failed or was cancelled before reaching
   * `Ready`). {@link Application.destroy} aborts it for every scene the
   * application owns as soon as it is called, even for a scene whose own
   * teardown has to wait behind another scene's; a retained scene a
   * `restore()` in flight is handing back follows once that navigation
   * settles.
   *
   * Pass it to anything that takes an `AbortSignal` - `fetch()` above all -
   * so work started in {@link Scene.load} stops when the scene goes away
   * instead of resolving into a torn-down scene. The abort reason is the
   * standard `AbortError` `DOMException`, so a `fetch()` given this signal
   * rejects exactly as it would for any other abort.
   *
   * This is what keeps teardown bounded: `Application.destroy()` waits a fixed
   * grace period for scene teardown and then proceeds without it. A scene
   * whose asynchronous work watches this signal settles well inside that
   * window; one that ignores it can be abandoned mid-teardown, which
   * {@link Application.destroyOutcome} then reports as `forced`.
   *
   * @example
   * ```ts
   * public override async load(): Promise<void> {
   *   const response = await fetch('/level.json', { signal: this.lifecycleSignal });
   *   this.level = await response.json();
   * }
   * ```
   */
  public get lifecycleSignal(): AbortSignal {
    return this._lifecycle.signal;
  }

  /**
   * The {@link Application} this scene is attached to. The framework attaches a
   * scene before any lifecycle hook (`load`/`init`/`update`/`draw`) runs, so scene
   * code can read `this.app` inside those hooks without a null guard - consistent
   * with {@link Scene.inputs}/{@link Scene.tweens}/{@link Scene.loader}.
   *
   * Throws if accessed before the scene is attached (e.g. in a constructor). Use
   * {@link Scene.attached} for the rare "is it attached yet?" check that must not
   * throw.
   */
  public get app(): ApplicationOf<AppLike> {
    if (this._app === null) {
      throw new Error('Scene.app is unavailable before the scene is attached to an Application.');
    }

    return this._app;
  }

  /** `true` once the scene is attached to an {@link Application} - a non-throwing lifecycle probe (see {@link Scene.app}). */
  public get attached(): boolean {
    return this._app !== null;
  }

  /**
   * Root container of this scene's hierarchy, and what the default
   * {@link Scene.draw} renders each frame.
   *
   * The root exists eagerly - before the scene is attached - so `addChild` /
   * `removeChild` can proxy to a known container from a constructor or field
   * initializer, and so transform/bounds traversal has a stable parent. A scene
   * that overrides {@link Scene.draw} decides for itself what to render; the
   * root stays the ownership anchor of its nodes either way.
   */
  public get root(): Container {
    return this._root;
  }

  /**
   * Scene-bound system registry. Add tickable {@link System}s (e.g. a physics
   * world) via `this.systems.add(world)`; each participates in the scheduler
   * phases it implements (`fixedUpdate`/`update`/`draw`, ascending `order`)
   * and is destroyed with the scene - no manual `step()` / `destroy()`
   * wiring.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get systems(): SystemRegistry {
    return this._requireScope('systems').systems;
  }

  /**
   * Scene-scoped claim view over the application {@link Loader}. Assets
   * claimed via `this.loader.get/load(...)` are held under this scene's own
   * claim scope and released automatically when the scene ends permanently -
   * scene-private assets are evicted on unload with zero manual bookkeeping.
   * App-lifetime assets stay on `app.loader`.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get loader(): SceneLoader {
    return this._requireScope('loader').loader;
  }

  /**
   * Loads assets this scene owns. They are released when the scene ends
   * permanently, unless another owner still holds them.
   *
   * @example
   * ```ts
   * override async load(): Promise<void> {
   *   const { hero, theme } = await this.assets.load({ hero: 'hero.png', theme: 'theme.ogg' });
   * }
   * ```
   */
  public get assets(): AssetOwner {
    return this.loader;
  }

  /**
   * Scene-bound input facade. Bindings created via `this.inputs.onTrigger(...)`
   * etc. are automatically unbound when the scene ends permanently - no manual
   * cleanup required.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get inputs(): SceneInputs {
    return this._requireScope('inputs').inputs;
  }

  /**
   * Scene-bound interaction facade. `this.root` and a materialized `this.ui`
   * are attached automatically; use `this.interaction.observe(root)` for any
   * additional root that needs pointer/focus routing. Observations are
   * detached automatically when the scene ends permanently.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get interaction(): SceneInteraction {
    return this._requireScope('interaction').interaction;
  }

  /**
   * Scene-bound tween facade. Tweens created via `this.tweens.create(...)`
   * are automatically stopped when the scene ends permanently - no manual
   * cleanup required.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get tweens(): SceneTweens {
    return this._requireScope('tweens').tweens;
  }

  /**
   * Scene-bound coroutine facade over `app.coroutines`. Work queued via
   * `this.coroutines.queue(...)` stops advancing while the scene is suspended,
   * resumes exactly where it left off, and is cancelled when the scene ends
   * permanently - no manual cleanup required.
   *
   * Pausing the scene does not stop it by default (`when: 'always'`). Queue it
   * with `{ when: 'active' }` to freeze it while the scene is paused.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get coroutines(): SceneCoroutines {
    return this._requireScope('coroutines').coroutines;
  }

  /**
   * Scene-bound audio facade. Playback started via `this.audio.play(...)` is
   * automatically stopped when the scene ends permanently - no manual
   * cleanup required.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get audio(): SceneAudio {
    return this._requireScope('audio').audio;
  }

  /**
   * Scene-bound animation facade. An {@link AnimatedSprite} handed to
   * `this.animations.add(...)` follows this scene's pause, retention and
   * teardown instead of running for as long as it is attached to the tree.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get animations(): SceneAnimations {
    return this._requireScope('animations').animations;
  }

  /**
   * This scene's current lifecycle state. Read-only - state changes only in
   * response to director-driven lifecycle events, never by direct
   * assignment.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get state(): SceneState {
    return this._requireScope('state').state;
  }

  /**
   * `true` while this scene is paused - only meaningful while {@link
   * Scene.state} is `Active`; freezes `fixedUpdate`/`update` but not `draw`.
   * Read-only - see {@link SceneDirector.pause}/{@link SceneDirector.resume}.
   *
   * Throws if accessed before the scene is attached to an {@link Application}.
   */
  public get paused(): boolean {
    return this._requireScope('paused').paused;
  }

  /**
   * Register a {@link Destroyable} to be destroyed automatically when this
   * scene ends permanently (reverse registration order). Returns its argument
   * for fluent capture: `const world = this.track(new PhysicsWorld())`.
   */
  public track<T extends Destroyable>(item: T): T {
    return this._destroyScope.track(item);
  }

  /**
   * Attach a caller-owned component tree to this scene's existing component
   * runtime. The tree keeps its dimensional hierarchy and is not rendered by
   * this operation. Components participate in normal scene queries and frame
   * scheduling. The root must have no parent or other scene owner.
   *
   * Scene teardown detaches the tree; it does not destroy it. Pair this with
   * `this.track(root)` when the scene should own its destruction as well.
   */
  public attachComponentRoot<T extends ComponentRoot>(root: T): T {
    if (this._destroyScope.destroyed || root.destroyed || root.parent !== null) {
      throw new Error('Scene.attachComponentRoot() requires a live scene and an unparented live root.');
    }

    if (this._componentRoots?.has(root) === true) {
      return root;
    }

    if (root._componentAnchor() !== null) {
      throw new Error('The component root already belongs to a scene; detach it before moving it.');
    }

    const subscription = root.onDestroy.subscribe(() => this.detachComponentRoot(root));
    this._componentRoots ??= new Map();
    this._componentRoots.set(root, subscription);
    root._setComponentAnchor({ componentRuntime: create => this._scope?.componentRuntime(create) ?? null });

    if (root._componentNodes > 0) {
      const runtime = this._scope?.componentRuntime(false);

      if (runtime != null) {
        runtime.attachSubtree(root);
      } else {
        this._scope?.componentRuntime(true);
      }
    }

    return root;
  }

  /** Remove a borrowed tree from scene queries and component scheduling. Does not destroy its nodes. */
  public detachComponentRoot(root: ComponentRoot): void {
    const roots = this._componentRoots;
    const subscription = roots?.get(root);

    if (roots === undefined || subscription === undefined) {
      return;
    }

    const runtime = root._componentRuntime(false);
    roots.delete(root);

    if (roots.size === 0) {
      this._componentRoots = undefined;
    }

    subscription();
    root._setComponentAnchor(null);
    runtime?.detachSubtree(root);
  }

  /** Whether a borrowed tree already carries components before activation. @internal */
  public _hasAttachedComponents(): boolean {
    if (this._componentRoots !== undefined) {
      for (const root of this._componentRoots.keys()) {
        if (root._componentNodes > 0) {
          return true;
        }
      }
    }

    return false;
  }

  /** Publish borrowed roots to the scene's single shared component runtime. @internal */
  public _attachComponentRoots(runtime: ComponentRuntime): void {
    if (this._componentRoots !== undefined) {
      for (const root of this._componentRoots.keys()) {
        runtime.attachSubtree(root);
      }
    }
  }

  private _ui: UIRoot | null = null;
  private _pendingUI: UIRoot | null = null;

  /**
   * Scene-bound UI layer, rendered screen-fixed on top of the scene content
   * after transitions and frame effects, before the output transform. Lazily created and destroyed with the scene;
   * add widgets via `this.ui.addChild(...)`.
   *
   * Unlike {@link Scene.root}, whose pass an overridden {@link Scene.draw}
   * replaces, the UI layer is rendered every frame whatever `draw()` does - a
   * first-class overlay that always sits above the world. Its children live in
   * screen space (origin top-left, `0..width` × `0..height`); pointer and
   * keyboard input route to them ahead of the world layer.
   */
  public get ui(): UIRoot {
    return this._ui ?? this._pendingUI ?? this._publishUI(this._createUI());
  }

  /** @internal - the UI layer if materialized, else `null` (no lazy allocation). */
  public _peekUI(): UIRoot | null {
    return this._ui;
  }

  /**
   * The nodes under {@link Scene.root} or {@link Scene.ui} that carry a
   * component of every given class, as a reusable {@link ComponentQuery}.
   * Asking again with the same classes in the same order returns the same
   * query, so it can be made once in {@link Scene.init} and kept in a field.
   *
   * Rows are `[node, ...components]` in the order the classes were given.
   * Classes match exactly: a subclass instance does not match its base class.
   * Disabled components and components of a paused scene still match.
   *
   * @throws Before the scene is attached (during construction and field
   *   initialization), after it has ended, or without any class.
   *
   * @example
   * ```ts
   * const movers = this.query(Velocity, Bounds);
   *
   * movers.forEach((node, velocity, bounds) => {
   *   node.x += velocity.x * delta;
   * });
   * ```
   */
  public query<T extends readonly [ComponentToken, ...ComponentToken[]]>(...types: T): ComponentQuery<T> {
    if (types.length === 0) {
      throw new Error('Scene.query() needs at least one component class.');
    }

    const runtime = this._requireScope('query').componentRuntime(true);

    if (runtime === null) {
      throw new Error('Scene.query() was called on a scene that has ended. Query the scene that is active now.');
    }

    return runtime.query(types);
  }

  public addChild(child: RenderNode): this {
    this._root.addChild(child);

    return this;
  }

  public removeChild(child: RenderNode): this {
    this._root.removeChild(child);

    return this;
  }

  /**
   * Serialize this scene's structural root subtree to a plain, JSON-able
   * {@link SerializedScene} descriptor.
   *
   * Captures **data, not behaviour**: structure, transforms, visuals and asset
   * references - never update logic, signal handlers, tweens or systems. When
   * the scene is attached to an {@link Application}, texture/asset references
   * resolve to their {@link Loader} source keys. Reattach behaviour in code
   * after {@link Scene.deserialize}.
   *
   * @throws If a descendant carries an unregistered component, or a component
   *   is attached to the root or UI layer itself. Use
   *   {@link SerializeOptions.omitComponents} to omit all components.
   */
  public serialize(options?: SerializeOptions): SerializedScene {
    const loader = this._app?.loader ?? null;
    const registry = this._app?.serializers;

    return serializeSceneTrees(this._root, this._peekUI(), loader, registry, options);
  }

  /**
   * Rebuild this scene's root and optional UI subtrees from a {@link SerializedScene}
   * produced by {@link Scene.serialize}. Both trees are read before existing
   * children are detached. If a node cannot be read, provisional nodes are
   * destroyed and the existing scene trees remain unchanged.
   *
   * Assets referenced by the data must already be loaded into the
   * application's {@link Loader} when their serializer uses
   * {@link DeserializeContext.resolveAsset}. Serializers using
   * {@link DeserializeContext.resolve} reserve deferred handles under the
   * scene's asset scope without fetching.
   * Requires the current scene format. Returns `this`.
   *
   * @throws If the document holds a `Video` whose source the default policy
   *   (same-origin only) refuses and {@link DeserializeOptions.allowVideoSource}
   *   does not approve.
   */
  public deserialize(data: SerializedScene, options?: DeserializeOptions): this {
    const migrated = migrate(data);
    const loader = this._app?.loader ?? null;
    const registry = this._app?.serializers;

    // Links must resolve to the actual UI root even before it joins the scene.
    const pending = this._pendingUI;
    const candidate =
      this._ui === null && pending === null && migrated.ui !== undefined && Object.hasOwn(migrated.ui, '$id') ? this._createUI() : null;
    const ui = this._ui ?? pending ?? candidate ?? (() => this.ui);
    this._pendingUI = pending ?? candidate;

    try {
      deserializeSceneInto(
        this._root,
        ui,
        migrated,
        loader,
        registry,
        options,
        this._scope?.loader,
        candidate === null ? undefined : () => this._publishUI(candidate),
      );
    } catch (error) {
      if (candidate !== null && this._ui !== candidate) {
        destroyFailedRead(candidate);
      }

      throw error;
    } finally {
      this._pendingUI = pending;
    }

    return this;
  }

  /**
   * Optional asynchronous loading hook. Runs once per activation, before
   * {@link Scene.init}: initial asset loading, activation-data-dependent
   * asset selection, remote/storage reads, or any other work that must
   * complete before synchronous setup. Reach the loader via `this.loader`
   * (scene lifetime) or `this.app.loader` (app lifetime). Override in
   * subclass.
   */
  public load(_data: Readonly<Data>): Promise<void> | void {
    // override in subclass
  }

  /**
   * Optional synchronous setup hook. Runs once per activation, after the
   * Promise returned by {@link Scene.load} has fulfilled and before the
   * scene becomes active: register scene systems, connect stable scene
   * objects, bind input, register interaction roots, start scene audio.
   * Override in subclass.
   *
   * Not called when {@link Scene.lifecycleSignal} has been aborted by the
   * time `load()` completes - the navigation preparing the scene was aborted
   * or failed before its commit (the application stopped or was destroyed, a
   * transition ended early), or the preload preparing it was discarded. Such
   * a scene never becomes active: {@link Scene.destroy} runs and
   * {@link Scene.unload} does not.
   *
   * Must be synchronous: `async init()` is a compile error (see
   * {@link Synchronous}) and, for callers the type system cannot reach, a
   * thrown lifecycle error that fails activation in **every** build. Put
   * asynchronous setup in {@link Scene.load}, which the engine awaits before
   * `init()` runs.
   */
  public init(_data: Readonly<Data>): Synchronous {
    // override in subclass
  }

  /**
   * Per-frame logic hook. Receives the time elapsed since the previous
   * frame. The scene-graph transforms are still authoritative - mutate
   * positions, advance timers, drive AI here. Override in subclass.
   *
   * Must be synchronous - see {@link Scene.init} for the contract and
   * {@link Synchronous} for why. The frame path never awaits a hook result,
   * so an `async` override would drop its timing and swallow its errors.
   */
  public update(_delta: Seconds): Synchronous {
    // override in subclass
  }

  /**
   * Fixed-timestep logic hook. Called zero or more times per frame with a
   * constant `delta` ({@link Application.fixedTimeStep}) before {@link Scene.update},
   * so deterministic gameplay advances at a frame-rate-independent rate. Put
   * movement and other simulation commands here; a physics world registered in
   * {@link Scene.systems} steps right after this hook and the scene's behaviours
   * in the same fixed step, so it applies what they issued. Leave camera, UI and
   * purely visual work in {@link Scene.update}. Default is a no-op. Override in
   * subclass.
   *
   * Must be synchronous - see {@link Scene.update}.
   */
  public fixedUpdate(_step: Seconds): Synchronous {
    // override in subclass
  }

  /**
   * Per-frame rendering entry point. The default renders {@link Scene.root}
   * once through the context's default view, so a scene that only adds
   * children to its root needs no override.
   *
   * An override replaces the default entirely: the engine does not render the
   * root again afterwards. Render selected subtrees, several views or render
   * textures from it; leave it empty to render nothing; call
   * `super.draw(context)` to keep the root pass and add work around it.
   *
   * Scene systems' `draw` phases and {@link Scene.ui} run after this hook
   * whether it is overridden or not. A paused scene keeps drawing; a scene
   * still being prepared does not draw at all.
   *
   * Must be synchronous - see {@link Scene.update}. An `async` draw() would
   * present incomplete frames.
   *
   * @example
   * ```ts
   * class WorldScene extends Scene {
   *   private readonly world = new Container();
   *   private readonly minimap = new View(0, 0, 2048, 2048);
   *
   *   public override init(): void {
   *     this.addChild(this.world);
   *   }
   *
   *   public override draw(context: RenderingContext): void {
   *     context.render(this.world);
   *     context.render(this.world, { view: this.minimap });
   *   }
   * }
   * ```
   */
  public draw(context: RenderingContext): Synchronous {
    context.render(this._root);
  }

  /**
   * Optional asynchronous teardown hook for a scene that completed preparation
   * and is ending permanently. A preloaded scene that reached `Ready` also runs
   * this hook when discarded, even without activation. Use it for additional
   * asynchronous cleanup. The scene scope releases its asset claims automatically
   * after teardown, including when this hook throws; assets with other owners
   * remain resident. Preparation that fails or is cancelled before `Ready` skips
   * this hook but still runs {@link destroy}. Override in subclass.
   */
  public unload(): Promise<void> | void {
    // override in subclass
  }

  /**
   * Optional synchronous cleanup hook for ordinary objects created directly
   * by the scene and not managed by a scene facility (facility-tracked work -
   * systems, loader claims, input bindings, interaction observations, tweens,
   * audio playback - is cleaned up automatically). Engine-owned scene
   * internals are torn down separately; subclasses never need
   * `super.destroy()`. Override in subclass.
   */
  public destroy(): void {
    // override in subclass
  }

  /**
   * Attach this scene to `app` and its owning `scope`, making every
   * scene-bound facility getter resolve. Called once by `SceneScope` at the
   * start of activation.
   *
   * `app`'s parameter type stays the bare {@link Application} (not
   * `AppLike`) because `SceneScope` - this method's only caller - is not
   * itself parametrized over `AppLike`. The cast below reflects a
   * construction invariant the framework guarantees (a scene is always
   * attached to the actual `Application` instance it runs under; `AppLike`
   * only names that instance's type more precisely for `this.app`'s
   * callers), not a real type hole.
   * @internal
   */
  public _attach(app: Application, scope: SceneScope<Data>): void {
    this._app = app as ApplicationOf<AppLike>;
    this._scope = scope;
    this._root._setAssetScope(scope.loader);
    this._ui?._setAssetScope(scope.loader);
  }

  /**
   * Abort {@link Scene.lifecycleSignal}. Called by `SceneScope` at the top of
   * every teardown path, before any hook that could await. Idempotent - a
   * second abort on an already-aborted controller is a no-op, which matters
   * because more than one path can reach the same scope (a cancelled preload
   * that is then disposed, say).
   * @internal
   */
  public _abortLifecycle(): void {
    this._lifecycle.abort();
  }

  /**
   * Tear down engine-owned scene internals that are not part of the user
   * `destroy()` hook: the tracked-resource {@link DestroyScope} (which also
   * destroys a materialized {@link Scene.ui}), the lifecycle signals, the
   * structural root, and the attachment to `app`/`scope`. Called once by
   * `SceneScope` immediately after `scene.destroy()`, on both the normal
   * teardown path and the failed-activation cleanup path.
   *
   * A throwing tracked resource or node `destroy()` does not stop the steps
   * after it: every step runs, then the first failure is rethrown, or an
   * `AggregateError` when several steps failed.
   * @internal
   */
  public _teardownInternals(): void {
    // Collected rather than left to `DestroyScope.destroy()`, which swallows
    // tracked-resource failures in production builds: scene teardown reports
    // them in every build.
    const trackedFailure = this._destroyScope._destroyCollectingFailures();
    let failures: unknown[] | null = trackedFailure === null ? null : [trackedFailure];

    this.onActivate.destroy();
    this.onSuspend.destroy();
    this.onPause.destroy();
    this.onResume.destroy();

    if (this._componentRoots !== undefined) {
      for (const root of this._componentRoots.keys()) {
        try {
          this.detachComponentRoot(root);
        } catch (error) {
          (failures ??= []).push(error);
        }
      }
    }

    try {
      this._root.destroy();
    } catch (error) {
      (failures ??= []).push(error);
    }

    this._app = null;
    this._scope = null;

    if (failures !== null) {
      throw failures.length === 1
        ? failures[0]
        : new AggregateError(failures, '[ExoJS] Scene teardown: several engine-owned cleanup steps threw.');
    }
  }

  /** Make `container` the top of a component tree belonging to this scene. */
  private _anchorComponents<C extends Container>(container: C): C {
    container._setComponentAnchor({ componentRuntime: create => this._scope?.componentRuntime(create) ?? null });
    container._setAssetScope(this._scope?.loader ?? null);

    return container;
  }

  private _createUI(): UIRoot {
    if (this._destroyScope.destroyed) {
      throw new Error('Scene.ui is unavailable after the scene was destroyed.');
    }

    return this._anchorComponents(new UIRoot());
  }

  private _publishUI(root: UIRoot): UIRoot {
    this._ui = this._destroyScope.track(root);

    if (this._app !== null) {
      root._resizeViewport(this._app.width, this._app.height);
    }

    // The director binds inactive scenes on activation. Active scenes must
    // bind here, before adding children so they inherit the UI stage.
    if (this._root._getStage() !== null) {
      this._app?.interaction.attachUIRoot(root);
    }

    return root;
  }

  private _requireScope(name: string): SceneScope<Data> {
    if (this._scope === null) {
      throw new Error(
        `Scene.${name} is unavailable during construction and field initialization. Scene-bound facilities become available in load() and init().`,
      );
    }

    return this._scope;
  }
}

/**
 * Key for {@link Scene}'s activation-data brand. Deliberately not exported: it is
 * an implementation detail of the declaration surface, and a consumer able to
 * name it could fabricate a matching key.
 *
 * Declared after the class so that the brand's own documentation cannot take the
 * place of the class documentation immediately above the declaration - the
 * generated API reference reads that comment, not this one.
 */
declare const sceneDataBrand: unique symbol;
