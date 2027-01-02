import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import { requireValue } from '#math/deformationData';
import type { Geometry3D } from '#rendering/3d/Geometry3D';

/** Maps each vertex to joint indices and weights. The influence count determines how many entries belong to each vertex. */
export interface SkinWeightsOptions3D {
  /** Joint indices in vertex-major order, with exactly influences entries per vertex. */
  readonly joints: ArrayLike<number>;
  readonly weights: ArrayLike<number>;
  readonly influences: 4 | 8;
  readonly jointCount: number;
}

interface JointBounds {
  version: number;
  readonly bounds: Float64Array;
}

let nextSkinWeightsId = 1;

const validateOptions = ({ influences, jointCount, joints, weights }: SkinWeightsOptions3D): void => {
  if (
    ![4, 8].includes(influences) ||
    !Number.isInteger(jointCount) ||
    jointCount < 1 ||
    jointCount > 65_536 ||
    joints.length === 0 ||
    joints.length % influences !== 0 ||
    joints.length !== weights.length
  ) {
    throw new RangeError('Skin weights require four or eight influences per vertex and a valid joint count.');
  }
};

/** Shared four- or eight-influence skin attributes. Inputs are copied and each vertex's weights are normalized. */
export class SkinWeights3D {
  public readonly id = nextSkinWeightsId++;
  /** Read-only by contract. Indices address the SkeletonDefinition3D joint order. */
  public readonly joints: Uint16Array;
  /** Read-only by contract. Finite, nonnegative, normalized across all influences. */
  public readonly weights: Float32Array;
  public readonly influences: 4 | 8;
  public readonly jointCount: number;
  public readonly vertexCount: number;
  public readonly onDestroy = new Signal();
  private readonly _bounds = new WeakMap<Geometry3D, JointBounds>();
  private _destroyed = false;

  public constructor(options: SkinWeightsOptions3D) {
    validateOptions(options);
    const { influences, jointCount, joints, weights } = options;

    this.influences = influences;
    this.jointCount = jointCount;
    this.vertexCount = joints.length / influences;
    this.joints = new Uint16Array(joints.length);
    this.weights = new Float32Array(weights.length);

    for (let vertex = 0; vertex < joints.length; vertex += influences) {
      let total = 0;

      for (let influence = 0; influence < influences; influence++) {
        const index = vertex + influence;
        const joint = requireValue(joints[index]);
        const weight = requireValue(weights[index]);

        if (!Number.isInteger(joint) || joint < 0 || joint >= jointCount || !Number.isFinite(weight) || weight < 0) {
          throw new RangeError('Skin joint indices must exist and weights must be finite and nonnegative.');
        }

        for (let previous = vertex; previous < index; previous++) {
          if (weight > 0 && requireValue(weights[previous]) > 0 && joints[previous] === joint) {
            throw new RangeError('A vertex cannot have multiple nonzero influences from the same joint.');
          }
        }

        this.joints[index] = joint;
        total += weight;
      }

      if (!(total > 0) || !Number.isFinite(total)) {
        throw new RangeError('Each skinned vertex requires a finite positive weight sum.');
      }

      for (let influence = 0; influence < influences; influence++) {
        this.weights[vertex + influence] = requireValue(weights[vertex + influence]) / total;
      }
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Six base-position extrema per joint. Shared across instances and rebuilt only when the geometry is edited. */
  public getJointBounds(geometry: Geometry3D): Float64Array {
    if (this._destroyed || geometry.destroyed) {
      throw new Error('Joint bounds require live skin weights and geometry.');
    }

    if (geometry.vertexCount !== this.vertexCount) {
      throw new RangeError('Skin attribute vertex count must match the geometry.');
    }

    let entry = this._bounds.get(geometry);

    if (entry === undefined) {
      entry = { version: -1, bounds: new Float64Array(this.jointCount * 6) };
      this._bounds.set(geometry, entry);
    }

    if (entry.version !== geometry.version) {
      const bounds = entry.bounds;

      for (let joint = 0; joint < this.jointCount; joint++) {
        bounds.fill(Infinity, joint * 6, joint * 6 + 3);
        bounds.fill(-Infinity, joint * 6 + 3, joint * 6 + 6);
      }

      const vertices = geometry.vertices;
      const stride = geometry.stride / 4;

      for (let vertex = 0; vertex < this.vertexCount; vertex++) {
        for (let influence = 0; influence < this.influences; influence++) {
          const index = vertex * this.influences + influence;

          if (this.weights[index] === 0) {
            continue;
          }

          const offset = requireValue(this.joints[index]) * 6;

          for (let axis = 0; axis < 3; axis++) {
            const value = requireValue(vertices[vertex * stride + axis]);
            bounds[offset + axis] = Math.min(requireValue(bounds[offset + axis]), value);
            bounds[offset + axis + 3] = Math.max(requireValue(bounds[offset + axis + 3]), value);
          }
        }
      }

      entry.version = geometry.version;
    }

    return entry.bounds;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onDestroy.destroy();
    }
  }
}
