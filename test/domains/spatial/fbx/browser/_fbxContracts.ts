import { Color } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import { FbxAssetType } from '@codexo/exojs/fbx';
import { DataTexture, RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test } from 'vitest';

import { cookSpatialFbx } from '#importers/fbx/fbxCooked';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import type { Mesh3D } from '#rendering/3d/Mesh3D';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';

type Backend = WebGl2Backend | WebGpuBackend;
const SIZE = 64;
const enc = new TextEncoder();

interface MiniNode {
  readonly name: string;
  readonly props?: ReadonlyArray<
    | { readonly kind: 'I'; readonly v: number }
    | { readonly kind: 'L'; readonly v: bigint }
    | { readonly kind: 'D'; readonly v: number }
    | { readonly kind: 'S'; readonly v: string }
    | { readonly kind: 'i'; readonly v: readonly number[] }
    | { readonly kind: 'd'; readonly v: readonly number[] }
    | { readonly kind: 'f'; readonly v: readonly number[] }
    | { readonly kind: 'l'; readonly v: readonly bigint[] }
  >;
  readonly children?: readonly MiniNode[];
}

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((a, c) => a + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;

  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }

  return out;
};

const encodeProp = (p: NonNullable<MiniNode['props']>[number]): Uint8Array => {
  if (p.kind === 'I') {
    const b = new Uint8Array(5);
    b[0] = 0x49;
    new DataView(b.buffer).setInt32(1, p.v, true);

    return b;
  }

  if (p.kind === 'L') {
    const b = new Uint8Array(9);
    b[0] = 0x4c;
    new DataView(b.buffer).setBigInt64(1, p.v, true);

    return b;
  }

  if (p.kind === 'D') {
    const b = new Uint8Array(9);
    b[0] = 0x44;
    new DataView(b.buffer).setFloat64(1, p.v, true);

    return b;
  }

  if (p.kind === 'S') {
    const s = enc.encode(p.v);
    const b = new Uint8Array(5 + s.byteLength);
    b[0] = 0x53;
    new DataView(b.buffer).setUint32(1, s.byteLength, true);
    b.set(s, 5);

    return b;
  }

  const elemSize = p.kind === 'i' || p.kind === 'f' ? 4 : 8;
  const payload = new Uint8Array(p.v.length * elemSize);
  const pv = new DataView(payload.buffer);

  for (let k = 0; k < p.v.length; k++) {
    if (p.kind === 'i') {
      pv.setInt32(k * 4, p.v[k] as number, true);
    } else if (p.kind === 'f') {
      pv.setFloat32(k * 4, p.v[k] as number, true);
    } else if (p.kind === 'd') {
      pv.setFloat64(k * 8, p.v[k] as number, true);
    } else {
      pv.setBigInt64(k * 8, p.v[k] as bigint, true);
    }
  }

  const hdr = new Uint8Array(13);
  hdr[0] = p.kind.charCodeAt(0);
  const hv = new DataView(hdr.buffer);
  hv.setUint32(1, p.v.length, true);
  hv.setUint32(5, 0, true);
  hv.setUint32(9, payload.byteLength, true);

  return concat([hdr, payload]);
};

const encodeNode = (node: MiniNode, baseOffset: number): Uint8Array => {
  const nameBytes = enc.encode(node.name);
  const propBytes = concat((node.props ?? []).map(encodeProp));
  const propEnd = baseOffset + 13 + nameBytes.byteLength + propBytes.byteLength;
  const childChunks: Uint8Array[] = [];
  let cursor = propEnd;

  if ((node.children?.length ?? 0) > 0) {
    for (const child of node.children ?? []) {
      const encoded = encodeNode(child, cursor);
      childChunks.push(encoded);
      cursor += encoded.byteLength;
    }

    childChunks.push(new Uint8Array(13));
    cursor += 13;
  }

  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, cursor, true);
  hv.setUint32(4, node.props?.length ?? 0, true);
  hv.setUint32(8, propBytes.byteLength, true);
  header[12] = nameBytes.byteLength;

  return concat([header, nameBytes, propBytes, ...childChunks]);
};

const buildMiniFbx = (roots: readonly MiniNode[]): Uint8Array => {
  const magic = new Uint8Array([
    0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20, 0x46, 0x42, 0x58, 0x20, 0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x20, 0x00, 0x1a,
    0x00, 0xe8, 0x1c, 0x00, 0x00,
  ]);
  const chunks: Uint8Array[] = [magic];
  let cursor = magic.byteLength;

  for (const r of roots) {
    const encoded = encodeNode(r, cursor);
    chunks.push(encoded);
    cursor += encoded.byteLength;
  }

  chunks.push(new Uint8Array(13));

  return concat(chunks);
};

const p70 = (name: string, type: string, ...vals: number[]): MiniNode => ({
  name: 'P',
  props: [
    { kind: 'S', v: name },
    { kind: 'S', v: type },
    { kind: 'S', v: '' },
    { kind: 'S', v: '' },
    ...vals.map(v => (type === 'int' || type === 'enum' ? ({ kind: 'I', v } as const) : ({ kind: 'D', v } as const))),
  ],
});

const buildQuadFbx = (includeTangents: boolean): Uint8Array => {
  const geomChildren: MiniNode[] = [
    { name: 'Vertices', props: [{ kind: 'd', v: [-0.9, -0.9, 0, 0.9, -0.9, 0, 0.9, 0.9, 0, -0.9, 0.9, 0] }] },
    { name: 'PolygonVertexIndex', props: [{ kind: 'i', v: [0, 1, 2, -4] }] },
    {
      name: 'LayerElementNormal',
      props: [{ kind: 'I', v: 0 }],
      children: [
        { name: 'MappingInformationType', props: [{ kind: 'S', v: 'ByControlPoint' }] },
        { name: 'ReferenceInformationType', props: [{ kind: 'S', v: 'Direct' }] },
        { name: 'Normals', props: [{ kind: 'd', v: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1] }] },
      ],
    },
    {
      name: 'LayerElementUV',
      props: [{ kind: 'I', v: 0 }],
      children: [
        { name: 'Name', props: [{ kind: 'S', v: 'map1' }] },
        { name: 'MappingInformationType', props: [{ kind: 'S', v: 'ByControlPoint' }] },
        { name: 'ReferenceInformationType', props: [{ kind: 'S', v: 'Direct' }] },
        // FBX bottom-left UV: bottom corners v=0, top corners v=1.
        { name: 'UV', props: [{ kind: 'd', v: [0, 0, 1, 0, 1, 1, 0, 1] }] },
      ],
    },
  ];

  if (includeTangents) {
    geomChildren.push(
      {
        name: 'LayerElementTangent',
        props: [{ kind: 'I', v: 0 }],
        children: [
          { name: 'MappingInformationType', props: [{ kind: 'S', v: 'ByControlPoint' }] },
          { name: 'ReferenceInformationType', props: [{ kind: 'S', v: 'Direct' }] },
          { name: 'Tangents', props: [{ kind: 'd', v: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0] }] },
        ],
      },
      {
        name: 'LayerElementBinormal',
        props: [{ kind: 'I', v: 0 }],
        children: [
          { name: 'MappingInformationType', props: [{ kind: 'S', v: 'ByControlPoint' }] },
          { name: 'ReferenceInformationType', props: [{ kind: 'S', v: 'Direct' }] },
          { name: 'Binormals', props: [{ kind: 'd', v: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0] }] },
        ],
      },
    );
  }

  return buildMiniFbx([
    {
      name: 'GlobalSettings',
      children: [
        {
          name: 'Properties70',
          children: [
            p70('UpAxis', 'int', 1),
            p70('UpAxisSign', 'int', 1),
            p70('FrontAxis', 'int', 2),
            p70('FrontAxisSign', 'int', 1),
            p70('CoordAxis', 'int', 0),
            p70('CoordAxisSign', 'int', 1),
            p70('UnitScaleFactor', 'double', 100),
          ],
        },
      ],
    },
    {
      name: 'Objects',
      children: [
        {
          name: 'Model',
          props: [
            { kind: 'L', v: 10n },
            { kind: 'S', v: 'Quad\u0000\u0001Model' },
            { kind: 'S', v: 'Mesh' },
          ],
        },
        {
          name: 'Geometry',
          props: [
            { kind: 'L', v: 20n },
            { kind: 'S', v: 'QuadGeo\u0000\u0001Geometry' },
            { kind: 'S', v: 'Mesh' },
          ],
          children: geomChildren,
        },
        {
          name: 'Material',
          props: [
            { kind: 'L', v: 30n },
            { kind: 'S', v: 'Mat\u0000\u0001Material' },
            { kind: 'S', v: '' },
          ],
          children: [
            {
              name: 'Properties70',
              children: [p70('DiffuseColor', 'Color', 1, 1, 1), p70('Roughness', 'double', 1), p70('Metallic', 'double', 0)],
            },
          ],
        },
      ],
    },
    {
      name: 'Connections',
      children: [
        {
          name: 'C',
          props: [
            { kind: 'S', v: 'OO' },
            { kind: 'L', v: 10n },
            { kind: 'L', v: 0n },
          ],
        },
        {
          name: 'C',
          props: [
            { kind: 'S', v: 'OO' },
            { kind: 'L', v: 20n },
            { kind: 'L', v: 10n },
          ],
        },
        {
          name: 'C',
          props: [
            { kind: 'S', v: 'OO' },
            { kind: 'L', v: 30n },
            { kind: 'L', v: 10n },
          ],
        },
      ],
    },
  ]);
};

export const fbxBrowserContracts = (label: string, createBackend: (size: number) => Promise<Backend>, available = true): void => {
  describe.runIf(available)(`${label} native FBX rendering parity`, () => {
    const renderCenterPixel = async (
      backend: Backend,
      meshes: readonly Mesh3D[],
      sunDir: readonly [number, number, number],
    ): Promise<number[]> => {
      const renderer = new SpatialRenderer(backend);
      const target = new RenderTexture(SIZE, SIZE, { depth: true });
      const camera = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 2,
        position: { x: 0, y: 0, z: 5 },
        target: { x: 0, y: 0, z: 0 },
        near: 0.1,
        far: 20,
      });
      const env = new SpatialEnvironment();
      env.shadowEnabled = false;
      env.ambientIntensity = 0;
      env.sunIntensity = 1;
      env.sunColor = [1, 1, 1];
      env.sunDirection.set(sunDir[0], sunDir[1], sunDir[2]);
      const clear = new Color(0x000000);
      clear.a = 0;

      const layers = meshes.map(mesh => {
        const layer = new InstancedMesh3D(mesh.geometry, mesh.material);
        layer.add({ position: { x: 0, y: 0, z: 0 } });

        return layer;
      });

      try {
        renderer.renderView({ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear }, target, layers, env);

        return Array.from(await backend.readPixels(target, 32, 32, 1, 1));
      } finally {
        for (const layer of layers) {
          layer.destroy();
        }

        renderer.destroy();
        target.destroy();
        camera.destroy();
      }
    };

    test('renders green-up normal maps identically for authored FBX tangents, derivative fallback, and cooked spatial-model', async () => {
      const backend = await createBackend(SIZE);
      const loader = new Loader();
      const upNormal = new DataTexture({
        width: 1,
        height: 1,
        format: TextureFormat.Rgba8,
        data: new Uint8Array([128, 218, 218, 255]),
      });

      try {
        const rawWithTangents = buildQuadFbx(true);
        const rawWithoutTangents = buildQuadFbx(false);
        const cookedWithTangents = (await cookSpatialFbx(rawWithTangents)).bytes;

        const mAuthored = await loader.load({ type: FbxAssetType, source: rawWithTangents.slice().buffer });
        const mFallback = await loader.load({ type: FbxAssetType, source: rawWithoutTangents.slice().buffer });
        const mCooked = await loader.load({ type: FbxAssetType, source: cookedWithTangents.slice().buffer });

        for (const model of [mAuthored, mFallback, mCooked]) {
          model.materials[0]!.normalTexture = { texture: upNormal };
        }

        const iAuthored = mAuthored.instantiate();
        const iFallback = mFallback.instantiate();
        const iCooked = mCooked.instantiate();

        const authoredTop = await renderCenterPixel(backend, iAuthored.meshes, [0, 1, 0]);
        const fallbackTop = await renderCenterPixel(backend, iFallback.meshes, [0, 1, 0]);
        const cookedTop = await renderCenterPixel(backend, iCooked.meshes, [0, 1, 0]);
        const authoredBottom = await renderCenterPixel(backend, iAuthored.meshes, [0, -1, 0]);
        const fallbackBottom = await renderCenterPixel(backend, iFallback.meshes, [0, -1, 0]);

        expect(authoredTop[0]).toBeGreaterThan(20);
        expect(fallbackTop[0]).toBeGreaterThan(20);
        expect(cookedTop[0]).toBeGreaterThan(20);
        expect(Math.abs(authoredTop[0]! - fallbackTop[0]!)).toBeLessThan(3);
        expect(Math.abs(authoredTop[0]! - cookedTop[0]!)).toBeLessThanOrEqual(1);
        expect(authoredBottom[0]).toBeLessThan(2);
        expect(fallbackBottom[0]).toBeLessThan(2);

        iAuthored.destroy();
        iFallback.destroy();
        iCooked.destroy();
      } finally {
        loader.destroy();
        upNormal.destroy();
        backend.destroy();
      }
    });
  });
};
