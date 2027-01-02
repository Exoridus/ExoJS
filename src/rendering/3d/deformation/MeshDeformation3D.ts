import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import type { Box3 } from '#math/Box3';
import { requireValue } from '#math/deformationData';
import type { Matrix4 } from '#math/Matrix4';
import { floatMaximum, floatMinimumNormal, growTransformed, sameElements, storageError, writeBounds } from '#math/skinningMath';
import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';

import type { MorphTargets3D } from './MorphTargets3D';
import type { MorphWeights3D } from './MorphWeights3D';
import type { SkinWeights3D } from './SkinWeights3D';

/** Connects the skeleton pose to the joint influences assigned to each mesh vertex. */
export interface MeshSkinBinding3D {
  readonly pose: SkeletonPose3D;
  readonly weights: SkinWeights3D;
}

/** Pairs vertex morph targets with the weight applied to each target. */
export interface MeshMorphBinding3D {
  readonly targets: MorphTargets3D;
  readonly weights: MorphWeights3D;
}

/** Selects skinning, morphing or both for a deformable mesh. */
export interface MeshDeformationOptions3D {
  readonly skin?: MeshSkinBinding3D;
  readonly morph?: MeshMorphBinding3D;
}

const floatUnitRoundoff = 2 ** -24;

const roundoffFactor = (operations: number): number => {
  const error = operations * floatUnitRoundoff;

  if (error >= 1) {
    throw new RangeError('Too many active morph targets to bound finite GPU arithmetic.');
  }

  return error / (1 - error);
};

/** Per-mesh palette and shared deformation bindings. Ordinary rendering never changes CPU vertex data. */
export class MeshDeformation3D {
  public readonly skin: MeshSkinBinding3D | null;
  public readonly morph: MeshMorphBinding3D | null;
  /** Mesh-local GPU palette: inverse(meshWorld) * jointWorld * inverseBind, sixteen floats per joint. */
  public readonly palette: Float32Array;
  public readonly onChanged = new Signal();
  public readonly onDestroy = new Signal();
  private readonly _lastMatrix = new Float64Array(16).fill(Number.NaN);
  private readonly _box = new Float64Array(6);
  private readonly _total = new Float64Array(6);
  private readonly _deltaBounds = new Float64Array(6);
  private readonly _deltaMagnitude = new Float64Array(3);
  private readonly _deltaStorageError = new Float64Array(3);
  private _morphOperations = 0;
  private readonly _releases: Array<() => void> = [];
  private _geometry: Geometry3D;
  private _poseVersion = -1;
  private _weightVersion = -1;
  private _geometryVersion = -1;
  private _version = 0;
  private _destroyed = false;
  private readonly _resourceChanged = (): void => dispatchResourceSignal(this.onChanged);

  public constructor(geometry: Geometry3D, options: MeshDeformationOptions3D) {
    this.skin = options.skin === undefined ? null : Object.freeze({ ...options.skin });
    this.morph = options.morph === undefined ? null : Object.freeze({ ...options.morph });

    if (this.skin === null && this.morph === null) {
      throw new RangeError('MeshDeformation3D requires a skin or morph targets.');
    }

    this._geometry = geometry;
    this.validateGeometry(geometry);

    if (this.skin !== null && this.skin.pose.jointCount !== this.skin.weights.jointCount) {
      throw new RangeError('The skin joint count must match the skeleton pose.');
    }

    if (this.morph !== null && this.morph.targets.targetCount !== this.morph.weights.count) {
      throw new RangeError('Morph weights must match the morph target count.');
    }

    this.palette = new Float32Array((this.skin?.pose.jointCount ?? 0) * 16);
    this._assertAlive();

    if (this.skin !== null) {
      this._releases.push(
        this.skin.pose.onDestroy.subscribe(this._resourceChanged),
        this.skin.pose.definition.onDestroy.subscribe(this._resourceChanged),
        this.skin.weights.onDestroy.subscribe(this._resourceChanged),
      );
    }

    if (this.morph !== null) {
      this._releases.push(
        this.morph.targets.onDestroy.subscribe(this._resourceChanged),
        this.morph.weights.onDestroy.subscribe(this._resourceChanged),
        this.morph.weights.onChanged.subscribe(this._resourceChanged),
      );
    }
  }

  public get geometry(): Geometry3D {
    return this._geometry;
  }

  public get version(): number {
    return this._version;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Validate before replacing a mesh's geometry; deformation attributes always have exactly one element per vertex. */
  public validateGeometry(geometry: Geometry3D): void {
    if (this._destroyed || geometry.destroyed) {
      throw new Error('Mesh deformation requires live geometry and bindings.');
    }

    if (
      (this.skin !== null && this.skin.weights.vertexCount !== geometry.vertexCount) ||
      (this.morph !== null && this.morph.targets.vertexCount !== geometry.vertexCount)
    ) {
      throw new RangeError('Deformation attribute vertex counts must match the geometry.');
    }
  }

  /** Reuse the same deformation with compatible replacement geometry. */
  public setGeometry(geometry: Geometry3D): void {
    this.validateGeometry(geometry);

    if (geometry !== this._geometry) {
      this._geometry = geometry;
      this._geometryVersion = -1;
      this._resourceChanged();
    }
  }

  /** Refresh persistent palette/weight state. Returns false when another view has already prepared the same pose. */
  public update(meshWorld: Matrix4): boolean {
    this._assertAlive();
    this.validateGeometry(this._geometry);
    this.skin?.pose.update();
    const poseVersion = this.skin?.pose.version ?? 0;
    const weightVersion = this.morph?.weights.version ?? 0;
    const matrixChanged = !sameElements(meshWorld.elements, this._lastMatrix);
    const poseChanged = poseVersion !== this._poseVersion;
    const changed =
      matrixChanged || poseChanged || weightVersion !== this._weightVersion || this._geometry.version !== this._geometryVersion;

    if (!changed) {
      return false;
    }

    if (this.skin !== null && (matrixChanged || poseChanged)) {
      this.palette.set(this.skin.pose._paletteFor(meshWorld));
    }

    this._poseVersion = poseVersion;
    this._weightVersion = weightVersion;
    this._geometryVersion = this._geometry.version;
    this._lastMatrix.set(meshWorld.elements);
    this._version++;

    return true;
  }

  /** Conservative current-pose bounds from joint boxes and signed morph ranges, without CPU vertex deformation. */
  public getWorldBounds(meshWorld: Matrix4, out: Box3): Box3 {
    this._assertAlive();
    this.validateGeometry(this._geometry);
    this._updateDeltaBounds();
    const skin = this.skin;
    const total = this._total.fill(Infinity, 0, 3).fill(-Infinity, 3);
    let margin = 1e-6;

    if (skin === null) {
      const { min, max } = this._geometry.localBounds;
      min.toArray(this._box);
      max.toArray(this._box, 3);

      if (this._loadBounds(this._box, 0)) {
        margin = Math.max(margin, growTransformed(total, this._box, meshWorld.elements, 0));
      }
    } else {
      skin.pose.update();
      const bounds = skin.weights.getJointBounds(this._geometry);

      for (let joint = 0; joint < skin.pose.jointCount; joint++) {
        if (this._loadBounds(bounds, joint * 6)) {
          margin = Math.max(margin, growTransformed(total, this._box, skin.pose.worldSkinningMatrices, joint * 16));
        }
      }
    }

    writeBounds(out, total, margin);

    return out;
  }

  /** Releases this mesh binding. The shared geometry, skin, targets, pose, and weights remain caller-owned. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    for (const release of this._releases) {
      release();
    }

    this._releases.length = 0;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onChanged.destroy();
      this.onDestroy.destroy();
    }
  }

  private _updateDeltaBounds(): void {
    this._deltaBounds.fill(0);
    this._deltaMagnitude.fill(0);
    this._deltaStorageError.fill(0);
    this._morphOperations = 0;

    if (this.morph === null) {
      return;
    }

    const bounds = this.morph.targets.positionBounds;
    const weights = this.morph.weights.values;

    for (let target = 0; target < weights.length; target++) {
      const weight = requireValue(weights[target]);

      if (weight === 0) {
        continue;
      }

      this._morphOperations += 2;
      const low = target * 6 + (weight < 0 ? 3 : 0);
      const high = target * 6 + (weight < 0 ? 0 : 3);

      for (let axis = 0; axis < 3; axis++) {
        this._deltaBounds[axis] = requireValue(this._deltaBounds[axis]) + weight * requireValue(bounds[low + axis]);
        this._deltaBounds[axis + 3] = requireValue(this._deltaBounds[axis + 3]) + weight * requireValue(bounds[high + axis]);
        const magnitude = Math.max(Math.abs(requireValue(bounds[low + axis])), Math.abs(requireValue(bounds[high + axis])));
        this._deltaMagnitude[axis] = requireValue(this._deltaMagnitude[axis]) + Math.abs(weight) * magnitude;
        // GPU implementations may flush subnormal inputs and intermediates to zero.
        this._deltaStorageError[axis] =
          requireValue(this._deltaStorageError[axis]) +
          Math.abs(weight) * Math.min(floatMinimumNormal, magnitude) +
          storageError(weight) * magnitude;
      }
    }
  }

  /** Load a local box with the current morph range. Returns false when it is empty. */
  private _loadBounds(source: Float64Array, offset: number): boolean {
    const box = this._box;

    for (let axis = 0; axis < 3; axis++) {
      let low = requireValue(source[offset + axis]);
      let high = requireValue(source[offset + axis + 3]);

      if (low > high) {
        return false;
      }

      // Also widens boxes without morph targets, because GPUs may flush subnormal positions to zero.
      const error = this._morphError(Math.max(Math.abs(low), Math.abs(high)), axis);
      low += requireValue(this._deltaBounds[axis]) - error;
      high += requireValue(this._deltaBounds[axis + 3]) + error;

      box[axis] = low;
      box[axis + 3] = high;
    }

    return true;
  }

  private _morphError(baseMagnitude: number, axis: number): number {
    const magnitude = baseMagnitude + requireValue(this._deltaMagnitude[axis]);

    if (magnitude > floatMaximum) {
      throw new RangeError('Morph positions can overflow finite GPU arithmetic.');
    }

    return (
      roundoffFactor(this._morphOperations) * magnitude +
      requireValue(this._deltaStorageError[axis]) +
      Math.min(floatMinimumNormal, baseMagnitude) +
      this._morphOperations * floatMinimumNormal
    );
  }

  private _assertAlive(): void {
    if (
      this._destroyed ||
      this._geometry.destroyed ||
      (this.skin !== null && (this.skin.pose.destroyed || this.skin.pose.definition.destroyed || this.skin.weights.destroyed)) ||
      (this.morph !== null && (this.morph.targets.destroyed || this.morph.weights.destroyed))
    ) {
      throw new Error('Cannot render a mesh with destroyed deformation resources.');
    }
  }
}
