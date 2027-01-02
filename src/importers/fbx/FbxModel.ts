import { AnimationClip3D } from '#animation/3d/AnimationClip3D';
import { SkinWeights3D } from '#rendering/3d/deformation/SkinWeights3D';
import { Geometry3D } from '#rendering/3d/Geometry3D';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import type { PbrTextureBinding } from '#rendering/3d/pbr/PbrTextureBinding';
import type { Texture } from '#rendering/texture/Texture';
import { ScaleModes, WrapModes } from '#rendering/types';
import { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';

import { FbxInstance, type FbxInstantiateOptions } from './FbxInstance';
import { failFbx, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
import type {
  FbxModelMetadata,
  FbxNormalizedMaterial,
  FbxNormalizedModel,
  FbxNormalizedNode,
  FbxNormalizedSkin,
  FbxNormalizedTexture,
  FbxNormalizedTextureBinding,
} from './fbxNormalized';
import type { FbxSchema } from './fbxSchema';

export interface FbxPrimitive {
  readonly geometry: Geometry3D;
  readonly material: PbrMaterial3D;
  readonly materialIndex: number | undefined;
  readonly skinWeights: SkinWeights3D | undefined;
  readonly hasNormals: boolean;
  readonly hasTangents: boolean;
  readonly hasUv0: boolean;
  readonly hasUv1: boolean;
  readonly hasColors: boolean;
}

export interface FbxMesh {
  readonly name: string;
  readonly primitives: readonly FbxPrimitive[];
}

/** @internal */
export interface FbxModelInit {
  readonly normalized: FbxNormalizedModel;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly retain: (resource: object) => () => void;
}

const fbxTextureKey = (index: number, color: boolean): string => `${index}:${color ? 'srgb' : 'linear'}`;

const wrapModeFor = (mode: 'repeat' | 'clamp'): WrapModes => (mode === 'clamp' ? WrapModes.ClampToEdge : WrapModes.Repeat);

const buildTextureBinding = (
  info: FbxNormalizedTextureBinding | undefined,
  color: boolean,
  textureDefs: readonly FbxNormalizedTexture[],
  textures: ReadonlyMap<string, Texture>,
): PbrTextureBinding | undefined => {
  if (info === undefined) {
    return undefined;
  }

  const texture = textures.get(fbxTextureKey(info.textureIndex, color));

  if (texture === undefined) {
    return undefined;
  }

  const def = requireFbxValue(textureDefs[info.textureIndex], 'textures');

  return {
    texture,
    texCoord: info.texCoord,
    offset: info.offset,
    rotation: info.rotation,
    scale: info.scale,
    sampler: {
      minFilter: ScaleModes.LinearMipmapLinear,
      magFilter: ScaleModes.Linear,
      wrapS: wrapModeFor(def.wrapU),
      wrapT: wrapModeFor(def.wrapV),
    },
  };
};

/**
 * Reusable native FBX 7.4 model resource. Materializes ExoJS canonical
 * `Geometry3D`, `PbrMaterial3D`, `SkeletonDefinition3D`, `SkinWeights3D`,
 * and `AnimationClip3D` resources shared across independent `FbxInstance`s.
 */
export class FbxModel<Schema extends FbxSchema = FbxSchema> {
  public readonly metadata: FbxModelMetadata;
  public readonly rootNodes: readonly number[];
  public readonly nodes: readonly FbxNormalizedNode[];
  public readonly meshes: readonly FbxMesh[];
  public readonly materials: readonly PbrMaterial3D[];
  public readonly defaultMaterial: PbrMaterial3D;
  public readonly materialDefinitions: readonly FbxNormalizedMaterial[];
  public readonly textureDefinitions: readonly FbxNormalizedTexture[];
  public readonly textures: readonly Texture[];
  public readonly skins: readonly SkeletonDefinition3D[];
  public readonly skinDefinitions: readonly FbxNormalizedSkin[];
  public readonly animations: readonly AnimationClip3D[];
  public readonly diagnostics: readonly FbxDiagnostic[];
  private readonly _owned: Array<{ destroy(): void }> = [];
  private readonly _instances = new Set<FbxInstance<Schema>>();
  private _retain: FbxModelInit['retain'] | undefined;
  private _release: (() => void) | undefined;
  private _destroyed = false;

  /** Construct through FbxAssetType and the native Loader. @internal */
  public constructor(init: FbxModelInit) {
    const { normalized, textures, retain } = init;
    this._retain = retain;
    this.metadata = Object.freeze({ ...normalized.metadata });
    this.rootNodes = Object.freeze([...normalized.rootNodes]);
    this.nodes = Object.freeze(normalized.nodes.map(node => Object.freeze({ ...node, children: Object.freeze([...node.children]) })));
    this.materialDefinitions = Object.freeze([...normalized.materials]);
    this.textureDefinitions = Object.freeze([...normalized.textures]);
    this.textures = Object.freeze([...new Set(textures.values())]);
    this.skinDefinitions = Object.freeze([...normalized.skins]);
    this.diagnostics = Object.freeze([...normalized.diagnostics]);

    try {
      const createdMaterials: PbrMaterial3D[] = [];

      for (const definition of normalized.materials) {
        const baseColorTexture = buildTextureBinding(definition.baseColorTexture, true, normalized.textures, textures);
        const normalTexture = buildTextureBinding(definition.normalTexture, false, normalized.textures, textures);
        const emissiveTexture = buildTextureBinding(definition.emissiveTexture, true, normalized.textures, textures);
        const metallicRoughnessTexture = buildTextureBinding(definition.metallicRoughnessTexture, false, normalized.textures, textures);

        const material = new PbrMaterial3D({
          baseColorFactor: definition.baseColorFactor,
          metallicFactor: definition.metallicFactor,
          roughnessFactor: definition.roughnessFactor,
          emissiveFactor: definition.emissiveFactor,
          normalScale: definition.normalScale,
          alphaMode: definition.alphaMode,
          alphaCutoff: definition.alphaCutoff,
          doubleSided: definition.doubleSided,
          ...(baseColorTexture === undefined ? {} : { baseColorTexture }),
          ...(normalTexture === undefined ? {} : { normalTexture }),
          ...(emissiveTexture === undefined ? {} : { emissiveTexture }),
          ...(metallicRoughnessTexture === undefined ? {} : { metallicRoughnessTexture }),
        });
        createdMaterials.push(material);
        this._owned.push(material);
      }

      const defaultMaterial = new PbrMaterial3D();
      this._owned.push(defaultMaterial);
      this.defaultMaterial = defaultMaterial;
      this.materials = Object.freeze(createdMaterials);

      this.skins = Object.freeze(
        normalized.skins.map(source => {
          const skin = new SkeletonDefinition3D({
            name: source.name,
            joints: source.joints,
            inverseBindMatrices: source.inverseBindMatrices,
          });
          this._owned.push(skin);

          return skin;
        }),
      );

      this.meshes = Object.freeze(
        normalized.meshes.map((mesh, meshIndex): FbxMesh => {
          const primitives = mesh.primitives.map((source, primitiveIndex): FbxPrimitive => {
            const label = `${mesh.name || `fbx-mesh-${meshIndex}`}/primitive-${primitiveIndex}`;
            const geometry = new Geometry3D(source.vertices, source.indices, label, {
              stride: 72,
              attributes: [
                { location: 5, components: 4, offset: 48 },
                { location: 6, components: 2, offset: 64 },
              ],
            });
            this._owned.push(geometry);

            let skinWeights: SkinWeights3D | undefined;

            if (source.skinWeights !== undefined) {
              skinWeights = new SkinWeights3D({
                joints: source.skinWeights.joints,
                weights: source.skinWeights.weights,
                influences: source.skinWeights.influences,
                jointCount: source.skinWeights.jointCount,
              });
              this._owned.push(skinWeights);
            }

            const material =
              source.materialIndex === undefined ? this.defaultMaterial : (this.materials[source.materialIndex] ?? this.defaultMaterial);

            return Object.freeze({
              geometry,
              material,
              materialIndex: source.materialIndex,
              skinWeights,
              hasNormals: source.hasNormals,
              hasTangents: source.hasTangents,
              hasUv0: source.hasUv0,
              hasUv1: source.hasUv1,
              hasColors: source.hasColors,
            });
          });

          return Object.freeze({
            name: mesh.name,
            primitives: Object.freeze(primitives),
          });
        }),
      );

      this.animations = Object.freeze(
        normalized.animations.map(
          clip =>
            new AnimationClip3D({
              name: clip.name,
              duration: clip.duration,
              channels: clip.channels,
            }),
        ),
      );
    } catch (error) {
      try {
        this.destroy();
      } catch {
        // Attempt every cleanup step while preserving the original failure.
      }

      throw error;
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Create an independent Node3D instance sharing geometry, materials, skeleton definitions and animation clips. */
  public instantiate(options: FbxInstantiateOptions = {}): FbxInstance<Schema> {
    if (this._destroyed) {
      throw new Error('Cannot instantiate a destroyed FBX model.');
    }

    return new FbxInstance(this, options);
  }

  /** @internal */
  public _trackInstance(instance: FbxInstance<Schema>): void {
    if (this._destroyed) {
      throw new Error('Cannot instantiate a destroyed FBX model.');
    }

    this._release ??= requireFbxValue(this._retain, 'model')(this);
    this._instances.add(instance);
  }

  /** @internal */
  public _releaseInstance(instance: FbxInstance<Schema>): void {
    if (this._instances.delete(instance) && this._instances.size === 0 && !this._destroyed) {
      this._releaseClaim();
    }
  }

  private _releaseClaim(): void {
    const release = this._release;
    this._release = undefined;
    release?.();
  }

  /** Resolve animation clip by numeric index or unambiguous authored name. */
  public animationIndex(animation: number | Schema['animations']): number {
    if (typeof animation === 'number') {
      if (!Number.isInteger(animation) || animation < 0 || animation >= this.animations.length) {
        return failFbx('animations', 'animation index is outside the model.');
      }

      return animation;
    }

    const matches = this.animations.flatMap((clip, index) => (clip.name === animation ? [index] : []));

    if (matches.length !== 1) {
      return failFbx(
        'animations',
        matches.length === 0 ? `unknown animation name "${animation}".` : `animation name "${animation}" is ambiguous; use its index.`,
      );
    }

    return requireFbxValue(matches[0], 'animations');
  }

  /** Shared mesh definition and primitive geometry/materials. Names must be unique. */
  public getMesh(mesh: number | Schema['meshes']): FbxMesh {
    return requireFbxValue(this.meshes[this._namedIndex(mesh, this.meshes, 'meshes')], 'meshes');
  }

  /** Shared authored material. Edits affect every instance; the omitted-material default is `defaultMaterial`. */
  public getMaterial(material: number | Schema['materials']): PbrMaterial3D {
    return requireFbxValue(this.materials[this._namedIndex(material, this.materialDefinitions, 'materials')], 'materials');
  }

  private _namedIndex(value: number | string, collection: ReadonlyArray<{ readonly name: string }>, path: string): number {
    if (this._destroyed) {
      throw new Error('Cannot read resources from a destroyed FBX model.');
    }

    if (typeof value === 'number') {
      if (!Number.isInteger(value) || value < 0 || value >= collection.length) {
        return failFbx(path, 'index is outside the model.');
      }

      return value;
    }

    const matches = collection.flatMap((entry, index) => (entry.name === value ? [index] : []));

    if (matches.length !== 1) {
      return failFbx(path, matches.length === 0 ? `unknown name "${value}".` : `name "${value}" is ambiguous; use its index.`);
    }

    return requireFbxValue(matches[0], path);
  }

  /** Permanently destroys this model and all live instances. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._retain = undefined;
    let first: unknown;

    for (const instance of this._instances) {
      try {
        instance.destroy();
      } catch (error) {
        first ??= error;
      }
    }

    for (let index = this._owned.length - 1; index >= 0; index--) {
      try {
        requireFbxValue(this._owned[index], 'destroy').destroy();
      } catch (error) {
        first ??= error;
      }
    }

    this._owned.length = 0;

    try {
      this._releaseClaim();
    } catch (error) {
      first ??= error;
    }

    if (first !== undefined) {
      throw first instanceof Error ? first : new Error('FBX cleanup failed.', { cause: first });
    }
  }
}
