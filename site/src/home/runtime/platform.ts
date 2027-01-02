import {
  BrowserPlatform,
  type PlatformListenerOptions,
  type PlatformSubscription,
  type PlatformSurfaceEventMap,
} from '@codexo/exojs/platform';

interface Frame {
  readonly callback: (time: number) => void;
  /** The handle of the browser, or null while the frame is held back. */
  browser: number | null;
}

/**
 * Holds frames back while the page keeps the scene still. The application is not told: its loop
 * goes on with the same callback, so there is never a second one.
 */
export class PagePlatform extends BrowserPlatform {
  private readonly frames = new Map<number, Frame>();
  private last = 0;
  /** Runs before each frame. What would clear the canvas belongs here, not between two frames. */
  public beforeFrame: (() => void) | null = null;
  private open = true;

  // The page owns scrolling, even when a pointer press focuses the canvas.
  // PlayLayer handles gestures separately while a game is open.
  public override onSurfaceEvent<K extends keyof PlatformSurfaceEventMap>(
    type: K,
    listener: (event: PlatformSurfaceEventMap[K]) => void,
    options?: PlatformListenerOptions,
  ): PlatformSubscription {
    return type === 'wheel' ? () => undefined : super.onSurfaceEvent(type, listener, options);
  }

  public override setTouchAction(): void {
    super.setTouchAction('auto');
  }

  public override requestFrame(callback: (time: number) => void): number {
    const handle = ++this.last;
    this.frames.set(handle, { callback, browser: null });

    if (this.open) {
      this.schedule(handle);
    }

    return handle;
  }

  public override cancelFrame(handle: number): void {
    const browser = this.frames.get(handle)?.browser;
    this.frames.delete(handle);

    if (browser !== null && browser !== undefined) {
      super.cancelFrame(browser);
    }
  }

  public get running(): boolean {
    return this.open;
  }

  public set running(value: boolean) {
    if (value === this.open) {
      return;
    }

    this.open = value;

    for (const [handle, frame] of this.frames) {
      if (value) {
        this.schedule(handle);
      } else if (frame.browser !== null) {
        super.cancelFrame(frame.browser);
        frame.browser = null;
      }
    }
  }

  public override destroy(): void {
    for (const handle of [...this.frames.keys()]) {
      this.cancelFrame(handle);
    }

    super.destroy();
  }

  private schedule(handle: number): void {
    const frame = this.frames.get(handle);

    if (frame) {
      frame.browser = super.requestFrame(time => {
        this.frames.delete(handle);
        this.beforeFrame?.();
        frame.callback(time);
      });
    }
  }
}
