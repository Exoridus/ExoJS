import type { Matrix } from '#math/Matrix';
import type { ObservableVector } from '#math/ObservableVector';
import { degreesToRadians } from '#math/utils';
import type { Vector } from '#math/Vector';

import { synchronizeNode } from './nodeDemand';
import type { SceneNode } from './SceneNode';

const inverseRangeError = (): RangeError => new RangeError('The 2D inverse exceeds the supported finite numerical range.');
const smallestNormal = 2 ** -1022;

const isSubnormal = (value: number): boolean => value !== 0 && Math.abs(value) < smallestNormal;

/** Power-of-two scaling must preserve the authored coefficients, including subnormals. */
const inverseNormalizationScale = (a: number, b: number, c: number, d: number): number => {
  const maximum = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));

  if (!(maximum > 0) || !Number.isFinite(maximum)) {
    throw inverseRangeError();
  }

  const scale = 2 ** Math.min(1023, Math.floor(Math.log2(maximum)));

  if ((a / scale) * scale !== a || (b / scale) * scale !== b || (c / scale) * scale !== c || (d / scale) * scale !== d) {
    throw inverseRangeError();
  }

  return scale;
};

const determinantUnderflowed = (a: number, b: number, c: number, d: number): boolean =>
  (a !== 0 && d !== 0 && a * d === 0) || (b !== 0 && c !== 0 && b * c === 0);

const inverseCoefficient = (numerator: number, determinant: number, scale: number): number => {
  const quotient = numerator / determinant;
  const value = Number.isFinite(quotient) && quotient !== 0 ? quotient / scale : numerator / scale / determinant;

  if (!Number.isFinite(value) || (numerator !== 0 && value === 0)) {
    throw inverseRangeError();
  }

  return value;
};

const inverseDot = (a: number, x: number, b: number, y: number): number => {
  const first = a * x;
  const second = b * y;
  const result = first + second;

  if (!Number.isFinite(result) || (result === 0 && ((first === 0 && a !== 0 && x !== 0) || (second === 0 && b !== 0 && y !== 0)))) {
    throw inverseRangeError();
  }

  return result;
};

/**
 * Specialized 2D transform access owned by one node. Obtain it from
 * {@link SceneNode.transform}; it cannot replace a node's transform.
 *
 * Position, scale and origin are the node's existing vectors. Rotation and
 * shear use degrees. Matrix and coordinate queries require caller-owned
 * output storage, preserving cached state without allocating query results.
 * World queries cross retained render boundaries; render-relative matrices
 * remain an internal rendering concern.
 */
export class Transform2D {
  private _node: SceneNode | null;

  private constructor(node: SceneNode) {
    this._node = node;
  }

  /** Create the node's owned access object on first use. @internal */
  public static _createForNode(node: SceneNode): Transform2D {
    return new Transform2D(node);
  }

  public get position(): ObservableVector {
    return this._owner().position;
  }

  public get scale(): ObservableVector {
    return this._owner().scale;
  }

  /** General pivot in local units; geometry-relative anchor remains on the drawable. */
  public get origin(): ObservableVector {
    return this._owner().origin;
  }

  public get rotation(): number {
    return this._owner().rotation;
  }

  public set rotation(degrees: number) {
    this._owner().rotation = degrees;
  }

  /** Shear of the local X basis toward +Y, in degrees. See {@link SceneNode.shearX}. */
  public get shearX(): number {
    return this._owner().shearX;
  }

  public set shearX(degrees: number) {
    this._owner().shearX = degrees;
  }

  /** Shear of the local Y basis toward +X, in degrees. See {@link SceneNode.shearY}. */
  public get shearY(): number {
    return this._owner().shearY;
  }

  public set shearY(degrees: number) {
    this._owner().shearY = degrees;
  }

  /** Set both shear angles with one invalidation. */
  public setShear(x: number, y: number = x): this {
    this._owner().setShear(x, y);

    return this;
  }

  /** Copy the local-to-parent affine matrix into `out`. */
  public getLocalMatrix(out: Matrix): Matrix {
    const node = this._owner();
    synchronizeNode(node);

    return out.copy(node.getTransform());
  }

  /** Copy the true local-to-world affine matrix into `out`. */
  public getWorldMatrix(out: Matrix): Matrix {
    return out.copy(this._owner().getWorldTransform());
  }

  /**
   * Copy the world-to-local affine matrix into `out`.
   * @throws {RangeError} If singular or outside the supported finite numerical range; `out` is unchanged.
   */
  public getInverseWorldMatrix(out: Matrix): Matrix {
    return this._inverseWorldQuery(out, false, 0, 0) as Matrix;
  }

  /** Map a local point to true world coordinates, writing into `out`. */
  public toWorld(x: number, y: number, out: Vector): Vector {
    const matrix = this._owner().getWorldTransform();

    return out.set(matrix.a * x + matrix.b * y + matrix.x, matrix.c * x + matrix.d * y + matrix.y);
  }

  /**
   * Map a true world point to local coordinates, writing into `out`.
   * @throws {RangeError} If singular or outside the supported finite numerical range; `out` is unchanged.
   */
  public toLocal(x: number, y: number, out: Vector): Vector {
    return this._inverseWorldQuery(out, true, x, y) as Vector;
  }

  private _inverseWorldQuery(out: Matrix | Vector, point: boolean, x: number, y: number): Matrix | Vector {
    const matrix = this._invertibleWorldMatrix();
    let { a, b, c, d } = matrix;
    const diagonal = a * d;
    const offDiagonal = b * c;
    let determinant = diagonal - offDiagonal;
    let scale = 1;

    if (!Number.isFinite(determinant) || (determinant === 0 ? determinantUnderflowed(a, b, c, d) : isSubnormal(determinant))) {
      scale = inverseNormalizationScale(a, b, c, d);
      a /= scale;
      b /= scale;
      c /= scale;
      d /= scale;
      determinant = a * d - b * c;

      if (determinant === 0 || !Number.isFinite(determinant) || isSubnormal(determinant)) {
        throw inverseRangeError();
      }
    } else if (determinant === 0) {
      throw new RangeError('Cannot invert a singular 2D transform.');
    }

    const inverseA = inverseCoefficient(d, determinant, scale);
    const inverseB = inverseCoefficient(-b, determinant, scale);
    const inverseC = inverseCoefficient(-c, determinant, scale);
    const inverseD = inverseCoefficient(a, determinant, scale);
    let resultX: number;
    let resultY: number;

    if (point) {
      const dx = x - matrix.x;
      const dy = y - matrix.y;
      resultX = inverseDot(inverseA, dx, inverseB, dy);
      resultY = inverseDot(inverseC, dx, inverseD, dy);
    } else {
      resultX = -inverseDot(inverseA, matrix.x, inverseB, matrix.y);
      resultY = -inverseDot(inverseC, matrix.x, inverseD, matrix.y);
    }

    return point
      ? (out as Vector).set(resultX, resultY)
      : (out as Matrix).set(inverseA, inverseB, resultX, inverseC, inverseD, resultY, 0, 0, 1);
  }

  private _invertibleWorldMatrix(): Matrix {
    const owner = this._owner();
    const matrix = owner.getWorldTransform();

    // Rotation/composition can round an authored rank-deficient basis into a
    // matrix with a tiny nonzero determinant. Check local rank before allowing
    // an inverse; no epsilon rejects legitimate small nonzero determinants.
    // This traversal occurs only for explicit inverse queries, not rendering,
    // construction, mutation or forward coordinate conversion.
    for (let node: SceneNode | null = owner; node !== null; node = node.parent) {
      const shearX = node.shearX;
      const shearY = node.shearY;
      const tangentX = shearX === 0 ? 0 : Math.tan(degreesToRadians(shearX));
      const tangentY = shearY === 0 ? 0 : Math.tan(degreesToRadians(shearY));
      const scaleX = node.scale.x;
      const scaleY = node.scale.y;

      if (scaleX * scaleY - tangentX * tangentY === 0) {
        if (!determinantUnderflowed(scaleX, tangentY, tangentX, scaleY)) {
          throw new RangeError('Cannot invert a singular 2D transform.');
        }

        const scale = inverseNormalizationScale(scaleX, tangentY, tangentX, scaleY);

        if ((scaleX / scale) * (scaleY / scale) - (tangentX / scale) * (tangentY / scale) === 0) {
          throw inverseRangeError();
        }
      }
    }

    return matrix;
  }

  /** Release the owner when its node is destroyed. @internal */
  public _release(): void {
    this._node = null;
  }

  private _owner(): SceneNode {
    if (this._node === null || this._node.destroyed) {
      throw new Error('Cannot use the transform of a destroyed node.');
    }

    return this._node;
  }
}
