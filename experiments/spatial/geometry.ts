export interface SpatialGeometry {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
}

// Position xyz, normal xyz, UV. This data deliberately never enters stock Mesh,
// whose position contract is two-dimensional.
export const quadGeometry: SpatialGeometry = {
  vertices: new Float32Array([
    -0.5, -0.5, 0, 0, 0, 1, 0, 1, 0.5, -0.5, 0, 0, 0, 1, 1, 1, 0.5, 0.5, 0, 0, 0, 1, 1, 0, -0.5, 0.5, 0, 0, 0, 1, 0, 0,
  ]),
  indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
};

const cubeVertices: number[] = [];
const cubeIndices: number[] = [];
const faces = [
  [
    [0, 0, 1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ],
  [
    [0, 0, -1],
    [1, -1, -1],
    [-1, -1, -1],
    [-1, 1, -1],
    [1, 1, -1],
  ],
  [
    [1, 0, 0],
    [1, -1, 1],
    [1, -1, -1],
    [1, 1, -1],
    [1, 1, 1],
  ],
  [
    [-1, 0, 0],
    [-1, -1, -1],
    [-1, -1, 1],
    [-1, 1, 1],
    [-1, 1, -1],
  ],
  [
    [0, 1, 0],
    [-1, 1, 1],
    [1, 1, 1],
    [1, 1, -1],
    [-1, 1, -1],
  ],
  [
    [0, -1, 0],
    [-1, -1, -1],
    [1, -1, -1],
    [1, -1, 1],
    [-1, -1, 1],
  ],
] as const;
for (const face of faces) {
  const first = cubeVertices.length / 8;
  for (let i = 0; i < 4; i++) {
    const p = face[i + 1]!;
    cubeVertices.push(p[0] / 2, p[1] / 2, p[2] / 2, ...face[0], i === 1 || i === 2 ? 1 : 0, i < 2 ? 1 : 0);
  }
  cubeIndices.push(first, first + 1, first + 2, first, first + 2, first + 3);
}
export const cubeGeometry: SpatialGeometry = { vertices: new Float32Array(cubeVertices), indices: new Uint16Array(cubeIndices) };

export const geometries = { quad: quadGeometry, cube: cubeGeometry } as const;
export type GeometryName = keyof typeof geometries;
