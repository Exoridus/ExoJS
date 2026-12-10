/**
 * Native 3D indexed geometry representation and procedural architectural/organic builders.
 *
 * Interleaved vertex layout (48 bytes / 12 floats per vertex):
 * - offset  0: position (vec3<f32>)  @location(0)
 * - offset 12: normal   (vec3<f32>)  @location(1)
 * - offset 24: uv       (vec2<f32>)  @location(2)
 * - offset 32: color    (vec4<f32>)  @location(3) (linear RGBA vertex tint / baked AO)
 */

import { type Aabb3, aabb3Empty, aabb3ExpandPoint } from './math3d';

export const VERTEX3D_FLOATS = 12;
export const VERTEX3D_STRIDE = VERTEX3D_FLOATS * 4; // 48 bytes

let nextGeoId = 1;

export class Geometry3D {
  public readonly id: number;
  public readonly vertices: Float32Array;
  public readonly indices: Uint16Array | Uint32Array;
  public readonly vertexCount: number;
  public readonly indexCount: number;
  public readonly localBounds: Aabb3;
  public readonly boundingRadius: number;
  public readonly label: string;

  public constructor(vertices: Float32Array, indices: Uint16Array | Uint32Array, label = 'geometry3d') {
    this.id = nextGeoId++;
    this.vertices = vertices;
    this.indices = indices;
    this.vertexCount = vertices.length / VERTEX3D_FLOATS;
    this.indexCount = indices.length;
    this.label = label;

    const bounds = aabb3Empty();

    for (let i = 0; i < this.vertexCount; i++) {
      const o = i * VERTEX3D_FLOATS;
      aabb3ExpandPoint(bounds, vertices[o]!, vertices[o + 1]!, vertices[o + 2]!);
    }

    this.localBounds = bounds;
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cy = (bounds.minY + bounds.maxY) * 0.5;
    const cz = (bounds.minZ + bounds.maxZ) * 0.5;
    const hx = (bounds.maxX - bounds.minX) * 0.5;
    const hy = (bounds.maxY - bounds.minY) * 0.5;
    const hz = (bounds.maxZ - bounds.minZ) * 0.5;
    this.boundingRadius = Math.hypot(cx, cy, cz) + Math.hypot(hx, hy, hz);
  }
}

class MeshAccumulator {
  private readonly _v: number[] = [];
  private readonly _i: number[] = [];

  public addVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    r = 1,
    g = 1,
    b = 1,
    a = 1,
  ): number {
    const idx = this._v.length / VERTEX3D_FLOATS;
    this._v.push(px, py, pz, nx, ny, nz, u, v, r, g, b, a);

    return idx;
  }

  public addTriangle(a: number, b: number, c: number): void {
    this._i.push(a, b, c);
  }

  public addQuad(a: number, b: number, c: number, d: number): void {
    this._i.push(a, b, c, a, c, d);
  }

  public build(label: string): Geometry3D {
    const verts = new Float32Array(this._v);
    const vertexCount = verts.length / VERTEX3D_FLOATS;
    const indices = vertexCount > 65535 ? new Uint32Array(this._i) : new Uint16Array(this._i);

    return new Geometry3D(verts, indices, label);
  }
}

/** Vertical billboard/sprite quad centered horizontally on X, anchored at bottom `y = [0..height]` or centered `[-h/2..h/2]`. */
export const createQuad3D = (
  width = 1,
  height = 1,
  options: { centeredY?: boolean; plane?: 'xy' | 'xz'; uvScaleU?: number; uvScaleV?: number } = {},
): Geometry3D => {
  const acc = new MeshAccumulator();
  const hw = width * 0.5;
  const su = options.uvScaleU ?? 1;
  const sv = options.uvScaleV ?? 1;

  if (options.plane === 'xz') {
    const hh = height * 0.5;
    const v0 = acc.addVertex(-hw, 0, hh, 0, 1, 0, 0, sv);
    const v1 = acc.addVertex(hw, 0, hh, 0, 1, 0, su, sv);
    const v2 = acc.addVertex(hw, 0, -hh, 0, 1, 0, su, 0);
    const v3 = acc.addVertex(-hw, 0, -hh, 0, 1, 0, 0, 0);
    acc.addQuad(v0, v1, v2, v3);

    return acc.build('quad-xz');
  }

  const y0 = options.centeredY ? -height * 0.5 : 0;
  const y1 = options.centeredY ? height * 0.5 : height;
  const v0 = acc.addVertex(-hw, y0, 0, 0, 0, 1, 0, sv);
  const v1 = acc.addVertex(hw, y0, 0, 0, 0, 1, su, sv);
  const v2 = acc.addVertex(hw, y1, 0, 0, 0, 1, su, 0);
  const v3 = acc.addVertex(-hw, y1, 0, 0, 0, 1, 0, 0);
  acc.addQuad(v0, v1, v2, v3);

  return acc.build('quad-xy');
};

/** Indexed 3D box with per-face normals, clean UVs, and subtle bottom-to-top baked AO. */
export const createBox3D = (
  w = 1,
  h = 1,
  d = 1,
  options: { bottomAnchored?: boolean; uvTile?: number; aoBottom?: number } = {},
): Geometry3D => {
  const acc = new MeshAccumulator();
  const hx = w * 0.5;
  const y0 = options.bottomAnchored ? 0 : -h * 0.5;
  const y1 = options.bottomAnchored ? h : h * 0.5;
  const hz = d * 0.5;
  const tile = options.uvTile ?? 1;
  const aoB = options.aoBottom ?? 0.82;

  const pushFace = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    n: [number, number, number],
    uMax: number,
    vMax: number,
    c0: number,
    c1: number,
    c2: number,
    c3: number,
  ): void => {
    const a = acc.addVertex(p0[0], p0[1], p0[2], n[0], n[1], n[2], 0, vMax, c0, c0, c0, 1);
    const b = acc.addVertex(p1[0], p1[1], p1[2], n[0], n[1], n[2], uMax, vMax, c1, c1, c1, 1);
    const c = acc.addVertex(p2[0], p2[1], p2[2], n[0], n[1], n[2], uMax, 0, c2, c2, c2, 1);
    const dIdx = acc.addVertex(p3[0], p3[1], p3[2], n[0], n[1], n[2], 0, 0, c3, c3, c3, 1);
    acc.addQuad(a, b, c, dIdx);
  };

  // +Z front
  pushFace([-hx, y0, hz], [hx, y0, hz], [hx, y1, hz], [-hx, y1, hz], [0, 0, 1], w * tile, h * tile, aoB, aoB, 1, 1);
  // -Z back
  pushFace([hx, y0, -hz], [-hx, y0, -hz], [-hx, y1, -hz], [hx, y1, -hz], [0, 0, -1], w * tile, h * tile, aoB, aoB, 1, 1);
  // +X right
  pushFace([hx, y0, hz], [hx, y0, -hz], [hx, y1, -hz], [hx, y1, hz], [1, 0, 0], d * tile, h * tile, aoB, aoB, 1, 1);
  // -X left
  pushFace([-hx, y0, -hz], [-hx, y0, hz], [-hx, y1, hz], [-hx, y1, -hz], [-1, 0, 0], d * tile, h * tile, aoB, aoB, 1, 1);
  // +Y top
  pushFace([-hx, y1, hz], [hx, y1, hz], [hx, y1, -hz], [-hx, y1, -hz], [0, 1, 0], w * tile, d * tile, 1, 1, 1, 1);
  // -Y bottom
  pushFace([-hx, y0, -hz], [hx, y0, -hz], [hx, y0, hz], [-hx, y0, hz], [0, -1, 0], w * tile, d * tile, aoB, aoB, aoB, aoB);

  return acc.build('box');
};

/** Fluted or smooth tapered cylinder (columns, pillars, lanterns, tree trunks). */
export const createCylinder3D = (
  radiusBottom = 0.5,
  radiusTop = 0.45,
  height = 2,
  segments = 16,
  options: { bottomAnchored?: boolean; fluteDepth?: number } = {},
): Geometry3D => {
  const acc = new MeshAccumulator();
  const y0 = options.bottomAnchored ? 0 : -height * 0.5;
  const y1 = options.bottomAnchored ? height : height * 0.5;
  const flute = options.fluteDepth ?? 0;

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = t * Math.PI * 2;
    const modulation = flute > 0 ? 1 - flute * (0.5 + 0.5 * Math.cos(angle * 8)) : 1;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const rb = radiusBottom * modulation;
    const rt = radiusTop * modulation;
    const slope = (rb - rt) / Math.max(height, 1e-4);
    const nLen = Math.hypot(1, slope);
    const nx = ca / nLen;
    const ny = slope / nLen;
    const nz = sa / nLen;

    acc.addVertex(ca * rb, y0, sa * rb, nx, ny, nz, t * 2, 1, 0.8, 0.8, 0.82, 1);
    acc.addVertex(ca * rt, y1, sa * rt, nx, ny, nz, t * 2, 0, 1, 1, 1, 1);
  }

  for (let i = 0; i < segments; i++) {
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    acc.addQuad(b0, t0, t1, b1);
  }

  // Top cap
  const topCenter = acc.addVertex(0, y1, 0, 0, 1, 0, 0.5, 0.5, 1, 1, 1, 1);
  const topStart = topCenter + 1;

  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    acc.addVertex(ca * radiusTop, y1, sa * radiusTop, 0, 1, 0, 0.5 + ca * 0.5, 0.5 + sa * 0.5, 1, 1, 1, 1);
  }

  for (let i = 0; i < segments; i++) {
    acc.addTriangle(topCenter, topStart + i + 1, topStart + i);
  }

  return acc.build('cylinder');
};

/** UV sphere / observatory dome (set `hemisphere = true` for architectural dome). */
export const createSphere3D = (radius = 1, widthSegs = 24, heightSegs = 16, options: { hemisphere?: boolean } = {}): Geometry3D => {
  const acc = new MeshAccumulator();
  const maxTheta = options.hemisphere ? Math.PI * 0.5 : Math.PI;

  for (let y = 0; y <= heightSegs; y++) {
    const v = y / heightSegs;
    const theta = v * maxTheta;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    for (let x = 0; x <= widthSegs; x++) {
      const u = x / widthSegs;
      const phi = u * Math.PI * 2;
      const nx = sinT * Math.cos(phi);
      const ny = cosT;
      const nz = sinT * Math.sin(phi);
      const ao = 0.78 + 0.22 * (ny * 0.5 + 0.5);
      acc.addVertex(nx * radius, ny * radius, nz * radius, nx, ny, nz, u * 2, v, ao, ao, ao, 1);
    }
  }

  const row = widthSegs + 1;

  for (let y = 0; y < heightSegs; y++) {
    for (let x = 0; x < widthSegs; x++) {
      const a = y * row + x;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      acc.addTriangle(a, b, c);
      acc.addTriangle(b, d, c);
    }
  }

  return acc.build(options.hemisphere ? 'dome' : 'sphere');
};

/** Faceted floating crystal / obelisk with flat per-face normals for specular sparkle. */
export const createCrystal3D = (radius = 0.5, height = 1.8, sides = 6): Geometry3D => {
  const acc = new MeshAccumulator();
  const halfH = height * 0.5;
  const midY = height * 0.12;

  const pushTri = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number], tint: number): void => {
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    const a = acc.addVertex(p0[0], p0[1], p0[2], nx, ny, nz, 0.5, 0, tint, tint, 1, 1);
    const b = acc.addVertex(p1[0], p1[1], p1[2], nx, ny, nz, 0, 1, tint * 0.85, tint * 0.92, 1, 1);
    const c = acc.addVertex(p2[0], p2[1], p2[2], nx, ny, nz, 1, 1, tint * 0.9, tint * 0.95, 1, 1);
    acc.addTriangle(a, b, c);
  };

  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const r0: [number, number, number] = [Math.cos(a0) * radius, midY, Math.sin(a0) * radius];
    const r1: [number, number, number] = [Math.cos(a1) * radius, midY, Math.sin(a1) * radius];
    pushTri([0, halfH, 0], r1, r0, 1);
    pushTri([0, -halfH, 0], r0, r1, 0.82);
  }

  return acc.build('crystal');
};

/** Torus ring for holographic orbital rings & portals. */
export const createTorus3D = (majorRadius = 1.5, minorRadius = 0.14, majorSegs = 36, minorSegs = 12): Geometry3D => {
  const acc = new MeshAccumulator();

  for (let i = 0; i <= majorSegs; i++) {
    const u = i / majorSegs;
    const phi = u * Math.PI * 2;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);

    for (let j = 0; j <= minorSegs; j++) {
      const v = j / minorSegs;
      const theta = v * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      const r = majorRadius + minorRadius * ct;
      const px = r * cp;
      const py = minorRadius * st;
      const pz = r * sp;
      const nx = ct * cp;
      const ny = st;
      const nz = ct * sp;
      acc.addVertex(px, py, pz, nx, ny, nz, u * 4, v, 1, 1, 1, 1);
    }
  }

  const row = minorSegs + 1;

  for (let i = 0; i < majorSegs; i++) {
    for (let j = 0; j < minorSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      const c = b + 1;
      const d = a + 1;
      acc.addQuad(a, b, c, d);
    }
  }

  return acc.build('torus');
};

/**
 * Curved stone arch bridge with genuine walk-under opening, deck, side masonry, and stone parapets.
 * Demonstrates real 3D depth-aware over/under intersections for HD-2D characters!
 */
export const createArchBridge3D = (span = 8.4, width = 2.6, deckHeight = 2.1, archHeight = 1.55, segments = 14): Geometry3D => {
  const acc = new MeshAccumulator();
  const halfSpan = span * 0.5;
  const halfW = width * 0.5;

  const deckYAt = (t: number): number => {
    const centered = t * 2 - 1; // -1..1
    const archCurve = Math.max(0, 1 - centered * centered);

    return deckHeight * (0.18 + 0.82 * Math.pow(archCurve, 0.55));
  };

  const underYAt = (t: number): number => {
    const centered = t * 2 - 1;
    const u = Math.max(0, 1 - (centered * centered) / 0.68);

    return Math.sqrt(u) * archHeight;
  };

  for (let i = 0; i < segments; i++) {
    const t0 = i / segments;
    const t1 = (i + 1) / segments;
    const x0 = -halfSpan + t0 * span;
    const x1 = -halfSpan + t1 * span;
    const dy0 = deckYAt(t0);
    const dy1 = deckYAt(t1);
    const uy0 = underYAt(t0);
    const uy1 = underYAt(t1);

    // Top deck slope normal
    const tx = x1 - x0;
    const ty = dy1 - dy0;
    const nLen = Math.hypot(tx, ty) || 1;
    const dnx = -ty / nLen;
    const dny = tx / nLen;

    // Top deck quad
    const a = acc.addVertex(x0, dy0, halfW, dnx, dny, 0, t0 * 4, 1, 1, 1, 1, 1);
    const b = acc.addVertex(x1, dy1, halfW, dnx, dny, 0, t1 * 4, 1, 1, 1, 1, 1);
    const c = acc.addVertex(x1, dy1, -halfW, dnx, dny, 0, t1 * 4, 0, 1, 1, 1, 1);
    const d = acc.addVertex(x0, dy0, -halfW, dnx, dny, 0, t0 * 4, 0, 1, 1, 1, 1);
    acc.addQuad(a, b, c, d);

    // Underside arch quad
    const ua = acc.addVertex(x0, uy0, -halfW, 0, -1, 0, t0 * 4, 0, 0.58, 0.6, 0.65, 1);
    const ub = acc.addVertex(x1, uy1, -halfW, 0, -1, 0, t1 * 4, 0, 0.58, 0.6, 0.65, 1);
    const uc = acc.addVertex(x1, uy1, halfW, 0, -1, 0, t1 * 4, 1, 0.58, 0.6, 0.65, 1);
    const ud = acc.addVertex(x0, uy0, halfW, 0, -1, 0, t0 * 4, 1, 0.58, 0.6, 0.65, 1);
    acc.addQuad(ua, ub, uc, ud);

    // Front (+Z) arch fascia wall
    const fa = acc.addVertex(x0, uy0, halfW, 0, 0, 1, t0 * 4, 1, 0.78, 0.78, 0.8, 1);
    const fb = acc.addVertex(x1, uy1, halfW, 0, 0, 1, t1 * 4, 1, 0.78, 0.78, 0.8, 1);
    const fc = acc.addVertex(x1, dy1, halfW, 0, 0, 1, t1 * 4, 0, 0.96, 0.96, 0.98, 1);
    const fd = acc.addVertex(x0, dy0, halfW, 0, 0, 1, t0 * 4, 0, 0.96, 0.96, 0.98, 1);
    acc.addQuad(fa, fb, fc, fd);

    // Back (-Z) arch fascia wall
    const ba = acc.addVertex(x1, uy1, -halfW, 0, 0, -1, t1 * 4, 1, 0.72, 0.73, 0.76, 1);
    const bb = acc.addVertex(x0, uy0, -halfW, 0, 0, -1, t0 * 4, 1, 0.72, 0.73, 0.76, 1);
    const bc = acc.addVertex(x0, dy0, -halfW, 0, 0, -1, t0 * 4, 0, 0.92, 0.92, 0.94, 1);
    const bd = acc.addVertex(x1, dy1, -halfW, 0, 0, -1, t1 * 4, 0, 0.92, 0.92, 0.94, 1);
    acc.addQuad(ba, bb, bc, bd);

    // Low stone parapets on +Z and -Z sides
    const parapetH = 0.38;
    const parapetW = 0.22;

    for (const side of [-1, 1] as const) {
      const zOuter = side * halfW;
      const zInner = side * (halfW - parapetW);
      const zMin = Math.min(zOuter, zInner);
      const zMax = Math.max(zOuter, zInner);
      // Top cap of parapet
      const pt0 = acc.addVertex(x0, dy0 + parapetH, zMax, 0, 1, 0, t0 * 4, 0.2, 1, 1, 1, 1);
      const pt1 = acc.addVertex(x1, dy1 + parapetH, zMax, 0, 1, 0, t1 * 4, 0.2, 1, 1, 1, 1);
      const pt2 = acc.addVertex(x1, dy1 + parapetH, zMin, 0, 1, 0, t1 * 4, 0, 1, 1, 1, 1);
      const pt3 = acc.addVertex(x0, dy0 + parapetH, zMin, 0, 1, 0, t0 * 4, 0, 1, 1, 1, 1);
      acc.addQuad(pt0, pt1, pt2, pt3);

      // Outer vertical face
      const po0 = acc.addVertex(x0, dy0, zOuter, 0, 0, side, t0 * 4, 0.4, 0.9, 0.9, 0.92, 1);
      const po1 = acc.addVertex(x1, dy1, zOuter, 0, 0, side, t1 * 4, 0.4, 0.9, 0.9, 0.92, 1);
      const po2 = acc.addVertex(x1, dy1 + parapetH, zOuter, 0, 0, side, t1 * 4, 0, 1, 1, 1, 1);
      const po3 = acc.addVertex(x0, dy0 + parapetH, zOuter, 0, 0, side, t0 * 4, 0, 1, 1, 1, 1);

      if (side > 0) {
        acc.addQuad(po0, po1, po2, po3);
      } else {
        acc.addQuad(po1, po0, po3, po2);
      }

      // Inner vertical face
      const pi0 = acc.addVertex(x0, dy0, zInner, 0, 0, -side, t0 * 4, 0.4, 0.85, 0.85, 0.88, 1);
      const pi1 = acc.addVertex(x1, dy1, zInner, 0, 0, -side, t1 * 4, 0.4, 0.85, 0.85, 0.88, 1);
      const pi2 = acc.addVertex(x1, dy1 + parapetH, zInner, 0, 0, -side, t1 * 4, 0, 0.95, 0.95, 0.98, 1);
      const pi3 = acc.addVertex(x0, dy0 + parapetH, zInner, 0, 0, -side, t0 * 4, 0, 0.95, 0.95, 0.98, 1);

      if (side > 0) {
        acc.addQuad(pi1, pi0, pi3, pi2);
      } else {
        acc.addQuad(pi0, pi1, pi2, pi3);
      }
    }
  }

  return acc.build('arch-bridge');
};

/** Displaced multi-elevation terrain grid with analytic smooth normals and canal/bank coloring. */
export const createTerrainGrid3D = (
  sizeX: number,
  sizeZ: number,
  segsX: number,
  segsZ: number,
  heightFn: (x: number, z: number) => number,
  colorFn?: (x: number, y: number, z: number) => [number, number, number],
  uvTile = 6,
): Geometry3D => {
  const acc = new MeshAccumulator();
  const eps = Math.min(sizeX / segsX, sizeZ / segsZ) * 0.35;

  for (let iz = 0; iz <= segsZ; iz++) {
    const vz = iz / segsZ;
    const z = (vz - 0.5) * sizeZ;

    for (let ix = 0; ix <= segsX; ix++) {
      const ux = ix / segsX;
      const x = (ux - 0.5) * sizeX;
      const y = heightFn(x, z);
      const hx = heightFn(x + eps, z) - heightFn(x - eps, z);
      const hz = heightFn(x, z + eps) - heightFn(x, z - eps);
      const nx = -hx;
      const ny = 2 * eps;
      const nz = -hz;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const [r, g, b] = colorFn ? colorFn(x, y, z) : [1, 1, 1];
      acc.addVertex(x, y, z, nx / nLen, ny / nLen, nz / nLen, ux * uvTile, vz * uvTile, r, g, b, 1);
    }
  }

  const row = segsX + 1;

  for (let iz = 0; iz < segsZ; iz++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = iz * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      acc.addTriangle(a, c, b);
      acc.addTriangle(b, c, d);
    }
  }

  return acc.build('terrain-grid');
};
