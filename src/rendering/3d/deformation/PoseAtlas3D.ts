import { Matrix4 } from '#math/Matrix4';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';

import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { Material3D } from '#rendering/3d/Material3D';

import { DeformationMaterial } from './deformationRendering';
import type { DeformedMesh3D } from './DeformedMesh3D';
import type { MorphTargets3D } from './MorphTargets3D';
import type { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';
import type { SkinWeights3D } from './SkinWeights3D';

// Fits even the WebGL2 minimum. A row is one complete, unquantized pose.
const limit = 2048;

interface Layout {
  readonly geometry: Geometry3D;
  readonly material: Material3D;
  readonly definition: SkeletonDefinition3D;
  readonly weights: SkinWeights3D;
  readonly targets: MorphTargets3D | undefined;
}

/**
 * Optional instanced submission for a group of compatible skinned primitives.
 * Add one mesh from each character before preparing views. Joints, animation,
 * transforms, bounds and materials remain owned by the original characters.
 */
export class PoseAtlas3D {
  private readonly _rows: Array<DeformedMesh3D | null> = [];
  private readonly _versions: number[] = [];
  private readonly _free: number[] = [];
  private readonly _matrix = new Matrix4();
  private _layout: Layout | null = null;
  private _texture: DataTexture<TextureFormat.Rgba32F> | null = null;
  private _binding: DeformationMaterial | null = null;
  private _destroyed = false;

  /** Reserve rows on first admission. Grows geometrically up to 2048 characters. */
  public constructor(private readonly _initialCapacity = 16) {
    if (!Number.isInteger(_initialCapacity) || _initialCapacity < 1 || _initialCapacity > limit) {
      throw new RangeError('Pose atlas capacity must be an integer from 1 to 2048.');
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Number of enrolled primitives, including hidden characters. */
  public get size(): number {
    return this._rows.length - this._free.length;
  }

  /** Allocated rows. Zero before use and after the last removal. */
  public get capacity(): number {
    return this._texture?.height ?? 0;
  }

  /** Bytes in one RGBA32F atlas, excluding the equally sized CPU restoration copy. */
  public get byteLength(): number {
    return this._texture?.buffer.byteLength ?? 0;
  }

  /**
   * The first member selects geometry, material, skeleton definition, skin weights
   * and optional morph targets by identity. Returns false without taking ownership
   * for an incompatible mesh, another atlas's member, or a full atlas.
   */
  public tryAdd(mesh: DeformedMesh3D): boolean {
    if (this._destroyed || mesh.destroyed || mesh.deformation.destroyed) {
      throw new Error('Pose atlas admission requires a live atlas and mesh.');
    }

    const { skin, morph } = mesh.deformation;

    if (mesh._poseAtlas !== null) {
      return mesh._poseAtlas === this && this._compatible(mesh);
    }

    if (skin === null || this.size === limit || !this._compatible(mesh)) {
      return false;
    }

    const width = 4 + skin.pose.jointCount * 4 + (morph?.weights.count ?? 0);

    if (width > limit) {
      return false;
    }

    const previous = this.size === this.capacity ? this._grow(mesh, width, skin.pose.definition, skin.weights) : null;

    const row = this._free.pop() ?? this._rows.length;
    this._rows[row] = mesh;
    this._versions[row] = -1;

    // Retiring either material can synchronously enroll another character.
    // Publish both sides of the membership before dispatching destroy callbacks.
    try {
      mesh._bindAtlas(this, row);
    } finally {
      previous?.destroy();
    }

    return this._rows[mesh._poseRow] === mesh;
  }

  /** Return to individual rendering. Stale removals cannot affect a reused row. */
  public remove(mesh: DeformedMesh3D): boolean {
    const row = mesh._poseRow;

    if (this._rows[row] !== mesh) {
      return false;
    }

    this._rows[row] = null;
    this._free.push(row);
    mesh._bindAtlas(null, 0);

    if (this.size === 0) {
      this._rows.length = this._free.length = this._versions.length = 0;
      const binding = this._binding;
      this._texture = this._binding = this._layout = null;
      binding?.destroy();
    }

    return true;
  }

  /** Detach all borrowed meshes and release the shared binding. */
  public destroy(): void {
    this._destroyed = true;

    for (const mesh of this._rows) {
      if (mesh !== null) {
        this.remove(mesh);
      }
    }
  }

  /** @internal */
  public _prepare(mesh: DeformedMesh3D): Material3D | null {
    const row = mesh._poseRow;
    const binding = this._binding;

    if (binding === null || this._rows[row] !== mesh) {
      throw new Error('Stale pose atlas member.');
    }

    if (!this._compatible(mesh)) {
      this.remove(mesh);

      return null;
    }

    binding.update();
    const deformation = mesh.deformation;
    deformation.update(mesh.getRenderMatrix(this._matrix));

    if (this._versions[row] !== deformation.version) {
      binding.writePose(deformation, row);
      this._versions[row] = deformation.version;
    }

    return binding;
  }

  private _grow(mesh: DeformedMesh3D, width: number, definition: SkeletonDefinition3D, weights: SkinWeights3D): DeformationMaterial | null {
    const height = this.capacity === 0 ? this._initialCapacity : Math.min(limit, this.capacity * 2);
    const texture = new DataTexture({ width, height, format: TextureFormat.Rgba32F });

    if (this._texture !== null) {
      texture.buffer.set(this._texture.buffer);
    }

    const previous = this._binding;
    this._binding = new DeformationMaterial(mesh.material, mesh.deformation, null, texture);
    this._texture = texture;
    this._layout ??= {
      geometry: mesh.geometry,
      material: mesh.material,
      definition,
      weights,
      targets: mesh.deformation.morph?.targets,
    };

    // A replacement binding must also reach retained preparations in other roots.
    for (const member of this._rows) {
      member?.markChanged();
    }

    return previous;
  }

  private _compatible(mesh: DeformedMesh3D): boolean {
    const { skin, morph } = mesh.deformation;
    const layout = this._layout;
    const material = mesh.material;

    return (
      // A replacement shader can repurpose the upper flag bits or the instance index.
      material.shader === (material._nativeShader ?? null) &&
      (material.transparency === 'opaque' || material.transparency === 'cutout') &&
      (layout === null ||
        (mesh.geometry === layout.geometry &&
          material === layout.material &&
          skin?.pose.definition === layout.definition &&
          skin.weights === layout.weights &&
          morph?.targets === layout.targets))
    );
  }
}
