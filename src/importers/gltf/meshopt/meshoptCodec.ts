import { fail, GLTF_LIMITS, integer } from '#importers/gltf/gltfChecks';

/** A borrowed compressed slice. Decoders must leave its backing store attached. */
export interface GltfMeshoptBuffer {
  readonly count: number;
  readonly stride: number;
  readonly source: Uint8Array;
  readonly mode: string;
  readonly filter: string;
}

/** Optional decoder. The application owns the module and any workers it configures. */
export interface GltfMeshoptDecoder {
  readonly supported: boolean;
  decodeGltfBufferAsync(
    count: number,
    stride: number,
    source: Uint8Array,
    mode: string,
    filter: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
  /** Optional ordered batch for decoders that can amortize dispatch across a model. */
  decodeGltfBuffersAsync?(views: readonly GltfMeshoptBuffer[], signal?: AbortSignal): Promise<readonly Uint8Array[]>;
}

export const meshoptCodec = (
  mode: unknown,
  filter: unknown,
  stride: number,
  count: number,
  path: string,
  khr: boolean,
): Pick<GltfMeshoptBuffer, 'mode' | 'filter'> => {
  if (mode !== 'ATTRIBUTES' && mode !== 'TRIANGLES' && mode !== 'INDICES') {
    return fail(`${path}.mode`, 'expected ATTRIBUTES, TRIANGLES or INDICES.');
  }

  if (
    (mode === 'ATTRIBUTES' ? stride % 4 !== 0 : (stride !== 2 && stride !== 4) || filter !== 'NONE') ||
    (mode === 'TRIANGLES' && count % 3 !== 0)
  ) {
    fail(path, 'meshopt mode, stride, count and filter are inconsistent.');
  }

  if (filter !== 'NONE' && filter !== 'OCTAHEDRAL' && filter !== 'QUATERNION' && filter !== 'EXPONENTIAL' && !(khr && filter === 'COLOR')) {
    return fail(`${path}.filter`, 'unsupported meshopt filter.');
  }

  if ((['OCTAHEDRAL', 'COLOR'].includes(filter) && ![4, 8].includes(stride)) || (filter === 'QUATERNION' && stride !== 8)) {
    fail(`${path}.filter`, 'filter and stride are inconsistent.');
  }

  return { mode, filter };
};

export const validateMeshoptBuffer = (count: number, stride: number, source: Uint8Array, mode: string, filter: string): void => {
  integer(stride, 'meshopt.byteStride', 1, 256);
  integer(count, 'meshopt.count', 1, Math.floor(GLTF_LIMITS.decodedBytes / stride));
  integer(source.byteLength, 'meshopt.byteLength', 1, GLTF_LIMITS.bufferBytes);
  // Standalone calls accept the union. GltfAssetType applies extension-specific restrictions first.
  meshoptCodec(mode, filter, stride, count, 'meshopt', true);
};
