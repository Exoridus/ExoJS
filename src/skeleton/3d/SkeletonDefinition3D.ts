import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import { requireValue } from '#math/deformationData';

/** Describes a joint hierarchy and its inverse bind matrices for transforming mesh vertices from the bind pose. */
export interface SkeletonDefinitionOptions3D {
  /** Source node indices, in the same order as the vertex joint indices. */
  readonly joints: readonly number[];
  /** Column-major affine matrices. Omitted matrices are identities. */
  readonly inverseBindMatrices?: ArrayLike<number>;
  readonly name?: string;
}

/** Shared skin definition. Input arrays are copied; exposed arrays are read-only by contract. */
export class SkeletonDefinition3D {
  public readonly name: string;
  public readonly joints: readonly number[];
  public readonly inverseBindMatrices: Float64Array;
  public readonly onDestroy = new Signal();
  private _destroyed = false;

  public constructor(options: SkeletonDefinitionOptions3D) {
    if (options.joints.length === 0 || options.joints.length > 65_536) {
      throw new RangeError('A spatial skeleton requires between one and 65536 joints.');
    }

    const seen = new Set<number>();

    for (const index of options.joints) {
      if (!Number.isSafeInteger(index) || index < 0 || seen.has(index)) {
        throw new RangeError('Skeleton node indices must be unique nonnegative integers.');
      }

      seen.add(index);
    }

    const length = options.joints.length * 16;
    const input = options.inverseBindMatrices;

    if (input !== undefined && input.length < length) {
      throw new RangeError('A skeleton requires one inverse bind matrix for every joint.');
    }

    const matrices = new Float64Array(length);

    for (let offset = 0; offset < length; offset += 16) {
      for (let component = 0; component < 16; component++) {
        const identityValue = component % 5 === 0 ? 1 : 0;
        const value = input === undefined ? identityValue : requireValue(input[offset + component]);

        if (!Number.isFinite(value)) {
          throw new RangeError('Inverse bind matrices must be finite.');
        }

        matrices[offset + component] = value;
      }

      if (matrices[offset + 3] !== 0 || matrices[offset + 7] !== 0 || matrices[offset + 11] !== 0 || matrices[offset + 15] !== 1) {
        throw new RangeError('Inverse bind matrices must be affine.');
      }
    }

    this.name = options.name ?? '';
    this.joints = Object.freeze([...options.joints]);
    this.inverseBindMatrices = matrices;
  }

  public get jointCount(): number {
    return this.joints.length;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Definitions borrow no nodes. Destroy only after all poses using the definition have been released. */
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
