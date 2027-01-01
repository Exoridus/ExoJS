import type { AnimationClip3D } from '#animation/3d/AnimationClip3D';
import { type MorphTargetData3D, MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { SkinWeights3D } from '#rendering/3d/deformation/SkinWeights3D';
import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import type { Texture } from '#rendering/texture/Texture';
import { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';

import type { GltfAccessor } from './GltfAccessor';
import type { GltfSkinDefinition } from './gltfAnimationData';
import { type DecodeBudget, fail, type GltfDiagnostic, requireGltfValue } from './gltfData';
import type {
  GltfCameraDefinition,
  GltfHierarchy,
  GltfMeshDefinition,
  GltfNodeDefinition,
  GltfPrimitiveDefinition,
  GltfSceneDefinition,
} from './gltfDocument';
import { GltfInstance, type GltfInstantiateOptions } from './GltfInstance';
import type { GltfLightDefinition } from './gltfLights';
import {
  createGltfMaterials,
  type GltfImageDefinition,
  type GltfMaterialData,
  type GltfMaterialDefinition,
  type GltfTextureDefinition,
} from './gltfMaterials';
import { createGltfGeometry } from './gltfMeshes';
import type { GltfAccessorMetadata, GltfPrimitiveMetadata, GltfSkinMetadata } from './gltfMetadata';
import type { GltfSchema } from './gltfSchema';

/** Connects drawable geometry and material to the source primitive, including any morph targets or skin weights. */
export interface GltfPrimitive {
  readonly geometry: Geometry3D;
  readonly material: PbrMaterial3D;
  /** Source component metadata remains inspectable; parser buffers are released after native construction. */
  readonly source: GltfPrimitiveMetadata;
  readonly morphTargets: MorphTargets3D | undefined;
  /** Shared weights are keyed by skin index because one glTF mesh may be used with several skins. */
  readonly skinWeights: ReadonlyMap<number, SkinWeights3D>;
}

/** Groups the imported primitives of one mesh with its default morph weights and target names. */
export interface GltfMesh {
  readonly name: string;
  readonly primitives: readonly GltfPrimitive[];
  readonly weights: readonly number[];
  readonly targetNames: readonly string[];
}

/** @internal */
export interface GltfModelData {
  readonly variants: readonly string[];
  readonly lights: readonly GltfLightDefinition[];
  readonly cameras: readonly GltfCameraDefinition[];
  readonly hierarchy: GltfHierarchy;
  readonly meshes: readonly GltfMeshDefinition[];
  readonly materials: GltfMaterialData;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly accessors: readonly GltfAccessor[];
  readonly skins: readonly GltfSkinDefinition[];
  readonly animations: readonly AnimationClip3D[];
  readonly diagnostics: readonly GltfDiagnostic[];
  readonly budget: DecodeBudget;
  readonly copyright: string;
  readonly generator: string;
  readonly retain: (resource: object) => () => void;
}

const remapDelta = (accessor: GltfAccessor, remap: Uint32Array | undefined, vertexCount: number, budget: DecodeBudget): Float32Array => {
  // The native morph resource takes an immutable copy of this temporary array.
  budget.add(vertexCount * 3 * 8, 'morph targets');
  const delta = new Float32Array(vertexCount * 3);

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const source = remap?.[vertex] ?? vertex;

    for (let axis = 0; axis < 3; axis++) {
      delta[vertex * 3 + axis] = accessor.get(source, axis);
    }
  }

  return delta;
};

const flatMorphNormals = (geometry: Geometry3D, position: Float32Array | undefined, budget: DecodeBudget): Float32Array => {
  budget.add(geometry.vertexCount * 3 * 8, 'generated morph normals');
  const normal = new Float32Array(geometry.vertexCount * 3);
  const displacement = (index: number): number => (position === undefined ? 0 : requireGltfValue(position[index]));
  const vertices = geometry.vertices;
  const stride = geometry.stride / 4;

  for (let vertex = 0; vertex < geometry.vertexCount; vertex += 3) {
    const a = vertex * stride;
    const b = a + stride;
    const c = b + stride;
    const delta = vertex * 3;
    const ax = requireGltfValue(vertices[a]) + displacement(delta);
    const ay = requireGltfValue(vertices[a + 1]) + displacement(delta + 1);
    const az = requireGltfValue(vertices[a + 2]) + displacement(delta + 2);
    const abx = requireGltfValue(vertices[b]) + displacement(delta + 3) - ax;
    const aby = requireGltfValue(vertices[b + 1]) + displacement(delta + 4) - ay;
    const abz = requireGltfValue(vertices[b + 2]) + displacement(delta + 5) - az;
    const acx = requireGltfValue(vertices[c]) + displacement(delta + 6) - ax;
    const acy = requireGltfValue(vertices[c + 1]) + displacement(delta + 7) - ay;
    const acz = requireGltfValue(vertices[c + 2]) + displacement(delta + 8) - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);

    for (let corner = 0; corner < 3; corner++) {
      const base = (vertex + corner) * stride + 3;
      const offset = delta + corner * 3;
      normal[offset] = (length === 0 ? 0 : nx / length) - requireGltfValue(vertices[base]);
      normal[offset + 1] = (length === 0 ? 0 : ny / length) - requireGltfValue(vertices[base + 1]);
      normal[offset + 2] = (length === 0 ? 1 : nz / length) - requireGltfValue(vertices[base + 2]);
    }
  }

  return normal;
};

const primitiveSkin = (
  source: GltfPrimitiveDefinition,
  remap: Uint32Array | undefined,
  vertexCount: number,
  jointCount: number,
  budget: DecodeBudget,
): SkinWeights3D => {
  const influences = source.attributes.JOINTS_1 === undefined ? 4 : 8;
  budget.add(vertexCount * influences * 12 + jointCount * 48, 'skin weights');
  const joints = new Uint16Array(vertexCount * influences);
  const weights = new Float32Array(vertexCount * influences);

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const sourceVertex = remap?.[vertex] ?? vertex;

    for (let influence = 0; influence < influences; influence++) {
      const set = Math.floor(influence / 4);
      joints[vertex * influences + influence] = requireGltfValue(source.attributes[`JOINTS_${set}`]).getRaw(sourceVertex, influence % 4);
      weights[vertex * influences + influence] = requireGltfValue(source.attributes[`WEIGHTS_${set}`]).get(sourceVertex, influence % 4);
    }
  }

  return new SkinWeights3D({ joints, weights, influences, jointCount });
};

/**
 * Reusable native glTF resource. Definitions and animation sources are immutable;
 * native geometry/material resources are shared and may be edited deliberately.
 * Live instances keep the model and its dependencies resident. Destroy each
 * instance when finished with it.
 */
export class GltfModel<Schema extends GltfSchema = GltfSchema> {
  /** Authored variant names in source order. Use indices for duplicate names. */
  public readonly variants: readonly string[];
  public readonly lights: readonly GltfLightDefinition[];
  /** @internal */
  public readonly _instanceTransforms: ReadonlyMap<number, Float32Array>;
  public readonly cameras: readonly GltfCameraDefinition[];
  public readonly nodes: readonly GltfNodeDefinition[];
  public readonly scenes: readonly GltfSceneDefinition[];
  public readonly defaultScene: number | undefined;
  public readonly meshes: readonly GltfMesh[];
  public readonly materials: readonly PbrMaterial3D[];
  public readonly defaultMaterial: PbrMaterial3D;
  public readonly materialDefinitions: readonly GltfMaterialDefinition[];
  public readonly textureDefinitions: readonly GltfTextureDefinition[];
  public readonly imageDefinitions: readonly GltfImageDefinition[];
  public readonly textures: readonly Texture[];
  public readonly accessors: readonly GltfAccessorMetadata[];
  public readonly skins: readonly SkeletonDefinition3D[];
  public readonly skinDefinitions: readonly GltfSkinMetadata[];
  public readonly animations: readonly AnimationClip3D[];
  public readonly diagnostics: readonly GltfDiagnostic[];
  public readonly copyright: string;
  public readonly generator: string;
  private readonly _owned: Array<{ destroy(): void }> = [];
  private readonly _instances = new Set<GltfInstance<Schema>>();
  private _retain: GltfModelData['retain'] | undefined;
  private _release: (() => void) | undefined;
  private _destroyed = false;

  /** Construct through GltfAssetType and the native Loader. @internal */
  public constructor(data: GltfModelData) {
    this._retain = data.retain;
    this.lights = data.lights;
    this.variants = data.variants;
    this._instanceTransforms = data.hierarchy.transforms;
    this.cameras = data.cameras;
    this.nodes = data.hierarchy.nodes;
    this.scenes = data.hierarchy.scenes;
    this.defaultScene = data.hierarchy.defaultScene;
    this.materialDefinitions = data.materials.definitions;
    this.textureDefinitions = data.materials.textures;
    this.imageDefinitions = data.materials.images;
    this.textures = Object.freeze([...new Set(data.textures.values())]);
    const metadata = new Map<GltfAccessor, GltfAccessorMetadata>();

    for (const accessor of data.accessors) {
      metadata.set(
        accessor,
        Object.freeze({
          count: accessor.count,
          components: accessor.components,
          type: accessor.type,
          layout: accessor.layout,
          min: accessor.min,
          max: accessor.max,
        }),
      );
    }

    this.accessors = Object.freeze([...metadata.values()]);
    this.skinDefinitions = Object.freeze(
      data.skins.map(skin => Object.freeze({ name: skin.name, joints: skin.joints, skeleton: skin.skeleton })),
    );
    this.animations = data.animations;
    this.diagnostics = Object.freeze([...data.diagnostics]);
    this.copyright = data.copyright;
    this.generator = data.generator;

    try {
      const materials = createGltfMaterials(data.materials, data.textures);
      this._owned.push(...materials);
      this.defaultMaterial = requireGltfValue(materials.at(-1));
      this.materials = Object.freeze(materials.slice(0, -1));
      this.skins = Object.freeze(
        data.skins.map(source => {
          const skin = new SkeletonDefinition3D({
            name: source.name,
            joints: source.joints,
            ...(source.inverseBindMatrices === undefined ? {} : { inverseBindMatrices: source.inverseBindMatrices }),
          });
          this._owned.push(skin);

          return skin;
        }),
      );
      this.meshes = Object.freeze(
        data.meshes.map((mesh, meshIndex): GltfMesh => {
          const skinIndices = new Set(
            this.nodes.filter(node => node.mesh === meshIndex && node.skin !== undefined).map(node => requireGltfValue(node.skin)),
          );
          const primitives = mesh.primitives.map((source, primitiveIndex): GltfPrimitive => {
            const label = `${mesh.name || `mesh-${meshIndex}`}/primitive-${primitiveIndex}`;
            const { geometry, remap } = createGltfGeometry(source, data.budget, label);
            this._owned.push(geometry);
            let morphTargets: MorphTargets3D | undefined;

            if (source.targets.length > 0) {
              const targets = source.targets.map(target => {
                const output: { position?: Float32Array; normal?: Float32Array; tangent?: Float32Array } = {};

                for (const [semantic, field] of [
                  ['POSITION', 'position'],
                  ['NORMAL', 'normal'],
                  ['TANGENT', 'tangent'],
                ] as const) {
                  if (target[semantic] !== undefined && (semantic !== 'TANGENT' || source.attributes.NORMAL !== undefined)) {
                    output[field] = remapDelta(target[semantic], remap, geometry.vertexCount, data.budget);
                  }
                }

                if (source.attributes.NORMAL === undefined) {
                  output.normal = flatMorphNormals(geometry, output.position, data.budget);
                }

                return output satisfies MorphTargetData3D;
              });
              morphTargets = new MorphTargets3D(geometry.vertexCount, targets);
              this._owned.push(morphTargets);
            }

            const skinWeights = new Map<number, SkinWeights3D>();

            for (const skinIndex of skinIndices) {
              const skin = primitiveSkin(
                source,
                remap,
                geometry.vertexCount,
                requireGltfValue(this.skins[skinIndex]).jointCount,
                data.budget,
              );
              skinWeights.set(skinIndex, skin);
              this._owned.push(skin);
            }

            return Object.freeze({
              geometry,
              material: source.material === undefined ? this.defaultMaterial : requireGltfValue(this.materials[source.material]),
              source: Object.freeze({
                attributes: Object.freeze(
                  Object.fromEntries(
                    Object.entries(source.attributes).map(([semantic, accessor]) => [semantic, requireGltfValue(metadata.get(accessor))]),
                  ),
                ),
                indices: source.indices === undefined ? undefined : requireGltfValue(metadata.get(source.indices)),
                variantMaterials: source.variantMaterials,
                material: source.material,
                mode: source.mode,
                targets: Object.freeze(
                  source.targets.map(target =>
                    Object.freeze(
                      Object.fromEntries(
                        Object.entries(target).map(([semantic, accessor]) => [semantic, requireGltfValue(metadata.get(accessor))]),
                      ),
                    ),
                  ),
                ),
              }),
              morphTargets,
              skinWeights,
            });
          });

          return Object.freeze({
            name: mesh.name,
            primitives: Object.freeze(primitives),
            weights: mesh.weights,
            targetNames: mesh.targetNames,
          });
        }),
      );
    } catch (error) {
      try {
        this.destroy();
      } catch {
        // Every acquired native resource is attempted; preserve the construction error.
      }

      throw error;
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Independent native nodes, skeleton poses, morph weights and animation controller over shared resources. */
  public instantiate(options: GltfInstantiateOptions<Schema> = {}): GltfInstance<Schema> {
    if (this._destroyed) {
      throw new Error('Cannot instantiate a destroyed glTF model.');
    }

    return new GltfInstance(this, options);
  }

  /** @internal */
  public _trackInstance(instance: GltfInstance<Schema>): void {
    if (this._destroyed) {
      throw new Error('Cannot instantiate a destroyed glTF model.');
    }

    this._release ??= requireGltfValue(this._retain)(this);
    this._instances.add(instance);
  }

  /** @internal */
  public _releaseInstance(instance: GltfInstance<Schema>): void {
    if (this._instances.delete(instance) && this._instances.size === 0 && !this._destroyed) {
      this._releaseClaim();
    }
  }

  private _releaseClaim(): void {
    const release = this._release;
    this._release = undefined;
    release?.();
  }

  /** Names are preserved, not made unique. Use a numeric index when a source has duplicate names. */
  public animationIndex(animation: number | Schema['animations']): number {
    if (typeof animation === 'number') {
      if (!Number.isInteger(animation) || animation < 0 || animation >= this.animations.length) {
        return fail('animations', 'animation index is outside the model.');
      }

      return animation;
    }

    const indices = this.animations.flatMap((clip, index) => (clip.name === animation ? [index] : []));

    if (indices.length !== 1) {
      return fail(
        'animations',
        indices.length === 0 ? `unknown animation name ${animation}.` : `animation name ${animation} is ambiguous; use its index.`,
      );
    }

    return requireGltfValue(indices[0]);
  }

  /** Shared mesh definition and primitive geometry/materials. Names must be unique. */
  public getMesh(mesh: number | Schema['meshes']): GltfMesh {
    return requireGltfValue(this.meshes[this._namedIndex(mesh, this.meshes, 'meshes')]);
  }

  /** Shared authored material. Edits affect every instance; the omitted-material default is defaultMaterial. */
  public getMaterial(material: number | Schema['materials']): PbrMaterial3D {
    return requireGltfValue(this.materials[this._namedIndex(material, this.materialDefinitions, 'materials')]);
  }

  private _namedIndex(value: number | string, collection: ReadonlyArray<{ readonly name: string }>, path: string): number {
    if (this._destroyed) {
      throw new Error('Cannot read resources from a destroyed glTF model.');
    }

    if (typeof value === 'number') {
      if (!Number.isInteger(value) || value < 0 || value >= collection.length) {
        return fail(path, 'index is outside the model.');
      }

      return value;
    }

    const matches = collection.flatMap((entry, index) => (entry.name === value ? [index] : []));

    if (matches.length !== 1) {
      return fail(path, matches.length === 0 ? `unknown name ${value}.` : `name ${value} is ambiguous; use its index.`);
    }

    return requireGltfValue(matches[0]);
  }

  /** Permanently destroys this model and its live instances. */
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
        requireGltfValue(this._owned[index]).destroy();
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
      throw first instanceof Error ? first : new Error('glTF cleanup failed.', { cause: first });
    }
  }
}
