import { checkAbort, type DecodeBudget, fail, integer, record, reference } from './gltfData';
import type { GltfTables } from './gltfDocument';

export const meshoptExtension = 'EXT_meshopt_compression';

/** Optional decoder. The application owns the module and any workers it configures. */
export interface GltfMeshoptDecoder {
  readonly supported: boolean;
  decodeGltfBufferAsync(count: number, stride: number, source: Uint8Array, mode: string, filter: string): Promise<Uint8Array>;
}

interface MeshoptView {
  readonly buffer: number;
  readonly offset: number;
  readonly length: number;
  readonly count: number;
  readonly stride: number;
  readonly mode: string;
  readonly filter: string;
}

const meshoptCodec = (
  mode: unknown,
  filter: unknown,
  stride: number,
  count: number,
  path: string,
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

  if (filter !== 'NONE' && filter !== 'OCTAHEDRAL' && filter !== 'QUATERNION' && filter !== 'EXPONENTIAL') {
    return fail(`${path}.filter`, 'unsupported EXT meshopt filter.');
  }

  if ((filter === 'OCTAHEDRAL' && stride !== 4 && stride !== 8) || (filter === 'QUATERNION' && stride !== 8)) {
    fail(`${path}.filter`, 'filter and stride are inconsistent.');
  }

  return { mode, filter };
};

export const planMeshoptViews = (
  tables: GltfTables,
  bufferLengths: readonly number[],
  budget: DecodeBudget,
): ReadonlyArray<MeshoptView | undefined> => {
  const fallbacks = new Set<number>();

  for (const [index, buffer] of tables.buffers.entries()) {
    const path = `buffers[${index}].extensions`;
    const data = buffer.extensions === undefined ? undefined : record(buffer.extensions, path)[meshoptExtension];

    if (data !== undefined && record(data, `${path}.${meshoptExtension}`).fallback === true) {
      fallbacks.add(index);
    }
  }

  return tables.bufferViews.map((view, index) => {
    const path = `bufferViews[${index}]`;
    const parent = integer(view.buffer, `${path}.buffer`, 0, bufferLengths.length - 1);
    const data = view.extensions === undefined ? undefined : record(view.extensions, `${path}.extensions`)[meshoptExtension];

    if (data === undefined) {
      if (fallbacks.has(parent)) {
        fail(path, 'uncompressed view references a meshopt fallback-only buffer.');
      }

      return;
    }

    const ext = `${path}.extensions.${meshoptExtension}`;
    const source = record(data, ext);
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
      (view.byteStride !== undefined && view.byteStride !== stride)
    ) {
      fail(ext, 'compressed or decoded byte range does not match the buffer declarations.');
    }

    budget.add(size, ext);

    return { buffer, offset, length, count, stride, ...meshoptCodec(source.mode, source.filter ?? 'NONE', stride, count, ext) };
  });
};

export const decodeMeshoptView = async (
  view: MeshoptView,
  buffers: readonly ArrayBuffer[],
  decoder: GltfMeshoptDecoder,
  index: number,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  checkAbort(signal);
  const path = `bufferViews[${index}].extensions.${meshoptExtension}`;
  const source = new Uint8Array(reference(view.buffer, buffers, path), view.offset, view.length);

  if (view.mode === 'ATTRIBUTES' && source[0] !== 0xa0) {
    return fail(path, 'EXT meshopt attribute views require bitstream version 0.');
  }

  let bytes: Uint8Array;

  try {
    bytes = await decoder.decodeGltfBufferAsync(view.count, view.stride, source, view.mode, view.filter);
  } catch (error) {
    checkAbort(signal);

    return fail(path, `meshopt decoder failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  checkAbort(signal);

  if (bytes.byteLength !== view.count * view.stride) {
    return fail(path, 'meshopt decoder returned an unexpected byte length.');
  }

  return bytes;
};
