/**
 * waiting: nothing was asked for yet, or the visitor stopped the scene. loading: the scene is on its way, or on its way back.
 * live: a frame of the scene is on the screen. unsupported: this browser has no usable graphics.
 * failed: the scene could not start or stopped for good. lost: the browser took the graphics away.
 * The still picture is shown in every state but `live`.
 */
export type SceneStatus = 'waiting' | 'loading' | 'live' | 'unsupported' | 'failed' | 'lost';

/** What a session needs from the scene it looks after. */
export interface SceneHost {
  /** Frames are only drawn while this is set. */
  running: boolean;
  /** The frame loop gave up and does not come back by itself. */
  readonly halted: boolean;
  destroy(): Promise<void> | void;
}

/** What the scene reports while it lives. */
export interface SceneEvents {
  /** A frame was drawn. The browser shows it with its next own frame. */
  onFrame(): void;
  onLost(): void;
  onRestored(): void;
  onError(error: Error): void;
}

export interface SceneSessionOptions<S extends SceneHost> {
  readonly supported: () => boolean;
  readonly create: (events: SceneEvents) => Promise<S>;
  readonly onStatus: (status: SceneStatus) => void;
}

/** The engine reports this once it has given up on a lost WebGPU device. */
const FINAL_LOSS = 'device-recovery-failed';

/**
 * One scene on one canvas, from the first request to the end. It decides when frames are drawn
 * (visible document, canvas in view, graphics present) and when the scene may replace the still
 * picture: after a frame was presented, at the start and after every loss.
 *
 * A web page cannot tell whether the screen is locked. Browsers may then report a hidden document,
 * stop the frame callbacks, take the graphics away, or do nothing. All of that ends up in the same
 * three facts, and none of it needs a guess about its reason.
 */
export class SceneSession<S extends SceneHost> {
  private current: SceneStatus = 'waiting';
  private scene: S | null = null;
  private waiting: Array<(scene: S | null) => void> = [];
  private opened = false;
  private graphics = true;
  private inView = true;
  private awake = true;
  private closed = false;
  private presenting = 0;
  private readonly listeners = new AbortController();

  public constructor(private readonly options: SceneSessionOptions<S>) {
    const { signal } = this.listeners;
    document.addEventListener('visibilitychange', this.refresh, { signal });
    window.addEventListener('pagehide', () => this.wake(false), { signal });
    window.addEventListener('pageshow', () => this.wake(true), { signal });
  }

  public get status(): SceneStatus {
    return this.current;
  }

  /** The canvas is on the visible part of the page. */
  public set visible(value: boolean) {
    this.inView = value;
    this.refresh();
  }

  /** Resolves with the scene once it is on the screen, or with null when that does not happen. */
  public start(): Promise<S | null> {
    if (this.current === 'waiting' && !this.closed) {
      if (this.opened) {
        this.report(this.graphics ? 'loading' : 'lost');
        this.refresh();
      } else if (this.options.supported()) {
        this.opened = true;
        this.report('loading');
        void this.open();
      } else {
        this.report('unsupported');
      }
    }

    if (this.current === 'loading' && !this.closed) {
      return new Promise(resolve => this.waiting.push(resolve));
    }

    return Promise.resolve(this.current === 'live' ? this.scene : null);
  }

  /** Back to the still picture. The scene is kept and goes on with the next start. */
  public rest(): void {
    if (this.current === 'live' || this.current === 'loading') {
      this.report('waiting');
      this.refresh();
      this.finish(null);
    }
  }

  public async destroy(): Promise<void> {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.listeners.abort();
    this.finish(null);
    cancelAnimationFrame(this.presenting);
    const { scene } = this;
    this.scene = null;
    await scene?.destroy();
  }

  private readonly refresh = (): void => {
    if (this.scene) {
      this.scene.running = this.current !== 'waiting' && this.awake && this.inView && this.graphics && !document.hidden;
    }
  };

  private wake(value: boolean): void {
    this.awake = value;
    this.refresh();
  }

  private async open(): Promise<void> {
    try {
      // Engine, textures and shaders of a page nobody looks at can wait until somebody does.
      await this.shown();

      if (this.closed) {
        return;
      }

      const scene = await this.options.create({
        onFrame: this.present,
        onLost: () => this.lose(),
        onRestored: () => this.restore(),
        onError: error => this.examine(error),
      });

      if (this.closed) {
        await scene.destroy();

        return;
      }

      this.scene = scene;
      this.refresh();

      if (scene.halted) {
        this.fail();
      }
    } catch (error) {
      if (!this.closed) {
        console.error('The scene could not start.', error);
        this.fail();
      }
    }
  }

  private shown(): Promise<void> {
    return new Promise(resolve => {
      if (!document.hidden) {
        resolve();

        return;
      }

      const check = (): void => {
        if (!document.hidden) {
          document.removeEventListener('visibilitychange', check);
          resolve();
        }
      };

      document.addEventListener('visibilitychange', check, { signal: this.listeners.signal });
    });
  }

  private readonly present = (): void => {
    if (this.current !== 'loading' || !this.graphics || this.presenting) {
      return;
    }

    // Reported before the frame is handed over. The next callback of the browser comes after that.
    this.presenting = requestAnimationFrame(() => {
      this.presenting = 0;

      if (this.scene && this.graphics && this.current === 'loading') {
        this.report('live');
        this.finish(this.scene);
      }
    });
  };

  private lose(): void {
    this.graphics = false;
    this.refresh();
    // A frame from before the loss says nothing about the canvas after it.
    cancelAnimationFrame(this.presenting);
    this.presenting = 0;

    // Nobody knows whether the browser gives them back, so this may not look like loading.
    if (this.current === 'live' || this.current === 'loading') {
      this.report('lost');
      this.finish(null);
    }
  }

  private restore(): void {
    this.graphics = true;

    if (this.current === 'lost') {
      this.report('loading');
    }

    this.refresh();
  }

  private examine(error: Error): void {
    if ((error as { code?: unknown }).code === FINAL_LOSS) {
      this.fail();

      return;
    }

    // The loop stops after several broken frames, right after it reported the last one.
    queueMicrotask(() => {
      if (this.scene?.halted) {
        this.fail();
      }
    });
  }

  private fail(): void {
    if (this.closed) {
      return;
    }

    this.graphics = false;
    this.refresh();
    this.report('failed');
    this.finish(null);
  }

  private finish(scene: S | null): void {
    for (const resolve of this.waiting.splice(0)) {
      resolve(scene);
    }
  }

  private report(status: SceneStatus): void {
    if (!this.closed && status !== this.current) {
      this.current = status;
      this.options.onStatus(status);
    }
  }
}
