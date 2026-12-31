import { maxAutoPixelRatio, resolveAutoPixelRatio, watchAutoPixelRatio } from '#core/applicationCanvas';
import { logger } from '#core/Logger';
import type { CanvasSizing, CanvasSizingContext, CanvasSizingHostMetrics, CanvasSizingMetrics } from '#core/sizing/CanvasSizing';
import { isAxisAligned, measureDisplayScale, unitDisplayScale } from '#core/sizing/HostTracker';
import { ManualCanvasSizing } from '#core/sizing/ManualCanvasSizing';
import type { PointLike } from '#math/PointLike';
import type { PlatformAdapter, PlatformSubscription } from '#platform/PlatformAdapter';
import type { RenderSurface } from '#platform/RenderSurface';

/**
 * Quiet period an automatic change of the backing store waits for before it is
 * committed, and how it grows while further changes keep arriving. Resizing a
 * canvas reallocates the backing store and every screen-sized render target,
 * so a window drag or a CSS transition commits once at its end rather than on
 * every frame; in between, the browser scales the last frame to the new box.
 */
const SETTLE_INITIAL_MS = 100;
const SETTLE_STEP_MS = 50;
const SETTLE_MAX_MS = 250;

/** Interval and threshold of the development check for a display the configuration does not follow. */
const DENSITY_CHECK_MS = 2000;
const DENSITY_MISMATCH = 0.15;

const isCommittable = (metrics: CanvasSizingMetrics): boolean =>
  metrics.logicalWidth > 0 &&
  metrics.logicalHeight > 0 &&
  metrics.renderWidth > 0 &&
  metrics.renderHeight > 0 &&
  (metrics.cssWidth === null || metrics.cssWidth > 0) &&
  (metrics.cssHeight === null || metrics.cssHeight > 0);

/** How an {@link ApplicationSizing} reports geometry it has committed. */
export interface ApplicationSizingHooks {
  /**
   * A commit that actually moved the geometry. Never fired for a commit that
   * changed nothing, so a listener may treat every call as a real change.
   */
  onCommit: (logicalWidth: number, logicalHeight: number) => void;
  /**
   * The host's device pixel ratio changed, and only an auto-resolved ratio
   * follows it. {@link ApplicationSizing.pixelRatio} already reports the new
   * value; the backing store follows once the change has settled, through an
   * ordinary {@link ApplicationSizingHooks.onCommit}.
   */
  onPixelRatioChange: () => void;
}

/**
 * The canvas geometry of one application: its base (design) resolution, the
 * logical view drawn in, the CSS display box, the device pixel ratio, and the
 * {@link CanvasSizing} policy that derives all of them from the host.
 *
 * Three axes, deliberately independent: the logical view is the coordinate
 * system node positions and pointer coordinates live in, the render resolution
 * is what the backing store is sized from (times the pixel ratio), and the CSS
 * box is what the page lays out. A policy may move any of them without the
 * others.
 *
 * It knows a surface, an element and a host adapter, and nothing about
 * rendering: a committed geometry is reported through
 * {@link ApplicationSizingHooks.onCommit} rather than pushed into a backend
 * from here.
 */
export class ApplicationSizing {
  private _pixelRatio: number;
  private _baseWidth: number;
  private _baseHeight: number;
  private _logicalWidth: number;
  private _logicalHeight: number;
  /** Last CSS box written to the canvas element, or `null` while none has been. */
  private _cssWidth: number | null = null;
  private _cssHeight: number | null = null;
  private _policy: CanvasSizing | null = null;
  private _pixelRatioSubscription: PlatformSubscription | null = null;
  private readonly _hooks: ApplicationSizingHooks;
  private readonly _explicitPixelRatio: boolean;
  /** The geometry last asked for, committed or still settling - what a pixel-ratio change re-derives. */
  private _requested: CanvasSizingMetrics;
  /** An automatic change waiting for its quiet period, or `null`. */
  private _pending: CanvasSizingMetrics | null = null;
  private _settleTimer: ReturnType<typeof setTimeout> | null = null;
  private _quietMs = SETTLE_INITIAL_MS;
  /** Set while a policy runs `attach`: a commit made there is the policy's initial geometry, not a resize. */
  private _attaching = false;
  /** The last geometry a policy reported was not committable - a host with no layout yet, or a collapsed one. */
  private _hostCollapsed = false;
  private _densityCheckTimer: ReturnType<typeof setInterval> | null = null;
  /** Bumped on every attach and detach, so a context handed to an earlier attach can no longer commit. */
  private _contextGeneration = 0;
  private _destroyed = false;

  /**
   * `pixelRatio` left undefined resolves from the host and follows it for the
   * application's lifetime; an explicit value is the caller's fixed decision
   * and never tracks anything.
   *
   * Construction commits the base geometry immediately - the surface has to
   * carry its real backing-store size before a render context is acquired from
   * it - which is why {@link ApplicationSizingHooks.onCommit} has to tolerate
   * running before there is anything to resize.
   */
  public constructor(
    private readonly _surface: RenderSurface,
    private readonly _element: HTMLCanvasElement | null,
    options: {
      baseWidth: number;
      baseHeight: number;
      pixelRatio: number | undefined;
      hasPolicy: boolean;
      hooks: ApplicationSizingHooks;
    },
  ) {
    this._explicitPixelRatio = options.pixelRatio !== undefined;
    this._pixelRatio = options.pixelRatio ?? resolveAutoPixelRatio();
    this._baseWidth = options.baseWidth;
    this._baseHeight = options.baseHeight;
    this._logicalWidth = options.baseWidth;
    this._logicalHeight = options.baseHeight;
    this._hooks = options.hooks;
    this._requested = this._baseMetrics(!options.hasPolicy);

    this._commit(this._requested);
  }

  /**
   * Follow the host's device pixel ratio from here on. Separate from
   * construction because the surface has to carry its backing-store size before
   * a host adapter exists to watch, and a no-op for an explicit ratio, which is
   * the caller's fixed decision.
   */
  public watchPixelRatio(platform: PlatformAdapter): void {
    if (this._explicitPixelRatio) {
      return;
    }

    this._pixelRatioSubscription = watchAutoPixelRatio(platform, this._pixelRatio, ratio => {
      if (this._destroyed) {
        return;
      }

      this._pixelRatio = ratio;
      this._hooks.onPixelRatioChange();
      // A zoom step or a move between displays is an automatic change like any
      // other, and zooming is often a burst of them.
      this._applyAutomatic(this._pending ?? this._requested);
    });
  }

  /** Width of the logical coordinate system the application draws in. */
  public get width(): number {
    return this._logicalWidth;
  }

  public get height(): number {
    return this._logicalHeight;
  }

  /** The base (design) resolution the logical view and any policy are derived from. */
  public get baseWidth(): number {
    return this._baseWidth;
  }

  public get baseHeight(): number {
    return this._baseHeight;
  }

  /**
   * Device pixels per CSS pixel the backing store is scaled by. After a host
   * ratio change this is the new ratio while the backing store may still be
   * settling at the previous one.
   */
  public get pixelRatio(): number {
    return this._pixelRatio;
  }

  /** Backing-store width in device pixels, as last committed. */
  public get backingWidth(): number {
    return this._surface.width;
  }

  public get backingHeight(): number {
    return this._surface.height;
  }

  /** The active policy, or `null` while the canvas simply stays at the base resolution. */
  public get policy(): CanvasSizing | null {
    return this._policy;
  }

  /**
   * Swap the strategy live: the outgoing policy is detached - its observers
   * released and the CSS box it wrote cleared - the canvas returns to the base
   * geometry, and only then is the new policy attached, so no remnant of the
   * previous one survives the switch. Assigning the policy that is already
   * active still detaches and re-attaches it, which is the supported way to
   * make one re-read a host it cannot observe by itself.
   */
  public set policy(policy: CanvasSizing | null) {
    if (this._destroyed) {
      return;
    }

    this._detachPolicyAndReclaimCssBox();
    this._policy = policy;
    this._applyPolicy();
  }

  /**
   * Install the first policy, when there is nothing to swap out.
   *
   * Not the setter: that reclaims the CSS box the previous policy wrote before
   * it re-derives, and at this point the box in place is the base commit's
   * own. Reclaiming it would make the re-derivation look like a change and
   * report a commit for geometry that never moved.
   */
  public attachPolicy(policy: CanvasSizing | null): void {
    this._policy = policy;
    this._applyPolicy();
  }

  /**
   * Move to a new base resolution and re-derive the geometry from it.
   *
   * Under a policy that tracks its surroundings the base resolution is a
   * reference rather than a result: the policy is re-attached and immediately
   * commits the geometry the host actually calls for, so the logical size that
   * ends up reported need not be the one passed here.
   */
  public rebase(width: number, height: number): void {
    this._baseWidth = width;
    this._baseHeight = height;

    this._detachPolicyAndReclaimCssBox();
    this._applyPolicy();
  }

  /**
   * Map a canvas backing-store pixel coordinate into the logical coordinate
   * system. The whole logical view is always rendered across the whole backing
   * store, so this is a straight scale - and it is the mapping pointer
   * positions are expressed through, which is why they follow a policy that
   * changes the logical view without any further conversion.
   */
  public toLogical(backingStoreX: number, backingStoreY: number): PointLike {
    const backingWidth = this._surface.width || 1;
    const backingHeight = this._surface.height || 1;

    return {
      x: (backingStoreX / backingWidth) * this._logicalWidth,
      y: (backingStoreY / backingHeight) * this._logicalHeight,
    };
  }

  /**
   * Release the policy's observation while leaving the CSS box it wrote in
   * place.
   *
   * What teardown has to give up is the observing, not the geometry: the canvas
   * shows a frozen last frame from that point on, and collapsing its display
   * box out from under that is a visible artefact.
   */
  public detachPolicy(): void {
    this._contextGeneration++;
    this._cancelSettle();
    this._stopDensityCheck();
    const policy = this._policy;
    this._policy = null;
    policy?.detach();
  }

  /**
   * Release the host subscription and drop a change still settling. The policy,
   * which the caller still owns, is left alone.
   */
  public destroy(): void {
    this._cancelSettle();
    this._stopDensityCheck();
    this._destroyed = true;
    const unsubscribe = this._pixelRatioSubscription;
    this._pixelRatioSubscription = null;
    unsubscribe?.();
  }

  /**
   * The geometry a canvas keeps when nothing is tracking its surroundings: the
   * base resolution in all three axes. `ownsCssBox` is false whenever a policy
   * is in play, so the display box is left to whoever does own it - the policy
   * itself, or the surrounding page under `ManualCanvasSizing`.
   */
  private _baseMetrics(ownsCssBox: boolean): CanvasSizingMetrics {
    return {
      cssWidth: ownsCssBox ? this._baseWidth : null,
      cssHeight: ownsCssBox ? this._baseHeight : null,
      logicalWidth: this._baseWidth,
      logicalHeight: this._baseHeight,
      renderWidth: this._baseWidth,
      renderHeight: this._baseHeight,
    };
  }

  /**
   * Put the canvas back on the base geometry and hand it to the active policy.
   *
   * The base commit is not redundant with what the policy is about to do: a
   * policy may decline to commit at all - a collapsed host, a manual one - and
   * the surface still has to be a valid size when it does.
   */
  private _applyPolicy(): void {
    this._cancelSettle();
    this._hostCollapsed = false;
    const generation = this._contextGeneration;
    this._apply(this._baseMetrics(this._policy === null));

    // A resize listener can replace the policy or tear down the application.
    if (generation !== this._contextGeneration || this._destroyed) {
      return;
    }

    if (this._policy !== null) {
      this._attaching = true;

      try {
        this._policy.attach(this._createContext());
      } finally {
        this._attaching = false;
      }
    }

    this._startDensityCheck();
  }

  /**
   * Release the active policy and take back the CSS box committed under it.
   *
   * Only a box this application wrote is cleared, which is what leaves a page
   * that sizes the canvas itself - `ManualCanvasSizing` - holding the geometry
   * it set. And it is cleared here rather than inside the policy because this
   * is where the last committed value is remembered: a policy clearing the
   * element directly would leave that record claiming a size the element no
   * longer has, and the next policy to commit the very same size would then
   * write nothing at all. A policy stays responsible for any other styling it
   * applies itself.
   */
  private _detachPolicyAndReclaimCssBox(): void {
    this._contextGeneration++;
    this._policy?.detach();

    if (this._cssWidth === null) {
      return;
    }

    this._cssWidth = null;
    this._cssHeight = null;

    if (this._element !== null) {
      this._element.style.width = '';
      this._element.style.height = '';
    }
  }

  /**
   * The one channel a sizing policy changes the canvas through: commit the
   * geometry, then report it. A commit that changes nothing stops here rather
   * than reporting again.
   *
   * The policy reaches it through the context it was attached with.
   */
  private _apply(metrics: CanvasSizingMetrics): void {
    if (isCommittable(metrics)) {
      this._requested = metrics;
    }

    if (!this._commit(metrics)) {
      return;
    }

    this._hooks.onCommit(this._logicalWidth, this._logicalHeight);
  }

  /**
   * A geometry a policy reported on its own - a host resize, a display-scale
   * change - or a pixel-ratio change re-derived from the last request.
   *
   * What is cheap happens at once: the CSS box follows immediately, so the page
   * layout never waits, and a change that leaves the backing store and the
   * logical view where they are commits on the spot. A change that would move
   * either waits for a quiet period instead, restarted (and lengthened, up to
   * {@link SETTLE_MAX_MS}) by every further change of the target, and only the
   * latest target is committed. Until then the browser scales the last frame to
   * the new box: softer for a moment, but the logical view, the rendering and
   * pointer mapping stay consistent with each other throughout, since the whole
   * logical view is always drawn across the whole backing store.
   *
   * The first geometry after a collapsed host - a canvas being revealed, or one
   * whose host had no layout yet when the policy attached - is not a resize in
   * progress and commits at once.
   */
  private _applyAutomatic(metrics: CanvasSizingMetrics): void {
    if (!isCommittable(metrics)) {
      this._hostCollapsed = true;

      return;
    }

    const backingWidth = Math.max(1, Math.round(metrics.renderWidth * this._pixelRatio));
    const backingHeight = Math.max(1, Math.round(metrics.renderHeight * this._pixelRatio));
    const moves =
      backingWidth !== this._surface.width ||
      backingHeight !== this._surface.height ||
      metrics.logicalWidth !== this._logicalWidth ||
      metrics.logicalHeight !== this._logicalHeight;

    if (this._hostCollapsed || !moves) {
      this._hostCollapsed = false;
      this._cancelSettle();
      this._apply(metrics);

      return;
    }

    this._requested = metrics;
    this._writeCssBox(metrics);

    const pending = this._pending;

    if (
      pending !== null &&
      pending.logicalWidth === metrics.logicalWidth &&
      pending.logicalHeight === metrics.logicalHeight &&
      Math.round(pending.renderWidth * this._pixelRatio) === backingWidth &&
      Math.round(pending.renderHeight * this._pixelRatio) === backingHeight
    ) {
      this._pending = metrics;

      return;
    }

    this._quietMs = pending === null ? SETTLE_INITIAL_MS : Math.min(this._quietMs + SETTLE_STEP_MS, SETTLE_MAX_MS);
    this._pending = metrics;

    if (this._settleTimer !== null) {
      clearTimeout(this._settleTimer);
    }

    this._settleTimer = setTimeout(() => {
      const settled = this._pending;

      this._settleTimer = null;
      this._pending = null;
      this._quietMs = SETTLE_INITIAL_MS;

      if (settled !== null) {
        this._apply(settled);
      }
    }, this._quietMs);
  }

  /**
   * Development builds only: watch for a canvas the browser keeps resampling
   * because nothing in the configuration follows its displayed size - no policy
   * at all, or {@link ManualCanvasSizing} with a page that sizes the canvas
   * differently from what it renders. Warns once, after the mismatch has held
   * for two checks in a row.
   *
   * Everything that is a decision rather than an oversight stays quiet: an
   * explicit `canvas.pixelRatio`, the built-in policies (which either follow
   * the display or deliberately do not), `image-rendering: pixelated` or
   * `crisp-edges` on the canvas, and rotation, skew or perspective.
   */
  private _startDensityCheck(): void {
    this._stopDensityCheck();

    if (!__DEV__ || this._destroyed || this._explicitPixelRatio || this._element === null) {
      return;
    }

    if (this._policy !== null && !(this._policy instanceof ManualCanvasSizing)) {
      return;
    }

    const element = this._element;
    let strikes = 0;

    this._densityCheckTimer = setInterval(() => {
      const view = element.ownerDocument.defaultView;

      if (
        view === null ||
        this._pending !== null ||
        element.ownerDocument.visibilityState === 'hidden' ||
        !element.isConnected ||
        element.offsetWidth <= 0 ||
        element.offsetHeight <= 0
      ) {
        return;
      }

      // The backing store maps onto the content box, and the bounding
      // rectangle includes border and padding, scaled with it.
      const style = view.getComputedStyle(element);
      const contentWidth = element.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
      const contentHeight =
        element.clientHeight - (Number.parseFloat(style.paddingTop) || 0) - (Number.parseFloat(style.paddingBottom) || 0);
      const rect = element.getBoundingClientRect();
      const shownWidth = (rect.width * contentWidth * this._pixelRatio) / element.offsetWidth;
      const shownHeight = (rect.height * contentHeight * this._pixelRatio) / element.offsetHeight;

      if (
        Math.abs(shownWidth / this._surface.width - 1) <= DENSITY_MISMATCH &&
        Math.abs(shownHeight / this._surface.height - 1) <= DENSITY_MISMATCH
      ) {
        strikes = 0;

        return;
      }

      const rendering = style.imageRendering;

      if (rendering === 'pixelated' || rendering === 'crisp-edges' || !isAxisAligned(element) || ++strikes < 2) {
        return;
      }

      this._stopDensityCheck();
      logger.warn(
        `The canvas is shown at ${Math.round(shownWidth)}x${Math.round(shownHeight)} device pixels but renders ${this._surface.width}x${this._surface.height}, so the browser resamples every frame and it looks soft. ${
          this._policy === null
            ? 'Give the application a sizing policy that follows the display, such as CappedResolutionCanvasSizing or ResponsiveCanvasSizing,'
            : 'Call app.resize() with the size the page gives the canvas,'
        } or set image-rendering: pixelated on the canvas if the scaling is intended.`,
        { source: 'Application' },
      );
    }, DENSITY_CHECK_MS);
  }

  private _stopDensityCheck(): void {
    if (this._densityCheckTimer !== null) {
      clearInterval(this._densityCheckTimer);
      this._densityCheckTimer = null;
    }
  }

  /** Drop an automatic change still waiting to commit. */
  private _cancelSettle(): void {
    if (this._settleTimer !== null) {
      clearTimeout(this._settleTimer);
      this._settleTimer = null;
    }

    this._pending = null;
    this._quietMs = SETTLE_INITIAL_MS;
  }

  /**
   * Write `metrics` onto the surface, the CSS box and the logical size, and
   * report whether anything actually moved.
   *
   * Nothing is written for a geometry that is already in place: assigning
   * `canvas.width` discards the drawing buffer even when the value is
   * unchanged, and a `ResizeObserver` fires for changes that leave the observed
   * box the size it was.
   *
   * A non-positive size in any of the three axes is ignored outright, the CSS
   * box included - a fixed-resolution policy keeps its logical and render sizes
   * whatever the host does, so a collapsed host reaches this only through the
   * display box. That is the state of a host with no layout yet, or one that
   * has collapsed, and there is no geometry to invent for it: the previous one
   * is kept until the host has a size again.
   */
  private _commit(metrics: CanvasSizingMetrics): boolean {
    if (metrics.logicalWidth <= 0 || metrics.logicalHeight <= 0 || metrics.renderWidth <= 0 || metrics.renderHeight <= 0) {
      return false;
    }

    if ((metrics.cssWidth !== null && metrics.cssWidth <= 0) || (metrics.cssHeight !== null && metrics.cssHeight <= 0)) {
      return false;
    }

    const backingWidth = Math.max(1, Math.round(metrics.renderWidth * this._pixelRatio));
    const backingHeight = Math.max(1, Math.round(metrics.renderHeight * this._pixelRatio));
    const cssChanged =
      metrics.cssWidth !== null &&
      metrics.cssHeight !== null &&
      (metrics.cssWidth !== this._cssWidth || metrics.cssHeight !== this._cssHeight);
    const backingChanged = backingWidth !== this._surface.width || backingHeight !== this._surface.height;
    const logicalChanged = metrics.logicalWidth !== this._logicalWidth || metrics.logicalHeight !== this._logicalHeight;

    if (!cssChanged && !backingChanged && !logicalChanged) {
      return false;
    }

    this._logicalWidth = metrics.logicalWidth;
    this._logicalHeight = metrics.logicalHeight;

    if (backingChanged) {
      this._surface.width = backingWidth;
      this._surface.height = backingHeight;
    }

    if (cssChanged) {
      this._writeCssBox(metrics);
    }

    return true;
  }

  /** Write the CSS box `metrics` asks for onto the element, if it asks for one and it differs. */
  private _writeCssBox(metrics: CanvasSizingMetrics): void {
    if (this._element === null || metrics.cssWidth === null || metrics.cssHeight === null) {
      return;
    }

    if (metrics.cssWidth === this._cssWidth && metrics.cssHeight === this._cssHeight) {
      return;
    }

    this._cssWidth = metrics.cssWidth;
    this._cssHeight = metrics.cssHeight;
    this._element.style.width = `${metrics.cssWidth}px`;
    this._element.style.height = `${metrics.cssHeight}px`;
  }

  /**
   * The view of this application a {@link CanvasSizing} works against.
   *
   * Rebuilt for every attach rather than kept live, which is why re-assigning
   * the policy is what makes one re-read a host it cannot observe: the base
   * resolution and the parent element are as they were when the policy took the
   * context. The pixel ratio is the exception and reads through, because a host
   * ratio change re-derives the backing store without re-attaching the policy.
   */
  private _createContext(): CanvasSizingContext {
    const currentPixelRatio = (): number => this._pixelRatio;
    const generation = ++this._contextGeneration;

    return {
      baseWidth: this._baseWidth,
      baseHeight: this._baseHeight,
      get pixelRatio(): number {
        return currentPixelRatio();
      },
      surface: this._surface,
      element: this._element,
      host: this._element?.parentElement ?? null,
      measureHost: (): CanvasSizingHostMetrics | null => {
        const host = this._element?.parentElement ?? null;

        return host === null ? null : { width: host.clientWidth, height: host.clientHeight };
      },
      measureDisplayScale: () => {
        if (this._explicitPixelRatio || this._element === null) {
          return unitDisplayScale;
        }

        const scale = measureDisplayScale(this._element);
        // Enlarging is bounded like the auto ratio itself, so a canvas scaled up
        // eightfold does not ask for a backing store no device can allocate.
        const limit = Math.max(1, maxAutoPixelRatio / this._pixelRatio);

        return scale === null || (scale.x <= limit && scale.y <= limit)
          ? scale
          : { x: Math.min(scale.x, limit), y: Math.min(scale.y, limit) };
      },
      apply: (metrics: CanvasSizingMetrics): void => {
        // A policy must not commit after its detach; one that still does - a
        // callback queued before it was released - is ignored rather than
        // allowed to move the geometry of whatever is attached now.
        if (this._destroyed || generation !== this._contextGeneration) {
          return;
        }

        if (!this._attaching) {
          this._applyAutomatic(metrics);

          return;
        }

        if (!isCommittable(metrics)) {
          this._hostCollapsed = true;
        }

        this._apply(metrics);
      },
    };
  }
}
