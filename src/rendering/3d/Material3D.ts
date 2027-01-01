import { Color } from '#core/Color';
import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import type { SceneColorPass } from '#rendering/3d/rendering/sceneColor';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';

import { SpatialShader } from './SpatialShader';
import { observeSpatialTexture, type SpatialTextureObservation } from './spatialTextureObserver';
import { InstanceFlag, type SpatialCullMode, type SpatialTextureBindingSet, type TransparencyMode } from './spatialTypes';
import { refreshSpatialRegion } from './textureRegions';

/** Configures surface color and texture, face culling, transparency and whether the material casts or receives shadows. */
export interface SpatialMaterialOptions {
  readonly color?: number;
  readonly opacity?: number;
  readonly texture?: Texture | RenderTexture | TextureRegion | null;
  readonly transparency?: TransparencyMode;
  readonly cullMode?: SpatialCullMode;
  readonly emissive?: number;
  readonly specular?: number;
  readonly receiveShadow?: boolean;
  readonly castShadow?: boolean;
  readonly unlit?: boolean;
  /** Borrowed shader; the caller owns its lifetime and must destroy it after its final use. */
  readonly shader?: SpatialShader | null;
}

let nextMaterialId = 1;

/** Shared spatial material. Color is authored in sRGB; shading and output are linear premultiplied RGBA. */
export class Material3D {
  public readonly id = nextMaterialId++;
  public readonly onChanged = Signal._createIndexed();
  public readonly onDestroy = Signal._createIndexed();

  private readonly _color = new Color(0xffffff);
  private _texture: Texture | RenderTexture | null = null;
  private _region: TextureRegion | null = null;
  private _regionSource: TextureRegion | null = null;
  private _textureObservation: SpatialTextureObservation | null = null;
  private _releaseShader: (() => void) | null = null;
  private _transparency: TransparencyMode;
  private _cullMode: SpatialCullMode;
  private _emissive: number;
  private _specular: number;
  private _receiveShadow: boolean;
  private _castShadow: boolean;
  private _unlit: boolean;
  private _shader: SpatialShader | null = null;
  private readonly _uvRect: [number, number, number, number] = [0, 0, 1, 1];
  private _version = 1;
  private _destroyed = false;

  public constructor(options: SpatialMaterialOptions = {}) {
    this._validateShader(options.shader ?? null);
    this._transparency = options.transparency ?? 'opaque';
    this._cullMode = options.cullMode ?? 'back';
    this._emissive = options.emissive ?? 0;
    this._specular = options.specular ?? 0.2;
    this._receiveShadow = options.receiveShadow ?? true;
    this._castShadow = options.castShadow ?? (this._transparency === 'opaque' || this._transparency === 'cutout');
    this._unlit = options.unlit ?? false;
    this.color = options.color ?? 0xffffff;
    this.opacity = options.opacity ?? 1;
    this._validate();
    this.texture = options.texture ?? null;
    this.shader = options.shader ?? null;
  }

  /** Original shader for native materials using custom bindings. @internal */
  declare public readonly _nativeShader?: SpatialShader;

  public get shader(): SpatialShader | null {
    return this._shader;
  }

  public set shader(value: SpatialShader | null) {
    this._assertAlive();
    this._validateShader(value);

    if (value === this._shader) {
      return;
    }

    this._releaseShader?.();
    this._shader = value;
    this._releaseShader = value?.onDestroy.subscribe(() => this.invalidateCache()) ?? null;
    this.invalidateCache();
  }

  /** Optional fixed texture table for a shader-backed material; entries remain caller-owned. */
  // eslint-disable-next-line @typescript-eslint/class-literal-property-style -- Subclasses override this accessor to prepare borrowed texture bindings lazily.
  public get textureBindings(): SpatialTextureBindingSet | null {
    return null;
  }

  /** Offset/scale applied inside the selected texture region; negative scale mirrors it. */
  public get uvRect(): readonly [number, number, number, number] {
    return this._uvRect;
  }

  public setUvTransform(u: number, v: number, width: number, height: number): this {
    this._assertAlive();

    if (![u, v, width, height].every(value => Number.isFinite(Math.fround(value)))) {
      throw new RangeError('UV transforms must fit finite GPU floats.');
    }

    this._uvRect[0] = u;
    this._uvRect[1] = v;
    this._uvRect[2] = width;
    this._uvRect[3] = height;
    this.invalidateCache();

    return this;
  }

  public writeUvRect(out: Float32Array, offset: number, region = this.region): void {
    const width = region === null ? 1 : region.u1 - region.u0;
    const height = region === null ? 1 : region.v1 - region.v0;
    out[offset] = (region?.u0 ?? 0) + this._uvRect[0] * width;
    out[offset + 1] = (region?.v0 ?? 0) + this._uvRect[1] * height;
    out[offset + 2] = this._uvRect[2] * width;
    out[offset + 3] = this._uvRect[3] * height;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get version(): number {
    return this._version;
  }

  public get color(): number {
    return this._color.toRgb();
  }

  public set color(value: number) {
    this._assertAlive();

    if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
      throw new RangeError('Material3D color must be a packed RGB value.');
    }

    this._color.setHex(value);
    this.invalidateCache();
  }

  public get opacity(): number {
    return this._color.a;
  }

  public set opacity(value: number) {
    this._assertAlive();

    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError('Material3D opacity must be in [0, 1].');
    }

    this._color.a = value;
    this.invalidateCache();
  }

  public get texture(): Texture | RenderTexture | TextureRegion | null {
    return this._regionSource ?? this._texture;
  }

  public set texture(value: Texture | RenderTexture | TextureRegion | null) {
    this._assertAlive();

    if (value !== null && !(value instanceof Texture || value instanceof RenderTexture || value instanceof TextureRegion)) {
      throw new TypeError('Material3D texture must be a native texture or region.');
    }

    const source = value instanceof TextureRegion ? value.texture : value;

    if (source?.destroyed === true) {
      throw new Error('Material3D requires a live texture.');
    }

    const regionSource = value instanceof TextureRegion ? value : null;
    const region = regionSource === null ? null : refreshSpatialRegion(regionSource);

    this._textureObservation?.release();
    this._regionSource = regionSource;
    this._region = region;
    this._texture = source;
    this._textureObservation = this._texture === null ? null : observeSpatialTexture(this, this._texture);
    this.invalidateCache();
  }

  public get sampleTexture(): Texture | RenderTexture {
    return this._texture ?? Texture.white;
  }

  /** Native sampler destruction is visible before the resource's callbacks finish. @internal */
  public get _textureDestroyed(): boolean {
    return this._textureObservation?.destroyed ?? false;
  }

  public get region(): TextureRegion | null {
    return this._region;
  }

  /** Requests an immutable opaque color snapshot before this material draws. */
  public get needsSceneColor(): boolean {
    return this._sceneColorPass !== null;
  }

  /** @internal Optional native snapshot implementation for the current material state. */
  // eslint-disable-next-line @typescript-eslint/class-literal-property-style -- Specialized materials compute this from live factors.
  public get _sceneColorPass(): SceneColorPass | null {
    return null;
  }

  public get transparency(): TransparencyMode {
    return this._transparency;
  }

  public set transparency(value: TransparencyMode) {
    this._assertAlive();

    if (!['opaque', 'cutout', 'sorted', 'wboit'].includes(value)) {
      throw new RangeError('Unknown spatial transparency mode.');
    }

    this._transparency = value;
    this.invalidateCache();
  }

  public get cullMode(): SpatialCullMode {
    return this._cullMode;
  }

  public set cullMode(value: SpatialCullMode) {
    this._assertAlive();

    if (!['none', 'back', 'front'].includes(value)) {
      throw new RangeError('Unknown spatial cull mode.');
    }

    this._cullMode = value;
    this.invalidateCache();
  }

  public get emissive(): number {
    return this._emissive;
  }

  public set emissive(value: number) {
    this._assertAlive();

    if (!Number.isFinite(Math.fround(value)) || value < 0) {
      throw new RangeError('Emission must be finite and nonnegative.');
    }

    this._emissive = value;
    this.invalidateCache();
  }

  public get specular(): number {
    return this._specular;
  }

  public set specular(value: number) {
    this._assertAlive();

    if (!Number.isFinite(Math.fround(value)) || value < 0) {
      throw new RangeError('Specular strength must be finite and nonnegative.');
    }

    this._specular = value;
    this.invalidateCache();
  }

  public get receiveShadow(): boolean {
    return this._receiveShadow;
  }

  public set receiveShadow(value: boolean) {
    this._assertAlive();
    this._receiveShadow = value;
    this.invalidateCache();
  }

  public get castShadow(): boolean {
    return this._castShadow;
  }

  public set castShadow(value: boolean) {
    this._assertAlive();
    this._castShadow = value;
    this.invalidateCache();
  }

  public get unlit(): boolean {
    return this._unlit;
  }

  public set unlit(value: boolean) {
    this._assertAlive();
    this._unlit = value;
    this.invalidateCache();
  }

  public get flags(): number {
    return (
      (this._unlit ? InstanceFlag.Unlit : 0) |
      (this._transparency === 'cutout' ? InstanceFlag.AlphaCutout : 0) |
      (this._receiveShadow ? InstanceFlag.ReceiveShadow : 0) |
      (this._castShadow ? InstanceFlag.CastShadow : 0)
    );
  }

  public writeColor(out: Float32Array, offset = 0): void {
    this._color.writeLinear(out, offset);
  }

  /** Publish content changes to every mesh borrowing this material. */
  public invalidateCache(): void {
    this._assertAlive();

    if (this._regionSource !== null && this._region !== null) {
      this._region = refreshSpatialRegion(this._regionSource, this._region);
    }

    this._version++;
    dispatchResourceSignal(this.onChanged);
  }

  /** Texture pixel changes preserve geometry, while invalidating on-demand views. */
  public _invalidateTexturePixels(): void {
    this.invalidateCache();
  }

  /** Releases subscriptions; borrowed textures and shaders remain owned by their callers. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._textureObservation?.release();
    this._textureObservation = null;
    this._releaseShader?.();
    this._releaseShader = null;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onDestroy.destroy();
      this.onChanged.destroy();
    }
  }

  private _assertAlive(): void {
    if (this._destroyed) {
      throw new Error('Cannot modify destroyed Material3D.');
    }
  }

  private _validateShader(shader: SpatialShader | null): void {
    if (shader !== null && !(shader instanceof SpatialShader)) {
      throw new TypeError('Material3D shader must be a SpatialShader.');
    }

    if (shader?.destroyed === true) {
      throw new Error('Material3D requires a live SpatialShader.');
    }
  }

  private _validate(): void {
    this.transparency = this._transparency;
    this.cullMode = this._cullMode;
    this.emissive = this._emissive;
    this.specular = this._specular;
  }
}
