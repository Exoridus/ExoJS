import type { Rectangle } from '#math/Rectangle';
import { triangulate } from '#math/triangulate';
import type { Texture } from '#rendering/texture/Texture';

/** A texture and the frame of it an attachment shows. */
export interface SkeletonRegion {
  readonly texture: Texture;
  /** Frame in texture pixels; `null` shows the whole texture. */
  readonly frame: Rectangle | null;
  /** Optional packed-atlas layout. `frame` is the stored rectangle; offsets are from the unrotated original's top left. */
  readonly atlas?: {
    readonly rotation: 0 | 90 | 180 | 270;
    readonly originalWidth: number;
    readonly originalHeight: number;
    readonly offsetX: number;
    readonly offsetY: number;
  };
}

/** Options for a {@link RegionAttachment} created in code. */
export interface RegionAttachmentOptions {
  readonly x?: number;
  readonly y?: number;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly width?: number;
  readonly height?: number;
  readonly pivotX?: number;
  readonly pivotY?: number;
}

/**
 * A rigid image carried by a slot's bone: the building block of cutout
 * characters. Immutable; create a new one to swap equipment or textures at
 * runtime and assign it with {@link Slot.attachment}.
 */
export class RegionAttachment {
  public readonly type = 'region';
  public readonly x: number;
  public readonly y: number;
  public readonly rotation: number;
  public readonly scaleX: number;
  public readonly scaleY: number;
  /** Displayed size, or `null` to use the region's own size. */
  public readonly width: number | null;
  public readonly height: number | null;
  public readonly pivotX: number;
  public readonly pivotY: number;

  public constructor(
    public readonly name: string,
    public readonly region: SkeletonRegion,
    options: RegionAttachmentOptions = {},
  ) {
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.rotation = options.rotation ?? 0;
    this.scaleX = options.scaleX ?? 1;
    this.scaleY = options.scaleY ?? 1;
    this.width = options.width ?? null;
    this.height = options.height ?? null;
    this.pivotX = options.pivotX ?? 0.5;
    this.pivotY = options.pivotY ?? 0.5;

    for (const [key, value] of Object.entries(this)) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new Error(`RegionAttachment "${name}" has a non-finite ${key}.`);
      }
    }
  }
}

/**
 * A textured triangle mesh evaluated on the CPU each frame. Rigid meshes move
 * with their slot's bone; weighted meshes blend several bones per vertex.
 * Created from a {@link SkeletonDefinition}.
 */
export class MeshAttachment {
  public readonly type = 'mesh';

  /** @internal */
  public constructor(
    public readonly name: string,
    public readonly region: SkeletonRegion,
    /** Number of vertices. */
    public readonly vertexCount: number,
    /** Region-relative `u, v` pairs. */
    public readonly uvs: Float32Array,
    public readonly triangles: Uint16Array | Uint32Array,
    /** Bone-space `x, y` pairs of a rigid mesh, `null` for a weighted one. */
    public readonly vertices: Float64Array | null,
    /** Per vertex, the first influence index; `vertexCount + 1` entries. `null` for a rigid mesh. */
    public readonly influenceStarts: Int32Array | null,
    /** Bone index of each influence. */
    public readonly influenceBones: Int32Array | null,
    public readonly influenceWeights: Float64Array | null,
    /** The vertex in each influence bone's setup space, `x, y` per influence. */
    public readonly influenceOffsets: Float64Array | null,
    /** Shape offsets by name: bone-space `x, y` per vertex of a rigid mesh, per influence of a weighted one. */
    public readonly shapes: ReadonlyMap<string, Float64Array> = new Map(),
  ) {}

  public get weighted(): boolean {
    return this.influenceStarts !== null;
  }
}

/** An invisible polygon in its slot bone's space; read it with {@link Skeleton.getBoxPolygon}. */
export class BoxAttachment {
  public readonly type = 'box';

  public constructor(
    public readonly name: string,
    /** Bone-space `x, y` pairs. */
    public readonly vertices: Float64Array,
  ) {
    if (vertices.length < 6 || vertices.length % 2 !== 0) {
      throw new Error(`BoxAttachment "${name}" needs at least three x, y pairs.`);
    }
  }
}

/** Signed area of the polygon given as flat `x, y` pairs. */
export const polygonArea = (vertices: ArrayLike<number>): number => {
  let area = 0;

  for (let i = 0, j = vertices.length - 2; i < vertices.length; j = i, i += 2) {
    area += vertices[j]! * vertices[i + 1]! - vertices[i]! * vertices[j + 1]!;
  }

  return area / 2;
};

/**
 * A clipping polygon in its slot bone's space: while shown, it clips the slots
 * drawn after it through slot `end` to its shape. See {@link ClipAttachmentDefinition}.
 */
export class ClipAttachment {
  public readonly type = 'clip';
  /** Vertex indices, three per triangle, of the polygon's triangulation. */
  public readonly triangles: Uint32Array;

  /**
   * @param end Index of the last clipped slot, or -1 for every slot drawn after this one.
   * @throws When the polygon has fewer than three points or no area, or `end` is not a slot index or -1.
   */
  public constructor(
    public readonly name: string,
    /** Bone-space `x, y` pairs. */
    public readonly vertices: Float64Array,
    public readonly end = -1,
  ) {
    if (vertices.length < 6 || vertices.length % 2 !== 0) {
      throw new Error(`ClipAttachment "${name}" needs at least three x, y pairs.`);
    }

    if (!Number.isInteger(end) || end < -1) {
      throw new Error(`ClipAttachment "${name}" needs a slot index or -1 as its end (got ${end}).`);
    }

    // A collinear outline would silently clip everything away.
    if (Math.abs(polygonArea(vertices)) < 1e-9) {
      throw new Error(`ClipAttachment "${name}" has a polygon without area.`);
    }

    this.triangles = triangulate(vertices);
  }
}

/** Drawing or clipping data held by a skeleton slot. Check the attachment kind before reading mesh vertices or region data. */
export type Attachment = RegionAttachment | MeshAttachment | BoxAttachment | ClipAttachment;
