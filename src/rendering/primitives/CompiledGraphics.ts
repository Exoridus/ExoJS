import { Color } from '#core/Color';
import type { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { PixelSnapMode } from '#rendering/pixelSnap';
import type { RenderNode } from '#rendering/RenderNode';
import { BlendModes } from '#rendering/types';

import { Graphics } from './Graphics';

const vertexStride = 12;
// WebGL2 always treats the type's maximum index as primitive restart.
const maxUint16Vertices = 0xffff;
const maxUint32Vertices = 0xffffffff;
const maxDrawIndices = 0x7fffffff;

interface MeshSource {
  readonly mesh: Mesh;
  readonly transform: Matrix;
  readonly color: number;
}

interface MeshRun {
  readonly alpha: number;
  readonly sources: MeshSource[];
  vertexCount: number;
  indexCount: number;
}

/**
 * Independent, owned snapshot of solid immediate {@link Graphics} drawings.
 *
 * Construct once after authoring the source. Adjacent triangles with equal
 * alpha combine into static {@link Geometry}, retaining native paint order,
 * RGB and float alpha. Child transforms are baked into float32 positions;
 * the source's local transform, visibility, zIndex and cullable flag are copied
 * to this Container. Ancestor transforms and effects are not captured.
 *
 * Only concrete Graphics and its own immediate solid Mesh children qualify.
 * Live `addShape` sources, components, external meshes, textures,
 * gradients, custom materials, vertex colors/UVs, filters, masks, clipping,
 * raster caches, custom cull areas, non-normal blending and pixel snapping
 * reject construction. Invisible children are validated, then omitted.
 * External animation callbacks cannot be detected; compile at an explicit
 * static authoring boundary. Interaction and callbacks are not cloned.
 *
 * The source is borrowed only during construction and is never modified or
 * reparented. Later edits or destruction cannot change this snapshot.
 * Failed construction releases its candidates. {@link destroy} owns every
 * generated Mesh and Geometry, including generated children moved elsewhere.
 * Move this Container as a whole instead of transferring generated children.
 * Native backend recovery uses the retained data without retaining the source.
 *
 * Direct Mesh/Geometry remains appropriate for an already-authored triangle
 * stream or repeated instances sharing Geometry. Compilation adds no renderer
 * and makes no guarantee about frame uploads or GPU memory savings.
 */
export class CompiledGraphics extends Container {
  /** Number of generated meshes at construction; not the live child count. */
  public readonly meshCount: number;

  /**
   * Generated Geometry vertex/index CPU buffer bytes at construction. Excludes
   * Mesh's flattened copies, object overhead, GPU storage and frame uploads.
   */
  public readonly geometryBytes: number;

  private readonly _meshes: Mesh[] = [];
  private readonly _geometries: Geometry[] = [];
  private _destroying = false;

  /**
   * Snapshot a supported source without changing its ownership or content.
   * @throws If any source content is unsupported or invalid, or allocation fails.
   */
  public constructor(source: Graphics) {
    const runs = inspectSource(source);

    super();

    this.meshCount = runs.length;
    this.geometryBytes = runs.reduce(
      (bytes, run) => bytes + run.vertexCount * vertexStride + run.indexCount * (run.vertexCount > maxUint16Vertices ? 4 : 2),
      0,
    );

    try {
      this.position.copy(source.position);
      this.scale.copy(source.scale);
      this.origin.copy(source.origin);
      this.rotation = source.rotation;
      this.skewX = source.skewX;
      this.skewY = source.skewY;
      this.visible = source.visible;
      this.zIndex = source.zIndex;
      this.cullable = source.cullable;
      this.preserveDrawOrder = true;

      for (const run of runs) {
        const geometry = packGeometry(run);

        // Retain ownership before Mesh construction, which can itself fail.
        this._geometries.push(geometry);

        const mesh = new Mesh({ geometry });

        this._meshes.push(mesh);
        mesh.tint = new Color(0xffffff, run.alpha);
        super.addChild(mesh);
      }
    } catch (error) {
      const failures: unknown[] = [error];

      try {
        // Roll back our own constructor without invoking a subclass override
        // whose fields have not been initialized yet.
        CompiledGraphics.prototype.destroy.call(this);
      } catch (cleanupError) {
        failures.push(cleanupError);
      }

      if (failures.length > 1) {
        throw new AggregateError(failures, 'CompiledGraphics construction and cleanup failed.', { cause: error });
      }

      throw error;
    }
  }

  /** Release this Container and all generated meshes and geometries, once. */
  public override destroy(): void {
    if (this.destroyed || this._destroying) {
      return;
    }

    this._destroying = true;
    const failures: unknown[] = [];

    try {
      super.destroy();
    } catch (error) {
      failures.push(error);
    }

    // Container disposed contained meshes. Detached generated meshes remain ours.
    for (const mesh of this._meshes) {
      if (!mesh.destroyed) {
        try {
          mesh.destroy();
        } catch (error) {
          failures.push(error);
        }
      }
    }

    this._meshes.length = 0;

    for (const geometry of this._geometries) {
      try {
        geometry.destroy();
      } catch (error) {
        failures.push(error);
      }
    }

    this._geometries.length = 0;

    if (failures.length > 0) {
      throw failures[0];
    }
  }
}

const inspectNode = (node: RenderNode): Matrix => {
  if (node.filters.length > 0 || node.mask !== null || node.clip || node.cacheAsTexture || node.cullArea !== null) {
    throw new Error('CompiledGraphics does not support filters, masks, clipping, raster caches or custom cull areas.');
  }

  if (node.components.length > 0) {
    throw new Error('CompiledGraphics does not support attached components.');
  }

  const transform = node.getTransform();

  if (
    !Number.isFinite(Math.fround(transform.a)) ||
    !Number.isFinite(Math.fround(transform.b)) ||
    !Number.isFinite(Math.fround(transform.c)) ||
    !Number.isFinite(Math.fround(transform.d)) ||
    !Number.isFinite(Math.fround(transform.x)) ||
    !Number.isFinite(Math.fround(transform.y)) ||
    transform.e !== 0 ||
    transform.f !== 0 ||
    transform.z !== 1
  ) {
    throw new Error('CompiledGraphics requires finite affine transforms representable as float32.');
  }

  return transform;
};

const inspectMesh = (mesh: Mesh, transform: Matrix): void => {
  if (
    mesh.constructor !== Mesh ||
    mesh.destroyed ||
    mesh.texture !== null ||
    mesh.material !== null ||
    mesh.geometry !== null ||
    mesh.colors !== null ||
    mesh.uvs !== null ||
    mesh.blendMode !== BlendModes.Normal ||
    mesh.pixelSnapMode !== PixelSnapMode.None
  ) {
    throw new Error('CompiledGraphics requires solid immediate Mesh children with normal blending and no custom rendering state.');
  }

  if (mesh.vertexCount < 3 || !Number.isInteger(mesh.vertexCount) || mesh.indexCount === 0 || mesh.indexCount % 3 !== 0) {
    throw new Error('CompiledGraphics requires non-empty triangle-list meshes.');
  }

  const { vertices, indices, vertexCount } = mesh;

  for (let index = 0; index < vertices.length; index += 2) {
    const x = vertices[index]!;
    const y = vertices[index + 1]!;

    if (
      !Number.isFinite(Math.fround(transform.a * x + transform.b * y + transform.x)) ||
      !Number.isFinite(Math.fround(transform.c * x + transform.d * y + transform.y))
    ) {
      throw new Error('CompiledGraphics requires finite transformed vertices representable as float32.');
    }
  }

  if (indices !== null) {
    const restartIndex = indices instanceof Uint16Array ? maxUint16Vertices : maxUint32Vertices;

    for (const index of indices) {
      if (index >= vertexCount || index === restartIndex) {
        throw new Error('CompiledGraphics requires in-range triangle indices without primitive-restart markers.');
      }
    }
  }
};

const inspectSource = (source: Graphics): MeshRun[] => {
  if (!(source instanceof Graphics) || source.constructor !== Graphics || source.destroyed) {
    throw new Error('CompiledGraphics requires a concrete, live Graphics source.');
  }

  inspectNode(source);

  const meshes = source._getImmediateMeshes();

  if (meshes === null) {
    throw new Error('CompiledGraphics requires immediate meshes created by the source Graphics, without live shape sources.');
  }

  const runs: MeshRun[] = [];

  for (const mesh of meshes) {
    const transform = inspectNode(mesh);

    inspectMesh(mesh, transform);

    if (!mesh.visible) {
      continue;
    }

    let run = runs.at(-1);

    if (run?.alpha !== mesh.tint.a) {
      run = { alpha: mesh.tint.a, sources: [], vertexCount: 0, indexCount: 0 };
      runs.push(run);
    }

    run.vertexCount += mesh.vertexCount;
    run.indexCount += mesh.indexCount;

    if (run.vertexCount > maxUint32Vertices || run.indexCount > maxDrawIndices) {
      throw new Error('CompiledGraphics exceeds the supported triangle index or draw-count limit.');
    }

    run.sources.push({ mesh, transform, color: (mesh.tint.toRgba8() | 0xff000000) >>> 0 });
  }

  return runs;
};

const packGeometry = (run: MeshRun): Geometry => {
  const vertexData = new ArrayBuffer(run.vertexCount * vertexStride);
  const data = new DataView(vertexData);
  const indices = run.vertexCount > maxUint16Vertices ? new Uint32Array(run.indexCount) : new Uint16Array(run.indexCount);
  let vertexOffset = 0;
  let indexOffset = 0;

  for (const { mesh, transform, color } of run.sources) {
    const { vertices } = mesh;

    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      const x = vertices[vertex * 2]!;
      const y = vertices[vertex * 2 + 1]!;
      const offset = (vertexOffset + vertex) * vertexStride;

      data.setFloat32(offset, transform.a * x + transform.b * y + transform.x, true);
      data.setFloat32(offset + 4, transform.c * x + transform.d * y + transform.y, true);
      data.setUint32(offset + 8, color, true);
    }

    for (let index = 0; index < mesh.indexCount; index++) {
      indices[indexOffset++] = vertexOffset + (mesh.indices?.[index] ?? index);
    }

    vertexOffset += mesh.vertexCount;
  }

  return new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 8 },
    ],
    vertexData,
    stride: vertexStride,
    indices,
    usage: 'static',
  });
};
