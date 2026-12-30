import { fail, GLTF_LIMITS } from './gltfData';

interface Box {
  readonly type: number;
  readonly start: number;
  readonly end: number;
}

const boxes = function* (view: DataView, start: number, end: number, path: string): Iterable<Box> {
  for (let offset = start, count = 0; offset < end; count++) {
    if (end - offset < 8 || count >= GLTF_LIMITS.bufferViews) {
      fail(path, 'AVIF box header is truncated or the box count exceeds the limit.');
    }

    const size = view.getUint32(offset);
    const header = size === 1 ? 16 : 8;
    const remaining = end - offset;
    const length = size === 1 && remaining >= 16 ? Number(view.getBigUint64(offset + 8)) : size || remaining;

    if (length < header || length > remaining) {
      fail(path, 'AVIF box exceeds its containing range.');
    }

    yield { type: view.getUint32(offset + 4), start: offset + header, end: offset + length };
    offset += length;
  }
};

/** Bound every declared still-image extent before invoking the platform decoder. */
export const avifDimensions = (view: DataView, path: string): readonly [number, number] => {
  const top = [...boxes(view, 0, view.byteLength, path)];
  const ftyp = top[0];
  const [meta, duplicate] = top.filter(box => box.type === 0x6d657461);

  if (
    ftyp?.type !== 0x66747970 ||
    ftyp.end - ftyp.start < 8 ||
    ftyp.end - ftyp.start > 4096 ||
    meta === undefined ||
    duplicate !== undefined ||
    meta.end - meta.start < 4
  ) {
    return fail(path, 'AVIF requires a file type and a complete metadata box.');
  }

  const brands = [view.getUint32(ftyp.start)];

  for (let offset = ftyp.start + 8; offset + 4 <= ftyp.end; offset += 4) {
    brands.push(view.getUint32(offset));
  }

  if (!brands.includes(0x61766966) || brands.includes(0x61766973)) {
    return fail(path, 'glTF AVIF requires a static avif brand without an avis sequence.', 'unsupported');
  }

  let width = 0;
  let height = 0;

  for (const properties of boxes(view, meta.start + 4, meta.end, path)) {
    if (properties.type !== 0x69707270) {
      continue;
    }

    for (const container of boxes(view, properties.start, properties.end, path)) {
      if (container.type !== 0x6970636f) {
        continue;
      }

      for (const property of boxes(view, container.start, container.end, path)) {
        if (property.type === 0x69737065 && property.end - property.start === 12) {
          width = Math.max(width, view.getUint32(property.start + 4));
          height = Math.max(height, view.getUint32(property.start + 8));
        }
      }
    }
  }

  return [width, height];
};
