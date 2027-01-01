// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { AssetAnalysisContext } from '#assets/formats/contract';
import { Loader } from '#assets/Loader';
import { FbxAssetType } from '#importers/fbx/FbxAssetType';
import { convertFbxDocument } from '#importers/fbx/fbxConverter';
import { cookSpatialFbx, decodeCookedSpatialModel } from '#importers/fbx/fbxCooked';
import { FbxError } from '#importers/fbx/FbxError';
import { FBX_LIMITS } from '#importers/fbx/fbxLimits';
import { buildFbxCurveData, evaluateFbxCurve } from '#importers/fbx/fbxMath';
import type { FbxModel } from '#importers/fbx/FbxModel';
import type { FbxNormalizedModel } from '#importers/fbx/fbxNormalized';
import { parseFbxDocument, parseFbxStructure } from '#importers/fbx/fbxParser';
import { fbxImport } from '#importers/fbx/formats';
import { resolveSpatialAssetSource } from '#rendering/3d/assets/spatialAssetData';

import { animation, geometry, layer, object, p70, scene } from './fbxReviewData';
import { type BinNode, buildFbxBinary, connOO, connOP, fbxHeaderNodes, ktime, prop70BigInt, TINY_PNG_BYTES } from './fbxTestData';

const QUAD = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
const QUAD_POLYGON = [0, 1, 2, -4];
const QUAD_UV = [0, 0, 1, 0, 1, 1, 0, 1];
const USER_CUBIC = 0x408;
/** Two default tangent weights (0.3333 each) packed as int16 pairs in a float32. */
const DEFAULT_WEIGHTS = new Float32Array(new Uint32Array([0x0d050d05]).buffer)[0]!;

const emit = (name: string, bytes: Uint8Array): Uint8Array => {
  const out = process.env['FBX_REVIEW_OUT'];

  if (out !== undefined) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${name}.fbx`), bytes);
  }

  return bytes;
};

const convert = async (name: string, bytes: Uint8Array): Promise<FbxNormalizedModel> =>
  convertFbxDocument(await parseFbxDocument(emit(name, bytes)));

const withModel = async <T>(bytes: Uint8Array, run: (model: FbxModel) => T): Promise<T> => {
  const loader = new Loader();

  try {
    return run(await loader.load({ type: FbxAssetType, source: Uint8Array.from(bytes).buffer }));
  } finally {
    loader.destroy();
  }
};

const surfaceArea = (model: FbxNormalizedModel): number => {
  let area = 0;

  for (const { vertices, indices } of model.meshes.flatMap(mesh => mesh.primitives)) {
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => vertices.subarray(indices[t + k]! * 18, indices[t + k]! * 18 + 3));
      const u = [0, 1, 2].map(k => b![k]! - a![k]!);
      const v = [0, 1, 2].map(k => c![k]! - a![k]!);
      area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
  }

  return area;
};

const cube = (name: string, props: readonly BinNode[] = []): BinNode => object('Model', 10, name, 'Mesh', props);

describe('FBX 7.4 animation semantics regressions', () => {
  test('user tangents are authored in value units per second', () => {
    const curve = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1)]),
      Float64Array.from([0, 1]),
      Int32Array.from([USER_CUBIC]),
      Float64Array.from([1, 1, 0, 0]),
      Int32Array.from([2]),
      0,
      'curve',
    );
    expect(evaluateFbxCurve(curve, 0.25)).toBeCloseTo(0.25, 6);
    expect(evaluateFbxCurve(curve, 0.75)).toBeCloseTo(0.75, 6);
  });

  test('samples a user-tangent translation clip without overshooting the authored slope', async () => {
    const take = animation(
      10,
      'Lcl Translation',
      [
        [0, 0],
        [1, 1],
      ],
      USER_CUBIC,
      [1, 1, DEFAULT_WEIGHTS, 0],
    );
    const model = await convert('user-tangents', scene([cube('Mover'), ...take.objects], [connOO(10n, 0n), ...take.connections]));
    const channel = model.animations[0]!.channels.find(c => c.path === 'translation')!;
    const peak = Math.max(...channel.values.map(Math.abs));
    expect(peak).toBeLessThanOrEqual(1.000001);
  });

  test('ASCII and binary files with the same user tangents sample identically', async () => {
    const take = animation(
      10,
      'Lcl Translation',
      [
        [0, 0],
        [1, 2],
      ],
      USER_CUBIC,
      [1, 1, DEFAULT_WEIGHTS, 0],
    );
    const binary = await convert('tangent-parity', scene([cube('Mover'), ...take.objects], [connOO(10n, 0n), ...take.connections]));
    const bits = new Int32Array(Float32Array.from([1, 1, DEFAULT_WEIGHTS, 0]).buffer);
    const ascii = await convert(
      'tangent-parity-ascii',
      new TextEncoder().encode(`; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
GlobalSettings:  {
	Properties70:  {
		P: "UpAxis", "int", "Integer", "",1
		P: "UpAxisSign", "int", "Integer", "",1
		P: "FrontAxis", "int", "Integer", "",2
		P: "FrontAxisSign", "int", "Integer", "",1
		P: "CoordAxis", "int", "Integer", "",0
		P: "CoordAxisSign", "int", "Integer", "",1
		P: "UnitScaleFactor", "double", "Number", "",100
		P: "TimeMode", "enum", "", "",6
	}
}
Objects:  {
	Model: 10, "Model::Mover", "Null" {
	}
	AnimationStack: 900, "AnimStack::Take", "" {
		Properties70:  {
			P: "LocalStart", "KTime", "Time", "",0
			P: "LocalStop", "KTime", "Time", "",${ktime(1)}
		}
	}
	AnimationLayer: 901, "AnimLayer::Base", "" {
	}
	AnimationCurveNode: 902, "AnimCurveNode::T", "" {
	}
	AnimationCurve: 903, "AnimCurve::", "" {
		KeyTime: *2 {
			a: 0,${ktime(1)}
		}
		KeyValueFloat: *2 {
			a: 0,2
		}
		KeyAttrFlags: *1 {
			a: ${USER_CUBIC}
		}
		KeyAttrDataFloat: *4 {
			a: ${[...bits].join(',')}
		}
		KeyAttrRefCount: *1 {
			a: 2
		}
	}
}
Connections:  {
	C: "OO",10,0
	C: "OO",901,900
	C: "OO",902,901
	C: "OP",902,10, "Lcl Translation"
	C: "OP",903,902, "d|X"
}
`),
    );
    const values = (model: FbxNormalizedModel): number[] => [...model.animations[0]!.channels.find(c => c.path === 'translation')!.values];
    const expected = values(binary);
    const actual = values(ascii);
    expect(actual).toHaveLength(expected.length);
    expect(Math.max(...actual.map((v, k) => Math.abs(v - expected[k]!)))).toBeLessThan(1e-4);
  });

  test('constant keys hold their value between baked samples', async () => {
    const take = animation(
      10,
      'Lcl Translation',
      [
        [0, 0],
        [0.05, 1],
        [0.2, 1],
      ],
      0x2,
      [0, 0, 0, 0],
    );
    const bytes = scene([cube('Mover'), ...take.objects], [connOO(10n, 0n), ...take.connections]);
    emit('constant-step', bytes);
    await withModel(bytes, model => {
      const instance = model.instantiate();
      instance.playAnimation(0);
      instance.animator!.seek(0.045);
      instance.animator!.evaluate();
      expect(instance.getNode('Mover').position.x).toBeCloseTo(0, 5);
    });
  });

  test('inherit type 2 with animated parent scale is evaluated accurately', async () => {
    const take = animation(
      10,
      'Lcl Scaling',
      [
        [0, 1],
        [1, 2],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const child = object('Model', 11, 'Child', 'Null', [p70('InheritType', 'enum', 2), p70('Lcl Translation', 'Lcl Translation', 1, 0, 0)]);
    const bytes = scene([cube('Parent'), child, ...take.objects], [connOO(10n, 0n), connOO(11n, 10n), ...take.connections]);
    emit('animated-segment-scale', bytes);
    await withModel(bytes, model => {
      const instance = model.instantiate();
      instance.playAnimation(0);
      instance.animator!.seek(1);
      instance.animator!.evaluate();
      const { elements } = instance.getNode('Child').getWorldMatrix();
      expect(Math.hypot(elements[0]!, elements[1]!, elements[2]!)).toBeCloseTo(1, 5);
      expect(elements[12]).toBeCloseTo(2, 5);
    });
  });

  test('typed animation names resolve at runtime', async () => {
    const stack: BinNode = {
      name: 'AnimationStack',
      props: [
        { kind: 'L', value: 900n },
        { kind: 'S', value: 'Take 001\u0000\u0001AnimStack' },
        { kind: 'S', value: '' },
      ],
    };
    const bytes = scene([cube('Static'), stack], [connOO(10n, 0n)]);
    const context = {
      path: 'scene.fbx',
      bytes: () => bytes,
      exists: () => false,
      resolve: (reference: string) => reference,
      fail: (reason: string): never => {
        throw new Error(reason);
      },
    } as unknown as AssetAnalysisContext;
    const members = (
      fbxImport.analyze!(context) as unknown as { schema: { members: Array<{ name: string; type: { literals: string[] } }> } }
    ).schema.members;
    const typed = members.find(member => member.name === 'animations')!.type.literals;
    await withModel(bytes, model => expect(model.animations.map(clip => clip.name)).toEqual(typed));
  });
});

describe('FBX 7.4 transforms, geometry and materials regressions', () => {
  test('ignores PreRotation unless RotationActive is set', async () => {
    const turned = [p70('RotationActive', 'bool', 0), p70('PreRotation', 'Vector3D', 0, 0, 90)];
    const model = await convert('rotation-inactive', scene([object('Model', 10, 'Turned', 'Null', turned)], [connOO(10n, 0n)]));
    expect(model.nodes.find(node => node.name === 'Turned')!.rotation.map(v => Math.abs(v))).toEqual(
      [0, 0, 0, 1].map(v => expect.closeTo(v, 6)),
    );
  });

  test('triangulates a concave quad inside its outline', async () => {
    const model = await convert(
      'concave-quad',
      scene([cube('Dart'), geometry(20, [-1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 2, 0], QUAD_POLYGON)], [connOO(10n, 0n), connOO(20n, 10n)]),
    );
    expect(surfaceArea(model)).toBeCloseTo(1, 6);
  });

  test('computes positive tangent handedness for Maya cube binormals', async () => {
    const fixture = readFileSync(resolve(process.cwd(), 'test/domains/spatial/fbx/fixtures/maya_cube_7400_binary.fbx'));
    const model = convertFbxDocument(await parseFbxDocument(fixture));
    const verts = model.meshes[0]!.primitives[0]!.vertices;

    for (let i = 0; i < model.meshes[0]!.primitives[0]!.vertexCount; i++) {
      expect(verts[i * 18 + 15]).toBe(1);
    }
  });

  const textured = (uvSetName: string, textureProps: readonly BinNode[]): Uint8Array =>
    scene(
      [
        cube('Card'),
        geometry(20, QUAD, QUAD_POLYGON, [
          {
            ...layer('LayerElementUV', 0, [['UV', QUAD_UV]]),
            children: [
              { name: 'Name', props: [{ kind: 'S', value: uvSetName }] },
              ...layer('LayerElementUV', 0, [['UV', QUAD_UV]]).children!,
            ],
          },
          {
            name: 'LayerElementMaterial',
            props: [{ kind: 'I', value: 0 }],
            children: [
              { name: 'MappingInformationType', props: [{ kind: 'S', value: 'AllSame' }] },
              { name: 'ReferenceInformationType', props: [{ kind: 'S', value: 'IndexToDirect' }] },
              { name: 'Materials', props: [{ kind: 'i', value: [0] }] },
            ],
          },
        ]),
        object(
          'Material',
          30,
          'Mat',
          '',
          [p70('DiffuseColor', 'Color', 1, 1, 1)],
          [{ name: 'ShadingModel', props: [{ kind: 'S', value: 'phong' }] }],
        ),
        object('Texture', 40, 'Albedo', '', textureProps, [{ name: 'RelativeFilename', props: [{ kind: 'S', value: 'albedo.png' }] }]),
      ],
      [connOO(10n, 0n), connOO(20n, 10n), connOO(30n, 10n), connOP(40n, 30n, 'DiffuseColor')],
    );

  test('binds the only UV layer when it has the Maya default name map1', async () => {
    const model = await convert('uvset-map1', textured('map1', [p70('UVSet', 'KString', 'map1')]));
    expect(model.meshes[0]!.primitives[0]!).toMatchObject({ hasUv0: true, hasUv1: false });
    expect(model.materials[0]!.baseColorTexture!.texCoord).toBe(0);
  });

  test('inverts FBX texture scaling for UV sampling', async () => {
    const model = await convert('uv-scaling', textured('UVMap', [p70('UVSet', 'KString', 'UVMap'), p70('Scaling', 'Vector', 2, 2, 1)]));
    expect(model.materials[0]!.baseColorTexture!.scale).toEqual([0.5, 0.5]);
    expect(model.materials[0]!.baseColorTexture!.offset[1]).toBeCloseTo(0.5, 6);
  });

  test('diagnoses dual-quaternion skinning', async () => {
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const skin: BinNode = {
      ...object('Deformer', 50, 'Skin', 'Skin'),
      children: [{ name: 'SkinningType', props: [{ kind: 'S', value: 'DualQuaternion' }] }],
    };
    const cluster = object(
      'Deformer',
      51,
      'Cluster',
      'Cluster',
      [],
      [
        { name: 'Indexes', props: [{ kind: 'i', value: [0, 1, 2, 3] }] },
        { name: 'Weights', props: [{ kind: 'd', value: [1, 1, 1, 1] }] },
        { name: 'Transform', props: [{ kind: 'd', value: identity }] },
        { name: 'TransformLink', props: [{ kind: 'd', value: identity }] },
      ],
    );
    const model = await convert(
      'dual-quaternion',
      scene(
        [cube('Skinned'), object('Model', 11, 'Bone', 'LimbNode'), geometry(20, QUAD, QUAD_POLYGON), skin, cluster],
        [connOO(10n, 0n), connOO(11n, 0n), connOO(20n, 10n), connOO(50n, 20n), connOO(51n, 50n), connOO(11n, 51n)],
      ),
    );
    expect(model.skins).toHaveLength(1);
    expect(model.diagnostics.some(d => d.message.includes('DualQuaternion'))).toBe(true);
  });
});

describe('FBX 7.4 parser, budget, and path limits regressions', () => {
  test('accepts ASCII embedded media blocks', async () => {
    const ascii = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
Objects:  {
	Model: 10, "Model::Root", "Null" {
	}
	Video: 20, "Video::albedo", "Clip" {
		Type: "Clip"
		RelativeFilename: "albedo.png"
		Content: ,
			"${Buffer.from(TINY_PNG_BYTES).toString('base64')}"
	}
}
Connections:  {
	C: "OO",10,0
}
`;
    const model = await convert('ascii-embedded', new TextEncoder().encode(ascii));
    expect(model.nodes.map(node => node.name)).toContain('Root');
  });

  test.each([
    ['int8 scalar Z', 'Z', [0x5a, 0x01]],
    ['byte array c', 'c', [0x63, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 7]],
  ])('parses the %s property tag cleanly', (_label, _tag, encoded) => {
    const probe = buildFbxBinary([
      ...fbxHeaderNodes(),
      { name: 'Probe', props: [{ kind: 'R', value: new Uint8Array(encoded.length - 5 < 0 ? 0 : encoded.length - 5) }] },
    ]);
    const start = probe.byteLength - 13 - (encoded.length < 5 ? 5 : encoded.length);
    const bytes = new Uint8Array(start + encoded.length + 13);
    bytes.set(probe.subarray(0, start));
    bytes.set(encoded, start);
    const header = new DataView(bytes.buffer);
    const node = start - 'Probe'.length - 13;
    header.setUint32(node, start + encoded.length, true);
    header.setUint32(node + 8, encoded.length, true);
    expect(() => parseFbxStructure(bytes)).not.toThrow();
  });

  test('enforces the hierarchy depth limit for parent-first object order', async () => {
    const depth = 1000;
    const nodes = Array.from({ length: depth }, (_, k) => object('Model', 1000 + k, `N${k}`, 'Null'));
    const links = nodes.map((_, k) => connOO(BigInt(1000 + k), k === 0 ? 0n : BigInt(999 + k)));
    const outcome = async (objects: readonly BinNode[]): Promise<string> =>
      convert('depth', scene(objects, links)).then(
        () => 'accepted',
        (error: unknown) => (error as Error).message,
      );
    expect(await outcome(nodes)).toBe(await outcome([...nodes].reverse()));
    expect(await outcome(nodes)).toMatch(/hierarchy depth/i);
  });

  test('rejects percent-encoded parent segments in texture paths', () => {
    const document = parseFbxStructure(
      scene(
        [object('Texture', 40, 'T', '', [], [{ name: 'RelativeFilename', props: [{ kind: 'S', value: '%2e%2e/%2E%2E/secret.png' }] }])],
        [],
      ),
    );
    const normalized = convertFbxDocument(document);

    for (const { relativePath } of normalized.textures) {
      if (relativePath !== undefined) {
        expect(resolveSpatialAssetSource(relativePath, 'https://cdn.example/app/models/hero.fbx')).toMatch(
          /^https:\/\/cdn\.example\/app\/models\//,
        );
      }
    }

    expect(normalized.textures[0]!.relativePath).toBeUndefined();
    expect(normalized.diagnostics.some(d => d.code === 'external-texture-skipped')).toBe(true);
  });

  test('accounts scalar property overhead in decode budget', () => {
    const props = Array.from({ length: 1_000 }, () => ({ kind: 'I' as const, value: 42 }));
    const bytes = buildFbxBinary([...fbxHeaderNodes(), { name: 'ManyScalars', props }]);
    expect(() => parseFbxStructure(bytes, { maxDecodedBytes: 10_000 })).toThrow(FbxError);
  });
});

describe('Internal cooked spatial model decoder validation', () => {
  const cookedQuad = async (): Promise<Uint8Array> =>
    (await cookSpatialFbx(scene([cube('Card'), geometry(20, QUAD, QUAD_POLYGON)], [connOO(10n, 0n), connOO(20n, 10n)]))).bytes;

  const rewrite = (bytes: Uint8Array, edit: (header: Record<string, unknown>) => void): Uint8Array => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.getUint32(12, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + length))) as Record<string, unknown>;
    edit(header);
    const json = new TextEncoder().encode(JSON.stringify(header));
    const align = (value: number): number => Math.ceil(value / 8) * 8;
    const payload = bytes.subarray(align(16 + length));
    const out = new Uint8Array(align(16 + json.byteLength) + payload.byteLength);
    out.set(bytes.subarray(0, 12));
    new DataView(out.buffer).setUint32(12, json.byteLength, true);
    out.set(json, 16);
    out.set(payload, align(16 + json.byteLength));

    return out;
  };

  const loadError = async (bytes: Uint8Array): Promise<unknown> =>
    withModel(bytes, model => void model.instantiate()).then(
      () => undefined,
      (error: unknown) => (error instanceof Error && error.cause instanceof Error ? error.cause : error),
    );

  test('reports a missing section as FbxError', async () => {
    const bytes = rewrite(await cookedQuad(), header => delete header['meshes']);
    expect(() => decodeCookedSpatialModel(bytes)).toThrow(FbxError);
  });

  test('rejects out-of-range indices as FbxError', async () => {
    const bytes = await cookedQuad();
    const decoded = decodeCookedSpatialModel(bytes);
    const primitive = decoded.meshes[0]!.primitives[0]!;
    const patched = Uint8Array.from(bytes);
    const json = new DataView(patched.buffer).getUint32(12, true);
    const offset = (
      JSON.parse(new TextDecoder().decode(patched.subarray(16, 16 + json))) as {
        meshes: Array<{ primitives: Array<{ indices: { offset: number } }> }>;
      }
    ).meshes[0]!.primitives[0]!.indices.offset;
    new DataView(patched.buffer).setUint16(Math.ceil((16 + json) / 8) * 8 + offset, 60000, true);
    expect(primitive.vertexCount).toBeLessThan(60000);
    expect(await loadError(patched)).toBeInstanceOf(FbxError);
  });

  test('rejects a cyclic node graph as FbxError', async () => {
    const bytes = rewrite(await cookedQuad(), header => {
      const nodes = header['nodes'] as Array<{ children: number[] }>;
      nodes.at(-1)!.children = [0];
    });
    expect(await loadError(bytes)).toBeInstanceOf(FbxError);
  });

  test('loads the cooked form of every raw file the runtime accepts', async () => {
    const triangles = 630_000;
    const vertices = Array.from({ length: triangles * 9 }, (_, k) => [0, 0, 0, 1, 0, 0, 0, 1, 0][k % 9]!);
    const polygon = Array.from({ length: triangles * 3 }, (_, k) => (k % 3 === 2 ? -k - 1 : k));
    const raw = scene([cube('Dense'), geometry(20, vertices, polygon)], [connOO(10n, 0n), connOO(20n, 10n)]);
    expect(raw.byteLength).toBeLessThan(FBX_LIMITS.sourceBytes);
    const { bytes } = await cookSpatialFbx(raw);
    const files: Readonly<Record<string, Uint8Array>> = { 'raw.fbx': raw, 'cooked.spatial': bytes };
    vi.stubGlobal('fetch', (input: string | URL | Request) =>
      Promise.resolve(
        new Response(
          Uint8Array.from(
            files[
              String(input instanceof Request ? input.url : input)
                .split('/')
                .at(-1)!
            ]!,
          ),
        ),
      ),
    );

    const load = async (file: string): Promise<number | string> => {
      const loader = new Loader();

      try {
        return (await loader.load({ type: FbxAssetType, source: `https://cdn.example/${file}` })).metadata.triangleCount;
      } catch (error) {
        return String(error instanceof Error && error.cause instanceof Error ? error.cause : error);
      } finally {
        loader.destroy();
      }
    };

    try {
      expect({ raw: await load('raw.fbx'), cooked: await load('cooked.spatial') }).toEqual({ raw: triangles, cooked: triangles });
    } finally {
      vi.unstubAllGlobals();
    }
  }, 120_000);
});

describe('First-party native 7.4 Maya-semantics animated skinned rig vs ufbx oracle', () => {
  const buildMayaAnimatedSkinnedRig = (): Uint8Array => {
    const columnVerts = [
      // Bottom square at y=100 (cm)
      -10, 100, -10, 10, 100, -10, 10, 100, 10, -10, 100, 10,
      // Top square at y=200 (cm)
      -10, 200, -10, 10, 200, -10, 10, 200, 10, -10, 200, 10,
    ];
    const columnPoly = [0, 1, 5, -5, 1, 2, 6, -6, 2, 3, 7, -8, 3, 0, 4, -8];
    const idMat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const rootLink = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 100, 0, 1];
    const childLink = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 200, 0, 1];
    const curveNode = (id: number, name: string, values: readonly [number, number, number]): BinNode =>
      object('AnimationCurveNode', id, name, '', [
        p70('d|X', 'Number', values[0]),
        p70('d|Y', 'Number', values[1]),
        p70('d|Z', 'Number', values[2]),
      ]);
    const curve = (id: number, keys: ReadonlyArray<readonly [number, number]>, flags = USER_CUBIC): BinNode => ({
      name: 'AnimationCurve',
      props: [
        { kind: 'L', value: BigInt(id) },
        { kind: 'S', value: '\u0000\u0001AnimCurve' },
        { kind: 'S', value: '' },
      ],
      children: [
        { name: 'KeyTime', props: [{ kind: 'l', value: keys.map(k => ktime(k[0])) }] },
        { name: 'KeyValueFloat', props: [{ kind: 'f', value: keys.map(k => k[1]) }] },
        { name: 'KeyAttrFlags', props: [{ kind: 'i', value: [flags] }] },
        { name: 'KeyAttrDataFloat', props: [{ kind: 'f', value: [1, 1, DEFAULT_WEIGHTS, 0] }] },
        { name: 'KeyAttrRefCount', props: [{ kind: 'i', value: [keys.length] }] },
      ],
    });

    return buildFbxBinary(
      [
        ...fbxHeaderNodes({ timeMode: 6, unitScaleFactor: 1 }),
        {
          name: 'Objects',
          children: [
            object('Model', 10, 'RootJoint', 'LimbNode', [
              p70('Lcl Translation', 'Lcl Translation', 0, 100, 0),
              p70('RotationActive', 'bool', 1),
              p70('PreRotation', 'Vector3D', 0, 0, 15),
            ]),
            object('Model', 11, 'ChildJoint', 'LimbNode', [
              p70('InheritType', 'enum', 2),
              p70('Lcl Translation', 'Lcl Translation', 0, 100, 0),
              p70('RotationActive', 'bool', 1),
              p70('PreRotation', 'Vector3D', 0, 0, 30),
            ]),
            object('Model', 12, 'RigMesh', 'Mesh'),
            geometry(20, columnVerts, columnPoly, [
              {
                name: 'LayerElementUV',
                props: [{ kind: 'I', value: 0 }],
                children: [
                  { name: 'Name', props: [{ kind: 'S', value: 'map1' }] },
                  { name: 'MappingInformationType', props: [{ kind: 'S', value: 'ByPolygonVertex' }] },
                  { name: 'ReferenceInformationType', props: [{ kind: 'S', value: 'Direct' }] },
                  {
                    name: 'UV',
                    props: [
                      {
                        kind: 'd',
                        value: Array.from({ length: 16 * 2 }, (_, idx) => (idx % 2 === 0 ? 0.5 : 0.5)),
                      },
                    ],
                  },
                ],
              },
            ]),
            object('Deformer', 30, 'Skin', 'Skin'),
            object(
              'Deformer',
              31,
              'RootCluster',
              'Cluster',
              [],
              [
                { name: 'Indexes', props: [{ kind: 'i', value: [0, 1, 2, 3, 4, 5, 6, 7] }] },
                { name: 'Weights', props: [{ kind: 'd', value: [1, 1, 1, 1, 0.25, 0.25, 0.25, 0.25] }] },
                { name: 'Transform', props: [{ kind: 'd', value: idMat }] },
                { name: 'TransformLink', props: [{ kind: 'd', value: rootLink }] },
              ],
            ),
            object(
              'Deformer',
              32,
              'ChildCluster',
              'Cluster',
              [],
              [
                { name: 'Indexes', props: [{ kind: 'i', value: [4, 5, 6, 7] }] },
                { name: 'Weights', props: [{ kind: 'd', value: [0.75, 0.75, 0.75, 0.75] }] },
                { name: 'Transform', props: [{ kind: 'd', value: idMat }] },
                { name: 'TransformLink', props: [{ kind: 'd', value: childLink }] },
              ],
            ),
            {
              name: 'AnimationStack',
              props: [
                { kind: 'L', value: 900n },
                { kind: 'S', value: 'MayaRigTake\u0000\u0001AnimStack' },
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
                { kind: 'L', value: 901n },
                { kind: 'S', value: 'BaseLayer\u0000\u0001AnimLayer' },
                { kind: 'S', value: '' },
              ],
            },
            curveNode(902, 'S', [1, 1, 1]),
            curve(903, [
              [0, 1],
              [1, 1.5],
            ]),
            curve(904, [
              [0, 1],
              [1, 1.5],
            ]),
            curve(905, [
              [0, 1],
              [1, 1.5],
            ]),
            curveNode(910, 'R', [0, 0, 0]),
            curve(911, [
              [0, 0],
              [1, 45],
            ]),
          ],
        },
        {
          name: 'Connections',
          children: [
            connOO(10n, 0n),
            connOO(11n, 10n),
            connOO(12n, 0n),
            connOO(20n, 12n),
            connOO(30n, 20n),
            connOO(31n, 30n),
            connOO(32n, 30n),
            connOO(10n, 31n),
            connOO(11n, 32n),
            connOO(901n, 900n),
            connOO(902n, 901n),
            connOP(902n, 10n, 'Lcl Scaling'),
            connOP(903n, 902n, 'd|X'),
            connOP(904n, 902n, 'd|Y'),
            connOP(905n, 902n, 'd|Z'),
            connOO(910n, 901n),
            connOP(910n, 11n, 'Lcl Rotation'),
            connOP(911n, 910n, 'd|Z'),
          ],
        },
      ],
      7400,
    );
  };

  test('matches raw/cooked animation and live ufbx oracle for Maya PreRotation + InheritType=2 skinned rig', async () => {
    const raw = buildMayaAnimatedSkinnedRig();
    const cooked = await cookSpatialFbx(raw);
    expect(cooked.format).toBe('spatial-model');

    const evalAt = async (
      bytes: Uint8Array,
      time: number,
    ): Promise<{ readonly childWorld: number[]; readonly bounds: [number[], number[]] }> =>
      withModel(bytes, model => {
        const inst = model.instantiate();

        try {
          inst.playAnimation('MayaRigTake');
          inst.animator!.seek(Math.min(time, model.animations[0]!.duration));
          inst.animator!.evaluate();
          const pose = inst.skeletons[0]!;
          pose.update();
          const child = inst.getNode('ChildJoint');
          const prim = model.meshes[0]!.primitives[0]!;
          const sw = prim.skinWeights!;
          const verts = prim.geometry.vertices;
          const skinMats = pose.worldSkinningMatrices;
          const min = [Infinity, Infinity, Infinity];
          const max = [-Infinity, -Infinity, -Infinity];

          for (let v = 0; v < prim.geometry.vertexCount; v++) {
            const px = verts[v * 18]!;
            const py = verts[v * 18 + 1]!;
            const pz = verts[v * 18 + 2]!;
            let sx = 0;
            let sy = 0;
            let sz = 0;

            for (let k = 0; k < sw.influences; k++) {
              const w = sw.weights[v * sw.influences + k]!;

              if (w === 0) {
                continue;
              }

              const j = sw.joints[v * sw.influences + k]! * 16;
              sx += w * (skinMats[j]! * px + skinMats[j + 4]! * py + skinMats[j + 8]! * pz + skinMats[j + 12]!);
              sy += w * (skinMats[j + 1]! * px + skinMats[j + 5]! * py + skinMats[j + 9]! * pz + skinMats[j + 13]!);
              sz += w * (skinMats[j + 2]! * px + skinMats[j + 6]! * py + skinMats[j + 10]! * pz + skinMats[j + 14]!);
            }

            min[0] = Math.min(min[0]!, sx);
            min[1] = Math.min(min[1]!, sy);
            min[2] = Math.min(min[2]!, sz);
            max[0] = Math.max(max[0]!, sx);
            max[1] = Math.max(max[1]!, sy);
            max[2] = Math.max(max[2]!, sz);
          }

          return { childWorld: Array.from(child.getWorldMatrix().elements), bounds: [min, max] };
        } finally {
          inst.destroy();
        }
      });

    // Verify raw and cooked spatial-model produce bit-identical poses and bounds across samples.
    for (const t of [0, 0.5, 1]) {
      const rawEval = await evalAt(raw, t);
      const cookedEval = await evalAt(cooked.bytes, t);

      for (let i = 0; i < 16; i++) {
        expect(cookedEval.childWorld[i]).toBeCloseTo(rawEval.childWorld[i]!, 6);
      }

      for (let axis = 0; axis < 3; axis++) {
        expect(cookedEval.bounds[0][axis]).toBeCloseTo(rawEval.bounds[0][axis]!, 6);
        expect(cookedEval.bounds[1][axis]).toBeCloseTo(rawEval.bounds[1][axis]!, 6);
      }
    }

    const oracleBin = resolve(process.cwd(), '.workspace/ufbx-oracle/oracle');
    const requireOracle = process.env['EXO_REQUIRE_UFBX_ORACLE'] === '1';

    if (requireOracle && !existsSync(oracleBin)) {
      throw new Error(`EXO_REQUIRE_UFBX_ORACLE=1 is set, but compiled oracle binary was not found at ${oracleBin}.`);
    }

    if (existsSync(oracleBin)) {
      const tmpPath = join(tmpdir(), `exojs-maya-rig-7400-${process.pid}.fbx`);

      try {
        writeFileSync(tmpPath, raw);
        const oracle = JSON.parse(execFileSync(oracleBin, [tmpPath, '--convert-axes']).toString()) as {
          readonly anim_stacks: ReadonlyArray<{
            readonly eval?: ReadonlyArray<{
              readonly time: number;
              readonly nodes: ReadonlyArray<{ readonly name: string; readonly node_to_world: readonly number[] }>;
              readonly skinned_bounds?: ReadonlyArray<{
                readonly name: string;
                readonly min: readonly [number, number, number];
                readonly max: readonly [number, number, number];
              }>;
            }>;
          }>;
        };

        for (const sample of oracle.anim_stacks[0]!.eval ?? []) {
          const exo = await evalAt(cooked.bytes, sample.time);
          const oracleChild = sample.nodes.find(n => n.name === 'ChildJoint')!;

          for (let i = 0; i < 16; i++) {
            expect(exo.childWorld[i]).toBeCloseTo(oracleChild.node_to_world[i]!, 4);
          }

          const oBounds = sample.skinned_bounds?.find(b => b.name === 'RigMesh');
          expect(oBounds).toBeDefined();

          for (let axis = 0; axis < 3; axis++) {
            expect(exo.bounds[0][axis]).toBeCloseTo(oBounds!.min[axis]!, 4);
            expect(exo.bounds[1][axis]).toBeCloseTo(oBounds!.max[axis]!, 4);
          }
        }
      } finally {
        rmSync(tmpPath, { force: true });
      }
    }
  });
});
