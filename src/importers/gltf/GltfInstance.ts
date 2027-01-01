import { createModelAnimationController3D } from '#animation/3d/createModelAnimationController3D';
import { ModelAnimationTarget3D } from '#animation/3d/ModelAnimationTarget3D';
import type { AnimationController, AnimationParameters, AnimationPlayOptions, AnimationStateOptions } from '#animation/AnimationController';
import type { AnimationPlayback } from '#animation/AnimationPlayback';
import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Quaternion } from '#math/Quaternion';
import { Vector3 } from '#math/Vector3';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import type { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';

import { fail, requireGltfValue } from './gltfData';
import { bindGltfLights, createGltfLights, type GltfLightInstance } from './gltfLights';
import type { GltfModel, GltfPrimitive } from './GltfModel';
import type { GltfSchema } from './gltfSchema';

/** Selects the scene to instantiate and configures its animation clock, looping and environment. */
export interface GltfInstantiateOptions<Schema extends GltfSchema = GltfSchema> {
  /** Source scene index or unique name. Defaults to glTF.scene, then the first scene. A scene-less asset creates an empty root. */
  readonly scene?: number | Schema['scenes'];
  readonly name?: string | null;
  readonly clock?: 'frame' | 'fixed';
  /** Loop all default controller states through the native state options. Default false, because glTF declares no looping policy. */
  readonly loop?: boolean;
  /** Attach selected scene lights for this instance's lifetime. Omit for manual lighting. */
  readonly environment?: SpatialEnvironment;
}

const readTransform = (data: Float32Array, index: number, target: { position: Vector3; rotation: Quaternion; scale: Vector3 }): void => {
  const offset = index * 10;
  target.position.set(requireGltfValue(data[offset]), requireGltfValue(data[offset + 1]), requireGltfValue(data[offset + 2]));
  target.rotation.set(
    requireGltfValue(data[offset + 3]),
    requireGltfValue(data[offset + 4]),
    requireGltfValue(data[offset + 5]),
    requireGltfValue(data[offset + 6]),
  );
  target.scale.set(requireGltfValue(data[offset + 7]), requireGltfValue(data[offset + 8]), requireGltfValue(data[offset + 9]));
};

const sceneIndex = (model: GltfModel, requested: number | string | undefined): number | undefined => {
  if (requested === undefined) {
    return model.defaultScene ?? (model.scenes.length === 0 ? undefined : 0);
  }

  if (typeof requested === 'number') {
    if (!Number.isInteger(requested) || requested < 0 || requested >= model.scenes.length) {
      return fail('scenes', 'scene index is outside the model.');
    }

    return requested;
  }

  const found = model.scenes.flatMap((scene, index) => (scene.name === requested ? [index] : []));

  if (found.length !== 1) {
    return fail('scenes', found.length === 0 ? `unknown scene name ${requested}.` : `scene name ${requested} is ambiguous; use its index.`);
  }

  return requireGltfValue(found[0]);
};

const attachAnimator = (host: Node3D, controller: AnimationController): void => {
  host.addComponent(controller);
};

/**
 * One model instance, itself an ordinary native Node3D. Its controller is an
 * attached native component, advanced by the existing scene animation lifecycle.
 * Destroying the instance releases its controller, poses and primitive nodes,
 * including nodes detached by the caller, and releases its model ownership.
 */
export class GltfInstance<Schema extends GltfSchema = GltfSchema> extends Node3D {
  public readonly nodes: readonly Node3D[];
  /** One native batch per rigid instanced primitive. */
  public readonly instancedMeshes: readonly InstancedMesh3D[];
  public readonly lights: readonly GltfLightInstance[];
  /** Ordinary and deformed meshes, including individual morph fallback copies. */
  public readonly meshes: readonly Mesh3D[];
  public readonly skeletons: readonly SkeletonPose3D[];
  public readonly morphWeights: ReadonlyMap<number, MorphWeights3D>;
  public readonly animationTarget: ModelAnimationTarget3D;
  public readonly animator: AnimationController | undefined;
  public readonly sceneIndex: number | undefined;
  private readonly _owned: Array<{ destroy(): void }> = [];
  private readonly _primitiveNodes = new Map<number, readonly Mesh3D[]>();
  private readonly _batches = new Map<number, InstancedMesh3D[]>();
  private readonly _bindings: Array<{ primitive: GltfPrimitive; target: Mesh3D | InstancedMesh3D }> = [];
  private _variant: number | null = null;
  private _released = false;

  /** Prefer model.instantiate(). @internal */
  public constructor(
    public readonly model: GltfModel<Schema>,
    options: GltfInstantiateOptions<Schema> = {},
  ) {
    super(options.name ?? null);
    this.sceneIndex = sceneIndex(model, options.scene);
    const nodes: Node3D[] = [];
    const meshes: Mesh3D[] = [];
    const skeletons: SkeletonPose3D[] = [];
    const morphWeights = new Map<number, MorphWeights3D>();
    this.nodes = nodes;
    this.meshes = meshes;
    const batches: InstancedMesh3D[] = [];
    this.instancedMeshes = batches;
    this.skeletons = skeletons;
    this.morphWeights = morphWeights;

    try {
      model._trackInstance(this);

      for (const definition of model.nodes) {
        const node = new Node3D(definition.name || null);
        this._owned.push(node);
        node.position.set(...definition.translation);
        node.rotation.set(...definition.rotation).normalize();
        node.scale.set(...definition.scale);
        nodes.push(node);
      }

      for (const [index, definition] of model.nodes.entries()) {
        for (const child of definition.children) {
          requireGltfValue(nodes[index]).addChild(requireGltfValue(nodes[child]));
        }
      }

      if (this.sceneIndex !== undefined) {
        for (const root of requireGltfValue(model.scenes[this.sceneIndex]).nodes) {
          this.addChild(requireGltfValue(nodes[root]));
        }
      }

      for (const definition of model.skins) {
        const pose = new SkeletonPose3D(definition, nodes);
        skeletons.push(pose);
        this._owned.push(pose);
      }

      this.lights = createGltfLights(this, nodes, model.nodes, model.lights);

      if (options.environment !== undefined && this.lights.length > 0) {
        this._owned.push(bindGltfLights(options.environment, this.lights));
      }

      this._createMeshNodes(nodes, meshes, skeletons, morphWeights, batches);
      Object.freeze(batches);

      this.animationTarget = new ModelAnimationTarget3D(nodes, morphWeights, options.clock ?? 'frame');
      this._owned.push(this.animationTarget);
      const states: Record<string, AnimationStateOptions<AnimationParameters, string>> = Object.create(null) as Record<
        string,
        AnimationStateOptions<AnimationParameters, string>
      >;

      for (const [index, animation] of model.animations.entries()) {
        states[String(index)] = { clip: animation, loop: options.loop ?? animation.loop };
      }

      this.animator =
        model.animations.length === 0
          ? undefined
          : createModelAnimationController3D({ target: this.animationTarget, states, initial: null });

      if (this.animator !== undefined) {
        this._owned.push(this.animator);
        attachAnimator(this, this.animator);
      }

      Object.freeze(nodes);
      Object.freeze(meshes);
      Object.freeze(skeletons);
    } catch (error) {
      try {
        this.destroy();
      } catch {
        // Preserve the original construction failure after every cleanup step.
      }

      throw error;
    }
  }

  private _createBatches(
    nodeIndex: number,
    parent: Node3D,
    label: string | null,
    primitives: readonly GltfPrimitive[],
    transforms: Float32Array,
    batches: InstancedMesh3D[],
  ): void {
    const nodeBatches: InstancedMesh3D[] = [];
    this._batches.set(nodeIndex, nodeBatches);
    const init = { position: new Vector3(), rotation: new Quaternion(), scale: new Vector3() };
    const count = transforms.length / 10;

    for (const primitive of primitives) {
      const batch = new InstancedMesh3D(primitive.geometry, primitive.material, { initialCapacity: count });
      this._owned.push(batch);
      batch.name = label;

      for (let index = 0; index < count; index++) {
        readTransform(transforms, index, init);
        batch.add(init);
      }

      this._bindPrimitive(primitive, batch);
      nodeBatches.push(batch);
      batches.push(batch);
      parent.addChild(batch);
    }
  }

  private _createMeshNodes(
    nodes: readonly Node3D[],
    meshes: Mesh3D[],
    skeletons: readonly SkeletonPose3D[],
    morphWeights: Map<number, MorphWeights3D>,
    batches: InstancedMesh3D[],
  ): void {
    const model = this.model;

    for (const [nodeIndex, definition] of model.nodes.entries()) {
      if (definition.mesh === undefined) {
        continue;
      }

      const mesh = requireGltfValue(model.meshes[definition.mesh]);
      const transforms = model._instanceTransforms.get(nodeIndex);
      const parent = requireGltfValue(nodes[nodeIndex]);
      const label = mesh.name || definition.name || null;

      if (transforms !== undefined && mesh.weights.length === 0) {
        this._createBatches(nodeIndex, parent, label, mesh.primitives, transforms, batches);
        continue;
      }

      this._createIndividualMeshes(nodeIndex, parent, label, meshes, skeletons, morphWeights);
    }
  }

  private _createIndividualMeshes(
    nodeIndex: number,
    parent: Node3D,
    label: string | null,
    meshes: Mesh3D[],
    skeletons: readonly SkeletonPose3D[],
    morphWeights: Map<number, MorphWeights3D>,
  ): void {
    const definition = requireGltfValue(this.model.nodes[nodeIndex]);
    const mesh = requireGltfValue(this.model.meshes[requireGltfValue(definition.mesh)]);
    const transforms = this.model._instanceTransforms.get(nodeIndex);
    const primitiveNodes: Mesh3D[] = [];
    this._primitiveNodes.set(nodeIndex, primitiveNodes);
    let weights: MorphWeights3D | undefined;

    if (mesh.weights.length > 0) {
      weights = new MorphWeights3D(mesh.weights.length, definition.weights ?? mesh.weights);
      morphWeights.set(nodeIndex, weights);
      this._owned.push(weights);
    }

    for (const primitive of mesh.primitives) {
      const skin =
        definition.skin === undefined
          ? undefined
          : {
              pose: requireGltfValue(skeletons[definition.skin]),
              weights: requireGltfValue(primitive.skinWeights.get(definition.skin)),
            };
      const morph =
        primitive.morphTargets === undefined || weights === undefined ? undefined : { targets: primitive.morphTargets, weights };

      const count = definition.instanceCount ?? 1;

      for (let copy = 0; copy < count; copy++) {
        const renderable =
          skin === undefined && morph === undefined
            ? new Mesh3D(primitive.geometry, primitive.material)
            : new DeformedMesh3D(primitive.geometry, primitive.material, {
                ...(skin === undefined ? {} : { skin }),
                ...(morph === undefined ? {} : { morph }),
              });
        renderable.name = label;
        this._owned.push(renderable);
        meshes.push(renderable);
        this._bindPrimitive(primitive, renderable);

        if (transforms !== undefined) {
          readTransform(transforms, copy, renderable);
        }

        if (copy === 0) {
          primitiveNodes.push(renderable);
        }

        parent.addChild(renderable);
      }
    }

    Object.freeze(primitiveNodes);
  }

  private _bindPrimitive(primitive: GltfPrimitive, target: Mesh3D | InstancedMesh3D): void {
    if (Object.keys(primitive.source.variantMaterials).length > 0) {
      this._bindings.push({ primitive, target });
    }
  }

  /** Source variant index, or null for the authored defaults. */
  public get selectedVariant(): number | null {
    return this._variant;
  }

  /** Select by source index or unique name. Unmapped choices restore the authored material. */
  public selectVariant(variant: number | string): this {
    const names = this.model.variants;
    const index = typeof variant === 'number' ? variant : names.indexOf(variant);

    if (!Number.isInteger(index) || index < 0 || index >= names.length) {
      return fail('variants', 'unknown material variant.');
    }

    if (typeof variant === 'string' && names.lastIndexOf(variant) !== index) {
      return fail('variants', 'ambiguous variant name; use its index.');
    }

    return this._applyVariant(index);
  }

  /** Restore authored defaults without altering shared materials or other model instances. */
  public resetVariant(): this {
    return this._applyVariant(null);
  }

  private _applyVariant(index: number | null): this {
    if (this.destroyed || this.model.destroyed) {
      throw new Error('Cannot change variants of a destroyed instance.');
    }

    // Validate all affected resources before changing any visible binding.
    const materials = this._bindings.map(({ primitive, target }) => {
      const mapped = index === null ? undefined : primitive.source.variantMaterials[index];
      const material = mapped === undefined ? primitive.material : this.model.getMaterial(mapped);

      if (target.destroyed || material.destroyed) {
        throw new Error('Cannot bind a destroyed primitive or material.');
      }

      return material;
    });

    for (const [i, binding] of this._bindings.entries()) {
      binding.target.material = requireGltfValue(materials[i]);
    }

    this._variant = index;

    return this;
  }

  /** Return the native rigid population for a node and primitive. Slots follow source accessor order. */
  public getInstancedMesh(node: number | Schema['nodes'], primitive = 0): InstancedMesh3D {
    const index = this.nodes.indexOf(this.getNode(node));
    const batch = Number.isInteger(primitive) && primitive >= 0 ? this._batches.get(index)?.[primitive] : undefined;

    return batch ?? fail(`nodes[${index}].mesh`, 'node has no instanced primitive at the requested index.');
  }

  /** Play an authored clip by index or unique name through the native controller. Clips do not auto-start. */
  public playAnimation(animation: number | Schema['animations'], options: AnimationPlayOptions = {}): AnimationPlayback {
    if (this.destroyed || this.model.destroyed) {
      throw new Error('Cannot animate a destroyed glTF instance or model.');
    }

    if (this.animator === undefined) {
      return fail('animations', 'this model contains no animation clips.');
    }

    return this.animator.play(String(this.model.animationIndex(animation)), options);
  }

  /** Source indices are stable; duplicate authored names require an explicit index. */
  public getNode(node: number | Schema['nodes']): Node3D {
    if (this.destroyed) {
      throw new Error('Cannot read nodes from a destroyed glTF instance.');
    }

    if (typeof node === 'number') {
      const result = Number.isInteger(node) ? this.nodes[node] : undefined;

      if (result === undefined) {
        return fail('nodes', 'node index is outside the model.');
      }

      return result;
    }

    const matches = this.nodes.filter(candidate => candidate.name === node);

    if (matches.length !== 1) {
      return fail('nodes', matches.length === 0 ? `unknown node name ${node}.` : `node name ${node} is ambiguous; use its index.`);
    }

    return requireGltfValue(matches[0]);
  }

  /** A primitive renderable belonging to an authored node; the node index is stable across instances. */
  public getMesh(node: number | Schema['nodes'], primitive = 0): Mesh3D {
    const index = this.nodes.indexOf(this.getNode(node));
    const mesh = Number.isInteger(primitive) && primitive >= 0 ? this._primitiveNodes.get(index)?.[primitive] : undefined;

    return mesh ?? fail(`nodes[${index}].mesh`, 'node has no primitive at the requested index.');
  }

  /** Material resources are deliberately shared across instances. */
  public getMaterial(material: number | Schema['materials']): PbrMaterial3D {
    if (this.destroyed) {
      throw new Error('Cannot read resources from a destroyed glTF instance.');
    }

    return this.model.getMaterial(material);
  }

  /** Update one node's morph state through native invalidation. Authored target names come from mesh.extras.targetNames. */
  public setMorphWeight(node: number | Schema['nodes'], target: number | Schema['morphTargets'], value: number): this {
    const index = this.nodes.indexOf(this.getNode(node));
    const weights = this.morphWeights.get(index) ?? fail(`nodes[${index}].weights`, 'node has no morph targets.');
    let targetIndex: number;

    if (typeof target === 'number') {
      targetIndex = target;
    } else {
      const mesh = requireGltfValue(this.model.meshes[requireGltfValue(requireGltfValue(this.model.nodes[index]).mesh)]);
      const matches = mesh.targetNames.flatMap((name, candidate) => (name === target ? [candidate] : []));

      if (matches.length !== 1) {
        return fail(
          `nodes[${index}].weights`,
          matches.length === 0 ? `unknown morph target ${target}.` : 'morph target name is ambiguous; use its index.',
        );
      }

      targetIndex = requireGltfValue(matches[0]);
    }

    weights.set(targetIndex, value);

    return this;
  }

  /** Attach an ordinary node to an authored node or joint. It follows native hierarchy transforms and destruction. */
  public attach<T extends Node3D>(node: number | Schema['nodes'], child: T): T {
    this.getNode(node).addChild(child);

    return child;
  }

  public override destroy(): void {
    if (this._released) {
      return;
    }

    this._released = true;
    let first: unknown;

    // Controller before its target, primitive bindings before their poses/weights.
    for (let index = this._owned.length - 1; index >= 0; index--) {
      try {
        requireGltfValue(this._owned[index]).destroy();
      } catch (error) {
        first ??= error;
      }
    }

    this._owned.length = 0;
    this._primitiveNodes.clear();
    this._batches.clear();
    this._bindings.length = 0;

    try {
      super.destroy();
    } catch (error) {
      first ??= error;
    }

    try {
      this.model._releaseInstance(this);
    } catch (error) {
      first ??= error;
    }

    if (first !== undefined) {
      throw first instanceof Error ? first : new Error('glTF cleanup failed.', { cause: first });
    }
  }
}
