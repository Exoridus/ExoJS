import { triangulate } from '#math/triangulate';

import {
  type FbxNode,
  findChild,
  findChildren,
  propertyAsNumber,
  propertyAsString,
  readNodeInt32Array,
  readNodeNumberArray,
} from './fbxAst';
import { failFbx, FBX_LIMITS, type FbxDecodeBudget, type FbxDiagnostic } from './fbxLimits';
import type { FbxNormalizedPrimitive } from './fbxNormalized';

export interface FbxConvertedPrimitive {
  readonly primitive: FbxNormalizedPrimitive;
  /** Original FBX control point index for each vertex in `primitive.vertices`. */
  readonly controlPointIndices: Uint32Array;
}

export interface FbxConvertedGeometry {
  readonly controlPointCount: number;
  readonly primitives: readonly FbxConvertedPrimitive[];
  readonly uvSetNames: readonly string[];
}

type MappingMode = 'ByControlPoint' | 'ByPolygonVertex' | 'ByPolygon' | 'AllSame' | 'ByEdge';
type ReferenceMode = 'Direct' | 'IndexToDirect' | 'Index';

interface LayerArray<T extends Float64Array | Int32Array> {
  readonly mapping: MappingMode;
  readonly reference: ReferenceMode;
  readonly data: T;
  readonly indices: Int32Array | undefined;
  readonly stride: number;
}

interface ExtractedLayers {
  readonly normals: LayerArray<Float64Array> | undefined;
  readonly uv0: LayerArray<Float64Array> | undefined;
  readonly uv1: LayerArray<Float64Array> | undefined;
  readonly uvSetNames: readonly string[];
  readonly colors: LayerArray<Float64Array> | undefined;
  readonly tangents: LayerArray<Float64Array> | undefined;
  readonly tangentsW: LayerArray<Float64Array> | undefined;
  readonly binormals: LayerArray<Float64Array> | undefined;
  readonly matMapping: MappingMode;
  readonly matIndices: Int32Array | undefined;
}

interface MaterialBucket {
  readonly slot: number;
  readonly floats: number[];
  readonly indices: number[];
  readonly controlPoints: number[];
  readonly dedup: Map<string, number>;
}

const at = (arr: ArrayLike<number>, index: number): number => arr[index] ?? 0;

const parseMappingMode = (node: FbxNode, path: string): MappingMode => {
  const raw = propertyAsString(findChild(node, 'MappingInformationType')?.properties[0]);

  switch (raw) {
    case 'ByControlPoint':
    case 'ByVertice':
      return 'ByControlPoint';
    case 'ByPolygonVertex':
      return 'ByPolygonVertex';
    case 'ByPolygon':
      return 'ByPolygon';
    case 'AllSame':
      return 'AllSame';
    case 'ByEdge':
      return 'ByEdge';
    default:
      return failFbx(`${path}.MappingInformationType`, `unsupported FBX layer mapping mode "${raw ?? ''}".`, 'unsupported');
  }
};

const parseReferenceMode = (node: FbxNode, path: string): ReferenceMode => {
  const raw = propertyAsString(findChild(node, 'ReferenceInformationType')?.properties[0]);

  switch (raw) {
    case 'Direct':
      return 'Direct';
    case 'IndexToDirect':
      return 'IndexToDirect';
    case 'Index':
      return 'Index';
    default:
      return failFbx(`${path}.ReferenceInformationType`, `unsupported FBX layer reference mode "${raw ?? ''}".`, 'unsupported');
  }
};

const readFloatLayer = (
  node: FbxNode,
  dataName: string,
  indexName: string,
  stride: number,
  path: string,
  diagnostics: FbxDiagnostic[],
): LayerArray<Float64Array> | undefined => {
  const mapping = parseMappingMode(node, path);

  if (mapping === 'ByEdge') {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-feature',
        path,
        message: `Layer ${node.name} uses ByEdge mapping which is not supported by vertex attributes; skipped.`,
      }),
    );

    return undefined;
  }

  const reference = parseReferenceMode(node, path);
  const data = readNodeNumberArray(findChild(node, dataName), `${path}.${dataName}`);

  if (data === undefined || data.length === 0) {
    return undefined;
  }

  if (data.length % stride !== 0) {
    return failFbx(`${path}.${dataName}`, `layer array length (${data.length}) is not divisible by ${stride}.`);
  }

  for (let i = 0; i < data.length; i++) {
    if (!Number.isFinite(at(data, i))) {
      return failFbx(`${path}.${dataName}`, 'layer array contains non-finite numbers.');
    }
  }

  const indices = reference === 'Direct' ? undefined : readNodeInt32Array(findChild(node, indexName), `${path}.${indexName}`);
  // Real Autodesk 3ds Max exports occasionally tag a direct attribute array as IndexToDirect without emitting an index array.
  const effectiveReference: ReferenceMode = indices === undefined ? 'Direct' : reference;

  return { mapping, reference: effectiveReference, data, indices, stride };
};

const resolveLayerIndex = (
  layer: LayerArray<Float64Array>,
  controlPoint: number,
  polygonVertex: number,
  polygon: number,
  path: string,
): number => {
  let mapped: number;

  switch (layer.mapping) {
    case 'ByControlPoint':
      mapped = controlPoint;
      break;
    case 'ByPolygonVertex':
      mapped = polygonVertex;
      break;
    case 'ByPolygon':
      mapped = polygon;
      break;
    case 'AllSame':
      mapped = 0;
      break;
    default:
      return -1;
  }

  let direct = mapped;

  if (layer.reference !== 'Direct') {
    if (layer.indices === undefined || mapped < 0 || mapped >= layer.indices.length) {
      return -1;
    }

    direct = at(layer.indices, mapped);

    if (direct < 0) {
      return -1;
    }
  }

  const elementCount = layer.data.length / layer.stride;

  if (direct < 0 || direct >= elementCount) {
    return failFbx(path, `layer index ${direct} exceeds element count ${elementCount}.`);
  }

  return direct;
};

const computeNewellNormal = (vertices: Float64Array, cornerControlPoints: readonly number[]): [number, number, number] => {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const n = cornerControlPoints.length;

  for (let i = 0; i < n; i++) {
    const a = at(cornerControlPoints, i) * 3;
    const b = at(cornerControlPoints, (i + 1) % n) * 3;
    const ax = at(vertices, a);
    const ay = at(vertices, a + 1);
    const az = at(vertices, a + 2);
    const bx = at(vertices, b);
    const by = at(vertices, b + 1);
    const bz = at(vertices, b + 2);
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }

  return [nx, ny, nz];
};

const fanTriangulate = (n: number): Uint32Array => {
  const fan = new Uint32Array((n - 2) * 3);

  for (let i = 0; i < n - 2; i++) {
    fan[i * 3] = 0;
    fan[i * 3 + 1] = i + 1;
    fan[i * 3 + 2] = i + 2;
  }

  return fan;
};

/** Triangulate a 3D polygon with `count >= 3` corners into triangle corner offsets preserving authored winding. */
const triangulatePolygon = (vertices: Float64Array, cornerControlPoints: readonly number[]): Uint32Array => {
  const n = cornerControlPoints.length;

  if (n === 3) {
    return new Uint32Array([0, 1, 2]);
  }

  const [rawNx, rawNy, rawNz] = computeNewellNormal(vertices, cornerControlPoints);
  const nLen = Math.hypot(rawNx, rawNy, rawNz);

  if (nLen === 0) {
    return fanTriangulate(n);
  }

  const nx = rawNx / nLen;
  const ny = rawNy / nLen;
  const nz = rawNz / nLen;
  const refX = Math.abs(nx) < 0.9 ? 1 : 0;
  const refY = Math.abs(nx) < 0.9 ? 0 : 1;
  let ux = refY * nz;
  let uy = -refX * nz;
  let uz = refX * ny - refY * nx;
  const uLen = Math.hypot(ux, uy, uz);
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const projected = new Float64Array(n * 2);

  for (let i = 0; i < n; i++) {
    const p = at(cornerControlPoints, i) * 3;
    const x = at(vertices, p);
    const y = at(vertices, p + 1);
    const z = at(vertices, p + 2);
    projected[i * 2] = x * ux + y * uy + z * uz;
    projected[i * 2 + 1] = x * vx + y * vy + z * vz;
  }

  const tris = triangulate(projected);

  return tris.length === 0 ? fanTriangulate(n) : tris;
};

const computeFaceNormal = (vertices: Float64Array, cornerControlPoints: readonly number[]): [number, number, number] => {
  const [nx, ny, nz] = computeNewellNormal(vertices, cornerControlPoints);
  const len = Math.hypot(nx, ny, nz);

  return len > 0 ? [nx / len, ny / len, nz / len] : [0, 1, 0];
};

const layerIndexOf = (node: FbxNode): number => propertyAsNumber(node.properties[0]) ?? 0;

const inferTangentStride = (
  tNode: FbxNode,
  tData: Float64Array,
  controlPointCount: number,
  polyVertCount: number,
  path: string,
): number => {
  const mapping = parseMappingMode(tNode, path);
  const ref = parseReferenceMode(tNode, path);

  if (ref !== 'Direct') {
    return 3;
  }

  let expectedElems = 0;

  if (mapping === 'ByControlPoint') {
    expectedElems = controlPointCount;
  } else if (mapping === 'ByPolygonVertex') {
    expectedElems = polyVertCount;
  }

  return expectedElems > 0 && tData.length === expectedElems * 4 ? 4 : 3;
};

const extractLayers = (
  geomNode: FbxNode,
  controlPointCount: number,
  polyVertCount: number,
  diagnostics: FbxDiagnostic[],
  path: string,
): ExtractedLayers => {
  const normalNodes = findChildren(geomNode, 'LayerElementNormal').sort((a, b) => layerIndexOf(a) - layerIndexOf(b));
  const uvNodes = findChildren(geomNode, 'LayerElementUV').sort((a, b) => layerIndexOf(a) - layerIndexOf(b));
  const colorNodes = findChildren(geomNode, 'LayerElementColor').sort((a, b) => layerIndexOf(a) - layerIndexOf(b));
  const tangentNodes = findChildren(geomNode, 'LayerElementTangent').sort((a, b) => layerIndexOf(a) - layerIndexOf(b));
  const binormalNodes = findChildren(geomNode, 'LayerElementBinormal').sort((a, b) => layerIndexOf(a) - layerIndexOf(b));
  const materialNodes = findChildren(geomNode, 'LayerElementMaterial').sort((a, b) => layerIndexOf(a) - layerIndexOf(b));

  const normals =
    normalNodes[0] === undefined
      ? undefined
      : readFloatLayer(normalNodes[0], 'Normals', 'NormalsIndex', 3, `${path}.LayerElementNormal`, diagnostics);
  const uvSetNames = uvNodes.map(node => propertyAsString(findChild(node, 'Name')?.properties[0]) ?? '');
  const uv0 =
    uvNodes[0] === undefined ? undefined : readFloatLayer(uvNodes[0], 'UV', 'UVIndex', 2, `${path}.LayerElementUV[0]`, diagnostics);
  const uv1 =
    uvNodes[1] === undefined ? undefined : readFloatLayer(uvNodes[1], 'UV', 'UVIndex', 2, `${path}.LayerElementUV[1]`, diagnostics);

  if (uvNodes.length > 2) {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-feature',
        path,
        message: `Geometry defines ${uvNodes.length} UV sets; native PBR consumes UV0 and UV1 only.`,
      }),
    );
  }

  const colors =
    colorNodes[0] === undefined
      ? undefined
      : readFloatLayer(colorNodes[0], 'Colors', 'ColorIndex', 4, `${path}.LayerElementColor`, diagnostics);

  let tangents: LayerArray<Float64Array> | undefined;
  let tangentsW: LayerArray<Float64Array> | undefined;
  let binormals: LayerArray<Float64Array> | undefined;

  if (tangentNodes[0] !== undefined && normals !== undefined) {
    const tNode = tangentNodes[0];
    const tData = readNodeNumberArray(findChild(tNode, 'Tangents'), `${path}.LayerElementTangent.Tangents`);

    if (tData !== undefined && tData.length > 0) {
      const stride = inferTangentStride(tNode, tData, controlPointCount, polyVertCount, `${path}.LayerElementTangent`);
      tangents = readFloatLayer(tNode, 'Tangents', 'TangentsIndex', stride, `${path}.LayerElementTangent`, diagnostics);
      tangentsW = readFloatLayer(tNode, 'TangentsW', 'TangentsIndex', 1, `${path}.LayerElementTangent.TangentsW`, diagnostics);
    }

    if (binormalNodes[0] !== undefined) {
      binormals = readFloatLayer(binormalNodes[0], 'Binormals', 'BinormalsIndex', 3, `${path}.LayerElementBinormal`, diagnostics);
    }
  }

  let matMapping: MappingMode = 'AllSame';
  let matIndices: Int32Array | undefined;

  if (materialNodes[0] !== undefined) {
    matMapping = parseMappingMode(materialNodes[0], `${path}.LayerElementMaterial`);
    matIndices = readNodeInt32Array(findChild(materialNodes[0], 'Materials'), `${path}.LayerElementMaterial.Materials`);
  }

  return { normals, uv0, uv1, uvSetNames, colors, tangents, tangentsW, binormals, matMapping, matIndices };
};

const sampleNormal = (
  layers: ExtractedLayers,
  faceNormal: readonly [number, number, number] | undefined,
  cp: number,
  pvIdx: number,
  polyIdx: number,
  path: string,
): [number, number, number] => {
  if (layers.normals === undefined) {
    return [Math.fround(faceNormal?.[0] ?? 0), Math.fround(faceNormal?.[1] ?? 1), Math.fround(faceNormal?.[2] ?? 0)];
  }

  const nIdx = resolveLayerIndex(layers.normals, cp, pvIdx, polyIdx, `${path}.LayerElementNormal`);

  if (nIdx < 0) {
    return [0, 1, 0];
  }

  const rx = at(layers.normals.data, nIdx * 3);
  const ry = at(layers.normals.data, nIdx * 3 + 1);
  const rz = at(layers.normals.data, nIdx * 3 + 2);
  const nLen = Math.hypot(rx, ry, rz);

  return nLen > 0 ? [Math.fround(rx / nLen), Math.fround(ry / nLen), Math.fround(rz / nLen)] : [0, 1, 0];
};

const sampleUv = (
  layer: LayerArray<Float64Array> | undefined,
  cp: number,
  pvIdx: number,
  polyIdx: number,
  path: string,
): [number, number] => {
  if (layer === undefined) {
    return [0, 0];
  }

  const idx = resolveLayerIndex(layer, cp, pvIdx, polyIdx, path);

  if (idx < 0) {
    return [0, 0];
  }

  // Flip FBX bottom-left V to ExoJS top-left V.
  return [Math.fround(at(layer.data, idx * 2)), Math.fround(1 - at(layer.data, idx * 2 + 1))];
};

const sampleColor = (
  layer: LayerArray<Float64Array> | undefined,
  cp: number,
  pvIdx: number,
  polyIdx: number,
  path: string,
): [number, number, number, number] => {
  if (layer === undefined) {
    return [1, 1, 1, 1];
  }

  const idx = resolveLayerIndex(layer, cp, pvIdx, polyIdx, path);

  if (idx < 0) {
    return [1, 1, 1, 1];
  }

  return [
    Math.fround(Math.max(0, Math.min(1, at(layer.data, idx * 4)))),
    Math.fround(Math.max(0, Math.min(1, at(layer.data, idx * 4 + 1)))),
    Math.fround(Math.max(0, Math.min(1, at(layer.data, idx * 4 + 2)))),
    Math.fround(Math.max(0, Math.min(1, at(layer.data, idx * 4 + 3)))),
  ];
};

const sampleTangent = (
  layers: ExtractedLayers,
  normal: readonly [number, number, number],
  cp: number,
  pvIdx: number,
  polyIdx: number,
  path: string,
): [number, number, number, number] => {
  const layer = layers.tangents;

  if (layer === undefined) {
    return [1, 0, 0, 0];
  }

  const idx = resolveLayerIndex(layer, cp, pvIdx, polyIdx, path);

  if (idx < 0) {
    return [1, 0, 0, 0];
  }

  const base = idx * layer.stride;
  const rx = at(layer.data, base);
  const ry = at(layer.data, base + 1);
  const rz = at(layer.data, base + 2);
  const len = Math.hypot(rx, ry, rz);

  if (len <= 1e-6) {
    return [1, 0, 0, 0];
  }

  const tx = rx / len;
  const ty = ry / len;
  const tz = rz / len;
  let handedness = 1;

  if (layer.stride === 4) {
    handedness = at(layer.data, base + 3) < 0 ? -1 : 1;
  } else if (layers.tangentsW !== undefined) {
    const wIdx = resolveLayerIndex(layers.tangentsW, cp, pvIdx, polyIdx, `${path}.TangentsW`);
    handedness = wIdx >= 0 && at(layers.tangentsW.data, wIdx) < 0 ? -1 : 1;
  } else if (layers.binormals !== undefined) {
    const bIdx = resolveLayerIndex(layers.binormals, cp, pvIdx, polyIdx, `${path}.Binormals`);

    if (bIdx >= 0) {
      const bx = at(layers.binormals.data, bIdx * 3);
      const by = at(layers.binormals.data, bIdx * 3 + 1);
      const bz = at(layers.binormals.data, bIdx * 3 + 2);
      const cx = normal[1] * tz - normal[2] * ty;
      const cy = normal[2] * tx - normal[0] * tz;
      const cz = normal[0] * ty - normal[1] * tx;
      handedness = cx * bx + cy * by + cz * bz < 0 ? -1 : 1;
    }
  }

  return [Math.fround(tx), Math.fround(ty), Math.fround(tz), handedness];
};

const resolvePolygonMaterialSlot = (layers: ExtractedLayers, polygonIndex: number): number => {
  if (layers.matIndices === undefined || layers.matIndices.length === 0) {
    return 0;
  }

  if (layers.matMapping === 'AllSame') {
    return at(layers.matIndices, 0);
  }

  if (layers.matMapping === 'ByPolygon' && polygonIndex < layers.matIndices.length) {
    return at(layers.matIndices, polygonIndex);
  }

  return 0;
};

const emitPolygonIntoBucket = (
  bucket: MaterialBucket,
  rawVertices: Float64Array,
  cornerCps: readonly number[],
  polyStart: number,
  polygonIndex: number,
  layers: ExtractedLayers,
  path: string,
): void => {
  const cornerCount = cornerCps.length;
  const faceNormal = layers.normals === undefined ? computeFaceNormal(rawVertices, cornerCps) : undefined;
  const triOffsets = triangulatePolygon(rawVertices, cornerCps);
  const cornerVertexIds = new Int32Array(cornerCount);

  for (let c = 0; c < cornerCount; c++) {
    const cp = at(cornerCps, c);
    const pvIdx = polyStart + c;
    const px = Math.fround(at(rawVertices, cp * 3));
    const py = Math.fround(at(rawVertices, cp * 3 + 1));
    const pz = Math.fround(at(rawVertices, cp * 3 + 2));
    const normal = sampleNormal(layers, faceNormal, cp, pvIdx, polygonIndex, path);
    const [nx, ny, nz] = normal;
    const [u0, v0] = sampleUv(layers.uv0, cp, pvIdx, polygonIndex, `${path}.LayerElementUV[0]`);
    const [u1, v1] = sampleUv(layers.uv1, cp, pvIdx, polygonIndex, `${path}.LayerElementUV[1]`);
    const [cr, cg, cb, ca] = sampleColor(layers.colors, cp, pvIdx, polygonIndex, `${path}.LayerElementColor`);
    const [tx, ty, tz, tw] = sampleTangent(layers, normal, cp, pvIdx, polygonIndex, `${path}.LayerElementTangent`);

    const key = `${cp}|${nx}|${ny}|${nz}|${u0}|${v0}|${u1}|${v1}|${cr}|${cg}|${cb}|${ca}|${tx}|${ty}|${tz}|${tw}`;
    let vertexId = bucket.dedup.get(key);

    if (vertexId === undefined) {
      vertexId = bucket.controlPoints.length;

      if (vertexId >= FBX_LIMITS.maxVerticesPerMesh) {
        failFbx(path, `expanded vertex count exceeds limit (${FBX_LIMITS.maxVerticesPerMesh}).`, 'limit');
      }

      bucket.dedup.set(key, vertexId);
      bucket.controlPoints.push(cp);
      bucket.floats.push(px, py, pz, nx, ny, nz, u0, v0, cr, cg, cb, ca, tx, ty, tz, tw, u1, v1);
    }

    cornerVertexIds[c] = vertexId;
  }

  for (let i = 0; i < triOffsets.length; i++) {
    bucket.indices.push(at(cornerVertexIds, at(triOffsets, i)));
  }

  if (bucket.indices.length > FBX_LIMITS.maxIndicesPerMesh) {
    failFbx(path, `triangulated index count exceeds limit (${FBX_LIMITS.maxIndicesPerMesh}).`, 'limit');
  }
};

const validateVertices = (rawVertices: Float64Array | undefined, path: string, diagnostics: FbxDiagnostic[]): number => {
  if (rawVertices === undefined || rawVertices.length === 0) {
    diagnostics.push(Object.freeze({ code: 'degenerate-geometry', path, message: 'FBX Geometry has no Vertices; skipped.' }));

    return 0;
  }

  if (rawVertices.length % 3 !== 0) {
    return failFbx(`${path}.Vertices`, 'Vertices length must be a multiple of 3.');
  }

  const controlPointCount = rawVertices.length / 3;

  if (controlPointCount > FBX_LIMITS.maxVerticesPerMesh) {
    return failFbx(`${path}.Vertices`, `control point count (${controlPointCount}) exceeds limit.`, 'limit');
  }

  for (let i = 0; i < rawVertices.length; i++) {
    if (!Number.isFinite(at(rawVertices, i))) {
      return failFbx(`${path}.Vertices`, 'Vertices array contains non-finite coordinates.');
    }
  }

  return controlPointCount;
};

/**
 * Convert an FBX `Geometry` (`Mesh`) node into material-split primitives packed in
 * ExoJS's canonical 72-byte interleaved float layout (`Geometry3D` stride 72).
 */
export const convertFbxGeometry = (
  geomNode: FbxNode,
  materialSlots: ReadonlyArray<number | undefined>,
  budget: FbxDecodeBudget,
  diagnostics: FbxDiagnostic[],
  path: string,
): FbxConvertedGeometry => {
  const rawVertices = readNodeNumberArray(findChild(geomNode, 'Vertices'), `${path}.Vertices`);
  const rawPolyIndices = readNodeInt32Array(findChild(geomNode, 'PolygonVertexIndex'), `${path}.PolygonVertexIndex`);
  const controlPointCount = validateVertices(rawVertices, path, diagnostics);

  if (controlPointCount === 0 || rawVertices === undefined) {
    return { controlPointCount: 0, primitives: [], uvSetNames: [] };
  }

  if (rawPolyIndices === undefined || rawPolyIndices.length === 0) {
    diagnostics.push(
      Object.freeze({
        code: 'degenerate-geometry',
        path,
        message: 'FBX Geometry has no PolygonVertexIndex faces (point/edge-only mesh); skipped.',
      }),
    );

    return { controlPointCount, primitives: [], uvSetNames: [] };
  }

  if (rawPolyIndices.length > FBX_LIMITS.maxIndicesPerMesh) {
    return failFbx(`${path}.PolygonVertexIndex`, `PolygonVertexIndex count (${rawPolyIndices.length}) exceeds limit.`, 'limit');
  }

  const layers = extractLayers(geomNode, controlPointCount, rawPolyIndices.length, diagnostics, path);
  const buckets = new Map<number, MaterialBucket>();

  const getBucket = (slot: number): MaterialBucket => {
    let bucket = buckets.get(slot);

    if (bucket === undefined) {
      bucket = { slot, floats: [], indices: [], controlPoints: [], dedup: new Map() };
      buckets.set(slot, bucket);
    }

    return bucket;
  };

  let polygonIndex = 0;
  let polyStart = 0;
  let skippedDegenerate = 0;

  for (let pv = 0; pv < rawPolyIndices.length; pv++) {
    const rawIdx = at(rawPolyIndices, pv);

    if (rawIdx >= 0) {
      if (rawIdx >= controlPointCount) {
        return failFbx(`${path}.PolygonVertexIndex[${pv}]`, `vertex index ${rawIdx} exceeds control point count ${controlPointCount}.`);
      }

      continue;
    }

    const lastCp = ~rawIdx;

    if (lastCp < 0 || lastCp >= controlPointCount) {
      return failFbx(`${path}.PolygonVertexIndex[${pv}]`, `vertex index ${lastCp} exceeds control point count ${controlPointCount}.`);
    }

    const cornerCount = pv - polyStart + 1;

    if (cornerCount >= 3) {
      const cornerCps: number[] = [];

      for (let c = 0; c < cornerCount - 1; c++) {
        cornerCps.push(at(rawPolyIndices, polyStart + c));
      }

      cornerCps.push(lastCp);
      const bucket = getBucket(resolvePolygonMaterialSlot(layers, polygonIndex));
      emitPolygonIntoBucket(bucket, rawVertices, cornerCps, polyStart, polygonIndex, layers, path);
    } else {
      skippedDegenerate++;
    }

    polyStart = pv + 1;
    polygonIndex++;
  }

  if (polyStart !== rawPolyIndices.length) {
    return failFbx(`${path}.PolygonVertexIndex`, 'PolygonVertexIndex ended without a negative polygon terminator.');
  }

  if (skippedDegenerate > 0) {
    diagnostics.push(
      Object.freeze({
        code: 'degenerate-geometry',
        path,
        message: `Skipped ${skippedDegenerate} degenerate polygon(s) with fewer than 3 vertices.`,
      }),
    );
  }

  const sortedBuckets = [...buckets.values()].filter(b => b.indices.length > 0).sort((a, b) => a.slot - b.slot);
  const primitives: FbxConvertedPrimitive[] = [];

  for (const bucket of sortedBuckets) {
    const vertexCount = bucket.controlPoints.length;
    const indexCount = bucket.indices.length;
    const wide = vertexCount > 65_535;
    budget.add(vertexCount * 72 + indexCount * (wide ? 4 : 2) + vertexCount * 4, path);
    const materialIndex = bucket.slot >= 0 && bucket.slot < materialSlots.length ? materialSlots[bucket.slot] : materialSlots[0];

    primitives.push({
      primitive: {
        materialIndex,
        vertices: Float32Array.from(bucket.floats),
        indices: wide ? Uint32Array.from(bucket.indices) : Uint16Array.from(bucket.indices),
        vertexCount,
        indexCount,
        hasNormals: layers.normals !== undefined,
        hasTangents: layers.tangents !== undefined,
        hasUv0: layers.uv0 !== undefined,
        hasUv1: layers.uv1 !== undefined,
        hasColors: layers.colors !== undefined,
        skinWeights: undefined,
      },
      controlPointIndices: Uint32Array.from(bucket.controlPoints),
    });
  }

  return { controlPointCount, primitives, uvSetNames: layers.uvSetNames };
};
