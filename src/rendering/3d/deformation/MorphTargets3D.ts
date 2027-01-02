import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import { requireValue } from '#math/deformationData';

/** Supplies optional vertex deltas for a morph target. Tangents use XYZ displacements and retain the original handedness. */
export interface MorphTargetData3D {
  readonly position?: ArrayLike<number>;
  readonly normal?: ArrayLike<number>;
  /** XYZ displacements only; the base tangent handedness is retained. */
  readonly tangent?: ArrayLike<number>;
}

/** Stores morph deltas in floating-point arrays. A null channel leaves that vertex attribute unchanged. */
export interface MorphTarget3D {
  readonly position: Float32Array | null;
  readonly normal: Float32Array | null;
  readonly tangent: Float32Array | null;
}

let nextMorphId = 1;

const copyDelta = (input: ArrayLike<number> | undefined, vertexCount: number): Float32Array | null => {
  if (input === undefined) {
    return null;
  }

  if (input.length !== vertexCount * 3) {
    throw new RangeError('Morph deltas require three components for every vertex.');
  }

  const copy = Float32Array.from(input);

  for (const value of copy) {
    if (!Number.isFinite(value)) {
      throw new RangeError('Morph deltas must fit finite GPU floats.');
    }
  }

  return copy;
};

/** Shared immutable morph deltas. Inputs are copied; exposed arrays must not be mutated. */
export class MorphTargets3D {
  public readonly id = nextMorphId++;
  public readonly targets: readonly MorphTarget3D[];
  /** Six position-delta extrema per target, minXYZ followed by maxXYZ; used for conservative bounds. */
  public readonly positionBounds: Float64Array;
  public readonly onDestroy = new Signal();
  private _destroyed = false;

  public constructor(
    public readonly vertexCount: number,
    targets: readonly MorphTargetData3D[],
  ) {
    if (!Number.isSafeInteger(vertexCount) || vertexCount < 1 || targets.length === 0) {
      throw new RangeError('MorphTargets3D requires vertices and at least one target.');
    }

    this.positionBounds = new Float64Array(targets.length * 6);
    this.targets = Object.freeze(
      targets.map((target, targetIndex) => {
        const position = copyDelta(target.position, vertexCount);
        const normal = copyDelta(target.normal, vertexCount);
        const tangent = copyDelta(target.tangent, vertexCount);

        if (position === null && normal === null && tangent === null) {
          throw new RangeError('A morph target needs position, normal, or tangent displacements.');
        }

        if (position !== null) {
          const offset = targetIndex * 6;
          this.positionBounds.fill(Infinity, offset, offset + 3);
          this.positionBounds.fill(-Infinity, offset + 3, offset + 6);

          for (let vertex = 0; vertex < position.length; vertex += 3) {
            for (let axis = 0; axis < 3; axis++) {
              const value = requireValue(position[vertex + axis]);
              this.positionBounds[offset + axis] = Math.min(requireValue(this.positionBounds[offset + axis]), value);
              this.positionBounds[offset + axis + 3] = Math.max(requireValue(this.positionBounds[offset + axis + 3]), value);
            }
          }
        }

        return Object.freeze({ position, normal, tangent });
      }),
    );
  }

  public get targetCount(): number {
    return this.targets.length;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Releases renderer-owned copies; borrowing meshes and weights are not destroyed. */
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
