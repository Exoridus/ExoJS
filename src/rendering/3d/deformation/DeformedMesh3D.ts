import type { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';

import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';

import { createDeformationMaterial, destroyDeformationMaterial, updateDeformationMaterial } from './deformationRendering';
import { MeshDeformation3D, type MeshDeformationOptions3D } from './MeshDeformation3D';
import type { PoseAtlas3D } from './PoseAtlas3D';

/** Native skinned and/or morphed mesh. Geometry, material, skeleton pose, and morph resources remain caller-owned. */
export class DeformedMesh3D extends Mesh3D {
  public readonly deformation: MeshDeformation3D;
  private _renderMaterial: Material3D | null = null;
  private _materialSource: Material3D | null = null;
  private _atlas: PoseAtlas3D | null = null;
  private _row = 0;

  /** @internal */
  public get _poseRow(): number {
    return this._row;
  }

  /** @internal */
  public get _poseAtlas(): PoseAtlas3D | null {
    return this._atlas;
  }

  /** @internal */
  public _bindAtlas(atlas: PoseAtlas3D | null, row: number): void {
    const previous = this._renderMaterial;
    this._renderMaterial = this._materialSource = null;
    this._atlas = atlas;
    this._row = row;
    this.markChanged();
    previous?.destroy();
  }

  private _basisSign = 1;
  private readonly _refreshMatrix = new Matrix4();
  private readonly _deformationChanged = (): void => this.markChanged();

  public constructor(geometry: Geometry3D, material: Material3D | undefined, options: MeshDeformationOptions3D) {
    super(geometry, material);

    try {
      this.deformation = new MeshDeformation3D(geometry, options);
    } catch (error) {
      super.destroy();

      throw error;
    }

    this.deformation.onChanged.add(this._deformationChanged);
    this.deformation.onDestroy.add(this._deformationChanged);
  }

  public override get geometry(): Geometry3D {
    return super.geometry;
  }

  public override set geometry(value: Geometry3D) {
    this.deformation.validateGeometry(value);
    super.geometry = value;
    this.deformation.setGeometry(value);
  }

  public override get hasDeformedBounds(): boolean {
    return true;
  }

  /** glTF skinning ignores the mesh node transform. An invertible orientation basis retains common skeleton reflection winding. */
  public override getRenderMatrix(out: Matrix4): Matrix4 {
    const skin = this.deformation.skin;

    if (skin === null) {
      return super.getRenderMatrix(out);
    }

    const sign = skin.pose.getHandedness() < 0 ? -1 : 1;

    if (sign !== this._basisSign) {
      this._basisSign = sign;
      this.markChanged();
    }

    out.identity();
    out.elements[0] = sign;

    return out;
  }

  /** Renderer-only material proxy; caller-visible material and its ownership remain unchanged. */
  public override get renderMaterial(): Material3D {
    if (this.destroyed) {
      throw new Error('Cannot render a destroyed deformed mesh.');
    }

    if (this._atlas !== null) {
      const shared = this._atlas._prepare(this);

      if (shared !== null) {
        return shared;
      }
    }

    if (this._renderMaterial === null || this._materialSource !== this.material) {
      if (this._renderMaterial !== null) {
        destroyDeformationMaterial(this._renderMaterial);
      }

      this._renderMaterial = createDeformationMaterial(this, this.deformation);
      this._materialSource = this.material;
    }

    updateDeformationMaterial(this._renderMaterial);

    return this._renderMaterial;
  }

  public override getWorldBounds(out: Box3): Box3 {
    return this.deformation.getWorldBounds(this.getWorldMatrix(), out);
  }

  /** Refresh after editing joints outside this mesh's scene root; ordinary same-root animation invalidates preparation automatically. */
  public refreshDeformation(): this {
    if (this.deformation.update(this.getRenderMatrix(this._refreshMatrix))) {
      this.markChanged();
    }

    return this;
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    try {
      try {
        super.destroy();
      } finally {
        // Mark the mesh dead before the last binding dispatches onDestroy.
        this._atlas?.remove(this);
      }
    } finally {
      this.deformation.onChanged.remove(this._deformationChanged);
      this.deformation.onDestroy.remove(this._deformationChanged);

      try {
        if (this._renderMaterial !== null) {
          destroyDeformationMaterial(this._renderMaterial);
          this._renderMaterial = null;
        }
      } finally {
        this.deformation.destroy();
      }
    }
  }
}
