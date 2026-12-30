import { checkAbort, type DecodeBudget, fail, GLTF_LIMITS, integer, record, reference, requireGltfValue } from './gltfData';
import type { GltfTables } from './gltfDocument';

const extMeshopt = 'EXT_meshopt_compression';
const khrMeshopt = 'KHR_meshopt_compression';
export const meshoptExtensions = [extMeshopt, khrMeshopt] as const;
type MeshoptExtension = (typeof meshoptExtensions)[number];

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

interface MeshoptView {
  readonly extension: MeshoptExtension;
  readonly buffer: number;
  readonly offset: number;
  readonly length: number;
  readonly count: number;
  readonly stride: number;
  readonly mode: string;
  readonly filter: string;
}

export const permitsFallbackBounds = (view: MeshoptView | undefined): boolean => view?.extension === khrMeshopt && view.filter !== 'NONE';

export const meshoptCodec = (
  mode: unknown,
  filter: unknown,
  stride: number,
  count: number,
  path: string,
  khr: boolean,
): Pick<MeshoptView, 'mode' | 'filter'> => {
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

const meshoptEntry = (extensions: unknown, path: string, tables: GltfTables): MeshoptExtension | undefined => {
  if (extensions === undefined) {
    return;
  }

  const entries = record(extensions, path);
  const [first, second] = meshoptExtensions.filter(extension => entries[extension] !== undefined);

  if (second !== undefined || (first !== undefined && !tables.extensions.has(first))) {
    fail(path, 'meshopt extensions must be declared and EXT and KHR cannot share a buffer or buffer view.');
  }

  return first;
};

export const planMeshoptViews = (
  tables: GltfTables,
  bufferLengths: readonly number[],
  hasFallback: (buffer: number) => boolean,
  budget: DecodeBudget | undefined,
): ReadonlyArray<MeshoptView | undefined> => {
  const reported = new Set<MeshoptExtension>();
  const fallbacks = new Map<number, MeshoptExtension>();

  for (const [index, buffer] of tables.buffers.entries()) {
    const path = `buffers[${index}].extensions`;
    const extension = meshoptEntry(buffer.extensions, path, tables);

    if (extension !== undefined && record(record(buffer.extensions, path)[extension], `${path}.${extension}`).fallback === true) {
      fallbacks.set(index, extension);
    }
  }

  return tables.bufferViews.map((view, index) => {
    const path = `bufferViews[${index}]`;
    const parent = integer(view.buffer, `${path}.buffer`, 0, bufferLengths.length - 1);
    const extension = meshoptEntry(view.extensions, `${path}.extensions`, tables);
    const fallback = fallbacks.get(parent);

    if (fallback !== undefined && fallback !== extension) {
      fail(path, 'view must use the meshopt extension of its fallback buffer.');
    }

    if (extension === undefined) {
      return;
    }

    const ext = `${path}.extensions.${extension}`;

    if (!tables.requiredExtensions.has(extension) && !hasFallback(parent)) {
      fail(
        ext,
        `optional ${extension} needs an uncompressed fallback buffer. Supply its bytes or declare the extension in extensionsRequired.`,
      );
    }

    // Unused compressed streams need neither a decode allocation nor a network request.
    if (budget === undefined) {
      if (!reported.has(extension)) {
        reported.add(extension);
        tables.diagnostics.push(
          Object.freeze({
            code: 'decoder-fallback',
            path: ext,
            message: `No ${extension} decoder installed. Using uncompressed views.`,
          }),
        );
      }

      return;
    }

    const source = record(record(view.extensions, `${path}.extensions`)[extension], ext);
    const buffer = integer(source.buffer, `${ext}.buffer`, 0, bufferLengths.length - 1);
    const offset = integer(source.byteOffset ?? 0, `${ext}.byteOffset`);
    const length = integer(source.byteLength, `${ext}.byteLength`, 1);
    const count = integer(source.count, `${ext}.count`, 1);
    const stride = integer(source.byteStride, `${ext}.byteStride`, 1, 256);
    const size = integer(view.byteLength, `${path}.byteLength`, 1);
    const start = integer(view.byteOffset ?? 0, `${path}.byteOffset`);

    if (
      fallbacks.has(buffer) ||
      length > reference(buffer, bufferLengths, ext) - offset ||
      size > reference(parent, bufferLengths, path) - start ||
      size !== count * stride ||
      (extension === extMeshopt && view.byteStride !== undefined && view.byteStride !== stride)
    ) {
      fail(ext, 'compressed or decoded byte range does not match the buffer declarations.');
    }

    budget.add(size, ext);

    return {
      extension,
      buffer,
      offset,
      length,
      count,
      stride,
      ...meshoptCodec(source.mode, source.filter ?? 'NONE', stride, count, ext, extension === khrMeshopt),
    };
  });
};

/** @internal Index in the compressed subset, before mapping back to the source document. */
export class MeshoptBatchError extends Error {
  public constructor(
    public readonly index: number,
    message: string,
  ) {
    super(message);
  }
}

export const decodeMeshoptViews = async (
  plans: ReadonlyArray<MeshoptView | undefined>,
  buffers: readonly ArrayBuffer[],
  decoder: GltfMeshoptDecoder,
  signal?: AbortSignal,
): Promise<ReadonlyArray<Uint8Array | undefined>> => {
  const requests: GltfMeshoptBuffer[] = [];
  const paths: string[] = [];
  const indices: number[] = [];
  const result: Array<Uint8Array | undefined> = [];

  for (const [index, view] of plans.entries()) {
    if (view === undefined) {
      continue;
    }

    const path = `bufferViews[${index}].extensions.${view.extension}`;
    const source = new Uint8Array(reference(view.buffer, buffers, path), view.offset, view.length);

    if (view.mode === 'ATTRIBUTES' && source[0] !== 0xa0 && !(view.extension === khrMeshopt && source[0] === 0xa1)) {
      fail(path, `unsupported attribute bitstream version for ${view.extension}.`);
    }

    const { count, stride, mode, filter } = view;
    requests.push({ count, stride, source, mode, filter });
    paths.push(path);
    indices.push(index);
  }

  if (requests.length === 0) {
    return result;
  }

  checkAbort(signal);
  let current = 0;

  try {
    let batch: readonly Uint8Array[] | undefined;

    if (decoder.decodeGltfBuffersAsync) {
      batch = await decoder.decodeGltfBuffersAsync(requests, signal);
      checkAbort(signal);

      if (!Array.isArray(batch) || batch.length !== requests.length) {
        throw new Error('unexpected buffer count.');
      }
    }

    for (const [i, request] of requests.entries()) {
      current = i;
      const { count, stride, source, mode, filter } = request;
      const bytes = batch === undefined ? await decoder.decodeGltfBufferAsync(count, stride, source, mode, filter, signal) : batch[i];
      checkAbort(signal);

      if (bytes?.byteLength !== count * stride) {
        throw new Error('meshopt decoder returned an unexpected byte length.');
      }

      result[requireGltfValue(indices[i])] = bytes;
    }
  } catch (error) {
    checkAbort(signal);
    const index = error instanceof MeshoptBatchError ? error.index : current;
    fail(paths[index] ?? 'bufferViews', `meshopt decoder failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  return result;
};
