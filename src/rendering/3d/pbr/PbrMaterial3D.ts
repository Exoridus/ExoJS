import { Material3D } from '#rendering/3d/Material3D';
import { type SceneColorPass, sceneColorPass } from '#rendering/3d/rendering/sceneColor';
import type { SpatialShader } from '#rendering/3d/SpatialShader';
import type { SpatialSamplerOptions, SpatialTextureBindingSet, TransparencyMode } from '#rendering/3d/spatialTypes';
import { DataTexture } from '#rendering/texture/DataTexture';
import { observeTextureChanges } from '#rendering/texture/deferredTexture';
import type { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';

import { acquirePbrBrdfLookup, type PbrEnvironment } from './PbrEnvironment';
import { isPbrEnvironment } from './pbrEnvironmentIdentity';
import { layerRoles, layerSlot, packExtraLayers, transmissionBit } from './pbrLayers';
import { acquirePbrShader } from './pbrShaderSources';
import type { PbrTextureBinding } from './PbrTextureBinding';
import { normalizePbrTextureBinding } from './pbrTextureBindings';

/** Chooses how a physically based material treats alpha. MASK cuts out pixels while BLEND retains partial transparency. */
export type PbrAlphaMode = 'OPAQUE' | 'MASK' | 'BLEND';

/** Defines a physically based surface using base color, metallic and roughness factors, emission and optical properties. */
export interface PbrMaterialOptions {
  /** Linear RGBA multiplier. Alpha remains linear coverage. Defaults to [1, 1, 1, 1]. */
  readonly baseColorFactor?: readonly [number, number, number, number];
  readonly metallicFactor?: number;
  readonly roughnessFactor?: number;
  readonly emissiveFactor?: readonly [number, number, number];
  /** Linear HDR multiplier applied before clearcoat and tone mapping. Defaults to 1. */
  readonly emissiveStrength?: number;
  /** Dielectric index of refraction. At least one, or zero for the glTF perfect reflector. Defaults to 1.5. */
  readonly ior?: number;
  /** Fraction of dielectric diffuse energy transmitted. Supply even zero to enable live editing. */
  readonly transmissionFactor?: number;
  /** Linear red. */
  readonly transmissionTexture?: PbrTextureBinding | null;
  /** Mesh-space path length. Zero models a thin sheet. */
  readonly thicknessFactor?: number;
  /** Linear green. */
  readonly thicknessTexture?: PbrTextureBinding | null;
  /** World distance to reach attenuationColor. Defaults to Infinity. */
  readonly attenuationDistance?: number;
  /** Linear transmittance at attenuationDistance. Defaults to white. */
  readonly attenuationColor?: readonly [number, number, number];
  /** Dielectric reflection weight, including grazing angles. Defaults to 1. */
  readonly specularFactor?: number;
  /** Nonnegative linear RGB tint of the dielectric normal-incidence reflectance. Defaults to [1, 1, 1]. */
  readonly specularColorFactor?: readonly [number, number, number];
  /** Coverage of the dielectric top layer. Defaults to 0. */
  readonly clearcoatFactor?: number;
  /** Perceptual roughness of the top layer. Defaults to 0. */
  readonly clearcoatRoughnessFactor?: number;
  /** XY scale of the independent coat normal. Defaults to 1. */
  readonly clearcoatNormalScale?: number;
  /** Linear alpha. Change the map layout with clone(). */
  readonly specularTexture?: PbrTextureBinding | null;
  /** sRGB or linear-sRGB RGB. Change the map layout with clone(). */
  readonly specularColorTexture?: PbrTextureBinding | null;
  /** Linear red. Change the map layout with clone(). */
  readonly clearcoatTexture?: PbrTextureBinding | null;
  /** Linear green. Change the map layout with clone(). */
  readonly clearcoatRoughnessTexture?: PbrTextureBinding | null;
  /** Linear tangent-space RGB. Change the map layout with clone(). */
  readonly clearcoatNormalTexture?: PbrTextureBinding | null;
  readonly normalScale?: number;
  readonly occlusionStrength?: number;
  readonly baseColorTexture?: PbrTextureBinding | null;
  readonly metallicRoughnessTexture?: PbrTextureBinding | null;
  readonly normalTexture?: PbrTextureBinding | null;
  readonly occlusionTexture?: PbrTextureBinding | null;
  readonly emissiveTexture?: PbrTextureBinding | null;
  readonly alphaMode?: PbrAlphaMode;
  readonly alphaCutoff?: number;
  readonly doubleSided?: boolean;
  readonly unlit?: boolean;
  readonly receiveShadow?: boolean;
  readonly castShadow?: boolean;
  /** Borrowed image based lighting. The caller destroys it after every material's final use. */
  readonly environment?: PbrEnvironment | null;
}

type PbrBindings = [
  PbrTextureBinding | null,
  PbrTextureBinding | null,
  PbrTextureBinding | null,
  PbrTextureBinding | null,
  PbrTextureBinding | null,
];

const transparencyAlpha: Readonly<Record<TransparencyMode, PbrAlphaMode>> = {
  opaque: 'OPAQUE',
  cutout: 'MASK',
  sorted: 'BLEND',
  wboit: 'BLEND',
};

interface PbrFactors {
  readonly baseColor: readonly [number, number, number, number];
  readonly emissive: readonly [number, number, number];
  readonly metallic: number;
  readonly roughness: number;
  readonly normalScale: number;
  readonly occlusion: number;
  readonly alphaCutoff: number;
}

/**
 * Optional metallic-roughness material for the native spatial renderer.
 * It borrows authored textures and owns its parameter texture and share of the native shader.
 */
export class PbrMaterial3D extends Material3D {
  private _emissiveStrength: number;
  private _ior: number;
  private readonly _layout: number;
  private readonly _optics: number;
  private _transmission: number;
  private _thickness: number;
  private _distance: number;
  private _attenuation: readonly [number, number, number];
  private _specularFactor: number;
  private _specularColorFactor: readonly [number, number, number];
  private _clearcoatFactor: number;
  private _clearcoatRoughnessFactor: number;
  private _clearcoatNormalScale: number;
  private readonly _layers: ReadonlyArray<PbrTextureBinding | null>;
  private readonly _dense: boolean;
  private readonly _parameters: DataTexture<TextureFormat.Rgba32F>;
  private readonly _textures: Texture[];
  private readonly _samplers: Array<SpatialSamplerOptions | null> = Array.from({ length: 9 }, () => null);
  private readonly _table: SpatialTextureBindingSet;
  private readonly _neutral: Texture;
  private readonly _releaseNeutral: () => void;
  private readonly _bindings: PbrBindings;
  private readonly _subscriptions: Array<(() => void) | null> = Array.from({ length: 5 }, () => null);
  /** @internal */
  declare public readonly _nativeShader: SpatialShader;

  private readonly _releasePbrShader: () => void;
  private _releaseEnvironment: (() => void) | null = null;
  /** The default split-sum lookup, borrowed while no environment supplies one; direct multiple scattering reads it. */
  private _releaseBrdf: (() => void) | null = null;
  private _baseColorFactor: readonly [number, number, number, number];
  private _emissiveFactor: readonly [number, number, number];
  private _metallicFactor: number;
  private _roughnessFactor: number;
  private _normalScale: number;
  private _occlusionStrength: number;
  private _alphaCutoff: number;
  private _environment: PbrEnvironment | null = null;

  public constructor(options: PbrMaterialOptions = {}) {
    const factors = normalizeFactors(options);
    const alphaMode = validateAlphaMode(options.alphaMode ?? 'OPAQUE');
    validateEnvironment(options.environment ?? null);
    const bindings = normalizeBindings(options);
    const {
      emissiveStrength,
      ior,
      specularFactor,
      specularColorFactor,
      clearcoatFactor,
      clearcoatRoughnessFactor,
      clearcoatNormalScale,
      transmission,
      thickness,
      distance,
      attenuation,
      optical,
    } = layerFactors(options);
    const layers = layerRoles.map(role =>
      normalizePbrTextureBinding(options[role] ?? null, role === 'specularTexture' ? 'alpha' : role === 'specularColorTexture'),
    );
    let mask = layers.reduce((bits, layer, i) => (layer === null ? bits : bits | (1 << i)), 0);
    const count = layers.filter(Boolean).length;

    if (count > 5) {
      mask |= packExtraLayers(layers, bindings);
    }

    const shader = acquirePbrShader(mask | (optical ? transmissionBit : 0));
    super({
      shader: shader.shader,
      transparency: alphaTransparency(alphaMode),
      cullMode: options.doubleSided === true ? 'none' : 'back',
      unlit: options.unlit ?? false,
      receiveShadow: options.receiveShadow ?? true,
      castShadow: options.castShadow ?? (alphaMode !== 'BLEND' && !optical),
    });
    this._layout = mask;
    this._optics = optical ? 24 + count * 3 : 0;
    this._transmission = transmission;
    this._thickness = thickness;
    this._distance = distance;
    this._attenuation = attenuation;
    this._nativeShader = shader.shader;
    this._emissiveStrength = emissiveStrength;
    this._ior = ior;
    this._specularFactor = specularFactor;
    this._specularColorFactor = specularColorFactor;
    this._clearcoatFactor = clearcoatFactor;
    this._clearcoatRoughnessFactor = clearcoatRoughnessFactor;
    this._clearcoatNormalScale = clearcoatNormalScale;
    this._layers = layers;
    this._dense = count > 3;
    this._parameters = new DataTexture({ width: 24 + count * 3 + (optical ? 2 : 0), height: 1, format: TextureFormat.Rgba32F });
    this._releasePbrShader = shader.release;
    const neutral = acquireNeutralTexture();
    this._neutral = neutral.texture;
    this._releaseNeutral = neutral.release;
    this._textures = Array.from({ length: 9 }, () => this._neutral);
    this._table = Object.freeze({ textures: this._textures, samplers: this._samplers });
    this._baseColorFactor = factors.baseColor;
    this._emissiveFactor = factors.emissive;
    this._metallicFactor = factors.metallic;
    this._roughnessFactor = factors.roughness;
    this._normalScale = factors.normalScale;
    this._occlusionStrength = factors.occlusion;
    this._alphaCutoff = factors.alphaCutoff;
    this._bindings = bindings;
    this._textures[8] = this._parameters;

    for (let index = 0; index < bindings.length; index++) {
      this._observeBinding(index);
    }

    let ordinal = 0;

    for (const binding of layers) {
      if (binding === null) {
        continue;
      }

      const slot = layerSlot(ordinal, mask);
      this._textures[slot] = binding.texture;
      this._samplers[slot] = binding.sampler ?? null;
      this._subscriptions.push(observeTextureChanges(this, binding.texture));
      this._writeTextureParameters(6 + ordinal++, binding);
    }

    this.environment = options.environment ?? null;
  }

  public override get textureBindings(): SpatialTextureBindingSet {
    if (this._environment?.destroyed === true) {
      throw new Error('PbrMaterial3D borrows a destroyed environment.');
    }

    return this._table;
  }

  /** @internal */
  public override get _sceneColorPass(): SceneColorPass | null {
    return this._transmission > 0 && (this._metallicFactor < 1 || this._bindings[1] !== null) && !this.unlit && this._ior !== 0
      ? sceneColorPass
      : null;
  }

  public get transmissionTexture(): PbrTextureBinding | null {
    return this._layers[5] ?? null;
  }

  public get thicknessTexture(): PbrTextureBinding | null {
    return this._layers[6] ?? null;
  }

  public get transmissionFactor(): number {
    return this._transmission;
  }

  public set transmissionFactor(value: number) {
    this._assertPbrAlive();

    if (value !== 0 && !this._optics) {
      throw new Error('Enable transmissionFactor in the constructor or clone to opt into scene sampling.');
    }

    this._transmission = unit(value, 'transmissionFactor');
    this._publishParameters();
  }

  public get thicknessFactor(): number {
    return this._thickness;
  }

  public set thicknessFactor(value: number) {
    this._assertPbrAlive();
    this._thickness = nonnegative(value, 'thicknessFactor');
    this._publishParameters();
  }

  public get attenuationDistance(): number {
    return this._distance;
  }

  public set attenuationDistance(value: number) {
    this._assertPbrAlive();
    this._distance = attenuationDistance(value);
    this._publishParameters();
  }

  public get attenuationColor(): readonly [number, number, number] {
    return this._attenuation;
  }

  public set attenuationColor(value: readonly [number, number, number]) {
    this._assertPbrAlive();
    this._attenuation = colorFactor(value, 3, true) as readonly [number, number, number];
    this._publishParameters();
  }

  public get baseColorFactor(): readonly [number, number, number, number] {
    return this._baseColorFactor;
  }

  public set baseColorFactor(value: readonly [number, number, number, number]) {
    this._assertPbrAlive();
    this._baseColorFactor = colorFactor(value, 4, true) as readonly [number, number, number, number];
    this._publishParameters();
  }

  public get emissiveFactor(): readonly [number, number, number] {
    return this._emissiveFactor;
  }

  public set emissiveFactor(value: readonly [number, number, number]) {
    this._assertPbrAlive();
    this._emissiveFactor = colorFactor(value, 3, false) as readonly [number, number, number];
    this._publishParameters();
  }

  public get metallicFactor(): number {
    return this._metallicFactor;
  }

  public set metallicFactor(value: number) {
    this._assertPbrAlive();
    this._metallicFactor = unit(value, 'metallicFactor');
    this._publishParameters();
  }

  public get roughnessFactor(): number {
    return this._roughnessFactor;
  }

  public set roughnessFactor(value: number) {
    this._assertPbrAlive();
    this._roughnessFactor = unit(value, 'roughnessFactor');
    this._publishParameters();
  }

  public get emissiveStrength(): number {
    return this._emissiveStrength;
  }

  public set emissiveStrength(value: number) {
    this._assertPbrAlive();
    this._emissiveStrength = nonnegative(value, 'emissiveStrength');
    this._publishParameters();
  }

  public get ior(): number {
    return this._ior;
  }

  public set ior(value: number) {
    this._assertPbrAlive();
    this._ior = validateIor(value, 'ior');
    this._publishParameters();
  }

  public get specularFactor(): number {
    return this._specularFactor;
  }

  public set specularFactor(value: number) {
    this._assertPbrAlive();
    this._specularFactor = unit(value, 'specularFactor');
    this._publishParameters();
  }

  public get specularColorFactor(): readonly [number, number, number] {
    return this._specularColorFactor;
  }

  public set specularColorFactor(value: readonly [number, number, number]) {
    this._assertPbrAlive();
    this._specularColorFactor = colorFactor(value, 3, false) as readonly [number, number, number];
    this._publishParameters();
  }

  public get clearcoatFactor(): number {
    return this._clearcoatFactor;
  }

  public set clearcoatFactor(value: number) {
    this._assertPbrAlive();
    this._clearcoatFactor = unit(value, 'clearcoatFactor');
    this._publishParameters();
  }

  public get clearcoatRoughnessFactor(): number {
    return this._clearcoatRoughnessFactor;
  }

  public set clearcoatRoughnessFactor(value: number) {
    this._assertPbrAlive();
    this._clearcoatRoughnessFactor = unit(value, 'clearcoatRoughnessFactor');
    this._publishParameters();
  }

  public get clearcoatNormalScale(): number {
    return this._clearcoatNormalScale;
  }

  public set clearcoatNormalScale(value: number) {
    this._assertPbrAlive();
    this._clearcoatNormalScale = finite(value, 'clearcoatNormalScale');
    this._publishParameters();
  }

  public get specularTexture(): PbrTextureBinding | null {
    return this._layers[0] ?? null;
  }

  public get specularColorTexture(): PbrTextureBinding | null {
    return this._layers[1] ?? null;
  }

  public get clearcoatTexture(): PbrTextureBinding | null {
    return this._layers[2] ?? null;
  }

  public get clearcoatRoughnessTexture(): PbrTextureBinding | null {
    return this._layers[3] ?? null;
  }

  public get clearcoatNormalTexture(): PbrTextureBinding | null {
    return this._layers[4] ?? null;
  }

  public get normalScale(): number {
    return this._normalScale;
  }

  public set normalScale(value: number) {
    this._assertPbrAlive();
    this._normalScale = finite(value, 'normalScale');
    this._publishParameters();
  }

  public get occlusionStrength(): number {
    return this._occlusionStrength;
  }

  public set occlusionStrength(value: number) {
    this._assertPbrAlive();
    this._occlusionStrength = unit(value, 'occlusionStrength');
    this._publishParameters();
  }

  public get alphaCutoff(): number {
    return this._alphaCutoff;
  }

  public set alphaCutoff(value: number) {
    this._assertPbrAlive();
    this._alphaCutoff = nonnegative(value, 'alphaCutoff');
    this._publishParameters();
  }

  public get alphaMode(): PbrAlphaMode {
    return transparencyAlpha[this.transparency];
  }

  public set alphaMode(value: PbrAlphaMode) {
    validateAlphaMode(value);
    this.transparency = alphaTransparency(value);
  }

  public get doubleSided(): boolean {
    return this.cullMode === 'none';
  }

  public set doubleSided(value: boolean) {
    this.cullMode = value ? 'none' : 'back';
  }

  public get baseColorTexture(): PbrTextureBinding | null {
    return this._bindings[0];
  }

  public set baseColorTexture(value: PbrTextureBinding | null) {
    this._replaceBinding(0, value);
  }

  public get metallicRoughnessTexture(): PbrTextureBinding | null {
    return this._bindings[1];
  }

  public set metallicRoughnessTexture(value: PbrTextureBinding | null) {
    this._replaceBinding(1, value);
  }

  public get normalTexture(): PbrTextureBinding | null {
    return this._bindings[2];
  }

  public set normalTexture(value: PbrTextureBinding | null) {
    this._replaceBinding(2, value);
  }

  public get occlusionTexture(): PbrTextureBinding | null {
    return this._bindings[3];
  }

  public set occlusionTexture(value: PbrTextureBinding | null) {
    this._replaceBinding(3, value);
  }

  public get emissiveTexture(): PbrTextureBinding | null {
    return this._bindings[4];
  }

  public set emissiveTexture(value: PbrTextureBinding | null) {
    this._replaceBinding(4, value);
  }

  public get environment(): PbrEnvironment | null {
    return this._environment;
  }

  public set environment(value: PbrEnvironment | null) {
    this._assertPbrAlive();
    validateEnvironment(value);
    this._releaseEnvironment?.();
    this._releaseEnvironment = null;
    this._environment = value;

    if (value !== null) {
      const releaseChange = value.onChanged.subscribe(() => this._publishParameters());
      const releaseDestroy = value.onDestroy.subscribe(() => this.invalidateCache());

      this._releaseEnvironment = () => {
        releaseChange();
        releaseDestroy();
      };
    }

    if (!this._dense) {
      this._textures[5] = value?.irradianceTexture ?? this._neutral;
      this._textures[6] = value?.specularTexture ?? this._neutral;
    }

    if (value === null) {
      if (this._releaseBrdf === null) {
        const brdf = acquirePbrBrdfLookup();
        this._textures[7] = brdf.texture;
        this._releaseBrdf = brdf.release;
      }
    } else {
      this._releaseBrdf?.();
      this._releaseBrdf = null;
      this._textures[7] = this._dense ? value.lightingAtlas : value.brdfTexture;
    }

    this._publishParameters();
  }

  /** Independent editable PBR state, borrowing the same textures and environment unless overridden. */
  public clone(overrides: PbrMaterialOptions = {}): PbrMaterial3D {
    this._assertPbrAlive();
    const material = new PbrMaterial3D({
      baseColorFactor: this._baseColorFactor,
      metallicFactor: this._metallicFactor,
      roughnessFactor: this._roughnessFactor,
      emissiveFactor: this._emissiveFactor,
      emissiveStrength: this._emissiveStrength,
      ior: this._ior,
      ...(this._optics ? { transmissionFactor: this._transmission } : {}),
      thicknessFactor: this._thickness,
      attenuationDistance: this._distance,
      attenuationColor: this._attenuation,
      transmissionTexture: this.transmissionTexture,
      thicknessTexture: this.thicknessTexture,
      specularFactor: this._specularFactor,
      specularColorFactor: this._specularColorFactor,
      clearcoatFactor: this._clearcoatFactor,
      clearcoatRoughnessFactor: this._clearcoatRoughnessFactor,
      clearcoatNormalScale: this._clearcoatNormalScale,
      specularTexture: this.specularTexture,
      specularColorTexture: this.specularColorTexture,
      clearcoatTexture: this.clearcoatTexture,
      clearcoatRoughnessTexture: this.clearcoatRoughnessTexture,
      clearcoatNormalTexture: this.clearcoatNormalTexture,
      normalScale: this._normalScale,
      occlusionStrength: this._occlusionStrength,
      baseColorTexture: this._bindings[0],
      metallicRoughnessTexture: this._bindings[1],
      normalTexture: this._bindings[2],
      occlusionTexture: this._bindings[3],
      emissiveTexture: this._bindings[4],
      alphaMode: this.alphaMode,
      alphaCutoff: this._alphaCutoff,
      doubleSided: this.doubleSided,
      unlit: this.unlit,
      receiveShadow: this.receiveShadow,
      castShadow: this.castShadow && (this._optics !== 0 || overrides.transmissionFactor === undefined),
      environment: this._environment,
      ...overrides,
    });
    material.color = this.color;
    material.opacity = this.opacity;

    if (overrides.alphaMode === undefined) {
      material.transparency = this.transparency;
    }

    if (overrides.doubleSided === undefined) {
      material.cullMode = this.cullMode;
    }

    return material;
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._releaseEnvironment?.();
    this._releaseEnvironment = null;

    for (const unsubscribe of this._subscriptions) {
      unsubscribe?.();
    }

    const errors: unknown[] = [];

    for (const release of [
      () => super.destroy(),
      () => this._parameters.destroy(),
      this._releasePbrShader,
      this._releaseNeutral,
      () => this._releaseBrdf?.(),
    ]) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _replaceBinding(index: number, value: PbrTextureBinding | null): void {
    this._assertPbrAlive();

    if (layerSlot(5, this._layout) === index || layerSlot(6, this._layout) === index) {
      if (value === null) {
        return;
      }

      throw new Error('This slot is occupied by a PBR extension map. Use clone to change the layout.');
    }

    const binding = normalizePbrTextureBinding(value, index === 0 || index === 4);
    this._subscriptions[index]?.();
    this._bindings[index] = binding;
    this._observeBinding(index);
    this._publishParameters();
  }

  private _observeBinding(index: number): void {
    const binding = this._bindings[index] ?? null;
    this._textures[index] = binding?.texture ?? this._neutral;
    this._samplers[index] = binding?.sampler ?? null;
    this._subscriptions[index] = binding === null ? null : observeTextureChanges(this, binding.texture);
  }

  private _publishParameters(): void {
    const data = this._parameters.buffer;
    data.set(this._baseColorFactor, 0);
    data.set(this._emissiveFactor, 4);
    data[7] = this._metallicFactor;
    data[8] = this._roughnessFactor;
    data[9] = this._normalScale;
    data[10] = this._occlusionStrength;
    data[11] = this._alphaCutoff;
    this._writeEnvironmentParameters();
    let present = 0;

    for (let index = 0; index < 5; index++) {
      present |= this._writeTextureParameters(index);
    }

    data[20] = present;
    data[21] = supportsAuthoredTangent(this._bindings[2]) ? 1 : 0;
    data[22] = supportsAuthoredTangent(this.clearcoatNormalTexture) ? 1 : 0;
    data[23] = this._clearcoatNormalScale;
    data.set(this._specularColorFactor, 84);
    data[87] = this._specularFactor;
    data[88] = ((this._ior - 1) / (this._ior + 1)) ** 2;
    data[89] = this._clearcoatFactor;
    data[90] = this._clearcoatRoughnessFactor;
    data[91] = this._emissiveStrength;

    if (this._optics) {
      const offset = this._optics * 4;
      data[offset] = this._ior === 0 ? 0 : this._transmission;
      data[offset + 1] = this._thickness;
      data[offset + 2] = Math.max(1, this._ior);
      data[offset + 3] = this._distance === Infinity ? 0 : this._distance;
      data.set(this._attenuation, offset + 4);
    }

    this._parameters.commit();
    this.invalidateCache();
  }

  private _writeEnvironmentParameters(): void {
    const data = this._parameters.buffer;
    const environment = this._environment;
    const rotation = environment?.rotation ?? 0;
    data[12] = environment === null ? 0 : 1;
    data[13] = environment?.intensity ?? 0;
    data[14] = Math.cos(rotation);
    data[15] = Math.sin(rotation);
    data[16] = environment?.specularSize ?? 1;
    data[17] = environment?.specularLevels ?? 1;
    data[18] = environment?.irradianceTexture.height ?? 1;
    data[19] = this._dense && environment !== null ? environment.specularTexture.height : 0;
    data[92] = environment?.brdfTexture.width ?? this._textures[7]?.width ?? 1;
    data[93] = data[19] === 0 ? 0 : data[19] + data[18];
  }

  private _writeTextureParameters(index: number, binding = this._bindings[index] ?? null): number {
    const offset = (6 + index * 3) * 4;
    const uvOffset = binding?.offset ?? [0, 0];
    const scale = binding?.scale ?? [1, 1];
    const rotation = binding?.rotation ?? 0;
    const data = this._parameters.buffer;
    data.set(uvOffset, offset);
    data.set(scale, offset + 2);
    data[offset + 4] = Math.cos(rotation);
    data[offset + 5] = Math.sin(rotation);
    data[offset + 6] = binding?.texCoord ?? 0;

    return binding === null ? 0 : 1 << index;
  }

  private _assertPbrAlive(): void {
    if (this.destroyed) {
      throw new Error('Cannot modify a destroyed PbrMaterial3D.');
    }
  }
}

const finite = (value: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
    throw new RangeError(`PBR ${label} must fit a finite GPU float.`);
  }

  return value;
};

const white = Object.freeze([1, 1, 1] as const);

const attenuationDistance = (value: number): number => {
  if (value === Infinity) {
    return value;
  }

  if (Math.fround(finite(value, 'attenuationDistance')) <= 0) {
    throw new RangeError('PBR attenuationDistance must be positive.');
  }

  return value;
};

const validateIor = (value: number, label: string): number => {
  if (finite(value, label) !== 0 && value < 1) {
    throw new RangeError('PBR ior must be zero or at least one.');
  }

  return value;
};

const nonnegative = (value: number, label: string): number => {
  if (finite(value, label) < 0) {
    throw new RangeError(`PBR ${label} must be nonnegative.`);
  }

  return value;
};

const unit = (value: number, label: string): number => {
  if (nonnegative(value, label) > 1) {
    throw new RangeError(`PBR ${label} must be in [0, 1].`);
  }

  return value;
};

const colorFactor = (values: readonly number[], length: number, bounded: boolean): readonly number[] => {
  const candidate: unknown = values;

  if (!Array.isArray(candidate) || candidate.length !== length) {
    throw new RangeError(`PBR color factors require ${length} linear components.`);
  }

  for (const value of values) {
    if (bounded) {
      unit(value, 'color factor');
    } else {
      nonnegative(value, 'color factor');
    }
  }

  return Object.freeze([...values]);
};

const validateAlphaMode = (mode: PbrAlphaMode): PbrAlphaMode => {
  if (!['OPAQUE', 'MASK', 'BLEND'].includes(mode)) {
    throw new RangeError('PBR alphaMode must be OPAQUE, MASK or BLEND.');
  }

  return mode;
};

const validateEnvironment = (environment: PbrEnvironment | null): void => {
  if (environment !== null && (!isPbrEnvironment(environment) || environment.destroyed)) {
    throw new TypeError('PBR materials require a live PbrEnvironment.');
  }
};

const normalizeFactors = (options: PbrMaterialOptions): PbrFactors => ({
  baseColor: colorFactor(options.baseColorFactor ?? [1, 1, 1, 1], 4, true) as readonly [number, number, number, number],
  emissive: colorFactor(options.emissiveFactor ?? [0, 0, 0], 3, false) as readonly [number, number, number],
  metallic: unit(options.metallicFactor ?? 1, 'metallicFactor'),
  roughness: unit(options.roughnessFactor ?? 1, 'roughnessFactor'),
  normalScale: finite(options.normalScale ?? 1, 'normalScale'),
  occlusion: unit(options.occlusionStrength ?? 1, 'occlusionStrength'),
  alphaCutoff: nonnegative(options.alphaCutoff ?? 0.5, 'alphaCutoff'),
});

const normalizeBindings = (options: PbrMaterialOptions): PbrBindings => [
  normalizePbrTextureBinding(options.baseColorTexture ?? null, true),
  normalizePbrTextureBinding(options.metallicRoughnessTexture ?? null, false),
  normalizePbrTextureBinding(options.normalTexture ?? null, false),
  normalizePbrTextureBinding(options.occlusionTexture ?? null, false),
  normalizePbrTextureBinding(options.emissiveTexture ?? null, true),
];

const supportsAuthoredTangent = (normal: PbrTextureBinding | null): boolean =>
  normal !== null &&
  (normal.texCoord ?? 0) === 0 &&
  (normal.rotation ?? 0) === 0 &&
  normal.scale?.[0] === 1 &&
  normal.scale[1] === 1 &&
  !normal.texture.flipY;

const alphaTransparency = (mode: PbrAlphaMode): TransparencyMode => {
  if (mode === 'MASK') {
    return 'cutout';
  }

  return mode === 'BLEND' ? 'sorted' : 'opaque';
};

let neutralResource: { texture: DataTexture<TextureFormat.Rgba8>; references: number } | null = null;

/** Numeric identity texel avoids browser-only canvas texture creation during offline model preparation. */
const acquireNeutralTexture = (): { texture: Texture; release: () => void } => {
  if (neutralResource === null || neutralResource.texture.destroyed) {
    neutralResource = {
      texture: new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba8, data: new Uint8Array([255, 255, 255, 255]) }),
      references: 0,
    };
  }

  const resource = neutralResource;
  resource.references++;
  let released = false;

  return {
    texture: resource.texture,
    release: () => {
      if (released) {
        return;
      }

      released = true;

      if (--resource.references === 0) {
        if (neutralResource === resource) {
          neutralResource = null;
        }

        resource.texture.destroy();
      }
    },
  };
};

interface LayerFactors {
  emissiveStrength: number;
  ior: number;
  specularFactor: number;
  specularColorFactor: readonly [number, number, number];
  clearcoatFactor: number;
  clearcoatRoughnessFactor: number;
  clearcoatNormalScale: number;
  transmission: number;
  thickness: number;
  distance: number;
  attenuation: readonly [number, number, number];
  optical: boolean;
}

const layerFactors = (options: PbrMaterialOptions): LayerFactors => {
  const emissiveStrength = nonnegative(options.emissiveStrength ?? 1, 'emissiveStrength');
  const ior = validateIor(options.ior ?? 1.5, 'ior');
  const specularFactor = unit(options.specularFactor ?? 1, 'specularFactor');
  const specularColorFactor = colorFactor(options.specularColorFactor ?? [1, 1, 1], 3, false) as readonly [number, number, number];
  const clearcoatFactor = unit(options.clearcoatFactor ?? 0, 'clearcoatFactor');
  const clearcoatRoughnessFactor = unit(options.clearcoatRoughnessFactor ?? 0, 'clearcoatRoughnessFactor');
  const clearcoatNormalScale = finite(options.clearcoatNormalScale ?? 1, 'clearcoatNormalScale');
  const transmission = unit(options.transmissionFactor ?? 0, 'transmissionFactor');
  const thickness = nonnegative(options.thicknessFactor ?? 0, 'thicknessFactor');
  const distance = attenuationDistance(options.attenuationDistance ?? Infinity);
  const attenuation =
    options.attenuationColor === undefined ? white : (colorFactor(options.attenuationColor, 3, true) as readonly [number, number, number]);
  const optical =
    options.transmissionFactor !== undefined || options.transmissionTexture != null || options.thicknessTexture != null || thickness > 0;

  return {
    emissiveStrength,
    ior,
    specularFactor,
    specularColorFactor,
    clearcoatFactor,
    clearcoatRoughnessFactor,
    clearcoatNormalScale,
    transmission,
    thickness,
    distance,
    attenuation,
    optical,
  };
};
