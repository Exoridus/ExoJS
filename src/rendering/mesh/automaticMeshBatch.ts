import { Geometry } from '#rendering/geometry/Geometry';
import type { DrawCommand } from '#rendering/plan/renderCommand';

import { Mesh } from './Mesh';

interface BatchSource {
  readonly mesh: Mesh;
  readonly command: DrawCommand | null;
}

interface Member {
  readonly mesh: Mesh;
  readonly geometry: Geometry;
  readonly version: number;
}

interface Entry {
  readonly members: Member[];
  readonly mesh: Mesh;
  readonly vertexCount: number;
  readonly dispose: () => void;
  frame: number;
}

const maxEntries = 256;
const maxIdleFrames = 120;
/** Bound one upload and keep unchanged chunks reusable during edits or appends. @internal */
export const automaticMeshBatchVertexLimit = 16384;
const maxRetainedVertices = 64 * automaticMeshBatchVertexLimit;

/**
 * Renderer-owned packs of consecutive immutable Graphics geometry. Mesh identities,
 * transforms and tint stay in the native scene graph and shared transform storage.
 * @internal
 */
export class AutomaticMeshBatchCache {
  private readonly _entries = new Map<Mesh, Entry>();
  private _retainedVertices = 0;
  private _frame = -1;
  private _protectedEntries = 0;
  private _protectedVertices = 0;

  public get(sources: readonly BatchSource[], start: number, end: number, frame: number): Mesh | null {
    if (this._frame !== frame) {
      this._frame = frame;
      this._protectedEntries = 0;
      this._protectedVertices = 0;
    }

    const first = sources[start]!.mesh;
    let entry = this._entries.get(first);

    if (entry !== undefined && !this._matches(entry, sources, start, end)) {
      // Another planned run or open pass may still reference this exact pack.
      if (entry.frame === frame) {
        return null;
      }

      entry.dispose();
      entry = undefined;
    }

    if (entry !== undefined) {
      if (entry.frame !== frame) {
        entry.frame = frame;
        this._protectedEntries++;
        this._protectedVertices += entry.vertexCount;
      }

      return entry.mesh;
    }

    // Reject a saturated working set before allocating or walking resident packs.
    if (this._protectedEntries >= maxEntries) {
      return null;
    }

    let vertexCount = 0;
    let indexCount = 0;

    for (let i = start; i < end; i++) {
      const mesh = sources[i]!.mesh;
      const geometry = mesh._renderGeometry;

      if (geometry === null || !mesh._autoBatchGeometry) {
        throw new Error('Automatic mesh packing requires native immutable geometry.');
      }

      vertexCount += mesh._renderVertexCount;
      indexCount += mesh._renderIndexCount;
    }

    if (this._protectedVertices + vertexCount > maxRetainedVertices) {
      return null;
    }

    for (const candidate of this._entries.values()) {
      if (
        candidate.frame !== frame &&
        (frame - candidate.frame > maxIdleFrames ||
          this._entries.size >= maxEntries ||
          this._retainedVertices + vertexCount > maxRetainedVertices)
      ) {
        candidate.dispose();
      }
    }

    const members: Member[] = [];
    const buffer = new ArrayBuffer(vertexCount * 20);
    const floats = new Float32Array(buffer);
    const words = new Uint32Array(buffer);
    // The highest Uint16 index is reserved for primitive restart in WebGL2.
    const indices = vertexCount > 0xffff ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
    let vertexOffset = 0;
    let indexOffset = 0;

    for (let sourceIndex = start; sourceIndex < end; sourceIndex++) {
      const mesh = sources[sourceIndex]!.mesh;
      const sourceGeometry = mesh._renderGeometry!;
      members.push({ mesh, geometry: sourceGeometry, version: sourceGeometry.version });
      const vertices = mesh._renderVertices;
      const uvs = mesh._renderUvs;
      const colors = mesh._renderColors;
      const sourceIndices = mesh._renderIndices;
      const count = mesh._renderVertexCount;

      for (let i = 0; i < count; i++) {
        const offset = (vertexOffset + i) * 5;

        floats[offset] = vertices[i * 2]!;
        floats[offset + 1] = vertices[i * 2 + 1]!;
        floats[offset + 2] = uvs?.[i * 2] ?? 0;
        floats[offset + 3] = uvs?.[i * 2 + 1] ?? 0;
        words[offset + 4] = colors?.[i] ?? 0xffffffff;
      }

      for (let i = 0; i < mesh._renderIndexCount; i++) {
        indices[indexOffset++] = vertexOffset + (sourceIndices?.[i] ?? i);
      }

      vertexOffset += count;
    }

    const geometry = new Geometry({
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
        { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
        { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
      ],
      vertexData: buffer,
      stride: 20,
      indices,
    });
    const packed = new Mesh({ geometry });

    const dispose = (): void => {
      const current = this._entries.get(first);

      if (current?.mesh !== packed) {
        return;
      }

      this._entries.delete(first);
      this._retainedVertices -= vertexCount;

      if (current.frame === this._frame) {
        this._protectedEntries--;
        this._protectedVertices -= vertexCount;
      }

      for (const member of members) {
        member.geometry._offDispose(dispose);
      }

      geometry.destroy();
      packed.destroy();
      members.length = 0;
    };

    this._entries.set(first, { members, mesh: packed, vertexCount, dispose, frame });
    this._retainedVertices += vertexCount;
    this._protectedEntries++;
    this._protectedVertices += vertexCount;

    for (const member of members) {
      member.geometry._onDispose(dispose);
    }

    return packed;
  }

  public clear(): void {
    for (const entry of this._entries.values()) {
      entry.dispose();
    }
  }

  private _matches(entry: Entry, sources: readonly BatchSource[], start: number, end: number): boolean {
    if (entry.members.length !== end - start) {
      return false;
    }

    for (let i = start; i < end; i++) {
      const source = sources[i]!.mesh;
      const member = entry.members[i - start]!;

      if (
        member.mesh !== source ||
        member.geometry !== source._renderGeometry ||
        member.version !== member.geometry.version ||
        !source._autoBatchGeometry ||
        source.destroyed
      ) {
        return false;
      }
    }

    return true;
  }
}

/** Write one transform slot index per vertex while retaining the authored triangle order. @internal */
export const packAutomaticMeshNodeIndices = (sources: readonly BatchSource[], start: number, end: number, target: Uint32Array): number => {
  let offset = 0;
  let max = 0;

  for (let i = start; i < end; i++) {
    const source = sources[i]!;
    const count = source.mesh._renderVertexCount;
    const nodeIndex = source.command!.nodeIndex >>> 0;

    target.fill(nodeIndex, offset, offset + count);
    offset += count;
    max = Math.max(max, nodeIndex);
  }

  return max;
};
