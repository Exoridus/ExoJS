import { Signal } from '#core/Signal';
import { Matrix4 } from '#math/Matrix4';

import { requireValue } from '#math/deformationData';
import type { Node3D } from '#rendering/3d/Node3D';
import { matrixHandedness, multiplyAt, sameElements } from '#math/skinningMath';
import { dispatchResourceSignal } from '#core/resourceSignals';

import type { SkeletonDefinition3D } from './SkeletonDefinition3D';

/** Per-instance joint bindings. Joints remain ordinary borrowed nodes in the native scene hierarchy. */
export class SkeletonPose3D {
  public readonly joints: readonly Node3D[];
  /** Cached jointWorld * inverseBind, column-major. Call update before reading; do not mutate. */
  public readonly worldSkinningMatrices: Float64Array;
  public readonly onDestroy = new Signal();
  private readonly _versions: Float64Array;
  private readonly _pendingVersions: Float64Array;
  private readonly _pendingMatrices: Float64Array;
  private readonly _palette: Float32Array;
  private readonly _paletteMatrix = new Matrix4();
  private readonly _inverseMesh = new Matrix4();
  private _paletteVersion = -1;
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
    this.worldSkinningMatrices = new Float64Array(this.joints.length * 16);
    this._pendingMatrices = new Float64Array(this.worldSkinningMatrices.length);
    this._palette = new Float32Array(this.worldSkinningMatrices.length);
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

    this._pendingMatrices.set(this.worldSkinningMatrices);

    for (let index = 0; index < this.joints.length; index++) {
      if (this._pendingVersions[index] === this._versions[index]) {
        continue;
      }

      const joint = requireValue(this.joints[index]).getWorldMatrix();

      if (!multiplyAt(this._pendingMatrices, joint.elements, this.definition.inverseBindMatrices, index * 16)) {
        throw new RangeError('Joint matrices exceed the supported finite numerical range.');
      }
    }

    this.worldSkinningMatrices.set(this._pendingMatrices);
    this._versions.set(this._pendingVersions);
    let handedness: -1 | 0 | 1 = 0;

    for (let joint = 0; joint < this.jointCount; joint++) {
      const sign = matrixHandedness(this.worldSkinningMatrices, joint * 16);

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

  /** @internal inverse(meshWorld) * worldMatrices as GPU floats, shared by consecutive meshes with the same matrix. Update first. */
  public _paletteFor(meshWorld: Matrix4): Float32Array {
    if (this._paletteVersion !== this._version || !sameElements(this._paletteMatrix.elements, meshWorld.elements)) {
      this._paletteVersion = -1;
      this._paletteMatrix.copy(meshWorld);
      const inverse = this._inverseMesh.copy(meshWorld).invert().elements;

      for (let offset = 0; offset < this._palette.length; offset += 16) {
        if (!multiplyAt(this._palette, inverse, this.worldSkinningMatrices, offset)) {
          throw new RangeError('Skin palettes must fit finite GPU floats.');
        }
      }

      this._paletteVersion = this._version;
    }

    return this._palette;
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
