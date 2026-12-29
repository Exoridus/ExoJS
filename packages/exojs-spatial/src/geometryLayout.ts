import type { SpatialVertexAttribute } from './Geometry3D';

/** Native spatial vertex layout: position3, normal3, UV2, linear color4. */
export const VERTEX3D_FLOATS = 12;
export const VERTEX3D_STRIDE = VERTEX3D_FLOATS * 4;

export const geometryAttributes = (
  stride: number,
  attributes: readonly SpatialVertexAttribute[] = [],
): readonly SpatialVertexAttribute[] => {
  if (!Number.isInteger(stride) || stride < VERTEX3D_STRIDE || stride > 2048 || stride % 4 !== 0) {
    throw new RangeError('Geometry stride must be a multiple of four in [48, 2048].');
  }

  const locations = new Set<number>();

  return Object.freeze(
    attributes.map(attribute => {
      const { location, components, offset } = attribute;

      if (
        !Number.isInteger(location) ||
        location < 5 ||
        location > 15 ||
        locations.has(location) ||
        ![1, 2, 3, 4].includes(components) ||
        !Number.isInteger(offset) ||
        offset < VERTEX3D_STRIDE ||
        offset % 4 !== 0 ||
        offset + components * 4 > stride
      ) {
        throw new RangeError('Invalid or overlapping built-in spatial vertex attribute.');
      }

      locations.add(location);

      return Object.freeze({ location, components, offset });
    }),
  );
};

export const geometryVertexCount = (stride: number, floats: number, indices: number): number => {
  const bytes = floats * Float32Array.BYTES_PER_ELEMENT;

  if (bytes % stride !== 0) {
    throw new RangeError('Geometry3D vertices must contain complete vertices for its declared stride.');
  }

  if (indices % 3 !== 0) {
    throw new RangeError('Geometry3D indices must contain complete indexed triangles.');
  }

  return bytes / stride;
};
