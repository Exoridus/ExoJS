import { Signal } from '@codexo/exojs';

import { requireValue } from '#deformation/deformationData';
import { Matrix4 } from '#math/Matrix4';
import type { Node3D } from '#Node3D';
import { dispatchResourceSignal } from '#resourceSignals';

import type { SkeletonDefinition3D } from './SkeletonDefinition3D';

const matrixHandedness = (values: Float64Array, offset: number): -1 | 0 | 1 => {
  const maximum = Math.max(
    Math.abs(requireValue(values[offset])),
    Math.abs(requireValue(values[offset + 1])),
    Math.abs(requireValue(values[offset + 2])),
    Math.abs(requireValue(values[offset + 4])),
    Math.abs(requireValue(values[offset + 5])),
    Math.abs(requireValue(values[offset + 6])),
    Math.abs(requireValue(values[offset + 8])),
    Math.abs(requireValue(values[offset + 9])),
    Math.abs(requireValue(values[offset + 10])),
  );

  if (maximum === 0) {
    return 0;
  }

  const a = requireValue(values[offset]) / maximum;
  const b = requireValue(values[offset + 1]) / maximum;
  const c = requireValue(values[offset + 2]) / maximum;
  const d = requireValue(values[offset + 4]) / maximum;
  const e = requireValue(values[offset + 5]) / maximum;
  const f = requireValue(values[offset + 6]) / maximum;
  const g = requireValue(values[offset + 8]) / maximum;
  const h = requireValue(values[offset + 9]) / maximum;
  const i = requireValue(values[offset + 10]) / maximum;
  const determinant = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);

  if (determinant < 0) {
    return -1;
  }

  return determinant > 0 ? 1 : 0;
};

/** Per-instance joint bindings. Joints remain ordinary borrowed nodes in the native scene hierarchy. */
export class SkeletonPose3D {
  public readonly joints: readonly Node3D[];
  /** Cached jointWorld * inverseBind, column-major. Call update before reading; do not mutate. */
  public readonly worldMatrices: Float64Array;
  public readonly onDestroy = new Signal();
  private readonly _versions: Float64Array;
  private readonly _pendingVersions: Float64Array;
  private readonly _pendingMatrices: Float64Array;
  private readonly _inverseBind = new Matrix4();
  private readonly _product = new Matrix4();
  private _version = 0;
  private _commonContentVersion = -1;
  private _handedness: -1 | 0 | 1 = 0;
  private _destroyed = false;

  public constructor(
    public readonly definition: SkeletonDefinition3D,
    nodes: readonly Node3D[],
  ) {
    if (definition.destroyed) {
      throw new Error('SkeletonPose3D requires a live definition.');
    }

    this.joints = Object.freeze(
      definition.joints.map(index => {
        const node = nodes[index];

        if (node === undefined || node.destroyed) {
          throw new Error('SkeletonPose3D requires a live node for every joint index.');
        }

        return node;
      }),
    );
    this.worldMatrices = new Float64Array(this.joints.length * 16);
    this._pendingMatrices = new Float64Array(this.worldMatrices.length);
    this._versions = new Float64Array(this.joints.length).fill(-1);
    this._pendingVersions = new Float64Array(this.joints.length);
  }

  public get jointCount(): number {
    return this.joints.length;
  }

  public get version(): number {
    return this._version;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Refresh changed joints once, including non-joint ancestors. No vertices are transformed on the CPU. */
  public update(): boolean {
    this._assertDefinitionAlive();
    const first = requireValue(this.joints[0]);
    const contentVersion = first.contentVersion;

    // Native tree epochs are shared by every descendant. Reparenting, edits and
    // teardown invalidate the epoch before consumers can reuse an earlier pose.
    if (!first.destroyed && contentVersion === this._commonContentVersion) {
      return false;
    }

    let changed = false;
    const root = first._treeRoot();
    let commonContentVersion = contentVersion;

    for (let index = 0; index < this.joints.length; index++) {
      const joint = requireValue(this.joints[index]);

      if (joint.destroyed) {
        throw new Error('Cannot use a skeleton pose after its joint was destroyed.');
      }

      if (commonContentVersion !== -1 && joint._treeRoot() !== root) {
        commonContentVersion = -1;
      }

      const version = joint.getWorldVersion();
      this._pendingVersions[index] = version;
      changed ||= version !== this._versions[index];
    }

    if (!changed) {
      this._commonContentVersion = commonContentVersion;

      return false;
    }

    this._pendingMatrices.set(this.worldMatrices);

    for (let index = 0; index < this.joints.length; index++) {
      if (this._pendingVersions[index] === this._versions[index]) {
        continue;
      }

      this._inverseBind.fromArray(this.definition.inverseBindMatrices, index * 16);
      this._product.multiplyMatrices(requireValue(this.joints[index]).getWorldMatrix(), this._inverseBind);
      this._product.toArray(this._pendingMatrices, index * 16);
    }

    this.worldMatrices.set(this._pendingMatrices);
    this._versions.set(this._pendingVersions);
    let handedness: -1 | 0 | 1 = 0;

    for (let joint = 0; joint < this.jointCount; joint++) {
      const sign = matrixHandedness(this.worldMatrices, joint * 16);

      if (sign === 0) {
        continue;
      }

      if (handedness !== 0 && handedness !== sign) {
        handedness = 0;
        break;
      }

      handedness = sign;
    }

    this._handedness = handedness;
    this._commonContentVersion = commonContentVersion;
    this._version++;

    return true;
  }

  /** Common orientation of the nondegenerate skin matrices; zero means degenerate or mixed joint handedness. */
  public getHandedness(): -1 | 0 | 1 {
    this.update();

    return this._handedness;
  }

  /** Numeric indices address the skin's joint order. Duplicate names are rejected instead of selecting an arbitrary joint. */
  public getJoint(joint: string | number): Node3D {
    this._assertAlive();

    if (typeof joint === 'number') {
      const node = Number.isInteger(joint) ? this.joints[joint] : undefined;

      if (node === undefined) {
        throw new RangeError('Joint index exceeds the skeleton joint count.');
      }

      return node;
    }

    let match: Node3D | undefined;

    for (const node of this.joints) {
      if (node.name !== joint) {
        continue;
      }

      if (match !== undefined) {
        throw new Error(`Skeleton joint name "${joint}" is ambiguous; use its index.`);
      }

      match = node;
    }

    if (match === undefined) {
      throw new Error(`Skeleton has no joint named "${joint}".`);
    }

    return match;
  }

  /** Parent an attachment using the native hierarchy. Its local transform is preserved and the joint owns its lifetime. */
  public attach(joint: string | number, attachment: Node3D): Node3D {
    this.getJoint(joint).addChild(attachment);

    return attachment;
  }

  /** Releases this binding, never the definition or its borrowed joint nodes. */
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

  private _assertAlive(): void {
    this._assertDefinitionAlive();

    for (const joint of this.joints) {
      if (joint.destroyed) {
        throw new Error('Cannot use a skeleton pose after its joint was destroyed.');
      }
    }
  }

  private _assertDefinitionAlive(): void {
    if (this._destroyed || this.definition.destroyed) {
      throw new Error('Cannot use a destroyed skeleton pose or definition.');
    }
  }
}
