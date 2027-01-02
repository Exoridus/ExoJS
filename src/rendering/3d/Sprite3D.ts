import type { AnimationChannel } from '#animation/AnimationPose';
import type { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';
import { Rectangle } from '#math/Rectangle';
import type { Spritesheet } from '#rendering/sprite/Spritesheet';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';

import { Geometry3D } from './Geometry3D';
import { createQuad3D } from './geometryPrimitives';
import { Material3D } from './Material3D';
import { Mesh3D } from './Mesh3D';
import { observeSpatialTexture, type SpatialTextureObservation } from './spatialTextureObserver';
import type { BillboardMode } from './spatialTypes';
import { refreshSpatialRegion } from './textureRegions';
import { UnlitMaterial3D } from './UnlitMaterial3D';

/** Sets the size and anchor of a spatial sprite and controls how its billboard faces the camera. */
export interface SpriteOptions3D {
  readonly width?: number;
  readonly height?: number;
  readonly billboard?: BillboardMode;
  /** Rotation about the rendered billboard center, in radians. Fixed sprites use their spatial quaternion. */
  readonly billboardRoll?: number;
  readonly material?: Material3D;
  readonly anchorX?: number;
  readonly anchorY?: number;
}

let defaultQuad: Geometry3D | undefined;
const getDefaultSpriteQuad = (): Geometry3D => (defaultQuad ??= Geometry3D._markImmutable(createQuad3D(1, 1, { centeredY: true })));
const renderMatrix = new Matrix4();

const validateSpriteResources = (texture: Texture | RenderTexture | TextureRegion, options: SpriteOptions3D): void => {
  if (!(texture instanceof Texture || texture instanceof RenderTexture || texture instanceof TextureRegion)) {
    throw new TypeError('Sprite3D requires a native texture.');
  }

  const source = texture instanceof TextureRegion ? texture.texture : texture;

  if (source.destroyed || (options.material !== undefined && (!(options.material instanceof Material3D) || options.material.destroyed))) {
    throw new Error('Sprite3D requires live texture and material resources.');
  }
};

const validateSpriteInputs = (options: SpriteOptions3D): void => {
  const width = options.width ?? 1,
    height = options.height ?? 1;

  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    throw new RangeError('Sprite3D dimensions must be finite and nonnegative.');
  }

  if (![options.anchorX ?? 0.5, options.anchorY ?? 0, options.billboardRoll ?? 0].every(Number.isFinite)) {
    throw new RangeError('Sprite3D anchor and billboard roll must be finite.');
  }

  if (!['fixed', 'spherical', 'cylindrical'].includes(options.billboard ?? 'fixed')) {
    throw new RangeError('Unknown billboard mode.');
  }
};

/** A spatial quad with native texture/atlas resources and fixed, spherical or Y-axis billboard orientation. */
export class Sprite3D extends Mesh3D {
  private _texture: Texture | RenderTexture;
  private _region: TextureRegion | null;
  private _regionSource: TextureRegion | null;
  private _width: number;
  private _height: number;
  private _anchorX: number;
  private _anchorY: number;
  private _billboard: BillboardMode;
  private _billboardRoll = 0;
  private _textureObservation: SpatialTextureObservation | null = null;
  private _frame: Rectangle | null = null;
  private readonly _ownedSpriteMaterial: Material3D | null;

  public constructor(texture: Texture | RenderTexture | TextureRegion = Texture.white, options: SpriteOptions3D = {}) {
    validateSpriteResources(texture, options);
    validateSpriteInputs(options);
    const regionSource = texture instanceof TextureRegion ? texture : null;
    const region = regionSource === null ? null : refreshSpatialRegion(regionSource);

    super(getDefaultSpriteQuad(), options.material ?? new UnlitMaterial3D({ transparency: 'cutout', cullMode: 'none' }));
    this._ownedSpriteMaterial = options.material === undefined ? this.material : null;
    this._texture = texture instanceof TextureRegion ? texture.texture : texture;
    this._regionSource = regionSource;
    this._region = region;
    this._width = options.width ?? 1;
    this._height = options.height ?? 1;
    this._anchorX = options.anchorX ?? 0.5;
    this._anchorY = options.anchorY ?? 0;
    this._billboard = options.billboard ?? 'fixed';
    this._billboardRoll = options.billboardRoll ?? 0;
    this._watchTexture();
  }

  public get texture(): Texture | RenderTexture | TextureRegion {
    return this._regionSource ?? this._texture;
  }

  public set texture(value: Texture | RenderTexture | TextureRegion) {
    if (this.destroyed) {
      throw new Error('Cannot update a destroyed Sprite3D.');
    }

    if (!(value instanceof Texture || value instanceof RenderTexture || value instanceof TextureRegion)) {
      throw new TypeError('Sprite3D requires a native texture.');
    }

    const source = value instanceof TextureRegion ? value.texture : value;

    if (source.destroyed) {
      throw new Error('Sprite3D requires a live texture.');
    }

    const regionSource = value instanceof TextureRegion ? value : null;
    const region = regionSource === null ? null : refreshSpatialRegion(regionSource);

    this._textureObservation?.release();
    this._regionSource = regionSource;
    this._region = region;
    this._texture = value instanceof TextureRegion ? value.texture : value;
    this._frame = null;
    this._watchTexture();
    this.markChanged();
  }

  public get sampleTexture(): Texture | RenderTexture {
    return this._texture;
  }

  /** Native sampler destruction is visible before the resource's callbacks finish. @internal */
  public get _textureDestroyed(): boolean {
    return this._textureObservation?.destroyed ?? false;
  }

  /** @internal */
  public override get _asSprite3D(): this {
    return this;
  }

  public get region(): TextureRegion | null {
    return this._region;
  }

  public get width(): number {
    return this._width;
  }

  public set width(value: number) {
    this._assertSpriteAlive();

    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('Sprite3D width must be finite and nonnegative.');
    }

    this._width = value;
    this.markChanged();
  }

  public get height(): number {
    return this._height;
  }

  public set height(value: number) {
    this._assertSpriteAlive();

    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('Sprite3D height must be finite and nonnegative.');
    }

    this._height = value;
    this.markChanged();
  }

  public get billboard(): BillboardMode {
    return this._billboard;
  }

  public set billboard(value: BillboardMode) {
    this._assertSpriteAlive();

    if (!['fixed', 'spherical', 'cylindrical'].includes(value)) {
      throw new RangeError('Unknown billboard mode.');
    }

    this._billboard = value;
    this.markChanged();
  }

  /** Camera-facing roll in radians; GPU precision is better than 0.00005 radians. */
  public get billboardRoll(): number {
    return this._billboardRoll;
  }

  public set billboardRoll(value: number) {
    if (!Number.isFinite(value)) {
      throw new RangeError('Billboard roll must be finite.');
    }

    if (this.destroyed) {
      throw new Error('Cannot update a destroyed Sprite3D.');
    }

    if (value !== this._billboardRoll) {
      this._billboardRoll = value;
      this.markChanged();
    }
  }

  public get textureFrame(): Rectangle | null {
    return this._frame;
  }

  public setAnchor(x: number, y: number): this {
    this._assertSpriteAlive();

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('Sprite3D anchor must be finite.');
    }

    this._anchorX = x;
    this._anchorY = y;
    this.markChanged();

    return this;
  }

  /** Compatible with AnimationClip.frames/fromSpritesheet. Spatial dimensions stay authored unless resetSize is requested. */
  public setTextureFrame(frame: Rectangle, resetSize = false): this {
    this._assertSpriteAlive();

    if (!(this._texture instanceof Texture)) {
      throw new Error('Atlas frames require a native Texture.');
    }

    const region = new TextureRegion(this._texture, { x: frame.x, y: frame.y, width: frame.width, height: frame.height });
    this._frame = frame.clone();
    this._regionSource = region;
    this._region = region;

    if (resetSize) {
      this._width = frame.width;
      this._height = frame.height;
    }

    this.markChanged();

    return this;
  }

  public setFrame(sheet: Spritesheet, name: string): this {
    this._assertSpriteAlive();
    const frame = sheet.getFrame(name);

    if (this._texture !== sheet.texture) {
      this.texture = sheet.texture;
    }

    return this.setTextureFrame(frame);
  }

  public override getRenderMatrix(out: Matrix4): Matrix4 {
    out.copy(this.getWorldMatrix());
    const m = out.elements;
    const x = (0.5 - this._anchorX) * this._width;
    const y = (0.5 - this._anchorY) * this._height;

    for (let row = 0; row < 3; row++) {
      m[12 + row] = m[12 + row]! + m[row]! * x + m[4 + row]! * y;
      m[row] = m[row]! * this._width;
      m[4 + row] = m[4 + row]! * this._height;
    }

    return out;
  }

  public override getWorldBounds(out: Box3): Box3 {
    this.getRenderMatrix(renderMatrix);

    if (this._billboard === 'fixed') {
      return out.copy(this.geometry.localBounds).applyMatrix4(renderMatrix);
    }

    // View-independent sphere envelope includes every billboard orientation.
    const m = renderMatrix.elements;
    const radius = 0.5 * Math.hypot(m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!);
    out.min.set(m[12]! - radius, m[13]! - radius, m[14]! - radius);
    out.max.set(m[12]! + radius, m[13]! + radius, m[14]! + radius);

    return out;
  }

  /** Frame tracks keep all three scale components and authored world-unit dimensions intact. */
  public resolveAnimationChannel(path: string): AnimationChannel | undefined {
    if (path !== 'frame') {
      return undefined;
    }

    return {
      kind: 'discrete',
      rest: this._frame?.clone() ?? null,
      write: (value: unknown): void => {
        if (value === null) {
          this._frame = null;
          this._regionSource = null;
          this._region = null;
          this.markChanged();

          return;
        }

        if (!(value instanceof Rectangle)) {
          throw new TypeError('Spatial frame animation requires Rectangle frames.');
        }

        this.setTextureFrame(value);
      },
    };
  }

  public invalidateCache(): void {
    if (this._regionSource !== null && this._region !== null) {
      this._region = refreshSpatialRegion(this._regionSource, this._region);
    }

    this.markChanged();
  }

  public _invalidateTexturePixels(): void {
    this.invalidateCache();
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    try {
      super.destroy();
    } finally {
      this._textureObservation?.release();
      this._textureObservation = null;

      this._ownedSpriteMaterial?.destroy();
    }
  }

  private _watchTexture(): void {
    this._textureObservation = observeSpatialTexture(this, this._texture);
  }

  private _assertSpriteAlive(): void {
    if (this.destroyed) {
      throw new Error('Cannot update a destroyed Sprite3D.');
    }
  }
}
