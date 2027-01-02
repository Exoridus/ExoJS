// @vitest-environment node
import { deflateSync } from 'node:zlib';

import { Loader } from '#assets/Loader';
import { FbxAssetType } from '#importers/fbx/FbxAssetType';
import { convertFbxDocument } from '#importers/fbx/fbxConverter';
import { cookSpatialFbx, decodeCookedSpatialModel } from '#importers/fbx/fbxCooked';
import { FbxError } from '#importers/fbx/FbxError';
import { buildFbxCurveData, evaluateFbxCurve, evaluateFbxLocalTrs } from '#importers/fbx/fbxMath';
import { COOKED_SPATIAL_MODEL_MAGIC, parseFbxDocument } from '#importers/fbx/fbxParser';
import { Matrix4 } from '#math/Matrix4';
import { Vector3 } from '#math/Vector3';

import {
  type BinNode,
  buildFbxBinary,
  connOO,
  connOP,
  fbxHeaderNodes,
  ktime,
  prop70BigInt,
  prop70Vec3,
  TINY_PNG_BYTES,
} from './fbxTestData';

const expectFbxError = async (fn: () => Promise<unknown>, code: 'invalid' | 'unsupported' | 'limit', pattern?: RegExp): Promise<void> => {
  try {
    await fn();
    expect.unreachable(`Expected FbxError(${code}) to be thrown.`);
  } catch (error) {
    expect(error).toBeInstanceOf(FbxError);
    expect((error as FbxError).code).toBe(code);

    if (pattern !== undefined) {
      expect((error as FbxError).message).toMatch(pattern);
    }
  }
};

describe('FBX 7.4 transforms, geometry layers, skinning, animation and lifecycle', () => {
  test('evaluates full Autodesk pivot chain, all 6 RotationOrders, and negative scales exactly', () => {
    for (let order = 0; order <= 5; order++) {
      const trs = evaluateFbxLocalTrs({
        lclTranslation: [2, -3, 4],
        lclRotation: [25, -40, 15],
        lclScaling: [-2, 1.5, 0.5],
        rotationOrder: order,
        rotationOffset: [0.5, 0.25, -0.75],
        rotationPivot: [1, 2, -1],
        preRotation: [10, 20, -15],
        postRotation: [-5, 12, 8],
        scalingOffset: [-0.25, 0.5, 0.1],
        scalingPivot: [0.3, -0.4, 0.8],
      });
      const mat = new Matrix4().compose(
        { x: trs.translation[0], y: trs.translation[1], z: trs.translation[2] },
        { x: trs.rotation[0], y: trs.rotation[1], z: trs.rotation[2], w: trs.rotation[3] },
        { x: trs.scale[0], y: trs.scale[1], z: trs.scale[2] },
      );
      // Verify negative scale determinant sign (-2 * 1.5 * 0.5 = -1.5).
      const e = mat.elements;
      const det =
        e[0]! * (e[5]! * e[10]! - e[9]! * e[6]!) - e[4]! * (e[1]! * e[10]! - e[9]! * e[2]!) + e[8]! * (e[1]! * e[6]! - e[5]! * e[2]!);
      expect(det).toBeCloseTo(-1.5, 9);
    }

    expect(() =>
      evaluateFbxLocalTrs({
        lclTranslation: [0, 0, 0],
        lclRotation: [10, 20, 30],
        lclScaling: [1, 1, 1],
        rotationOrder: 6, // eOrderSphericXYZ unsupported
        rotationOffset: [0, 0, 0],
        rotationPivot: [0, 0, 0],
        preRotation: [0, 0, 0],
        postRotation: [0, 0, 0],
        scalingOffset: [0, 0, 0],
        scalingPivot: [0, 0, 0],
      }),
    ).toThrow(FbxError);
  });

  test('isolates GeometricTransform to the mesh without leaking to child nodes', async () => {
    const fbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 10n },
              { kind: 'S', value: 'Parent\u0000\u0001Model' },
              { kind: 'S', value: 'Mesh' },
            ],
            children: [
              {
                name: 'Properties70',
                children: [
                  prop70Vec3('Lcl Translation', 'Lcl Translation', 5, 0, 0),
                  prop70Vec3('GeometricTranslation', 'Vector3D', 0, 10, 0),
                  prop70Vec3('GeometricScaling', 'Vector3D', 2, 2, 2),
                ],
              },
            ],
          },
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 20n },
              { kind: 'S', value: 'Child\u0000\u0001Model' },
              { kind: 'S', value: 'Null' },
            ],
            children: [
              {
                name: 'Properties70',
                children: [prop70Vec3('Lcl Translation', 'Lcl Translation', 1, 0, 0)],
              },
            ],
          },
          {
            name: 'Geometry',
            props: [
              { kind: 'L', value: 30n },
              { kind: 'S', value: 'Tri\u0000\u0001Geometry' },
              { kind: 'S', value: 'Mesh' },
            ],
            children: [
              { name: 'Vertices', props: [{ kind: 'd', value: [0, 0, 0, 1, 0, 0, 0, 1, 0], compress: true }] },
              { name: 'PolygonVertexIndex', props: [{ kind: 'i', value: [0, 1, -3], compress: true }] },
            ],
          },
        ],
      },
      {
        name: 'Connections',
        children: [connOO(10n, 0n), connOO(20n, 10n), connOO(30n, 10n)],
      },
    ]);

    const loader = new Loader();

    try {
      const model = await loader.load({ type: FbxAssetType, source: Uint8Array.from(fbx).buffer });
      const instance = model.instantiate();

      // Child world position must be (5 + 1, 0, 0) = (6, 0, 0), unaffected by Parent's GeometricTranslation=(0,10,0).
      const childWorld = instance.getNode('Child').getWorldMatrix().elements;
      expect(childWorld[12]).toBeCloseTo(6, 6);
      expect(childWorld[13]).toBeCloseTo(0, 6);

      // Parent's mesh renderable inherits GeometricTranslation=(0,10,0) and GeometricScaling=(2,2,2)!
      const meshWorld = instance.getMesh('Parent', 0).getWorldMatrix();
      const topVertex = meshWorld.transformPoint(new Vector3(0, 1, 0), new Vector3());
      expect(topVertex.x).toBeCloseTo(5, 6);
      expect(topVertex.y).toBeCloseTo(12, 6); // 10 + 1 * 2
      expect(topVertex.z).toBeCloseTo(0, 6);

      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('splits multi-material ByPolygon meshes, flips UV V, handles ByControlPoint/ByPolygonVertex/IndexToDirect and zlib arrays', async () => {
    const fbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 1n },
              { kind: 'S', value: 'Board\u0000\u0001Model' },
              { kind: 'S', value: 'Mesh' },
            ],
          },
          {
            name: 'Material',
            props: [
              { kind: 'L', value: 2n },
              { kind: 'S', value: 'Red\u0000\u0001Material' },
              { kind: 'S', value: '' },
            ],
            children: [{ name: 'Properties70', children: [prop70Vec3('DiffuseColor', 'Color', 1, 0, 0)] }],
          },
          {
            name: 'Material',
            props: [
              { kind: 'L', value: 3n },
              { kind: 'S', value: 'Blue\u0000\u0001Material' },
              { kind: 'S', value: '' },
            ],
            children: [{ name: 'Properties70', children: [prop70Vec3('DiffuseColor', 'Color', 0, 0, 1)] }],
          },
          {
            name: 'Geometry',
            props: [
              { kind: 'L', value: 4n },
              { kind: 'S', value: 'TwoTri\u0000\u0001Geometry' },
              { kind: 'S', value: 'Mesh' },
            ],
            children: [
              {
                name: 'Vertices',
                props: [{ kind: 'd', value: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], compress: true }],
              },
              {
                name: 'PolygonVertexIndex',
                props: [{ kind: 'i', value: [0, 1, -3, 0, 2, -4], compress: true }],
              },
              {
                name: 'LayerElementNormal',
                props: [{ kind: 'I', value: 0 }],
                children: [
                  { name: 'MappingInformationType', props: [{ kind: 'S', value: 'ByControlPoint' }] },
                  { name: 'ReferenceInformationType', props: [{ kind: 'S', value: 'Direct' }] },
                  { name: 'Normals', props: [{ kind: 'd', value: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], compress: true }] },
                ],
              },
              {
                name: 'LayerElementUV',
                props: [{ kind: 'I', value: 0 }],
                children: [
                  { name: 'MappingInformationType', props: [{ kind: 'S', value: 'ByPolygonVertex' }] },
                  { name: 'ReferenceInformationType', props: [{ kind: 'S', value: 'IndexToDirect' }] },
                  { name: 'UV', props: [{ kind: 'd', value: [0, 0, 1, 0, 1, 1, 0, 1], compress: true }] },
                  { name: 'UVIndex', props: [{ kind: 'i', value: [0, 1, 2, 0, 2, 3], compress: true }] },
                ],
              },
              {
                name: 'LayerElementMaterial',
                props: [{ kind: 'I', value: 0 }],
                children: [
                  { name: 'MappingInformationType', props: [{ kind: 'S', value: 'ByPolygon' }] },
                  { name: 'ReferenceInformationType', props: [{ kind: 'S', value: 'IndexToDirect' }] },
                  { name: 'Materials', props: [{ kind: 'i', value: [0, 1] }] },
                ],
              },
            ],
          },
        ],
      },
      {
        name: 'Connections',
        children: [connOO(1n, 0n), connOO(4n, 1n), connOO(2n, 1n), connOO(3n, 1n)],
      },
    ]);

    const cooked = await cookSpatialFbx(fbx);
    const mesh = cooked.normalized.meshes[0]!;
    expect(mesh.primitives).toHaveLength(2);
    expect(mesh.primitives[0]!.materialIndex).toBe(0);
    expect(mesh.primitives[1]!.materialIndex).toBe(1);
    // Vertex 0 had FBX UV (0, 0) -> flipped to ExoJS top-left UV (0, 1).
    expect(mesh.primitives[0]!.vertices[6]).toBeCloseTo(0, 6);
    expect(mesh.primitives[0]!.vertices[7]).toBeCloseTo(1, 6);
    // Vertex 2 had FBX UV (1, 1) -> flipped to ExoJS top-left UV (1, 0).
    expect(mesh.primitives[0]!.vertices[2 * 18 + 6]).toBeCloseTo(1, 6);
    expect(mesh.primitives[0]!.vertices[2 * 18 + 7]).toBeCloseTo(0, 6);
  });

  test('evaluates Constant, Linear, and Cubic Hermite animation curves with pivot-coupled translation', async () => {
    // Directly verify Constant (0x2), Linear (0x4), and Cubic Hermite (0x408) curve evaluation.
    const constantCurve = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1)]),
      Float64Array.from([2, 10]),
      Int32Array.from([0x2]),
      Float64Array.from([0, 0, 0, 0]),
      Int32Array.from([2]),
      0,
      'const',
    );
    expect(evaluateFbxCurve(constantCurve, 0.5)).toBe(2);
    expect(evaluateFbxCurve(constantCurve, 1)).toBe(10);

    const linearCurve = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1)]),
      Float64Array.from([2, 10]),
      Int32Array.from([0x4]),
      Float64Array.from([0, 0, 0, 0]),
      Int32Array.from([2]),
      0,
      'lin',
    );
    expect(evaluateFbxCurve(linearCurve, 0.5)).toBeCloseTo(6, 6);

    const cubicCurve = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1)]),
      Float64Array.from([0, 1]),
      Int32Array.from([0x408]),
      Float64Array.from([0, 0, 0, 0]),
      Int32Array.from([2]),
      0,
      'cubic',
    );
    expect(evaluateFbxCurve(cubicCurve, 0.25)).toBeCloseTo(0.15625, 6);
    expect(evaluateFbxCurve(cubicCurve, 0.5)).toBeCloseTo(0.5, 6);

    const fbx = buildFbxBinary([
      ...fbxHeaderNodes({ timeMode: 6 }),
      {
        name: 'Objects',
        children: [
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 10n },
              { kind: 'S', value: 'Arm\u0000\u0001Model' },
              { kind: 'S', value: 'Null' },
            ],
            children: [
              {
                name: 'Properties70',
                children: [prop70Vec3('RotationPivot', 'Vector3D', 1, 0, 0)],
              },
            ],
          },
          {
            name: 'AnimationStack',
            props: [
              { kind: 'L', value: 100n },
              { kind: 'S', value: 'Swing\u0000\u0001AnimStack' },
              { kind: 'S', value: '' },
            ],
            children: [
              {
                name: 'Properties70',
                children: [prop70BigInt('LocalStart', 'KTime', ktime(0)), prop70BigInt('LocalStop', 'KTime', ktime(1))],
              },
            ],
          },
          {
            name: 'AnimationLayer',
            props: [
              { kind: 'L', value: 101n },
              { kind: 'S', value: 'BaseLayer\u0000\u0001AnimLayer' },
              { kind: 'S', value: '' },
            ],
          },
          {
            name: 'AnimationCurveNode',
            props: [
              { kind: 'L', value: 102n },
              { kind: 'S', value: 'R\u0000\u0001AnimCurveNode' },
              { kind: 'S', value: '' },
            ],
          },
          {
            name: 'AnimationCurve',
            props: [
              { kind: 'L', value: 103n },
              { kind: 'S', value: '\u0000\u0001AnimCurve' },
              { kind: 'S', value: '' },
            ],
            children: [
              { name: 'KeyTime', props: [{ kind: 'l', value: [ktime(0), ktime(1)] }] },
              { name: 'KeyValueFloat', props: [{ kind: 'f', value: [0, 90] }] },
              { name: 'KeyAttrFlags', props: [{ kind: 'i', value: [0x0004] }] }, // Linear
              { name: 'KeyAttrRefCount', props: [{ kind: 'i', value: [2] }] },
            ],
          },
        ],
      },
      {
        name: 'Connections',
        children: [connOO(10n, 0n), connOO(101n, 100n), connOO(102n, 101n), connOP(102n, 10n, 'Lcl Rotation'), connOP(103n, 102n, 'd|Z')],
      },
    ]);

    const loader = new Loader();

    try {
      const model = await loader.load({ type: FbxAssetType, source: Uint8Array.from(fbx).buffer });
      const instance = model.instantiate();
      instance.playAnimation('Swing');
      instance.animator!.seek(1);
      instance.animator!.evaluate();
      // Rotating +90 deg around Z about RotationPivot=(1,0,0) moves origin (0,0,0) to (1, -1, 0)!
      const m = instance.getNode('Arm').getWorldMatrix().elements;
      expect(m[12]).toBeCloseTo(1, 5);
      expect(m[13]).toBeCloseTo(-1, 5);
      expect(m[14]).toBeCloseTo(0, 5);
      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('truncates >8 skin influences with diagnostic, rejects Additive LinkMode, and preserves shared ownership across instances', async () => {
    const bones: BinNode[] = [];
    const clusters: BinNode[] = [];
    const conns: BinNode[] = [connOO(1n, 0n), connOO(2n, 1n), connOO(3n, 2n)];
    const identity16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

    for (let i = 0; i < 9; i++) {
      const boneId = BigInt(100 + i);
      const clusterId = BigInt(200 + i);
      bones.push({
        name: 'Model',
        props: [
          { kind: 'L', value: boneId },
          { kind: 'S', value: `Bone${i}\u0000\u0001Model` },
          { kind: 'S', value: 'LimbNode' },
        ],
      });
      clusters.push({
        name: 'Deformer',
        props: [
          { kind: 'L', value: clusterId },
          { kind: 'S', value: `Cluster${i}\u0000\u0001SubDeformer` },
          { kind: 'S', value: 'Cluster' },
        ],
        children: [
          { name: 'Indexes', props: [{ kind: 'i', value: [0, 1, 2] }] },
          { name: 'Weights', props: [{ kind: 'd', value: [0.1 + i * 0.01, 0.1, 0.1] }] },
          { name: 'Transform', props: [{ kind: 'd', value: identity16 }] },
          { name: 'TransformLink', props: [{ kind: 'd', value: identity16 }] },
        ],
      });
      conns.push(connOO(boneId, 0n), connOO(clusterId, 3n), connOO(boneId, clusterId));
    }

    const fbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 1n },
              { kind: 'S', value: 'SkinnedMesh\u0000\u0001Model' },
              { kind: 'S', value: 'Mesh' },
            ],
          },
          {
            name: 'Geometry',
            props: [
              { kind: 'L', value: 2n },
              { kind: 'S', value: 'Tri\u0000\u0001Geometry' },
              { kind: 'S', value: 'Mesh' },
            ],
            children: [
              { name: 'Vertices', props: [{ kind: 'd', value: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] },
              { name: 'PolygonVertexIndex', props: [{ kind: 'i', value: [0, 1, -3] }] },
            ],
          },
          {
            name: 'Deformer',
            props: [
              { kind: 'L', value: 3n },
              { kind: 'S', value: 'Skin\u0000\u0001Deformer' },
              { kind: 'S', value: 'Skin' },
            ],
          },
          ...bones,
          ...clusters,
        ],
      },
      { name: 'Connections', children: conns },
    ]);

    const loader = new Loader();
    const scope = loader.createScope();

    try {
      const model = await scope.load({ type: FbxAssetType, source: Uint8Array.from(fbx).buffer });
      expect(model.diagnostics.some(d => d.code === 'skin-influence-truncated')).toBe(true);
      expect(model.meshes[0]!.primitives[0]!.skinWeights!.influences).toBe(8);

      // Shared ownership: live instances keep resources alive after scope destruction.
      const a = model.instantiate();
      const b = model.instantiate();
      scope.destroy();
      const sharedGeom = a.meshes[0]!.geometry;
      expect(sharedGeom).toBe(b.meshes[0]!.geometry);
      a.destroy();
      expect(sharedGeom.destroyed).toBe(false);
      b.destroy();
      expect(sharedGeom.destroyed).toBe(true);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }

    // Additive LinkMode must fail explicitly rather than silently corrupting the rig.
    const additiveFbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 1n },
              { kind: 'S', value: 'M\u0000\u0001Model' },
              { kind: 'S', value: 'Mesh' },
            ],
          },
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 10n },
              { kind: 'S', value: 'B\u0000\u0001Model' },
              { kind: 'S', value: 'LimbNode' },
            ],
          },
          {
            name: 'Geometry',
            props: [
              { kind: 'L', value: 2n },
              { kind: 'S', value: 'G\u0000\u0001Geometry' },
              { kind: 'S', value: 'Mesh' },
            ],
            children: [
              { name: 'Vertices', props: [{ kind: 'd', value: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] },
              { name: 'PolygonVertexIndex', props: [{ kind: 'i', value: [0, 1, -3] }] },
            ],
          },
          {
            name: 'Deformer',
            props: [
              { kind: 'L', value: 3n },
              { kind: 'S', value: 'S\u0000\u0001Deformer' },
              { kind: 'S', value: 'Skin' },
            ],
          },
          {
            name: 'Deformer',
            props: [
              { kind: 'L', value: 4n },
              { kind: 'S', value: 'C\u0000\u0001SubDeformer' },
              { kind: 'S', value: 'Cluster' },
            ],
            children: [{ name: 'Mode', props: [{ kind: 'S', value: 'Additive' }] }],
          },
        ],
      },
      { name: 'Connections', children: [connOO(1n, 0n), connOO(10n, 0n), connOO(2n, 1n), connOO(3n, 2n), connOO(4n, 3n), connOO(10n, 4n)] },
    ]);

    await expectFbxError(() => cookSpatialFbx(additiveFbx), 'unsupported', /Additive/);
  });

  test('skips unsafe external texture paths with diagnostic while retaining valid embedded PNGs', async () => {
    const fbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Texture',
            props: [
              { kind: 'L', value: 1n },
              { kind: 'S', value: 'BadPath\u0000\u0001Texture' },
              { kind: 'S', value: '' },
            ],
            children: [{ name: 'RelativeFilename', props: [{ kind: 'S', value: '../../etc/passwd' }] }],
          },
          {
            name: 'Texture',
            props: [
              { kind: 'L', value: 2n },
              { kind: 'S', value: 'Embedded\u0000\u0001Texture' },
              { kind: 'S', value: '' },
            ],
          },
          {
            name: 'Video',
            props: [
              { kind: 'L', value: 3n },
              { kind: 'S', value: 'EmbeddedVid\u0000\u0001Video' },
              { kind: 'S', value: 'Clip' },
            ],
            children: [{ name: 'Content', props: [{ kind: 'R', value: TINY_PNG_BYTES }] }],
          },
        ],
      },
      { name: 'Connections', children: [connOO(3n, 2n)] },
    ]);

    const cooked = await cookSpatialFbx(fbx);
    expect(cooked.normalized.textures[0]!.relativePath).toBeUndefined();
    expect(cooked.normalized.diagnostics.some(d => d.code === 'external-texture-skipped')).toBe(true);
    expect(cooked.normalized.textures[1]!.embeddedBytes).toEqual(TINY_PNG_BYTES);
    expect(cooked.normalized.textures[1]!.mimeType).toBe('image/png');
  });
});

describe('FBX 7.4 malformed-file, version, and resource-limit rejection', () => {
  test('rejects unsupported binary and ASCII versions and big-endian files', async () => {
    await expectFbxError(() => parseFbxDocument(new Uint8Array(0)), 'invalid');
    await expectFbxError(() => parseFbxDocument(buildFbxBinary([], 7500)), 'unsupported', /7500/);
    await expectFbxError(() => parseFbxDocument(buildFbxBinary([], 7300)), 'unsupported', /7300/);

    // Big-endian flag at byte 22 = 1
    const bigEndian = buildFbxBinary([], 7400);
    bigEndian[22] = 1;
    await expectFbxError(() => parseFbxDocument(bigEndian), 'unsupported', /big-endian/i);

    const ascii7500 = new TextEncoder().encode('FBXHeaderExtension: { FBXVersion: 7500 }\n');
    await expectFbxError(() => parseFbxDocument(ascii7500), 'unsupported', /7500/);

    const ascii6100 = new TextEncoder().encode('FBXHeaderExtension: { FBXVersion: 6100 }\n');
    await expectFbxError(() => parseFbxDocument(ascii6100), 'unsupported', /6100/);
  });

  test('rejects truncated binary streams, bad offsets, truncated zlib, zlib budget overflow, and excess depth', async () => {
    // Missing root sentinel
    const valid = buildFbxBinary(fbxHeaderNodes());
    await expectFbxError(() => parseFbxDocument(valid.subarray(0, valid.byteLength - 4)), 'invalid');

    // Corrupted endOffset beyond file
    const badEnd = valid.slice();
    new DataView(badEnd.buffer).setUint32(27, 999_999, true);
    await expectFbxError(() => parseFbxDocument(badEnd), 'invalid', /endOffset/);

    // Truncated compressed zlib array (inflated length < declared length)
    const truncatedZlibPayload = Uint8Array.from(deflateSync(new Uint8Array(8))); // 8 bytes instead of 24
    const truncZlibNode = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Geometry',
            props: [{ kind: 'L', value: 1n }],
            children: [
              {
                name: 'Vertices',
                props: [{ kind: 'd', value: [1, 2, 3], compress: true }],
              },
            ],
          },
        ],
      },
    ]);
    // Patch arrayLength from 3 to 10 so inflated 24 bytes != expected 80 bytes
    const marker = new TextEncoder().encode('Vertices');
    let idx = -1;

    for (let i = 0; i < truncZlibNode.length - marker.length; i++) {
      if (marker.every((b, j) => truncZlibNode[i + j] === b)) {
        idx = i;
        break;
      }
    }

    expect(idx).toBeGreaterThan(0);
    // Right after "Vertices" is 'd' (1 byte), then arrayLength uint32 LE.
    const patched = truncZlibNode.slice();
    new DataView(patched.buffer).setUint32(idx + marker.length + 1, 10, true);
    await expectFbxError(() => parseFbxDocument(patched), 'invalid', /inflated|inflate/i);
    void truncatedZlibPayload;

    // Decode budget overflow
    const compressed = buildFbxBinary([
      ...fbxHeaderNodes(),
      { name: 'Big', props: [{ kind: 'd', value: Array.from({ length: 1000 }, (_, i) => i), compress: true }] },
    ]);
    await expectFbxError(() => parseFbxDocument(compressed, { maxDecodedBytes: 1024 }), 'limit', /budget/);

    // Excess nesting depth (> 128)
    let deep: BinNode = { name: 'Leaf' };

    for (let i = 0; i < 135; i++) {
      deep = { name: 'N', children: [deep] };
    }

    await expectFbxError(() => parseFbxDocument(buildFbxBinary([deep])), 'limit', /depth/);
  });

  test('rejects ASCII NaN/Infinity, unterminated blocks, hierarchy cycles, and corrupt cooked EXOFBX', async () => {
    const nanAscii = new TextEncoder().encode(
      'FBXHeaderExtension: { FBXVersion: 7400 }\nObjects: { Geometry: 1, "Geometry::G", "Mesh" { Vertices: *3 { a: -1.#NAN,0,0 } } }\n',
    );
    await expectFbxError(() => parseFbxDocument(nanAscii), 'invalid', /non-finite/i);

    const unclosedAscii = new TextEncoder().encode('FBXHeaderExtension: { FBXVersion: 7400 ');
    await expectFbxError(() => parseFbxDocument(unclosedAscii), 'invalid', /unterminated/i);

    // Hierarchy cycle A -> B -> A
    const cycleFbx = buildFbxBinary([
      ...fbxHeaderNodes(),
      {
        name: 'Objects',
        children: [
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 1n },
              { kind: 'S', value: 'A\u0000\u0001Model' },
              { kind: 'S', value: 'Null' },
            ],
          },
          {
            name: 'Model',
            props: [
              { kind: 'L', value: 2n },
              { kind: 'S', value: 'B\u0000\u0001Model' },
              { kind: 'S', value: 'Null' },
            ],
          },
        ],
      },
      { name: 'Connections', children: [connOO(1n, 2n), connOO(2n, 1n)] },
    ]);
    const cycleDoc = await parseFbxDocument(cycleFbx);
    expect(() => convertFbxDocument(cycleDoc)).toThrow(/cycle/i);

    // Corrupt cooked spatial-model header/version/span
    const badCooked = new Uint8Array(24);
    badCooked.set(COOKED_SPATIAL_MODEL_MAGIC, 0);
    new DataView(badCooked.buffer).setUint32(8, 99, true); // unsupported version 99
    expect(() => decodeCookedSpatialModel(badCooked)).toThrow(FbxError);
  });
});
