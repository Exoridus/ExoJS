import type { BrowserGamepad } from '#input/gamepadDefinitions';

import { BrowserTextInput } from './BrowserTextInput';
import { editContextSupported, EditContextTextInput } from './EditContextTextInput';
import { browserNetworkHints, type OwnedNetworkHintSource, readBrowserNetworkHint } from './networkHints';
import type {
  NetworkHint,
  PlatformAdapter,
  PlatformListenerOptions,
  PlatformSubscription,
  PlatformSurfaceEventMap,
  PlatformSurfaceMetrics,
  PlatformWindowEventMap,
} from './PlatformAdapter';
import type { PlatformTextInput } from './PlatformTextInput';

const noGamepads: ReadonlyArray<BrowserGamepad | null> = [];

/**
 * The {@link PlatformAdapter} backed by the browser: a canvas element for the
 * drawing surface, the canvas's window for keyboard, blur and pixel ratio, its
 * document for focus, visibility and pointer lock, `navigator` for gamepads, and
 * `navigator.onLine` plus the `online`/`offline` window events for the network
 * hint. Used automatically by {@link Application} when no adapter was injected.
 *
 * Document and window are the ones that own the canvas, not the globals of the
 * running script: a canvas inside a same-origin iframe receives its keyboard
 * focus and events in the iframe's document.
 *
 * Every capability degrades rather than throws when the host does not provide
 * it - pointer capture is rejected by jsdom and by browsers asked to release a
 * pointer they never captured, `navigator.getGamepads` is missing on locked-down
 * hosts, and `document` is absent under SSR. None of those are worth failing an
 * application over, so each is caught and reported as "unavailable".
 */
export class BrowserPlatform implements PlatformAdapter {
  private readonly _canvas: HTMLCanvasElement;
  private readonly _document: Document;
  private readonly _window: Window & typeof globalThis;
  private readonly _textInputs = new Set<BrowserTextInput | EditContextTextInput>();
  private readonly _subscriptions = new Set<PlatformSubscription>();
  private readonly _visibilityListeners = new Set<(visible: boolean) => void>();
  private readonly _visibilityHandler = (): void => {
    const visible = this.documentVisible;

    if (visible === this._lastVisible) {
      return;
    }

    this._lastVisible = visible;

    for (const listener of [...this._visibilityListeners]) {
      listener(visible);
    }
  };

  private readonly _pixelRatioListeners = new Set<(ratio: number) => void>();
  private readonly _pixelRatioHandler = (): void => {
    const ratio = this.devicePixelRatio;

    // Each query only answers one exact ratio, so the watch has to be re-armed
    // against the new one before anything else can change again.
    this._armPixelRatioQuery();

    if (ratio === this._lastPixelRatio) {
      return;
    }

    this._lastPixelRatio = ratio;

    for (const listener of [...this._pixelRatioListeners]) {
      listener(ratio);
    }
  };

  private readonly _pointerLockListeners = new Set<(locked: boolean) => void>();
  private readonly _pointerLockHandler = (): void => {
    const locked = this.pointerLocked;

    if (locked === this._lastPointerLocked) {
      return;
    }

    this._lastPointerLocked = locked;

    for (const listener of [...this._pointerLockListeners]) {
      listener(locked);
    }
  };

  private _lastVisible: boolean;
  private _visibilityBound = false;
  private _pointerLockBound = false;
  private _lastPointerLocked = false;
  private _pixelRatioQuery: MediaQueryList | null = null;
  private _lastPixelRatio: number;
  /**
   * Bound on first subscription rather than in the constructor: an application
   * that never asks about connectivity should install no window listeners for
   * it.
   */
  private _networkHints: OwnedNetworkHintSource | null = null;

  public constructor(canvas: HTMLCanvasElement) {
    this._canvas = canvas;
    this._document = canvas.ownerDocument;
    // A document without a browsing context (a DOMParser document, a removed
    // iframe's) has no window of its own; the script's window is the only one left.
    this._window = (canvas.ownerDocument.defaultView ?? globalThis) as Window & typeof globalThis;
    this._lastVisible = this.documentVisible;
    this._lastPixelRatio = this.devicePixelRatio;
  }

  /** The canvas this adapter drives. */
  public get surface(): HTMLCanvasElement {
    return this._canvas;
  }

  public get surfaceFocused(): boolean {
    return this._document.activeElement === this._canvas;
  }

  public get textInputFocused(): boolean {
    for (const input of this._textInputs) {
      // A transport is destroyed by the widget that created it, not by this
      // adapter, so the registry prunes itself on the next read.
      if (input.destroyed) {
        this._textInputs.delete(input);

        continue;
      }

      if (input.hostFocused) {
        return true;
      }
    }

    return false;
  }

  public get documentVisible(): boolean {
    return this._document.visibilityState === 'visible';
  }

  public focusSurface(): void {
    this._canvas.focus({ preventScroll: true });
  }

  public getSurfaceMetrics(): PlatformSurfaceMetrics {
    const rect = this._canvas.getBoundingClientRect();

    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      backingWidth: this._canvas.width,
      backingHeight: this._canvas.height,
    };
  }

  public get devicePixelRatio(): number {
    const ratio = (this._window as { devicePixelRatio?: number }).devicePixelRatio;

    return typeof ratio === 'number' && ratio > 0 ? ratio : 1;
  }

  /**
   * Watches the ratio through a `(resolution: Ndppx)` media query rather than a
   * `resize` listener: a ratio change caused by dragging the window to another
   * display, or by an OS scaling change, raises no `resize` event at all.
   */
  public onPixelRatioChange(listener: (ratio: number) => void): PlatformSubscription {
    this._pixelRatioListeners.add(listener);
    this._armPixelRatioQuery();

    return this._track(() => {
      this._pixelRatioListeners.delete(listener);

      if (this._pixelRatioListeners.size === 0) {
        this._disarmPixelRatioQuery();
      }
    });
  }

  public setCursor(value: string): void {
    this._canvas.style.cursor = value;
  }

  public setTouchAction(value: string): void {
    this._canvas.style.touchAction = value;
  }

  public capturePointer(pointerId: number): void {
    try {
      this._canvas.setPointerCapture(pointerId);
    } catch {
      // Not supported everywhere, and never essential - the interaction
      // system tracks the capture itself.
    }
  }

  public releasePointer(pointerId: number): void {
    try {
      this._canvas.releasePointerCapture(pointerId);
    } catch {
      // Releasing an uncaptured pointer throws in some browsers.
    }
  }

  public get pointerLocked(): boolean {
    return this._document.pointerLockElement === this._canvas;
  }

  public lockPointer(): void {
    try {
      // Newer hosts return a promise that rejects when the request is denied -
      // outside a user gesture, or while the document is not focused. That is
      // an expected outcome rather than a fault, and the lock listeners report
      // the real answer either way.
      void Promise.resolve(this._canvas.requestPointerLock()).catch(() => {
        // The lock listeners report the real answer either way.
      });
    } catch {
      // Older hosts return nothing and throw instead; some have no API at all.
    }
  }

  public unlockPointer(): void {
    if (!this.pointerLocked) {
      return;
    }

    try {
      this._document.exitPointerLock();
    } catch {
      // A host that reports a lock but has no way to end it.
    }
  }

  public onPointerLockChange(listener: (locked: boolean) => void): PlatformSubscription {
    this._pointerLockListeners.add(listener);
    this._bindPointerLock();

    return this._track(() => {
      this._pointerLockListeners.delete(listener);

      if (this._pointerLockListeners.size === 0) {
        this._unbindPointerLock();
      }
    });
  }

  public pollGamepads(): ReadonlyArray<BrowserGamepad | null> {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return noGamepads;
    }

    return navigator.getGamepads();
  }

  /**
   * Builds a text-input transport: `EditContext` where the host has it, a
   * hidden `<textarea>` everywhere else. Created per call, so a text widget
   * owns its transport's lifetime; callers that never ask for one never
   * create the element.
   */
  public createTextInput(): PlatformTextInput | null {
    const input = editContextSupported(this._document.defaultView)
      ? new EditContextTextInput(this._canvas)
      : new BrowserTextInput(this._canvas);

    this._textInputs.add(input);

    return input;
  }

  public onVisibilityChange(listener: (visible: boolean) => void): PlatformSubscription {
    this._visibilityListeners.add(listener);
    this._bindVisibility();

    return this._track(() => {
      this._visibilityListeners.delete(listener);

      if (this._visibilityListeners.size === 0) {
        this._unbindVisibility();
      }
    });
  }

  public get networkHint(): NetworkHint {
    return this._networkHints?.networkHint ?? readBrowserNetworkHint();
  }

  public onNetworkHintChange(listener: (hint: NetworkHint) => void): PlatformSubscription {
    this._networkHints ??= browserNetworkHints();

    const unsubscribe = this._networkHints.onNetworkHintChange(listener);

    return this._track(unsubscribe);
  }

  public get timeOrigin(): number {
    return this._window.performance.timeOrigin;
  }

  public now(): number {
    return this._window.performance.now();
  }

  public requestFrame(callback: (timestamp: number) => void): number {
    return this._window.requestAnimationFrame(callback);
  }

  public cancelFrame(handle: number): void {
    this._window.cancelAnimationFrame(handle);
  }

  public onSurfaceEvent<K extends keyof PlatformSurfaceEventMap>(
    type: K,
    listener: (event: PlatformSurfaceEventMap[K]) => void,
    options?: PlatformListenerOptions,
  ): PlatformSubscription {
    return this._listen(this._canvas, type, listener, options);
  }

  public onWindowEvent<K extends keyof PlatformWindowEventMap>(
    type: K,
    listener: (event: PlatformWindowEventMap[K]) => void,
    options?: PlatformListenerOptions,
  ): PlatformSubscription {
    return this._listen(this._window, type, listener, options);
  }

  public destroy(): void {
    const errors: unknown[] = [];

    const release = (cleanup: () => void): void => {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    };

    for (const unsubscribe of [...this._subscriptions]) {
      release(unsubscribe);
    }

    this._textInputs.clear();
    this._visibilityListeners.clear();
    this._pixelRatioListeners.clear();
    this._pointerLockListeners.clear();
    release(() => this._unbindVisibility());
    release(() => this._unbindPointerLock());
    release(() => this._disarmPixelRatioQuery());
    release(() => this._networkHints?.destroy());
    this._networkHints = null;

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /**
   * Attach a DOM listener and hand back an idempotent detacher. The listener
   * options are forwarded verbatim, because `removeEventListener` only matches
   * a registration whose capture flag agrees.
   */
  private _listen(
    target: EventTarget,
    type: string,
    listener: (event: never) => void,
    options?: PlatformListenerOptions,
  ): PlatformSubscription {
    const handler = listener as EventListener;
    const capture = options?.capture ?? false;

    target.addEventListener(type, handler, {
      capture,
      ...(options?.passive !== undefined && { passive: options.passive }),
    });

    return this._track(() => {
      target.removeEventListener(type, handler, { capture });
    });
  }

  /** Release a subscription once its host confirms removal. */
  private _track(undo: () => void): PlatformSubscription {
    let done = false;

    const subscription = (): void => {
      if (done) {
        return;
      }

      done = true;

      try {
        undo();
      } catch (error) {
        // Keep a failed removal available for retry on the next teardown.
        done = false;

        throw error;
      }

      this._subscriptions.delete(subscription);
    };

    this._subscriptions.add(subscription);

    return subscription;
  }

  /**
   * Point the watch at the ratio that is current now. A media query matches one
   * exact ratio, so the previous one is dropped first - keeping it would leave a
   * listener on a query that can never match again.
   */
  private _armPixelRatioQuery(): void {
    if (this._pixelRatioListeners.size === 0 || typeof this._window.matchMedia !== 'function') {
      return;
    }

    this._disarmPixelRatioQuery();

    const query = this._window.matchMedia(`(resolution: ${this.devicePixelRatio}dppx)`);

    this._pixelRatioQuery = query;
    query.addEventListener('change', this._pixelRatioHandler);
  }

  private _disarmPixelRatioQuery(): void {
    const query = this._pixelRatioQuery;
    this._pixelRatioQuery = null;
    query?.removeEventListener('change', this._pixelRatioHandler);
  }

  private _bindVisibility(): void {
    if (this._visibilityBound) {
      return;
    }

    this._visibilityBound = true;
    this._lastVisible = this.documentVisible;
    this._document.addEventListener('visibilitychange', this._visibilityHandler);
  }

  private _unbindVisibility(): void {
    if (!this._visibilityBound) {
      return;
    }

    this._visibilityBound = false;
    this._document.removeEventListener('visibilitychange', this._visibilityHandler);
  }

  private _bindPointerLock(): void {
    if (this._pointerLockBound) {
      return;
    }

    this._pointerLockBound = true;
    this._lastPointerLocked = this.pointerLocked;
    this._document.addEventListener('pointerlockchange', this._pointerLockHandler);
  }

  private _unbindPointerLock(): void {
    if (!this._pointerLockBound) {
      return;
    }

    this._pointerLockBound = false;
    this._document.removeEventListener('pointerlockchange', this._pointerLockHandler);
  }
}
