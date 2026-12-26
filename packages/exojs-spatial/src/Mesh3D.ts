import type { Box3 } from '#math/Box3';
import type { Matrix4 } from '#math/Matrix4';

import { type Geometry3D } from './Geometry3D';
import { Material3D } from './Material3D';
import { Node3D } from './Node3D';
import type { Sprite3D } from './Sprite3D';

/** Ordinary spatial renderable. Geometry and explicitly supplied materials remain caller-owned. */
export class Mesh3D extends Node3D {
  private _geometry: Geometry3D;
  private _material: Material3D;
  private _ownsMaterial: boolean;
  private _renderRevision = 1;
  private readonly _resourceChanged = (): void => this.markChanged();

  public constructor(geometry: Geometry3D, material?: Material3D) {
    super();
    this._geometry = geometry;
    this._material = material ?? new Material3D();
    this._ownsMaterial = material === undefined;
    this._observe();
  }

  /** Upper 16 instance flag bits, disjoint from sprite roll. @internal */
  // eslint-disable-next-line @typescript-eslint/class-literal-property-style -- Keep virtual dispatch without allocating a row on every mesh.
  public get _poseRow(): number {
    return 0;
  }

  public get renderRevision(): number {
    return this._renderRevision;
  }

  public override markChanged(): void {
    this._renderRevision++;
    super.markChanged();
  }

  public get geometry(): Geometry3D {
    return this._geometry;
  }

  public set geometry(value: Geometry3D) {
    if (this.destroyed || value.destroyed) {
      throw new Error('Mesh3D requires live geometry.');
    }

    if (value === this._geometry) {
      return;
    }

    this._unobserve();
    this._geometry = value;
    this._observe();
    this.markChanged();
  }

  public get material(): Material3D {
    return this._material;
  }

  public set material(value: Material3D) {
    if (this.destroyed || value.destroyed) {
      throw new Error('Mesh3D requires a live material.');
    }

    if (value === this._material) {
      return;
    }

    this._unobserve();
    const previous = this._material;
    const wasOwned = this._ownsMaterial;
    this._material = value;
    this._ownsMaterial = false;
    this._observe();
    this.markChanged();

    if (wasOwned) {
      previous.destroy();
    }
  }

  /** Material consumed by native preparation; specialized meshes may supply a borrowed-resource variant. */
  public get renderMaterial(): Material3D {
    return this._material;
  }

  /** Override when vertex deformation changes the authored geometry envelope. */
  // eslint-disable-next-line @typescript-eslint/class-literal-property-style -- Keep virtual dispatch for specialized bounds without allocating a field on every mesh.
  public get hasDeformedBounds(): boolean {
    return false;
  }

  /** @internal This mesh as a sprite. Shared code tests this instead of the class, which would pull sprites into every bundle. */
  // eslint-disable-next-line @typescript-eslint/class-literal-property-style -- Keep virtual dispatch without allocating a field on every mesh.
  public get _asSprite3D(): Sprite3D | null {
    return null;
  }

  /** Matrix used by the renderer. Spatial sprite sizing overrides it without modifying graph transforms. */
  public getRenderMatrix(out: Matrix4): Matrix4 {
    return out.copy(this.getWorldMatrix());
  }

  public override getWorldBounds(out: Box3): Box3 {
    return out.copy(this._geometry.localBounds).applyMatrix4(this.getWorldMatrix());
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    try {
      super.destroy();
    } finally {
      this._unobserve();

      if (this._ownsMaterial) {
        this._material.destroy();
      }
    }
  }

  private _observe(): void {
    if (this._geometry.destroyed || this._material.destroyed) {
      throw new Error('Mesh3D requires live resources.');
    }

    if (!this._geometry._isImmutable) {
      this._geometry.onChanged.add(this._resourceChanged);
      this._geometry.onDestroy.add(this._resourceChanged);
    }

    this._material.onChanged.add(this._resourceChanged);
    this._material.onDestroy.add(this._resourceChanged);
  }

  private _unobserve(): void {
    if (!this._geometry._isImmutable) {
      this._geometry.onChanged.remove(this._resourceChanged);
      this._geometry.onDestroy.remove(this._resourceChanged);
    }

    this._material.onChanged.remove(this._resourceChanged);
    this._material.onDestroy.remove(this._resourceChanged);
  }
}
