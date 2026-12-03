import type { BrowserGamepad } from '#input/gamepadDefinitions';

import type { PlatformTextInput } from './PlatformTextInput';

/**
 * Undo function returned by every `PlatformAdapter` subscription. Calling it
 * twice is a no-op.
 */
export type PlatformSubscription = () => void;

/**
 * What a host reports about network reachability.
 *
 * `'unknown'` is an answer, not a missing one: a host that cannot say whether a
 * network exists is genuinely not saying it, and reading that as `'online'`
 * would hide the difference from everything that has to decide on it.
 */
export type NetworkHint = 'online' | 'offline' | 'unknown';

/**
 * Anything that can report network reachability and say when it changed.
 *
 * A {@link PlatformAdapter} satisfies it, and so does the standalone browser
 * source - which is what lets a {@link Connectivity} exist before an
 * application does.
 */
export interface NetworkHintSource {
  readonly networkHint: NetworkHint;
  onNetworkHintChange(listener: (hint: NetworkHint) => void): PlatformSubscription;
}

/**
 * A monotonic millisecond clock. Values are only meaningful relative to each
 * other: the origin is the host's, never the wall clock, and the source never
 * jumps backwards when the system clock is adjusted.
 *
 * This is the seam every runtime clock reads instead of a global
 * `performance.now()`, which is what makes a deterministic time source
 * possible in tests. {@link PlatformAdapter} is one, so an adapter can be
 * handed straight to {@link Clock}.
 */
export interface TimeSource {
  /** Milliseconds elapsed since this source's own origin. */
  now(): number;
}

/**
 * Display-synchronised frame scheduling. The timestamp handed to the callback
 * shares its origin with {@link TimeSource.now}, so the two can be compared
 * and subtracted without conversion.
 */
export interface FrameScheduler {
  /**
   * Schedule `callback` for the next display frame and return a handle for
   * {@link FrameScheduler.cancelFrame}. One-shot - a frame loop reschedules
   * itself every frame.
   *
   * `timestamp` is the host's frame time. It is the time the frame was
   * *scheduled for*, not the time the callback happened to run, so deltas
   * derived from it are free of the jitter that reading a clock at the top of
   * the callback introduces.
   */
  requestFrame(callback: (timestamp: number) => void): number;

  /** Cancel a frame scheduled by {@link FrameScheduler.requestFrame}. */
  cancelFrame(handle: number): void;
}

/** Listener flags the input pipeline needs when it subscribes to a platform event. */
export interface PlatformListenerOptions {
  /** Receive the event during the capture phase rather than while bubbling. */
  readonly capture?: boolean;
  /** Promise never to suppress the event, letting the platform skip the round-trip. */
  readonly passive?: boolean;
}

/**
 * Geometry of the drawing surface, in one snapshot. `left`/`top`/`width`/
 * `height` describe where the surface is displayed and how large it appears;
 * `backingWidth`/`backingHeight` are the resolution it is actually rendered at.
 *
 * The two differ whenever the surface is scaled for display (a CSS-scaled
 * canvas, a device-pixel-ratio above 1, a canvas held at a fixed resolution
 * inside a larger host), which is exactly what pointer coordinates have to be
 * mapped through.
 */
export interface PlatformSurfaceMetrics {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly backingWidth: number;
  readonly backingHeight: number;
}

/**
 * The part of a host event the input pipeline can act on: suppressing the
 * host's own default handling of it.
 *
 * Both calls are the DOM's, and a real `Event` satisfies this interface as it
 * is - the browser's events cross the seam untouched, with no wrapper and no
 * copy. What the interface adds is that an adapter with no DOM behind it can
 * satisfy the same contract with a plain object, which a DOM event class could
 * never be reconstructed as on the far side of a `postMessage`.
 */
export interface PlatformEvent {
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

/**
 * The data half of a platform event: every field, none of the suppression
 * calls. Structured-cloneable, so this is the shape an event takes when it has
 * to cross a worker boundary - a DOM event object never can.
 */
export type PlatformEventData<E extends PlatformEvent> = Omit<E, keyof PlatformEvent>;

/** Optional source timing for an accepted keyboard or pointer event. */
export interface PlatformInputEvent extends PlatformEvent {
  /**
   * Capture timestamp in milliseconds. By default it shares the adapter's
   * `now()` origin; a legacy epoch timestamp is also accepted when the adapter
   * supplies `timeOrigin`. Missing, non-finite, negative, future or unmappable
   * values fall back to observed JavaScript receipt time.
   */
  readonly timeStamp?: number;
  /**
   * Epoch-millisecond origin of a forwarded relative `timeStamp`, such as the
   * sending window's `performance.timeOrigin` when forwarding into a worker.
   * Supply `0` for an explicitly epoch-based stamp. The receiving adapter must
   * also expose `timeOrigin`; otherwise this timestamp cannot be mapped.
   */
  readonly timeOrigin?: number;
}

/**
 * A pointer contact. Field-for-field a subset of the DOM's `PointerEvent`,
 * carrying the identity, position, geometry, tilt, pressure and button state
 * the engine's pointer model reads, and nothing else.
 */
export interface PlatformPointerEvent extends PlatformInputEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly width: number;
  readonly height: number;
  readonly tiltX: number;
  readonly tiltY: number;
  readonly twist: number;
  readonly pressure: number;
  /** Changed button in this exact platform phase, or -1 for motion without a button change. */
  readonly button?: number;
  /** Held-button mask immediately after this phase. */
  readonly buttons: number;
  readonly isPrimary: boolean;
  /**
   * Movement since the previous event of the same pointer, in the same units as
   * `clientX`/`clientY`. Absent where the host reports no relative motion.
   *
   * The only motion there is while the pointer is locked: a locked pointer has
   * no position on screen, so `clientX`/`clientY` stop moving and this is what
   * carries the gesture.
   */
  readonly movementX?: number;
  readonly movementY?: number;
}

/**
 * A key transition, identified by physical position (`code`) rather than by
 * the character the active layout produces. `repeat` marks an OS auto-repeat
 * rather than a fresh press.
 */
export interface PlatformKeyboardEvent extends PlatformInputEvent {
  readonly code: string;
  readonly repeat: boolean;
}

/** A scroll gesture. `deltaMode` selects the unit the deltas are expressed in. */
export interface PlatformWheelEvent extends PlatformEvent {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
}

/** A positioned host event with no pointer identity of its own, such as a context-menu request. */
export interface PlatformPositionalEvent extends PlatformEvent {
  readonly clientX: number;
  readonly clientY: number;
}

/**
 * Events the input pipeline sources from the drawing surface itself.
 *
 * The payload types are the browser's event shapes, narrowed to the fields the
 * engine reads. Keeping the vocabulary this close to the DOM is deliberate:
 * {@link BrowserPlatform} forwards the browser's own event objects verbatim,
 * so the main-thread path pays nothing for the abstraction, while a host
 * without a DOM can deliver the same information as an ordinary object.
 */
export interface PlatformSurfaceEventMap {
  focus: PlatformEvent;
  blur: PlatformEvent;
  wheel: PlatformWheelEvent;
  pointerover: PlatformPointerEvent;
  pointerleave: PlatformPointerEvent;
  pointerdown: PlatformPointerEvent;
  pointermove: PlatformPointerEvent;
  pointerup: PlatformPointerEvent;
  pointercancel: PlatformPointerEvent;
  contextmenu: PlatformPositionalEvent;
  selectstart: PlatformEvent;
}

/** Events the input pipeline sources from the host window rather than the surface. */
export interface PlatformWindowEventMap {
  keydown: PlatformKeyboardEvent;
  keyup: PlatformKeyboardEvent;
  blur: PlatformEvent;
}

/**
 * Everything the engine touches outside its own state: the drawing surface's
 * focus, cursor, touch-action and geometry, pointer capture, gamepad polling,
 * document visibility, frame scheduling, and the delivery of input events.
 *
 * One adapter serves the whole {@link Application} - `app.platform` - and both
 * the {@link InputSystem} and the {@link InteractionSystem} read it from
 * there, so there is exactly one seam between the engine and its host.
 * {@link BrowserPlatform} is the default; pass your own through
 * {@link ApplicationOptions.platform} to run the engine somewhere else, or to
 * drive it from a test without monkey-patching globals.
 *
 * Deliberately not a platform kernel: there is nothing here for fetch,
 * storage, audio, workers or display configuration. This adapter covers the
 * mechanics the input and frame pipeline actually needs today, and grows only
 * when a subsystem genuinely needs a seam.
 *
 * The adapter supplies mechanism, never policy. It reports that a pointer
 * moved and captures it on request; whether that movement is a drag, a tap or
 * an action is decided entirely by the input system above it.
 */
export interface PlatformAdapter extends TimeSource, FrameScheduler {
  /**
   * Epoch-millisecond origin of `now()`, when known. Used only to map epoch or
   * cross-realm input timestamps onto this adapter's monotonic timeline.
   * Omit for a clock with no such mapping; relative input stamps may still
   * share its `now()` timeline directly.
   */
  readonly timeOrigin?: number;

  /** Whether the drawing surface currently holds host focus. */
  readonly surfaceFocused: boolean;

  /**
   * Whether a text transport this adapter created currently holds host
   * keyboard focus - a focused text field, whose transport necessarily takes
   * focus away from the drawing surface.
   *
   * Host focus on anything else, including a foreign element of the embedding
   * page, is not this. The input pipeline reads it to tell "focus moved inside
   * the application" from "focus left it", so an adapter that reports it too
   * liberally makes the application swallow keys meant for the page.
   *
   * Optional: an adapter without a text transport never lends focus away and
   * can leave it undefined.
   */
  readonly textInputFocused?: boolean;

  /** Give the drawing surface host focus, so it starts receiving keyboard input. */
  focusSurface(): void;

  /**
   * Current position, display size and backing-store resolution of the drawing
   * surface. Read per pointer event, so implementations should keep it cheap.
   */
  getSurfaceMetrics(): PlatformSurfaceMetrics;

  /**
   * Device pixels the host currently packs into one CSS pixel. `1` where the
   * host reports nothing.
   *
   * A property of the display the surface is shown on, not of the surface: it
   * changes when the window moves to a different monitor or the page is
   * zoomed, which is what {@link PlatformAdapter.onPixelRatioChange} reports.
   */
  readonly devicePixelRatio: number;

  /**
   * Subscribe to {@link PlatformAdapter.devicePixelRatio} changes.
   *
   * Optional: a host that cannot observe the ratio omits it, and everything
   * derived from the ratio then keeps the value it was first resolved at.
   */
  onPixelRatioChange?(listener: (ratio: number) => void): PlatformSubscription;

  /** Set the cursor shown over the surface. Empty string restores the default. */
  setCursor(value: string): void;

  /** Set the surface's touch-action policy - `'none'` keeps native pan/zoom out of the way. */
  setTouchAction(value: string): void;

  /** Route all further events for `pointerId` to the surface. Best-effort. */
  capturePointer(pointerId: number): void;

  /** Undo {@link PlatformAdapter.capturePointer}. Best-effort. */
  releasePointer(pointerId: number): void;

  /**
   * Whether the host currently routes pointer input to the surface
   * exclusively - no cursor, no position, motion reported as relative deltas
   * only.
   */
  readonly pointerLocked: boolean;

  /**
   * Ask the host for a pointer lock on the surface. Best-effort and
   * asynchronous: hosts grant it only from a user gesture, may deny it
   * outright, and never report the outcome here -
   * {@link PlatformAdapter.onPointerLockChange} does.
   */
  lockPointer(): void;

  /** Release a pointer lock this surface holds. No-op while it holds none. */
  unlockPointer(): void;

  /**
   * Subscribe to {@link PlatformAdapter.pointerLocked} changes. Also the only
   * report of a lock the user ended themselves, which every host allows.
   */
  onPointerLockChange(listener: (locked: boolean) => void): PlatformSubscription;

  /** Sample every connected gamepad. Entries may be `null` for vacated slots. */
  pollGamepads(): ReadonlyArray<BrowserGamepad | null>;

  /**
   * A transport for text editing - keyboard and IME input routed as edit
   * intents (`insert`, `deleteContent`, undo/redo) - or `null` where the
   * host has no way to receive text. `null` is a supported outcome, not an
   * error: a text widget renders and takes focus, but rejects edits.
   */
  createTextInput(): PlatformTextInput | null;

  /** Whether the document showing the surface is currently visible to the user. */
  readonly documentVisible: boolean;

  /** Subscribe to {@link PlatformAdapter.documentVisible} changes. */
  onVisibilityChange(listener: (visible: boolean) => void): PlatformSubscription;

  /**
   * What the host reports about network reachability.
   *
   * A hint, and nothing more: a host saying `'online'` has a network interface,
   * not a route to any particular origin. `'unknown'` is what a host that
   * reports nothing means, and is deliberately not folded into `'online'`.
   */
  readonly networkHint: NetworkHint;

  /** Subscribe to {@link PlatformAdapter.networkHint} changes. */
  onNetworkHintChange(listener: (hint: NetworkHint) => void): PlatformSubscription;

  /**
   * Subscribe to a surface event. Which events are listened for - and whether
   * one is suppressed - stays an input-policy decision made above this seam,
   * so the adapter only wires up the delivery.
   */
  onSurfaceEvent<K extends keyof PlatformSurfaceEventMap>(
    type: K,
    listener: (event: PlatformSurfaceEventMap[K]) => void,
    options?: PlatformListenerOptions,
  ): PlatformSubscription;

  /** Subscribe to a window-level event. See {@link PlatformAdapter.onSurfaceEvent}. */
  onWindowEvent<K extends keyof PlatformWindowEventMap>(
    type: K,
    listener: (event: PlatformWindowEventMap[K]) => void,
    options?: PlatformListenerOptions,
  ): PlatformSubscription;

  /**
   * Release everything the adapter itself holds. Called by
   * {@link Application.destroy} only for an adapter the application created;
   * an injected adapter stays the caller's to dispose.
   */
  destroy(): void;
}
