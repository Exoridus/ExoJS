import { createModelAnimationController3D } from '#animation/3d/createModelAnimationController3D';
import { ModelAnimationTarget3D } from '#animation/3d/ModelAnimationTarget3D';
import type { AnimationController, AnimationParameters, AnimationPlayOptions, AnimationStateOptions } from '#animation/AnimationController';
import type { AnimationPlayback } from '#animation/AnimationPlayback';
import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import type { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import type { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';

import { failFbx, requireFbxValue } from './fbxLimits';
import type { FbxModel } from './FbxModel';
import type { FbxSchema } from './fbxSchema';

export interface FbxInstantiateOptions {
  readonly name?: string | null;
  readonly clock?: 'frame' | 'fixed';
  /** Loop all default controller states through the native state options. Defaults to false. */
  readonly loop?: boolean;
}

const attachAnimator = (host: Node3D, controller: AnimationController): void => {
  host.addComponent(controller);
};

/**
 * One FBX model instance, itself an ordinary native `Node3D`. Its controller
 * participates in the existing scene animation lifecycle and its skeletons use
 * native `SkeletonPose3D` and `DeformedMesh3D`.
 */
export class FbxInstance<Schema extends FbxSchema = FbxSchema> extends Node3D {
  public readonly nodes: readonly Node3D[];
  public readonly meshes: readonly Mesh3D[];
  public readonly skeletons: readonly SkeletonPose3D[];
  public readonly animationTarget: ModelAnimationTarget3D;
  public readonly animator: AnimationController | undefined;
  private readonly _owned: Array<{ destroy(): void }> = [];
  private readonly _primitiveNodes = new Map<number, readonly Mesh3D[]>();
  private _released = false;

  /** Prefer `model.instantiate()`. @internal */
  public constructor(
    public readonly model: FbxModel<Schema>,
    options: FbxInstantiateOptions = {},
  ) {
    super(options.name ?? null);
    const nodes: Node3D[] = [];
    const meshes: Mesh3D[] = [];
    const skeletons: SkeletonPose3D[] = [];
    this.nodes = nodes;
    this.meshes = meshes;
    this.skeletons = skeletons;

    try {
      model._trackInstance(this);
      this._buildHierarchy(nodes);
      this._buildSkeletons(nodes, skeletons);
      this._buildMeshes(nodes, meshes, skeletons);

      this.animationTarget = new ModelAnimationTarget3D(nodes, new Map<number, MorphWeights3D>(), options.clock ?? 'frame');
      this._owned.push(this.animationTarget);
      this.animator = this._buildAnimator(options.loop);

      Object.freeze(nodes);
      Object.freeze(meshes);
      Object.freeze(skeletons);
    } catch (error) {
      try {
        this.destroy();
      } catch {
        // Preserve original construction failure after cleanup.
      }

      throw error;
    }
  }

  private _buildHierarchy(nodes: Node3D[]): void {
    for (const definition of this.model.nodes) {
      const node = new Node3D(definition.name || null);
      this._owned.push(node);
      node.position.set(...definition.translation);
      node.rotation.set(...definition.rotation).normalize();
      node.scale.set(...definition.scale);
      nodes.push(node);
    }

    for (const [index, definition] of this.model.nodes.entries()) {
      for (const child of definition.children) {
        requireFbxValue(nodes[index], 'nodes').addChild(requireFbxValue(nodes[child], 'nodes'));
      }
    }

    for (const root of this.model.rootNodes) {
      this.addChild(requireFbxValue(nodes[root], 'rootNodes'));
    }
  }

  private _buildSkeletons(nodes: readonly Node3D[], skeletons: SkeletonPose3D[]): void {
    for (const definition of this.model.skins) {
      const pose = new SkeletonPose3D(definition, nodes);
      skeletons.push(pose);
      this._owned.push(pose);
    }
  }

  private _buildMeshes(nodes: readonly Node3D[], meshes: Mesh3D[], skeletons: readonly SkeletonPose3D[]): void {
    for (const [nodeIndex, definition] of this.model.nodes.entries()) {
      if (definition.meshIndex === undefined) {
        continue;
      }

      const mesh = requireFbxValue(this.model.meshes[definition.meshIndex], 'meshes');
      const parent = requireFbxValue(nodes[nodeIndex], 'nodes');
      const label = mesh.name || definition.name || null;
      const primitiveNodes: Mesh3D[] = [];
      this._primitiveNodes.set(nodeIndex, primitiveNodes);

      for (const primitive of mesh.primitives) {
        const skin =
          definition.skinIndex === undefined || primitive.skinWeights === undefined
            ? undefined
            : {
                pose: requireFbxValue(skeletons[definition.skinIndex], 'skeletons'),
                weights: primitive.skinWeights,
              };
        const renderable =
          skin === undefined
            ? new Mesh3D(primitive.geometry, primitive.material)
            : new DeformedMesh3D(primitive.geometry, primitive.material, { skin });
        renderable.name = label;
        this._owned.push(renderable);
        meshes.push(renderable);
        primitiveNodes.push(renderable);
        parent.addChild(renderable);
      }

      Object.freeze(primitiveNodes);
    }
  }

  private _buildAnimator(loop: boolean | undefined): AnimationController | undefined {
    if (this.model.animations.length === 0) {
      return undefined;
    }

    const states: Record<string, AnimationStateOptions<AnimationParameters, string>> = Object.create(null) as Record<
      string,
      AnimationStateOptions<AnimationParameters, string>
    >;

    for (const [index, animation] of this.model.animations.entries()) {
      states[String(index)] = { clip: animation, loop: loop ?? animation.loop };
    }

    const controller = createModelAnimationController3D({ target: this.animationTarget, states, initial: null });
    this._owned.push(controller);
    attachAnimator(this, controller);

    return controller;
  }

  /** Play an authored clip by index or unique name through the native controller. */
  public playAnimation(animation: number | Schema['animations'], options: AnimationPlayOptions = {}): AnimationPlayback {
    if (this.destroyed || this.model.destroyed) {
      throw new Error('Cannot animate a destroyed FBX instance or model.');
    }

    if (this.animator === undefined) {
      return failFbx('animations', 'this model contains no animation clips.');
    }

    return this.animator.play(String(this.model.animationIndex(animation)), options);
  }

  /** Look up a transform node by index or unambiguous authored name. */
  public getNode(node: number | Schema['nodes']): Node3D {
    if (this.destroyed) {
      throw new Error('Cannot read nodes from a destroyed FBX instance.');
    }

    if (typeof node === 'number') {
      const result = Number.isInteger(node) ? this.nodes[node] : undefined;

      if (result === undefined) {
        return failFbx('nodes', 'node index is outside the model.');
      }

      return result;
    }

    const matches = this.nodes.filter((candidate, index) => this.model.nodes[index]?.synthetic !== true && candidate.name === node);

    if (matches.length !== 1) {
      return failFbx('nodes', matches.length === 0 ? `unknown node name "${node}".` : `node name "${node}" is ambiguous; use its index.`);
    }

    return requireFbxValue(matches[0], 'nodes');
  }

  /** Look up one primitive renderable belonging to an authored node (resolving geometric offset wrappers automatically). */
  public getMesh(node: number | Schema['nodes'], primitive = 0): Mesh3D {
    const index = this.nodes.indexOf(this.getNode(node));
    let bucket = this._primitiveNodes.get(index);

    if (bucket === undefined) {
      // Unskinned meshes with a non-identity GeometricTransform are hosted on a synthetic child offset node.
      const definition = this.model.nodes[index];

      if (definition !== undefined) {
        for (const childIdx of definition.children) {
          if (this.model.nodes[childIdx]?.synthetic === true && this._primitiveNodes.has(childIdx)) {
            bucket = this._primitiveNodes.get(childIdx);
            break;
          }
        }
      }
    }

    const mesh = Number.isInteger(primitive) && primitive >= 0 ? bucket?.[primitive] : undefined;

    return mesh ?? failFbx(`nodes[${index}].mesh`, 'node has no primitive at the requested index.');
  }

  /** Shared authored material. */
  public getMaterial(material: number | Schema['materials']): PbrMaterial3D {
    if (this.destroyed) {
      throw new Error('Cannot read resources from a destroyed FBX instance.');
    }

    return this.model.getMaterial(material);
  }

  /** Attach an ordinary Node3D beneath an authored node or bone. */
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

    for (let index = this._owned.length - 1; index >= 0; index--) {
      try {
        requireFbxValue(this._owned[index], 'destroy').destroy();
      } catch (error) {
        first ??= error;
      }
    }

    this._owned.length = 0;
    this._primitiveNodes.clear();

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
      throw first instanceof Error ? first : new Error('FBX cleanup failed.', { cause: first });
    }
  }
}
