import type { Vector3Like } from '#math/Vector3';
import type { PointLike } from '#math/PointLike';
import { Vector } from '#math/Vector';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { GpuField } from '#vfx/GpuField';

import type { Material3D } from '#rendering/3d/Material3D';

import { type SpatialPlane } from './SpatialPlane';

/**
 * Resolves a live GpuField (including FluidField.dye/scalars/velocity) into a
 * material before each consuming pass. The field's ping-pong texture is borrowed
 * directly; no readback, duplicate texture, simulation runtime or copy is created.
 * Numeric fields remain linear numeric data; custom materials own their decoding.
 */
export class SpatialFieldBinding {
  private _destroyed = false;
  private readonly _point = new Vector();

  public constructor(
    public readonly field: GpuField,
    public readonly material: Material3D,
  ) {}

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public update(backend: RenderBackend): RenderTexture {
    if (this._destroyed || this.material.destroyed || this.field.destroyed) {
      throw new Error('SpatialFieldBinding requires live borrowed resources.');
    }

    this.field.prepare(backend);
    const texture = this.field.texture;

    if (this.material.sampleTexture !== texture) {
      this.material.texture = texture;
    }

    return texture;
  }

  /** Map a spatial point to native storage UV, including the field's backend orientation. Prepare/update first. */
  public toUv(point: Vector3Like, plane: SpatialPlane, out = new Vector()): Vector {
    if (this._destroyed || this.field.destroyed) {
      throw new Error('SpatialFieldBinding has been destroyed.');
    }

    plane.toPlanar(point, this._point);
    this.field.toUv(this._point.x, this._point.y, out);
    out.y = 0.5 + (out.y - 0.5) * this.field.orientation;

    return out;
  }

  /** Attach an existing planar fluid source or other x/y effect input to a presented object. */
  public positionSource(point: Vector3Like, plane: SpatialPlane, source: PointLike): void {
    if (this._destroyed || this.field.destroyed) {
      throw new Error('SpatialFieldBinding has been destroyed.');
    }

    const position = plane.toPlanar(point, this._point);
    source.x = position.x;
    source.y = position.y;
  }

  /** Borrowed material/field lifetimes remain with their owners. */
  public destroy(): void {
    this._destroyed = true;
  }
}
