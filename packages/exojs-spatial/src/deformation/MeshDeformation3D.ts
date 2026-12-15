import { Signal } from '@codexo/exojs';

import { requireValue } from '#deformation/deformationData';
import type { Geometry3D } from '#Geometry3D';
import { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';
import { dispatchResourceSignal } from '#resourceSignals';

import type { MorphTargets3D } from './MorphTargets3D';
import type { MorphWeights3D } from './MorphWeights3D';
import type { SkeletonPose3D } from './SkeletonPose3D';
import type { SkinWeights3D } from './SkinWeights3D';

export interface MeshSkinBinding3D {
  readonly pose: SkeletonPose3D;
  readonly weights: SkinWeights3D;
}

export interface MeshMorphBinding3D {
  readonly targets: MorphTargets3D;
  readonly weights: MorphWeights3D;
}

export interface MeshDeformationOptions3D {
  readonly skin?: MeshSkinBinding3D;
  readonly morph?: MeshMorphBinding3D;
}

const floatUnitRoundoff = 2 ** -24;
const floatMinimumNormal = 2 ** -126;
const floatMaximum = 3.4028234663852886e38;

const roundoffFactor = (operations: number): number => {
  const error = operations * floatUnitRoundoff;

  if (error >= 1) {
    throw new RangeError('Too many active morph targets to bound finite GPU arithmetic.');
  }

  return error / (1 - error);
};

const transformRoundoff = roundoffFactor(64);
const storageError = (value: number): number =>
  Math.max(Math.abs(value - Math.fround(value)), Math.abs(value) < floatMinimumNormal ? Math.abs(value) : 0);

/** Per-mesh palette and shared deformation bindings. Ordinary rendering never changes CPU vertex data. */
export class MeshDeformation3D {
  public readonly skin: MeshSkinBinding3D | null;
  public readonly morph: MeshMorphBinding3D | null;
  /** Mesh-local GPU palette: inverse(meshWorld) * jointWorld * inverseBind, sixteen floats per joint. */
  public readonly palette: Float32Array;
  public readonly onChanged = new Signal();
  public readonly onDestroy = new Signal();
  private readonly _pendingPalette: Float32Array;
  private readonly _lastMatrix = new Float64Array(16).fill(Number.NaN);
  private readonly _inverseMesh = new Matrix4();
  private readonly _jointMatrix = new Matrix4();
  private readonly _product = new Matrix4();
  private readonly _box = new Box3();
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
    this._pendingPalette = new Float32Array(this.palette.length);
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
    let matrixChanged = false;

    for (let index = 0; index < 16; index++) {
      matrixChanged ||= meshWorld.elements[index] !== this._lastMatrix[index];
    }

    const poseChanged = poseVersion !== this._poseVersion;
    const changed =
      matrixChanged || poseChanged || weightVersion !== this._weightVersion || this._geometry.version !== this._geometryVersion;

    if (!changed) {
      return false;
    }

    if (this.skin !== null && (matrixChanged || poseChanged)) {
      this._inverseMesh.copy(meshWorld).invert();

      for (let joint = 0; joint < this.skin.pose.jointCount; joint++) {
        this._jointMatrix.fromArray(this.skin.pose.worldMatrices, joint * 16);
        this._product.multiplyMatrices(this._inverseMesh, this._jointMatrix);

        for (let component = 0; component < 16; component++) {
          const value = Math.fround(requireValue(this._product.elements[component]));

          if (!Number.isFinite(value)) {
            throw new RangeError('Skin palettes must fit finite GPU floats.');
          }

          this._pendingPalette[joint * 16 + component] = value;
        }
      }

      this.palette.set(this._pendingPalette);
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
    let margin = 1e-6;

    if (skin === null) {
      out.copy(this._geometry.localBounds);
      this._expandMorphBounds(out);
      margin = Math.max(margin, this._transformBounds(out, meshWorld));
    } else {
      skin.pose.update();
      const bounds = skin.weights.getJointBounds(this._geometry);
      out.makeEmpty();

      for (let joint = 0; joint < skin.pose.jointCount; joint++) {
        const offset = joint * 6;
        this._box.min.set(requireValue(bounds[offset]), requireValue(bounds[offset + 1]), requireValue(bounds[offset + 2]));
        this._box.max.set(requireValue(bounds[offset + 3]), requireValue(bounds[offset + 4]), requireValue(bounds[offset + 5]));

        if (this._box.empty) {
          continue;
        }

        this._expandMorphBounds(this._box);
        this._jointMatrix.fromArray(skin.pose.worldMatrices, joint * 16);
        margin = Math.max(margin, this._transformBounds(this._box, this._jointMatrix));
        out.union(this._box);
      }
    }

    if (!out.empty) {
      out.min.set(out.min.x - margin, out.min.y - margin, out.min.z - margin);
      out.max.set(out.max.x + margin, out.max.y + margin, out.max.z + margin);
    }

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

  private _expandMorphBounds(box: Box3): void {
    if (!box.empty) {
      const delta = this._deltaBounds;
      const errorX = this._morphError(Math.max(Math.abs(box.min.x), Math.abs(box.max.x)), 0);
      const errorY = this._morphError(Math.max(Math.abs(box.min.y), Math.abs(box.max.y)), 1);
      const errorZ = this._morphError(Math.max(Math.abs(box.min.z), Math.abs(box.max.z)), 2);
      box.min.set(
        box.min.x + requireValue(delta[0]) - errorX,
        box.min.y + requireValue(delta[1]) - errorY,
        box.min.z + requireValue(delta[2]) - errorZ,
      );
      box.max.set(
        box.max.x + requireValue(delta[3]) + errorX,
        box.max.y + requireValue(delta[4]) + errorY,
        box.max.z + requireValue(delta[5]) + errorZ,
      );
    }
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

  private _transformBounds(box: Box3, matrix: Matrix4): number {
    if (box.empty) {
      return 0;
    }

    const x = Math.max(Math.abs(box.min.x), Math.abs(box.max.x));
    const y = Math.max(Math.abs(box.min.y), Math.abs(box.max.y));
    const z = Math.max(Math.abs(box.min.z), Math.abs(box.max.z));
    const m = matrix.elements;
    let margin = 0;

    for (let axis = 0; axis < 3; axis++) {
      const a = requireValue(m[axis]);
      const b = requireValue(m[axis + 4]);
      const c = requireValue(m[axis + 8]);
      const d = requireValue(m[axis + 12]);
      const magnitude = Math.abs(a) * x + Math.abs(b) * y + Math.abs(c) * z + Math.abs(d);
      const quantization = storageError(a) * x + storageError(b) * y + storageError(c) * z + storageError(d);

      if (!Number.isFinite(quantization) || magnitude > floatMaximum) {
        throw new RangeError('Deformed positions can overflow finite GPU arithmetic.');
      }

      // Absolute intermediate terms retain the error budget even when large terms cancel.
      // 64 operations cover palette storage, eight-influence matrix blending/normalization and the affine product.
      margin = Math.max(margin, quantization + transformRoundoff * magnitude + 16 * floatMinimumNormal * (x + y + z + 1));
    }

    box.applyMatrix4(matrix);

    return margin;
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
