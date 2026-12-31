import type { SpatialVertexAttribute } from './Geometry3D';

/** Native spatial vertex layout: position3, normal3, UV2, linear color4. */
export const VERTEX3D_FLOATS = 12;
export const VERTEX3D_STRIDE = VERTEX3D_FLOATS * 4;

const isInteger = (value: unknown): value is number => Number.isInteger(value);

// Asset records have already passed the plain-data check. Validate the numeric
// layout here for both the decoder and callers constructing Geometry3D directly.
export const geometryAttributes = (
  stride: number,
  attributes: ReadonlyArray<SpatialVertexAttribute | Record<string, unknown>> = [],
): readonly SpatialVertexAttribute[] => {
  if (!isInteger(stride) || stride < VERTEX3D_STRIDE || stride > 2048 || stride % 4 !== 0) {
    throw new RangeError('Geometry requires 4-byte aligned stride in [48, 2048].');
  }

  // Only slots 5 through 15 are available. One mask also handles an empty layout.
  let locations = 0;

  return Object.freeze(
    attributes.map(attribute => {
      const { location, components, offset } = attribute;

      if (
        !isInteger(location) ||
        location < 5 ||
        location > 15 ||
        (locations & (1 << location)) !== 0 ||
        (components !== 1 && components !== 2 && components !== 3 && components !== 4) ||
        !isInteger(offset) ||
        offset < VERTEX3D_STRIDE ||
        offset % 4 !== 0 ||
        offset + components * 4 > stride
      ) {
        throw new RangeError('Invalid or duplicate vertex attribute.');
      }

      locations |= 1 << location;

      return Object.freeze({ location, components, offset });
    }),
  );
};

export const geometryVertexCount = (
  stride: number,
  vertices: Float32Array | readonly unknown[],
  indices: Uint16Array | Uint32Array | readonly unknown[],
  native: boolean,
): number => {
  if ((native && !(vertices instanceof Float32Array)) || vertices.length % (stride / 4) !== 0) {
    throw new RangeError('Geometry3D requires complete Float32 vertices.');
  }

  if ((native && !(indices instanceof Uint16Array || indices instanceof Uint32Array)) || indices.length % 3 !== 0) {
    throw new RangeError('Geometry3D requires complete indexed triangles.');
  }

  return vertices.length / (stride / 4);
};
