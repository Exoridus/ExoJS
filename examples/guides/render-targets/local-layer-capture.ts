import { type Application, Color, type Destroyable, type SignalSubscription } from '@codexo/exojs';
import { Rectangle, type RectangleLike } from '@codexo/exojs/math';
import { Container, type RenderingContext, RenderTexture, ScaleModes, Sprite, TextureFormat, WrapModes } from '@codexo/exojs/rendering';

interface LocalLayerCaptureOptions {
  readonly bounds: Readonly<RectangleLike>;
  readonly tileWidth: number;
  readonly maxTextureBytes: number;
  readonly sourceOwnership: 'borrowed' | 'owned';
}

type CaptureOwner = Pick<Application, 'rendering' | 'onBackendLost' | 'onBackendRestored'>;

/** Application-local recipe. Generated children belong to this resource. */
export class LocalLayerCapture implements Destroyable {
  public readonly node: Container;
  /** Generated RGBA8 colour bytes, including gutters; not total device memory. */
  public readonly textureBytes: number;
  public readonly tileCount: number;

  private readonly _owner: CaptureOwner;
  private readonly _source: Container;
  private readonly _targets: RenderTexture[] = [];
  private readonly _sprites: Sprite[] = [];
  private readonly _subscriptions: SignalSubscription[] = [];
  private readonly _largestWidth: number;
  private readonly _height: number;
  private _ownsSource = false;
  private _boundContext: RenderingContext | null = null;
  private _submittedContext: RenderingContext | null = null;
  private _revision = 0;
  private _ready = false;
  private _lost = false;
  private _capturing = false;
  private _destroyRequested = false;
  private _disposed = false;

  public constructor(owner: CaptureOwner, source: Container, options: LocalLayerCaptureOptions) {
    const { x, y, width, height } = options.bounds;
    const { tileWidth, maxTextureBytes, sourceOwnership } = options;

    if (
      ![x, y, width, height, tileWidth, maxTextureBytes, x + width, y + height].every(Number.isSafeInteger) ||
      width <= 0 ||
      height <= 0 ||
      tileWidth <= 0 ||
      maxTextureBytes <= 0
    ) {
      throw new RangeError('Local capture bounds, tile width and budget must be safe integers with positive dimensions and budget.');
    }

    this.tileCount = Math.ceil(width / tileWidth);
    this.textureBytes = 4 * (height + 2) * (width + 2 * this.tileCount);

    if (this.tileCount > 256 || !Number.isSafeInteger(this.textureBytes) || this.textureBytes > maxTextureBytes) {
      throw new RangeError('Local capture exceeds its generated-colour budget or 256-strip limit.');
    }

    if (sourceOwnership !== 'borrowed' && sourceOwnership !== 'owned') {
      throw new TypeError('Local capture source ownership must be borrowed or owned.');
    }

    assertLocalSource(source);
    this._owner = owner;
    this._source = source;
    this._largestWidth = Math.min(width, tileWidth) + 2;
    this._height = height + 2;
    this.node = new Container();
    this.node.preserveDrawOrder = true;
    this.node.visible = false;

    try {
      const frame = new Rectangle();

      for (let offset = 0; offset < width; offset += tileWidth) {
        const stripWidth = Math.min(tileWidth, width - offset);
        const target = new RenderTexture(stripWidth + 2, height + 2, {
          format: TextureFormat.Rgba8Srgb,
          scaleMode: ScaleModes.Linear,
          wrapMode: WrapModes.ClampToEdge,
          premultiplyAlpha: true,
          generateMipMap: false,
          flipY: true,
          depth: false,
        });

        this._targets.push(target);
        target.view.setCenter(x + offset + stripWidth / 2, y + height / 2);
        const sprite = new Sprite(target);

        this._sprites.push(sprite);
        sprite.setTextureFrame(frame.set(1, 1, stripWidth, height)).setPosition(x + offset, y);
        this.node.addChild(sprite);
      }

      this._subscriptions.push(
        owner.onBackendLost.subscribe(() => {
          this._lost = true;
          this.invalidate();
        }),
      );
      this._subscriptions.push(
        owner.onBackendRestored.subscribe(() => {
          this._lost = false;
          this.invalidate();
        }),
      );
      this._ownsSource = sourceOwnership === 'owned';
    } catch (error) {
      const failures = [error];

      try {
        LocalLayerCapture.prototype._dispose.call(this);
      } catch (cleanupError) {
        failures.push(cleanupError);
      }

      throw failures.length === 1
        ? error
        : new AggregateError(failures, 'Local capture construction and rollback failed.', { cause: error });
    }
  }

  public get ready(): boolean {
    return this._ready;
  }

  /** Hide old pixels until the next complete capture in the normal draw phase. */
  public invalidate(): void {
    if (this._destroyRequested || this._disposed) {
      return;
    }

    this._revision++;
    this._ready = false;
    this.node.visible = false;
  }

  /** Capture only when dirty; a successful first capture binds this context. */
  public prepare(context: RenderingContext): boolean {
    if (this._destroyRequested || this._disposed) {
      return false;
    }

    if (this._capturing) {
      throw new Error('Local capture prepare cannot be recursive.');
    }

    if (context !== this._owner.rendering || (this._boundContext !== null && context !== this._boundContext)) {
      throw new Error('Local capture requires its owning application context and cannot migrate after its first capture.');
    }

    try {
      assertLocalSource(this._source);
    } catch (error) {
      this.invalidate();

      throw error;
    }

    if (this._lost || this._ready) {
      return this._ready;
    }

    const limit = context.backend.maxTextureSize;

    if (this._largestWidth > limit || this._height > limit || limit <= 0) {
      throw new RangeError('Local capture texture extent exceeds the initialized device limit.');
    }

    this._capturing = true;
    this._submittedContext = context;
    const revision = this._revision;
    const failures: unknown[] = [];

    try {
      let complete = true;

      for (const target of this._targets) {
        context.renderTo(this._source, { target, clear: Color.transparentBlack });

        if (this._destroyRequested || this._lost || this._revision !== revision) {
          complete = false;
          break;
        }
      }

      if (complete) {
        this._boundContext = context;
        this._ready = true;
        this.node.visible = true;
      }
    } catch (error) {
      failures.push(error);
      this._ready = false;
      this.node.visible = false;
    } finally {
      this._capturing = false;

      if (this._destroyRequested) {
        try {
          this._dispose();
        } catch (error) {
          failures.push(error);
        }
      }
    }

    if (failures.length > 0) {
      throw failures.length === 1
        ? failures[0]
        : new AggregateError(failures, 'Local capture and deferred cleanup failed.', { cause: failures[0] });
    }

    return this._ready;
  }

  public destroy(): void {
    if (this._destroyRequested || this._disposed) {
      return;
    }

    this._destroyRequested = true;
    this._ready = false;
    this.node.visible = false;

    // Native renderTo must restore its enclosing pass before resources go away.
    if (!this._capturing) {
      this._dispose();
    }
  }

  private _dispose(): void {
    if (this._disposed) {
      return;
    }

    this._disposed = true;
    const failures: unknown[] = [];

    const attempt = (release: () => void): void => {
      try {
        release();
      } catch (error) {
        failures.push(error);
      }
    };

    for (const subscription of this._subscriptions) {
      attempt(() => subscription.destroy());
    }

    attempt(() => this._submittedContext?.backend.flush());

    // Keep explicit ownership even if a caller has detached a generated child.
    for (const sprite of this._sprites) {
      attempt(() => sprite.destroy());
    }

    attempt(() => this.node.destroy());

    for (const target of this._targets) {
      attempt(() => target.destroy());
    }

    if (this._ownsSource) {
      attempt(() => this._source.destroy());
    }

    this._subscriptions.length = 0;
    this._sprites.length = 0;
    this._targets.length = 0;
    this._submittedContext = this._boundContext = null;

    if (failures.length > 0) {
      throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Local capture cleanup failed.', { cause: failures[0] });
    }
  }
}

const assertLocalSource = (source: Container): void => {
  if (source.destroyed || source.parent !== null) {
    throw new Error('Local capture source must remain live and detached.');
  }

  const transform = source.getTransform();

  if (
    transform.a !== 1 ||
    transform.b !== 0 ||
    transform.c !== 0 ||
    transform.d !== 1 ||
    transform.x !== 0 ||
    transform.y !== 0 ||
    transform.e !== 0 ||
    transform.f !== 0 ||
    transform.z !== 1
  ) {
    throw new Error('Local capture source root must keep an identity local transform.');
  }
};
