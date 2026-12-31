import { Color } from '#core/Color';
import type { Scene } from '#core/scene/Scene';
import { SceneState } from '#core/scene/SceneState';
import type { SystemContext } from '#core/System';
import { CustomLightingBackend } from '#lighting/2d/backends/CustomLightingBackend';
import type { LightingBackend } from '#lighting/2d/backends/LightingBackend';
import { DirectionalLight } from '#lighting/2d/lights/DirectionalLight';
import type { Light } from '#lighting/2d/lights/Light';
import { LightRegistration } from '#lighting/2d/lights/LightRegistration';
import { lightRadius } from '#lighting/2d/lights/reach';
import type { NormalSource } from '#lighting/2d/normals/NormalSource';
import type { NormalSurface, NormalSurfaceDrawable } from '#lighting/2d/normals/NormalSurface';
import type { OccluderComponent } from '#lighting/2d/occluders/OccluderComponent';
import { OccluderField } from '#lighting/2d/occluders/OccluderField';
import type { OccluderSource } from '#lighting/2d/occluders/OccluderSource';
import { Rectangle } from '#math/Rectangle';
import type { Filter } from '#rendering/filters/Filter';

import type { LightingHost, LightingScene } from './LightingHost';
import type { LightingRenderer } from './LightingRenderer';
import { lightingBrand, sceneOccluderComponent } from './sceneLighting';

/**
 * Which renderer shades the scene, as {@link Lighting.quality} reports it.
 *
 * A scene never names one: it constructs the system it wants - see
 * {@link ForwardLighting}, {@link LightmapLighting} and
 * {@link RadianceLighting} - and reads this back to say which one is running.
 *
 * - `forward` shades inside the sprite shader against a capacity-bounded light
 *   texture. One draw, no extra targets, and the only renderer that does normal
 *   mapping - but every lit fragment walks every light, so the count is capped.
 * - `lightmap` accumulates the lights into a target of their own and multiplies
 *   the frame by it. No light cap, shadows from the registered occluder
 *   sources, and normals from a prepass over the registered surfaces rather
 *   than from a material.
 * - `radiance` fills the same light field from a chain of radiance cascades
 *   instead: light propagates from the emitters rather than falling off around
 *   each light, so a lamp fills the room it stands in, thins with distance
 *   instead of ending at a radius, and casts penumbrae that widen the way a
 *   source with a size does. It needs a renderable float target, and does NOT
 *   make a scene look the way the other two renderers make it look.
 * - `custom` uses the renderer supplied to {@link Lighting}.
 */
export type LightingQuality = 'forward' | 'lightmap' | 'radiance' | 'custom';

/**
 * Intermediate to draw instead of the shaded frame. `null` shades normally.
 *
 * - `'light'` shows the accumulated light field on its own, which is how you
 *   see where a light reaches without the scene's own colours in the way.
 * - `'mask'` shows the occluder mask: this frame's blocking edges and
 *   handed-over drawables, rasterised into a target of their own at the light
 *   field's resolution and widened so none of them can fall between two texels.
 *   It reaches past the view by `fieldMargin`; the view shows its own part. It
 *   is the input a GPU-resident occluder field marches, and the view that says
 *   whether a wall is thick enough to be seen at that resolution.
 * - `'normals'` shows the normal prepass: the world-space normals the
 *   registered surfaces described this frame, encoded the way a normal map is.
 *   Black is where nothing described a surface, and light lands there with no
 *   `N dot L` term at all.
 * - `'occluders'` draws the silhouettes the registered sources collected this
 *   frame over the shaded scene, which is how you see what the shadows are
 *   actually being cast from.
 *
 * A renderer with no such intermediate - `forward` shades inside the sprite
 * shader and casts no shadows - ignores it.
 */
export type LightingDebugView = 'light' | 'mask' | 'normals' | 'occluders' | null;

/** What every lighting system takes, whichever renderer it is. */
export interface LightingOptions {
  /**
   * Baseline colour every lit fragment receives regardless of any light, as a
   * multiplier on the albedo - `255` per channel means "unlit areas keep their
   * full albedo". Stored by reference and re-read every frame.
   */
  readonly ambient?: Color;
  /** Filters over the shaded frame, in order. Each concrete system documents what they read. */
  readonly post?: readonly Filter[];
  /**
   * The scene this system lights, for a system built with a host. A system
   * built from options alone takes its scene from the registry it is added to
   * and needs none of this.
   *
   * Pass it whenever a host-built system is built for one scene - in its
   * `init()` - and registered in that scene's `systems`.
   *
   * The host's frame slot is application-wide, so a bound system installs its
   * passes only while its scene is {@link SceneState.Active} (paused or not):
   * on activation or restore, or at construction when the scene is already
   * active. It leaves the frame slot when the scene is suspended for
   * retention, and for good as soon as the scene's teardown begins. A scene
   * prepared ahead of time, a preload discarded before it was ever shown, and
   * a retained scene therefore leave the frame of the scene on screen alone,
   * and keep their resources for when they are shown.
   *
   * Without it the system is application-wide: its passes go into the frame
   * slot at construction and stay until it is destroyed, whatever scene is on
   * screen - which is what a system built outside any scene, or registered in
   * `app.systems`, wants.
   *
   * Passes enter the frame slot at the end of it, so a frame pass the scene
   * installs itself before its lighting activates runs ahead of the lighting.
   * A filter over the lit frame belongs in {@link LightingOptions.post}.
   */
  readonly scene?: LightingScene;
}

type RendererFactory = (host: LightingHost) => LightingRenderer;

/** Native systems can supply an eager backend or opt into a richer field. @internal */
export class NativeLighting {
  public readonly backend: LightingBackend | ((host: LightingHost) => LightingBackend);
  public readonly field: OccluderField;

  public constructor(backend: LightingBackend | ((host: LightingHost) => LightingBackend), field = new OccluderField()) {
    this.backend = backend;
    this.field = field;
  }
}

const scratchPosition = { x: 0, y: 0 };

/** The scene on screen, for a system in `app.systems`. */
const currentScene = (context: SystemContext): Scene | null => {
  // A registry constructed on its own has no application, and its context throws for one.
  try {
    return context.app.scenes.currentScene;
  } catch {
    return null;
  }
};

/**
 * What a lighting system does with lights, materials and occluders, whichever
 * renderer turns them into pixels.
 *
 * ```ts
 * // In Scene.init():
 * const lighting = this.systems.add(new LightmapLighting({ ambient: new Color(11, 16, 32) }));
 *
 * player.addChild(new PointLight({ radius: 260 })); // joins the scene's lighting on its own
 * wall.addComponent(new OccluderComponent());       // so does this wall's outline
 * lighting.occludeFrom(new PhysicsOccluder(world));
 * ```
 *
 * # Scene-owned systems
 *
 * Built from options alone, a system takes its application and scene from the
 * registry it is added to: its renderer is created when it is added and
 * released when it is removed, and it is in the frame exactly while the
 * registry runs it - in `app.systems` until it is removed, in a scene's
 * systems while that scene is active. Everything that reads the renderer - {@link quality},
 * {@link hdr}, {@link debug} and the rest - is available from that point on and
 * throws before it. A system built with a host keeps the host-driven behaviour
 * described under {@link LightingOptions.scene}.
 *
 * Lights and {@link OccluderComponent}s in an active scene join that scene's
 * lighting system on their own when it is the only one, in `scene.systems` or
 * else in `app.systems`. With several, none is guessed: register explicitly.
 * Adding or removing a lighting system re-resolves this for the members of the
 * scene it affects. Explicit registrations are never undone by scene
 * membership.
 *
 * Supply a factory to `new Lighting(host => new MyRenderer(host))` to replace
 * shading while retaining scene membership and lifetime management. Override
 * only {@link _selectLights} to change the light budget of a stock system.
 *
 * Stock options include {@link ForwardLighting}, {@link LightmapLighting} and
 * {@link RadianceLighting}. They are alternative lighting models rather than
 * layers or quality levels, and a frame is shaded by exactly one of them:
 * forward lighting shades materials as they draw, lightmap lighting shades the
 * composed frame and can use a registered normal prepass, and radiance lighting
 * samples a propagated light field. This class is what they share: the
 * registries, the collection of occluders, and the update and destroy
 * contracts. It links no renderer of its own, which is what keeps a project
 * using one of them from carrying the others.
 *
 * # What it owns
 *
 * The renderer and its GPU resources. Lights are scene nodes owned by the tree
 * they hang in - registering one does not transfer ownership, and destroying a
 * registered light unregisters it. Occluder and normal sources, filters passed
 * as `post`, the host and the scene are the caller's too.
 *
 * # Which frame it lights
 *
 * The host's frame slot belongs to the whole application. A system given its
 * {@link LightingOptions.scene} takes part in it only while that scene is
 * active; one without is in it from construction until destroyed.
 *
 * # Ordering
 *
 * Register it with the registry that ticks AFTER the code moving the lights, so
 * the frame it shades is the frame that was drawn. `app.systems` runs its update
 * phase before the active scene's, so a system registered there sees lights the
 * scene has not moved yet; `scene.systems` is usually what you want.
 */
export class Lighting {
  /** Baseline colour applied to every lit fragment. Mutable; re-read every frame. */
  public ambient: Color;

  /** @internal */
  public readonly [lightingBrand] = true;

  private _renderer: LightingBackend | null;
  /** Set for a system built from options alone: run once per registration, with the registry's application. */
  private readonly _createRenderer: ((host: LightingHost) => LightingBackend) | null;
  private _scene: LightingScene | null;
  /** In the frame between `onEnable` and `onDisable` rather than by host or scene signals. */
  private _followsRegistry = false;
  private _context: SystemContext | null = null;
  /** Components registered through scene membership, with the source each registered. */
  private readonly _occluderComponents = new Map<OccluderComponent, OccluderSource>();
  /** Component claims per source; releasing one owner never needs to walk the others. */
  private readonly _occluderOwnerCounts = new Map<OccluderSource, number>();
  /** Sources registered with {@link occludeFrom}; a component leaving never unregisters these. */
  private readonly _explicitOccluders = new Set<OccluderSource>();
  private readonly _post: readonly Filter[];
  private readonly _lights: Light[] = [];
  /** Registered sources; a Set keeps registration order and O(1) release, the list view is rebuilt after changes. */
  private readonly _occluderSet = new Set<OccluderSource>();
  private _occluderList: OccluderSource[] | null = null;
  private readonly _surfaces: NormalSurface[] = [];
  private readonly _field: OccluderField;
  private readonly _region = new Rectangle();

  /**
   * Create one renderer per registration. The system owns that renderer,
   * publishes the initial ambient term, and follows the registry's lifetime.
   */
  public constructor(factory: RendererFactory, options?: LightingOptions);
  /** @internal */
  public constructor(native: NativeLighting, options: LightingOptions);
  public constructor(factory: RendererFactory | NativeLighting, options: LightingOptions = {}) {
    const backend = factory instanceof NativeLighting ? factory.backend : (host: LightingHost) => new CustomLightingBackend(factory(host));
    this._field = factory instanceof NativeLighting ? factory.field : new OccluderField();
    this.ambient = options.ambient ?? new Color(28, 28, 38);
    this._post = options.post ?? [];
    this._scene = options.scene ?? null;

    if (typeof backend === 'function') {
      this._renderer = null;
      this._createRenderer = backend;

      return;
    }

    this._renderer = backend;
    this._createRenderer = null;

    try {
      this._start(backend);
    } catch (error) {
      this._unbindScene();
      backend.destroy();

      throw error;
    }
  }

  /** The renderer; throws for a system built from options alone that has not been added to a registry yet. */
  protected get _backend(): LightingBackend {
    if (this._renderer === null) {
      throw new Error("Lighting is not registered with app.systems or a scene's systems.");
    }

    return this._renderer;
  }

  private _start(renderer: LightingBackend): void {
    // Initial publication can run during super(), before a subclass getter is safe.
    // Publish once up front: a renderer that has never been told the ambient
    // term shades an untouched scene black, and "black until the first tick"
    // is not a state the vocabulary admits.
    renderer.publish(this._lights, this.ambient, this._field, this._surfaces);

    if (this._followsRegistry) {
      return;
    }

    if (this._scene === null) {
      renderer.attach();
    } else if (!this._scene.lifecycleSignal.aborted) {
      this._scene.onActivate.add(this._onSceneActivate);
      this._scene.onSuspend.add(this._onSceneSuspend);
      this._scene.lifecycleSignal.addEventListener('abort', this._onSceneEnd);

      if (this._scene.state === SceneState.Active) {
        renderer.attach();
      }
    }
  }

  /** Filters over the shaded frame, in order. Caller-owned and fixed for this system's lifetime. */
  public get post(): readonly Filter[] {
    return this._post;
  }

  /** Intermediate to show instead of the shaded frame. See {@link LightingDebugView}. */
  public get debug(): LightingDebugView {
    return this._backend.debug;
  }

  public set debug(view: LightingDebugView) {
    this._backend.debug = view;
  }

  /**
   * Scale applied to the shaded output, `1` by default.
   *
   * It moves the exposure only: the lights, the transport and the bounce
   * history are all untouched, so raising it shows what a light field holds
   * above `1.0` without changing what any of it computed. That is what makes
   * it the right knob for looking at an overbright scene - turning a light
   * down instead would change the scene being looked at. Under `forward`,
   * where nothing is composited, it does nothing.
   *
   * It is not a tone map: values still clip, one stop further along. It also
   * has nothing to do with the application's own output exposure/tone-mapping
   * setting - that runs once, after this system has already composited into
   * the frame, and stays the caller's decision about how the whole frame
   * reaches the display; this one is a lighting-only debug multiplier with no
   * effect on what gets published anywhere else.
   */
  public get debugExposure(): number {
    return this._backend.debugExposure;
  }

  public set debugExposure(exposure: number) {
    this._backend.debugExposure = exposure;
  }

  /** The renderer in use. */
  public get quality(): LightingQuality {
    return this._backend.quality;
  }

  /**
   * Whether light accumulates with headroom above `1.0`, so that overlapping
   * lights add up instead of saturating to white and a filter over the frame
   * has something above the clipping point to work with.
   *
   * `false` under `forward`, which shades straight into the frame, and under
   * `lightmap` on a WebGL2 context without `EXT_color_buffer_float`. The
   * picture is still correct there - it clips earlier, and a bloom keyed on a
   * threshold near `1.0` finds little to bloom.
   */
  public get hdr(): boolean {
    return this._backend.hdr;
  }

  /** Registered lights, in registration order. */
  public get lights(): readonly Light[] {
    return this._lights;
  }

  /**
   * Lights the last frame actually shaded with. Lower than {@link lights} when
   * some are disabled, have no intensity, or fall beyond what the renderer in
   * use can carry. Custom renderers report the size of the selected list.
   */
  public get activeLightCount(): number {
    return this._backend.activeLightCount;
  }

  /**
   * Surfaces the last frame actually took normals from. Lower than
   * {@link surfaces} when some are hidden or carry no texture, and zero under
   * `forward`, which takes its normals from {@link LitMaterial}. Custom renderers
   * report the number of registered surfaces passed to publish. See
   * {@link normalsFrom}.
   */
  public get activeSurfaceCount(): number {
    return this._backend.activeSurfaceCount;
  }

  /** The renderer in use, for a material that has to bind its data. @internal */
  public get backend(): LightingBackend {
    return this._backend;
  }

  /**
   * Register a light and return it, so it can be created, parented and
   * registered in one expression.
   *
   * Registering the same light twice would shade it twice, so the second
   * registration is ignored instead.
   */
  public add<T extends Light>(light: T): T {
    light._autoRegistered = false;

    if (light._lighting === this) {
      return light;
    }

    light._lighting?.remove(light);
    light._lighting = this;
    this._lights.push(light);

    return light;
  }

  /** Register a light on behalf of its scene membership; an explicit registration elsewhere wins. @internal */
  public _adoptLight(light: Light): void {
    if (light._lighting === null) {
      this.add(light);
      light._autoRegistered = true;
    }
  }

  /** Register an occluder component on behalf of its scene membership. @internal */
  public _adoptOccluder(component: OccluderComponent): void {
    if (this._occluderComponents.has(component)) {
      return;
    }

    const source = component.source;

    this._occluderComponents.set(component, source);
    this._occluderOwnerCounts.set(source, (this._occluderOwnerCounts.get(source) ?? 0) + 1);
    this._listOccluder(source);
  }

  /** Undo {@link _adoptOccluder}. @internal */
  public _releaseOccluder(component: OccluderComponent): void {
    const source = this._occluderComponents.get(component);

    if (source === undefined) {
      return;
    }

    this._occluderComponents.delete(component);

    const owners = this._occluderOwnerCounts.get(source) ?? 0;

    if (owners > 1) {
      this._occluderOwnerCounts.set(source, owners - 1);

      return;
    }

    this._occluderOwnerCounts.delete(source);

    if (!this._explicitOccluders.has(source)) {
      this._unlistOccluder(source);
    }
  }

  /**
   * Unregister a light. Returns `false` when it was not registered here.
   *
   * A light in an active scene joins a lighting system again on its own when
   * scene membership is re-resolved - after its scene activates or a lighting
   * system is added or removed. Register it with another system to keep it
   * elsewhere.
   */
  public remove(light: Light): boolean {
    const index = this._lights.indexOf(light);

    if (index === -1) {
      return false;
    }

    this._lights.splice(index, 1);
    light._lighting = null;
    light._autoRegistered = false;

    return true;
  }

  /** Unregister every light. */
  public clear(): this {
    for (const light of this._lights) {
      light._lighting = null;
      light._autoRegistered = false;
    }

    this._lights.length = 0;

    return this;
  }

  /** Registered occluder sources, in registration order. Read it again after registering or unregistering a source. */
  public get occluders(): readonly OccluderSource[] {
    return (this._occluderList ??= [...this._occluderSet]);
  }

  /**
   * Register something that blocks light, and return it so it can be built and
   * registered in one expression. Only a renderer with shadows reads them -
   * `forward` has no light field to darken, and skips collecting entirely.
   *
   * ```ts
   * lighting.occludeFrom(new PhysicsOccluder(world));
   * ```
   *
   * The source is asked, once per frame, for the edges in the region the
   * visible lights jointly reach. It is the caller's; the system only reads
   * it. Registering the same source twice would collect it twice, so the second
   * registration is ignored instead. An {@link OccluderComponent} using the same
   * source does not unregister it when the component leaves.
   */
  public occludeFrom<T extends OccluderSource>(source: T): T {
    this._explicitOccluders.add(source);
    this._listOccluder(source);

    return source;
  }

  /**
   * Undo {@link occludeFrom}. Returns `false` when the source was not
   * registered with it here. A source an active {@link OccluderComponent} also
   * uses stays registered until that component leaves; disable the component
   * to stop it occluding.
   */
  public stopOccluding(source: OccluderSource): boolean {
    if (!this._explicitOccluders.delete(source)) {
      return false;
    }

    if (!this._occluderOwnerCounts.has(source)) {
      this._unlistOccluder(source);
    }

    return true;
  }

  private _listOccluder(source: OccluderSource): void {
    if (!this._occluderSet.has(source)) {
      this._occluderSet.add(source);
      this._occluderList = null;
    }
  }

  private _unlistOccluder(source: OccluderSource): void {
    if (this._occluderSet.delete(source)) {
      this._occluderList = null;
    }
  }

  /**
   * Unregister every occluder source, including explicit and component registrations.
   * Active components stay unregistered until they next reconcile, such as
   * after scene activation or a lighting system is added or removed. A
   * component with an explicit `lighting` option rejoins when re-enabled.
   * Sources remain caller-owned and are not destroyed.
   */
  public clearOccluders(): this {
    for (const component of this._occluderComponents.keys()) {
      component._lighting = null;
    }

    this._occluderComponents.clear();
    this._occluderOwnerCounts.clear();
    this._explicitOccluders.clear();
    this._occluderSet.clear();
    this._occluderList = null;

    return this;
  }

  /** Registered normal surfaces, in registration order. */
  public get surfaces(): readonly NormalSurface[] {
    return this._surfaces;
  }

  /**
   * Give a drawable surface normals, and return it so it can be created,
   * parented and registered in one expression.
   *
   * ```ts
   * lighting.normalsFrom(crate, new NormalMap(crateNormals));
   * ```
   *
   * `lightmap` and `radiance` read these. `forward` shades inside the sprite
   * stage and takes its normals from {@link LitMaterial} instead, so under it
   * registering a surface is recorded and ignored, and {@link activeSurfaceCount}
   * stays at zero. Under `radiance` the finest cascade's four directions are
   * weighted by what the surface takes of each, as if every ray arrived at a
   * fixed elevation over the plane: a flat normal keeps exactly the light it had
   * without normals, a tilted one takes more from the directions it faces, and
   * ambient and bounce are not changed by it. With four directions the light
   * direction is resolved coarsely, so a strongly tilted normal shades with a
   * harder edge than under `lightmap`. Nothing is required of a drawable that is
   * not registered: it is lit as a plane, which is what the renderer already
   * assumed of everything.
   *
   * The drawable and the source are the caller's; the system only reads them.
   * Registering the same drawable twice replaces its source rather than
   * describing the surface twice.
   */
  public normalsFrom<T extends NormalSurfaceDrawable>(drawable: T, normals: NormalSource): T {
    const index = this._surfaces.findIndex(surface => surface.drawable === drawable);

    if (index === -1) {
      this._surfaces.push({ drawable, normals });
    } else {
      this._surfaces[index] = { drawable, normals };
    }

    return drawable;
  }

  /** Take a drawable's normals away again. Returns `false` when it had none here. */
  public stopNormals(drawable: NormalSurfaceDrawable): boolean {
    const index = this._surfaces.findIndex(surface => surface.drawable === drawable);

    if (index === -1) {
      return false;
    }

    this._surfaces.splice(index, 1);

    return true;
  }

  /** Unregister every normal surface. */
  public clearSurfaces(): this {
    this._surfaces.length = 0;

    return this;
  }

  /**
   * Choose the lights used for both collection and shading this frame.
   * Keep the input intact. A subset may reuse its storage on the next update.
   */
  protected _selectLights(all: readonly Light[]): readonly Light[] {
    return all;
  }

  /** `System` update phase: publish this frame's lights, occluders and surfaces to the renderer. */
  public update(): void {
    const lights = this._selectLights(this._lights);
    this._collect(lights);
    this._backend.publish(lights, this.ambient, this._field, this._surfaces);
  }

  /**
   * `System` hook: a system built from options alone creates its renderer here,
   * with the registry's application, and from now on is in the frame exactly
   * while the registry runs it - for `app.systems` from now until it is
   * removed, for a scene's systems while that scene is active.
   */
  public onAttach(context: SystemContext): void {
    this._context = context;

    if (this._createRenderer === null) {
      return;
    }

    try {
      this._renderer = this._createRenderer(context.app);
      this._followsRegistry = true;
      this._start(this._renderer);
    } catch (error) {
      // The registry never calls onDetach when onAttach fails.
      this._context = null;
      this._followsRegistry = false;
      const renderer = this._renderer;
      this._renderer = null;
      renderer?.destroy();

      throw error;
    }
  }

  /** `System` hook: enter the frame when following the registry, and re-resolve which members join on their own. */
  public onEnable(): void {
    if (this._followsRegistry) {
      this._renderer?.attach();
    }

    if (this._context !== null) {
      this._reconcileMembersOf(this._context, null);
    }
  }

  /** `System` hook: leave the frame when following the registry. */
  public onDisable(): void {
    // A system destroyed by hand while registered has no renderer left to detach.
    if (this._followsRegistry) {
      this._renderer?.detach();
    }
  }

  /**
   * `System` hook: let go of what scene membership registered - explicit
   * registrations stay - and hand those members to the lighting system that
   * now applies, if any. A system built from options alone also releases the
   * renderer it built for this registration.
   */
  public onDetach(): void {
    for (const light of [...this._lights]) {
      if (light._autoRegistered) {
        this.remove(light);
      }
    }

    for (const component of [...this._occluderComponents.keys()]) {
      if (!component._isExplicit()) {
        component._leaveLighting();
      }
    }

    const context = this._context;

    this._context = null;

    if (this._followsRegistry) {
      this._followsRegistry = false;
      const renderer = this._renderer;
      this._renderer = null;
      this._field.clear();
      renderer?.destroy();
    }

    if (context !== null) {
      this._reconcileMembersOf(context, this);
    }
  }

  /**
   * Leave the host's frame slot and release the renderer's resources.
   * Registered lights and sources are unregistered, not destroyed.
   */
  public destroy(): void {
    this._unbindScene();
    this.clear();
    this.clearOccluders();
    this.clearSurfaces();
    this._field.clear();
    const renderer = this._renderer;
    this._renderer = null;
    renderer?.destroy();
  }

  private readonly _onSceneActivate = (): void => {
    this._backend.attach();
  };

  private readonly _onSceneSuspend = (): void => {
    this._backend.detach();
  };

  /**
   * Leave the frame the moment the scene's teardown begins rather than when the
   * scene's registry destroys this system: the scene being replaced is torn
   * down after its successor activates, and its unload() may await for frames
   * in between.
   */
  private readonly _onSceneEnd = (): void => {
    this._unbindScene();
    this._backend.detach();
  };

  /**
   * Have every active member of the scene this registry affects re-resolve the
   * lighting system it joins on its own: registry changes can make a different
   * system the only candidate, or make the choice ambiguous.
   */
  private _reconcileMembersOf(context: SystemContext, excluded: Lighting | null): void {
    const scene = context.scene ?? currentScene(context);

    if (scene === null) {
      return;
    }

    scene
      .query(LightRegistration)
      .active()
      .forEach((_node, registration) => registration._reconcile(excluded));

    const occluders = sceneOccluderComponent();

    if (occluders !== null) {
      scene
        .query(occluders)
        .active()
        .forEach((_node, component) => component._reconcile(excluded));
    }
  }

  private _unbindScene(): void {
    if (this._scene === null) {
      return;
    }

    this._scene.onActivate.remove(this._onSceneActivate);
    this._scene.onSuspend.remove(this._onSceneSuspend);
    this._scene.lifecycleSignal.removeEventListener('abort', this._onSceneEnd);
  }

  /**
   * Gather the occluders for the region the renderer asks for, or for the one
   * the lights jointly reach where it asks for none.
   *
   * One region for the whole scene rather than one per light: a source is then
   * walked once a frame however many lights are on screen, and each light
   * filters the result against its own circle when it builds its shadow map.
   */
  private _collect(lights: readonly Light[]): void {
    // Asked before the sources are walked, not after: whether a source may
    // hand a drawable over instead of tracing it is the renderer's answer, and
    // a renderer can be switched between frames.
    this._field.rasterisesDrawables = this._backend.rasterisesOccluders;

    if (this._occluderSet.size === 0 || !this._backend.castsShadows) {
      this._field.clear();

      return;
    }

    // A renderer that transports light through a field answers with the field
    // itself: what it can see is what is worth collecting, and a light's
    // nominal radius bounds neither.
    const directional = lights.some(light => light instanceof DirectionalLight && light.enabled && light.intensity > 0);
    const fieldRegion = this._backend.collectRegion(this._region, directional);

    if (fieldRegion && (this._backend.rasterisesOccluders || this._backend.quality === 'custom')) {
      this._field.collect(this.occluders, this._region);

      return;
    }

    // Directional shadows also need casters just upstream of the view. Keep
    // the field margin while extending CPU collection to every local light's
    // reach, which can extend beyond the raster field.
    let minX = fieldRegion ? this._region.left : Infinity;
    let minY = fieldRegion ? this._region.top : Infinity;
    let maxX = fieldRegion ? this._region.right : -Infinity;
    let maxY = fieldRegion ? this._region.bottom : -Infinity;

    for (const light of lights) {
      if (!light.enabled || light.intensity <= 0) {
        continue;
      }

      const radius = lightRadius(light);

      if (radius <= 0) {
        continue;
      }

      light.getWorldPosition(scratchPosition);
      minX = Math.min(minX, scratchPosition.x - radius);
      minY = Math.min(minY, scratchPosition.y - radius);
      maxX = Math.max(maxX, scratchPosition.x + radius);
      maxY = Math.max(maxY, scratchPosition.y + radius);
    }

    if (minX > maxX) {
      this._field.clear();

      return;
    }

    this._region.set(minX, minY, maxX - minX, maxY - minY);
    this._field.collect(this.occluders, this._region);
  }
}
