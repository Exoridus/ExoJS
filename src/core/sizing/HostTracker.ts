import { assert } from '#core/dev';

import type { CanvasSizingContext, CanvasSizingDisplayScale, CanvasSizingHostMetrics } from './CanvasSizing';

/** Interval between two display-scale probes; a transform change raises no event to wait for. */
const DISPLAY_SCALE_PROBE_MS = 500;

/**
 * Relative change below which a display scale counts as the one already
 * applied. The layout box a probe divides by is rounded to whole CSS pixels, so
 * two probes of an unchanged canvas can differ by that rounding.
 */
const DISPLAY_SCALE_HYSTERESIS = 0.01;

/** @internal */
export const unitDisplayScale: CanvasSizingDisplayScale = Object.freeze({ x: 1, y: 1 });

/** Absolute deviation from 1 within which a probed scale is taken as none at all. */
const UNSCALED_TOLERANCE = 0.02;
const AXIS_EPSILON = 1e-6;

/** The element `node` is rendered inside: across slot assignments and shadow roots, not only DOM parents. */
const composedParent = (node: Element): Element | null => {
  if (node.assignedSlot !== null) {
    return node.assignedSlot;
  }

  if (node.parentElement !== null) {
    return node.parentElement;
  }

  const root = node.getRootNode();

  return 'host' in root && root.host instanceof Element ? root.host : null;
};

/**
 * Whether every transform from `element` up to the root of its document only
 * scales and translates. Rotation, skew and perspective enlarge the bounding
 * rectangle without adding density, so a probe that sees any of them reports
 * no scale at all rather than guessing.
 * @internal
 */
export const isAxisAligned = (element: Element): boolean => {
  const view = element.ownerDocument.defaultView;

  if (view === null) {
    return false;
  }

  for (let node: Element | null = element; node !== null; node = composedParent(node)) {
    const style = view.getComputedStyle(node);

    // An engine without the individual transform properties reports nothing
    // here, which is no rotation.
    if (typeof style.rotate === 'string' && style.rotate !== '' && style.rotate !== 'none') {
      return false;
    }

    // Perspective scales a descendant's translateZ without any transform of
    // its own showing it.
    if (node !== element && style.perspective !== '' && style.perspective !== 'none' && style.perspective !== undefined) {
      return false;
    }

    if (style.transform !== '' && style.transform !== 'none') {
      if (typeof DOMMatrixReadOnly === 'undefined') {
        return false;
      }

      const m = new DOMMatrixReadOnly(style.transform);
      const offAxis = [m.m12, m.m13, m.m14, m.m21, m.m23, m.m24, m.m31, m.m32, m.m34];

      if (offAxis.some(value => Math.abs(value) > AXIS_EPSILON) || Math.abs(m.m44 - 1) > AXIS_EPSILON) {
        return false;
      }
    }
  }

  return true;
};

/**
 * How much larger or smaller than its CSS layout box `element` covers on
 * screen, per axis, or `null` while it is detached or has no layout box.
 *
 * The bounding rectangle includes every transform on the element and its
 * ancestors, the offset box none of them, so their ratio is the accumulated
 * scale - but only for transforms that keep the box axis-aligned, which is
 * verified before a scale other than 1 is believed. Transforms outside the
 * element's own document, such as a scaled iframe, are invisible here.
 * @internal
 */
export const measureDisplayScale = (element: HTMLElement): CanvasSizingDisplayScale | null => {
  if (!element.isConnected) {
    return null;
  }

  const layoutWidth = element.offsetWidth;
  const layoutHeight = element.offsetHeight;

  if (layoutWidth <= 0 || layoutHeight <= 0) {
    return null;
  }

  const rect = element.getBoundingClientRect();
  const x = rect.width / layoutWidth;
  const y = rect.height / layoutHeight;

  if (Math.abs(x - 1) <= UNSCALED_TOLERANCE && Math.abs(y - 1) <= UNSCALED_TOLERANCE) {
    return unitDisplayScale;
  }

  return isAxisAligned(element) ? { x, y } : unitDisplayScale;
};

const sameDisplayScale = (a: CanvasSizingDisplayScale, b: CanvasSizingDisplayScale): boolean =>
  Math.abs(a.x / b.x - 1) <= DISPLAY_SCALE_HYSTERESIS && Math.abs(a.y / b.y - 1) <= DISPLAY_SCALE_HYSTERESIS;

/**
 * The largest rectangle with the base aspect ratio that fits inside a host of
 * the given CSS size. Grows as well as shrinks: a host larger than the base
 * resolution in both axes yields a rectangle larger than it.
 * @internal
 */
export const fitToHost = (hostWidth: number, hostHeight: number, baseWidth: number, baseHeight: number): CanvasSizingHostMetrics => {
  const scale = Math.min(hostWidth / baseWidth, hostHeight / baseHeight);

  return { width: baseWidth * scale, height: baseHeight * scale };
};

/**
 * The host a DOM sizing policy needs, or `null` when the configuration cannot
 * provide one. Both misconfigurations are a hard error in a development build:
 * a policy that silently observes nothing would look like a rendering bug much
 * later, with nothing pointing back at the surface it was given.
 * @internal
 */
export const resolveHost = (context: CanvasSizingContext, policy: string): HTMLElement | null => {
  if (context.element === null) {
    assert(
      false,
      `${policy} sizes a canvas against its parent element, and an OffscreenCanvas has neither. Size the surface from its host and pass no sizing, or use ManualCanvasSizing.`,
    );

    return null;
  }

  if (context.host === null) {
    assert(
      false,
      `${policy} needs the canvas to be in the document, and this one has no parent element. Mount it first (canvas.mount), or append it before the Application is constructed.`,
    );

    return null;
  }

  return context.host;
};

/**
 * A host element and the `ResizeObserver` watching it, as one unit that can be
 * started and stopped - plus, for a policy that renders at the displayed size,
 * an occasional probe of how much the canvas is scaled on screen.
 *
 * The observation is deliberately not shared between policies: an instance owns
 * exactly one observer, disconnects it in {@link HostTracker.stop} and reads the
 * host's layout box once per callback, so nothing survives a detach and no
 * change is measured twice.
 *
 * A CSS transform on the canvas or an ancestor resizes nothing a
 * `ResizeObserver` sees and raises no event at all, so the display scale is
 * re-probed on a slow timer: two layout reads every
 * {@link DISPLAY_SCALE_PROBE_MS}, skipped while the document is hidden or the
 * canvas has no layout box. A probe that finds the scale unchanged reports
 * nothing.
 * @internal
 */
export class HostTracker {
  private _observer: ResizeObserver | null = null;
  private _probeTimer: ReturnType<typeof setInterval> | null = null;
  private _generation = 0;
  private _width = 0;
  private _height = 0;
  private _scale: CanvasSizingDisplayScale = unitDisplayScale;

  /**
   * Measure `host` once and then on every change, until {@link HostTracker.stop}.
   * Sizes of zero are passed on unchanged - the commit seam rejects them, and a
   * collapsed host is a state to sit out rather than a value to invent one for.
   *
   * With `measureScale`, every measurement also carries the canvas's display
   * scale, and a change of that scale alone is reported with the last host size.
   * A probe returning `null` - a hidden or detached canvas - keeps the scale
   * already reported.
   */
  public start(
    host: HTMLElement,
    onMeasure: (width: number, height: number, scale: CanvasSizingDisplayScale) => void,
    measureScale?: () => CanvasSizingDisplayScale | null,
  ): void {
    this.stop();
    const generation = this._generation;
    this._scale = unitDisplayScale;

    const measureHost = (): void => {
      this._width = host.clientWidth;
      this._height = host.clientHeight;

      const scale = measureScale === undefined ? null : measureScale();

      if (scale !== null && !sameDisplayScale(scale, this._scale)) {
        this._scale = scale;
      }

      onMeasure(this._width, this._height, this._scale);
    };

    measureHost();

    // Absent in a non-DOM test realm. There is nothing to fall back to - a
    // policy without an observer keeps the size it measured above.
    if (generation !== this._generation || typeof ResizeObserver === 'undefined') {
      return;
    }

    this._observer = new ResizeObserver(() => {
      // A callback already queued when the observer was disconnected can still
      // be delivered, and by then the application it would commit into may be
      // torn down.
      if (generation !== this._generation) {
        return;
      }

      // Measured here and passed on: reading the layout box again downstream is
      // a second forced reflow, and a value that could already have moved on.
      measureHost();
    });
    this._observer.observe(host);

    if (measureScale === undefined) {
      return;
    }

    this._probeTimer = setInterval(() => {
      if (generation !== this._generation || host.ownerDocument.visibilityState === 'hidden') {
        return;
      }

      const scale = measureScale();

      if (scale === null || sameDisplayScale(scale, this._scale)) {
        return;
      }

      this._scale = scale;
      onMeasure(this._width, this._height, scale);
    }, DISPLAY_SCALE_PROBE_MS);
  }

  /** Disconnect the observer and the probe, if any. Safe to call repeatedly. */
  public stop(): void {
    this._generation++;
    this._observer?.disconnect();
    this._observer = null;

    if (this._probeTimer !== null) {
      clearInterval(this._probeTimer);
      this._probeTimer = null;
    }
  }
}
