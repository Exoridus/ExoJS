import type { AssetTypeDefinitionEntry } from '#assets/AssetTypes';
import type { LoaderOptions } from '#assets/Loader';
import type { Color } from '#core/Color';
import type { Connectivity } from '#core/Connectivity';
import type { Extension } from '#core/extensions/Extension';
import type { SceneRegistryShape } from '#core/scene/sceneTypes';
import type { CanvasSizing } from '#core/sizing/CanvasSizing';
import type { GamepadDefinition } from '#input/gamepadDefinitions';
import type { GamepadSlotStrategy } from '#input/InputSystem';
import type { PlatformAdapter } from '#platform/PlatformAdapter';
import type { RenderSurface } from '#platform/RenderSurface';
import type { OutputTransformOptions, ResolvedOutputTransformOptions } from '#rendering/OutputTransform';
import { resolveOutputTransformOptions } from '#rendering/OutputTransform';

/**
 * How the finished frame composites against the page behind the canvas.
 *
 * - `'opaque'`: the canvas has no alpha channel. Whatever is behind it in the
 *   document never shows through, no matter what alpha the frame ends on.
 * - `'premultiplied'`: the canvas keeps its alpha channel and the browser
 *   composites the frame over the page with it. Combine with a
 *   {@link ApplicationOptions.clearColor} whose alpha is below `1` to let the
 *   page show through.
 *
 * This is purely about the *browser-side* composite step. It says nothing about
 * how the engine stores or blends colour internally: ExoJS renders premultiplied
 * end to end - textures, render targets and blend modes alike - under both modes.
 */
export type CanvasAlphaMode = 'opaque' | 'premultiplied';

/** Choose the render surface and logical size. Supply an element to keep ownership of the canvas after the application shuts down. */
export interface CanvasApplicationOptions {
  /**
   * Existing surface to render into. If omitted, Application creates a canvas
   * element - and a canvas it created is also one it removes from the document
   * again in {@link Application.destroy}. A surface passed in here stays
   * yours: it is left untouched when the application goes down.
   *
   * An `OffscreenCanvas` is accepted and makes the application surface-only:
   * it has no layout box, no styling and no events, so `mount`, `tabIndex` and
   * `imageRendering` do not apply, the document-based sizing policies reject
   * it, and the host has to supply its own
   * {@link ApplicationOptions.platform} affordances for input. See
   * {@link OffscreenPlatform}.
   */
  element?: RenderSurface;
  /**
   * Base (design) resolution in logical pixels, and with it the base aspect
   * ratio. Default: 800.
   *
   * This is the resolution the application is authored against: the logical
   * coordinate system starts here, {@link CanvasApplicationOptions.sizing}
   * measures its resolution caps against it, and it is the size a canvas with
   * no sizing policy keeps for good.
   */
  width?: number;
  /** Base (design) resolution in logical pixels. See {@link CanvasApplicationOptions.width}. Default: 600. */
  height?: number;
  /**
   * Device/render pixel ratio applied to the backing buffer. Default: the
   * host `devicePixelRatio` clamped to `2` (crisp on Retina/HiDPI out of the
   * box, capped so DPR-3 phones don't pay a 9× fill-rate cost), followed for
   * the application's lifetime as the host's ratio changes. Pass an explicit
   * value to override - e.g. `window.devicePixelRatio` for full native
   * density, or `1` to force logical-pixel rendering - which also pins it, so
   * a later host change is ignored.
   */
  pixelRatio?: number;
  /** Canvas tabIndex. Default: -1, preserving current behavior. */
  tabIndex?: number;
  /** CSS image-rendering hint applied to the canvas style. */
  imageRendering?: 'auto' | 'pixelated' | 'crisp-edges';
  /**
   * Element (or CSS selector) to append the canvas to on construction. If
   * omitted, the canvas is created but not mounted - append it yourself.
   */
  mount?: HTMLElement | string;
  /**
   * Strategy that keeps the canvas in step with its surroundings. Omit it for a
   * canvas that stays at `width` × `height` for good, in CSS pixels and in
   * backing-store pixels alike, and observes nothing.
   *
   * The built-in policies -
   * {@link FixedResolutionCanvasSizing}, {@link CappedResolutionCanvasSizing},
   * {@link ResponsiveCanvasSizing} and {@link ManualCanvasSizing} - cover the
   * usual cases; {@link CanvasSizing} is the public base class for anything
   * else. Each instance owns its own observers, so nothing is attached for a
   * policy that tracks nothing.
   *
   * An instance belongs to one application: it is attached here and detached
   * again when {@link Application.sizing} is reassigned or the application is
   * destroyed. The document-based policies need a canvas element with a parent,
   * which for a canvas created by the engine means `mount` has to be given too.
   */
  sizing?: CanvasSizing;
}

/** Control canvas compositing, output color and renderer diagnostics. Backend selection lives in ApplicationOptions.backend. */
export interface RenderingApplicationOptions {
  /**
   * How the canvas composites against the page. Default `'opaque'`. Honoured by
   * both backends: WebGL2 derives the context's `alpha`/`premultipliedAlpha`
   * from it, WebGPU its `GPUCanvasConfiguration.alphaMode`.
   *
   * @see {@link CanvasAlphaMode} for what the two modes do and do not control.
   */
  alphaMode?: CanvasAlphaMode;
  /** WebGL2-only debug wrapper. Ignored by WebGPU. */
  debug?: boolean;
  /**
   * WebGL2 context attributes. The antialias request also controls the
   * engine-owned working target on WebGPU; its other context attributes are
   * ignored by WebGPU.
   *
   * Merged as **partial overrides on top of ExoJS's own WebGL defaults**
   * (`antialias: false`, `depth: false`, `preserveDrawingBuffer: false`) -
   * passing e.g. `{ antialias: true }` only flips that one attribute and
   * keeps the rest of ExoJS's defaults, it never replaces the whole default
   * set with the browser's own WebGL-spec defaults.
   *
   * Two attributes are not settable here because the engine owns them
   * outright and always overrides whatever is passed:
   * - `alpha` and `premultipliedAlpha` are derived from
   *   {@link RenderingApplicationOptions.alphaMode}, which is the one
   *   spelling of that contract both backends understand.
   * - `stencil` is always forced to `true` - geometric stencil clipping
   *   needs a stencil buffer on the root target unconditionally.
   *
   * `antialias: true` asks WebGL2 to multisample the browser's default
   * framebuffer, and asks both backends for multisample storage on
   * the engine-owned target the color-managed frame is rendered into, because
   * the browser's multisampling does not follow the scene into an offscreen
   * attachment. That target runs at the highest count of `1`, `2` or `4` this
   * device reports for the working color format
   * (`backend.getColorFormatCapabilities(...).sampleCounts`); a request the
   * device cannot honor is reported once and the frame renders at one sample
   * per pixel. WebGPU supports counts `1` and `4` for the working formats;
   * its browser-owned canvas stays single-sample.
   */
  webglAttributes?: Omit<WebGLContextAttributes, 'alpha' | 'premultipliedAlpha' | 'stencil'>;
  /** WebGL2 sprite renderer batch size. Ignored by WebGPU. */
  spriteRendererBatchSize?: number;
  /**
   * Explicitly lose the WebGL2 context after all backend resources have been
   * destroyed. Default: true when ExoJS created the canvas, false for a
   * caller-provided canvas, whose last frame and reusable context belong to
   * its owner. Enable for a provided canvas only if its pixels and context
   * are no longer needed. Ignored by WebGPU.
   */
  releaseContext?: boolean;
  /**
   * The application's output transform - exposure and the HDR-to-SDR mapping
   * applied once, at the end of every frame. See {@link OutputTransformOptions}.
   */
  color?: OutputTransformOptions;
}

/** Configure gamepad assignment, pointer thresholds and the browser gestures allowed on the canvas. */
export interface InputApplicationOptions {
  gamepadDefinitions?: GamepadDefinition[];
  gamepadSlotStrategy?: GamepadSlotStrategy;
  pointerDistanceThreshold?: number;
  /**
   * Distance in design pixels a press must travel before it turns into a drag
   * on a `draggable` node. Default `8`. Below it the press stays a click, so a
   * draggable node can still be tapped without jittering.
   */
  dragThreshold?: number;
  /**
   * Let the browser show its own context menu over the canvas. Default
   * `false` - a right-click is normally a game input, not a request for the
   * browser's menu. Independent of the engine's own `contextmenu` event,
   * which is routed through the scene graph either way.
   */
  allowNativeContextMenu?: boolean;
  /**
   * Let the browser start a text selection from a drag on the canvas. Default
   * `false` - a drag is normally a game gesture, and a stray selection
   * highlight over the canvas is almost never wanted.
   */
  allowTextSelection?: boolean;
}

/** Configure an Application before it starts. Register scene constructors in scenes and choose the canvas size and mount in canvas. */
export interface ApplicationOptions<Registry extends SceneRegistryShape<Registry> = {}> {
  /**
   * The colour every frame starts from. Applied by the engine's own per-frame
   * clear (see {@link ApplicationOptions.autoClear}) and readable/assignable
   * later as {@link Application.clearColor}. Default: opaque black.
   */
  clearColor?: Color;
  /**
   * Clear the canvas to {@link ApplicationOptions.clearColor} at the start of
   * every frame, before the scene draws. Default `true` - a scene's `draw()`
   * therefore paints onto a fresh frame and needs no clear of its own.
   *
   * Set `false` for pipelines that own the whole frame themselves: feedback /
   * trail effects that deliberately keep the previous frame, or a custom
   * renderer that issues its own clear as part of its first pass. Nothing else
   * changes - {@link Application.clearColor} is still the colour a manual
   * `context.clear(app.clearColor)` would use.
   */
  autoClear?: boolean;
  backend?: BackendConfig;
  canvas?: CanvasApplicationOptions;
  loader?: LoaderOptions;
  rendering?: RenderingApplicationOptions;
  input?: InputApplicationOptions;
  /**
   * Host seam the application runs on - surface focus and geometry, cursor,
   * touch-action, pointer capture, gamepad polling, document visibility, frame
   * scheduling, and input-event delivery. Defaults to a {@link BrowserPlatform}
   * bound to the application's canvas.
   *
   * Pass your own to host the engine somewhere other than a plain DOM canvas,
   * or to drive input and the frame loop from a test without monkey-patching
   * globals. An injected adapter is *not* destroyed by
   * {@link Application.destroy} - it stays yours to dispose.
   */
  platform?: PlatformAdapter;
  /**
   * Whether the application may reach the network, and what the host reports
   * about it. Defaults to one built over {@link ApplicationOptions.platform}.
   *
   * Pass your own when something outside the application needs the same
   * instance - a {@link ConnectivityPolicyResolver} is configured on an
   * `AssetCache` the caller builds, which happens before an `Application`
   * exists to own one. An injected `Connectivity` is *not* destroyed by
   * {@link Application.destroy} - it stays yours to dispose.
   */
  connectivity?: Connectivity;
  /** Seed for the per-Application {@link Application.random} RNG. Omit for a non-deterministic seed. */
  seed?: number;
  /**
   * Print the one-time `ExoJS v{version}` startup banner to the console on
   * {@link Application.start}. Development-only (no-op in production
   * builds) and printed at most once per process regardless of how many
   * `Application`s are constructed. Default `true`.
   */
  hello?: boolean;
  /**
   * Fixed-timestep size in **seconds** for {@link Scene.fixedUpdate} / {@link Application.onFixedFrame}.
   * Default `1 / 60`. Must be positive.
   */
  fixedTimeStep?: number;
  /**
   * Duration of one display frame in **seconds**, the target a frame has to
   * stay inside for {@link FrameBudget.timeRemaining} to report time left.
   *
   * Omit it and the engine estimates the display's cadence as the minimum
   * frame delta over a rolling window, `requestAnimationFrame` being
   * vsync-locked. Pass it to pin the target instead: a deterministic figure
   * for a test, or an application that deliberately aims at a rate other than
   * the display's.
   */
  displayFrameTime?: number;
  /**
   * Extension selection for an application.
   *
   * `undefined` or `[]` → Core only. `[a, b, ...]` → Core plus exactly these.
   *
   * The selection belongs to this application alone. An editor and its
   * runtime preview, for example, can use different extensions in one process.
   *
   * ```ts
   * import { tilemapExtension } from '@codexo/exojs/tilemap';
   *
   * const app = new Application({ extensions: [tilemapExtension] });
   * ```
   *
   * Materialised once at construction.
   */
  extensions?: readonly Extension[];
  /** Asset types to define on this application, in declaration order. */
  assetTypes?: readonly AssetTypeDefinitionEntry[];
  /**
   * Registry of navigable {@link Scene} constructors, keyed by a name used
   * for diagnostics (shown in {@link UnregisteredSceneError} messages and
   * duplicate-registration errors) and for key-based navigation. Each value
   * is either a bare {@link Scene} subclass constructor, or a
   * `{ scene, transition? }` descriptor pairing one with a target-bound
   * default transition, consulted by {@link SceneDirector.change}/
   * {@link SceneDirector.restore} whenever navigation targets this
   * constructor without its own call-site `transition` option
   * - see {@link SceneRegistration}. Required for any {@link Application.start} /
   * {@link SceneDirector.change} call that targets a constructor -
   * unregistered targets reject in development builds. Validated once at
   * construction: every value must resolve to a {@link Scene} subclass
   * constructor (checked without instantiating it), and no constructor may
   * appear under more than one key.
   */
  scenes?: Registry;
}

/** Set backend.type to 'webgl2' to request WebGL2 directly and skip the WebGPU attempt. */
export interface WebGl2BackendConfig {
  type: 'webgl2';
}

/** Set backend.type to 'webgpu' to require WebGPU. Use 'auto' if the application can also run on WebGL2. */
export interface WebGpuBackendConfig {
  type: 'webgpu';
}

/** Use WebGL2 on WebKit or when WebGPU is unavailable. Otherwise try WebGPU. Once it acquires the canvas context, the same canvas cannot fall back to WebGL2. */
export interface AutoBackendConfig {
  type: 'auto';
}

/** Choose a renderer explicitly or omit backend for automatic selection. See {@link AutoBackendConfig} for fallback limits. */
export type BackendConfig = AutoBackendConfig | WebGl2BackendConfig | WebGpuBackendConfig;

export const defaultBackendConfig: AutoBackendConfig = { type: 'auto' };
export const defaultCanvasSettings = {
  width: 800,
  height: 600,
  pixelRatio: 1,
  tabIndex: -1,
} as const;
export const defaultLoaderFetchOptions: RequestInit = {
  method: 'GET',
  mode: 'cors',
  cache: 'default',
};
const defaultRenderingSettings: Omit<Required<RenderingApplicationOptions>, 'color'> = {
  alphaMode: 'opaque',
  debug: false,
  releaseContext: false,
  spriteRendererBatchSize: 4096, // ~ 262kb
  webglAttributes: {
    antialias: false,
    preserveDrawingBuffer: false,
    depth: false,
  },
};

/** {@link RenderingApplicationOptions}, resolved against ExoJS's own defaults and with `color` validated. @internal */
export type ResolvedRenderingOptions = Omit<Required<RenderingApplicationOptions>, 'color'> & { color: ResolvedOutputTransformOptions };

/**
 * Resolve public {@link RenderingApplicationOptions} against ExoJS's own
 * defaults. `webglAttributes` is merged as partial overrides on top of the
 * full default set (see {@link RenderingApplicationOptions.webglAttributes})
 * - everything else is a plain per-field fallback. `color` is validated
 * through {@link resolveOutputTransformOptions}, which throws on an
 * out-of-range exposure or an unrecognised tone mapping.
 *
 * @internal - shared by the constructor and by tests that need to assert on
 * the resolved options without spinning up a full {@link Application}.
 */
export const resolveRenderingOptions = (renderingOptions: RenderingApplicationOptions): ResolvedRenderingOptions => ({
  alphaMode: renderingOptions.alphaMode ?? defaultRenderingSettings.alphaMode,
  debug: renderingOptions.debug ?? defaultRenderingSettings.debug,
  releaseContext: renderingOptions.releaseContext ?? defaultRenderingSettings.releaseContext,
  webglAttributes: { ...defaultRenderingSettings.webglAttributes, ...renderingOptions.webglAttributes },
  spriteRendererBatchSize: renderingOptions.spriteRendererBatchSize ?? defaultRenderingSettings.spriteRendererBatchSize,
  color: resolveOutputTransformOptions(renderingOptions.color),
});

export const defaultInputSettings: Required<InputApplicationOptions> = {
  gamepadDefinitions: [],
  gamepadSlotStrategy: 'sticky',
  pointerDistanceThreshold: 10,
  dragThreshold: 8,
  allowNativeContextMenu: false,
  allowTextSelection: false,
};
