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

  const evalMayaRigAt = async (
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

  test('matches raw and cooked animation for Maya PreRotation + InheritType=2 skinned rig', async () => {
    const raw = buildMayaAnimatedSkinnedRig();
    const cooked = await cookSpatialFbx(raw);
    expect(cooked.format).toBe('spatial-model');

    for (const t of [0, 0.5, 1]) {
      const rawEval = await evalMayaRigAt(raw, t);
      const cookedEval = await evalMayaRigAt(cooked.bytes, t);

      for (let i = 0; i < 16; i++) {
        expect(cookedEval.childWorld[i]).toBeCloseTo(rawEval.childWorld[i]!, 6);
      }

      for (let axis = 0; axis < 3; axis++) {
        expect(cookedEval.bounds[0][axis]).toBeCloseTo(rawEval.bounds[0][axis]!, 6);
        expect(cookedEval.bounds[1][axis]).toBeCloseTo(rawEval.bounds[1][axis]!, 6);
      }
    }
  });

  const oracleBin = resolve(process.cwd(), '.workspace/ufbx-oracle/oracle');
  const requireOracle = process.env['EXO_REQUIRE_UFBX_ORACLE'] === '1';

  test.skipIf(!requireOracle && !existsSync(oracleBin))(
    'matches live ufbx oracle for Maya PreRotation + InheritType=2 skinned rig (set EXO_REQUIRE_UFBX_ORACLE=1 to require)',
    async () => {
      if (!existsSync(oracleBin)) {
        throw new Error(`EXO_REQUIRE_UFBX_ORACLE=1 is set, but compiled oracle binary was not found at ${oracleBin}.`);
      }

      const raw = buildMayaAnimatedSkinnedRig();
      const cooked = await cookSpatialFbx(raw);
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
          const exo = await evalMayaRigAt(cooked.bytes, sample.time);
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
    },
  );
});

describe('Exact-head review regression coverage (N1-N16)', () => {
  const worldXAt = async (bytes: Uint8Array, node: string, times: readonly number[]): Promise<number[]> =>
    withModel(bytes, model => {
      const inst = model.instantiate();

      try {
        inst.playAnimation(0);

        return times.map(t => {
          inst.animator!.seek(t);
          inst.animator!.evaluate();

          return inst.getNode(node).getWorldMatrix().elements[12]!;
        });
      } finally {
        inst.destroy();
      }
    });

  test('N1: evaluates Auto, Time-Independent, Clamp, and Clamp-Progressive tangents matching ufbx', async () => {
    const cases: ReadonlyArray<readonly [flags: number, vals: readonly number[], expected: readonly number[]]> = [
      // Clamp-Progressive (0x6108) ease [0, 0.1, 10, 10]
      [0x6108, [0, 0.1, 10, 10], [0.0027, 0.0216, 0.1, 5.0875, 10]],
      // Clamp-Progressive (0x6108) peak [0, 5, 2, 8]
      [0x6108, [0, 5, 2, 8], [1.08, 3.24, 5, 3.5, 2.624]],
      // Standard Auto (0x108) ease
      [0x108, [0, 0.1, 10, 10], [-0.2787, -0.6456, 0.1, 5.05625, 10.6336]],
      // Time-Independent Auto (0x2108) peak
      [0x2108, [0, 5, 2, 8], [1.752, 3.576, 5, 3.4375, 2.624]],
      // Flat Clamp (0x3108) ease
      [0x3108, [0, 0.1, 10, 10], [-0.2787, -0.6456, 0.1, 5.675, 10]],
    ];
    const times = [0.3, 0.6, 1, 1.5, 2.2];

    for (const [flags, vals, expected] of cases) {
      const take = animation(
        10,
        'Lcl Translation',
        vals.map((v, idx) => [idx, v] as const),
        flags,
        [0, 0, 0, 0],
      );
      const bytes = scene([object('Model', 10, 'M', 'Null'), ...take.objects], [connOO(10n, 0n), ...take.connections]);
      const actual = await worldXAt(bytes, 'M', times);

      for (let i = 0; i < expected.length; i++) {
        expect(actual[i]).toBeCloseTo(expected[i]!, 3);
      }
    }
  });

  test('N2: embedded unsupported image does not fall back to external RelativeFilename fetch', async () => {
    const bytes = scene(
      [
        object('Model', 10, 'Card', 'Mesh'),
        geometry(20, [0, 0, 0, 1, 0, 0, 1, 1, 0], [0, 1, -3]),
        object('Material', 30, 'Mat', ''),
        object('Texture', 40, 'T', '', [], [{ name: 'RelativeFilename', props: [{ kind: 'S', value: 'albedo.tga' }] }]),
        object(
          'Video',
          50,
          'V',
          'Clip',
          [],
          [
            { name: 'RelativeFilename', props: [{ kind: 'S', value: 'albedo.tga' }] },
            { name: 'Content', props: [{ kind: 'R', value: new Uint8Array(64).fill(2) }] },
          ],
        ),
      ],
      [connOO(10n, 0n), connOO(20n, 10n), connOO(30n, 10n), connOP(40n, 30n, 'DiffuseColor'), connOO(50n, 40n)],
    );
    const urls: string[] = [];
    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);

      return Promise.resolve(url.endsWith('.fbx') ? new Response(Uint8Array.from(bytes)) : new Response('not found', { status: 404 }));
    });
    const loader = new Loader();

    try {
      const model = await loader.load({ type: FbxAssetType, source: 'https://cdn.example/hero.fbx' });
      expect(urls).toEqual(['https://cdn.example/hero.fbx']);
      expect(model.diagnostics.some(d => d.code === 'unsupported-image-format')).toBe(true);
    } finally {
      loader.destroy();
      vi.unstubAllGlobals();
    }
  });

  test('N3: inherits PropertyTemplate RotationActive=0 and resets RotationOrder to XYZ when RotationActive=0', async () => {
    const withTemplate = buildFbxBinary([
      ...fbxHeaderNodes({ timeMode: 6, unitScaleFactor: 100 }),
      {
        name: 'Definitions',
        children: [
          { name: 'Version', props: [{ kind: 'I', value: 100 }] },
          {
            name: 'ObjectType',
            props: [{ kind: 'S', value: 'Model' }],
            children: [
              {
                name: 'PropertyTemplate',
                props: [{ kind: 'S', value: 'FbxNode' }],
                children: [{ name: 'Properties70', children: [p70('RotationActive', 'bool', 0), p70('InheritType', 'enum', 0)] }],
              },
            ],
          },
        ],
      },
      { name: 'Objects', children: [object('Model', 10, 'M', 'Null', [p70('PreRotation', 'Vector3D', 0, 0, 90)])] },
      { name: 'Connections', children: [connOO(10n, 0n)] },
    ]);
    await withModel(withTemplate, model => {
      const inst = model.instantiate();
      const e = inst.getNode('M').getWorldMatrix().elements;
      expect(e[0]).toBeCloseTo(1, 5);
      expect(e[5]).toBeCloseTo(1, 5);
      inst.destroy();
    });

    const rotOrderIgnored = scene(
      [
        object('Model', 10, 'M', 'Null', [
          p70('RotationActive', 'bool', 0),
          p70('RotationOrder', 'enum', 5),
          p70('Lcl Rotation', 'Lcl Rotation', 90, 45, 0),
        ]),
      ],
      [connOO(10n, 0n)],
    );
    await withModel(rotOrderIgnored, model => {
      const inst = model.instantiate();
      const e = inst.getNode('M').getWorldMatrix().elements;
      expect(e[0]).toBeCloseTo(Math.SQRT1_2, 4);
      expect(e[1]).toBeCloseTo(0, 4);
      expect(e[2]).toBeCloseTo(-Math.SQRT1_2, 4);
      inst.destroy();
    });
  });

  test('N4: diagnoses non-compensable shear when InheritType=2 rotates under static non-uniform parent scale', async () => {
    const take = animation(
      11,
      'Lcl Rotation',
      [
        [0, 0],
        [1, 90],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const conns = take.connections.slice(0, 3).concat(connOP(903n, 902n, 'd|Z'));
    const bytes = scene(
      [
        object('Model', 10, 'P', 'Null', [p70('Lcl Scaling', 'Lcl Scaling', 1, 3, 1)]),
        object('Model', 11, 'C', 'Null', [p70('InheritType', 'enum', 2), p70('Lcl Translation', 'Lcl Translation', 0, 1, 0)]),
        ...take.objects,
      ],
      [connOO(10n, 0n), connOO(11n, 10n), ...conns],
    );
    const normalized = await convert('n4-shear', bytes);
    expect(normalized.diagnostics.some(d => d.code === 'transform-fallback')).toBe(true);
  });

  test('N5: reads TextureRotationPivot and TextureScalingPivot for UV transforms', async () => {
    const bytes = scene(
      [
        object('Model', 10, 'Card', 'Mesh'),
        object('Material', 30, 'Mat', ''),
        object(
          'Texture',
          40,
          'T',
          '',
          [p70('Scaling', 'Vector', 2, 2, 1), p70('TextureScalingPivot', 'Vector3D', 0.5, 0.5, 0)],
          [{ name: 'RelativeFilename', props: [{ kind: 'S', value: 'a.png' }] }],
        ),
      ],
      [connOO(10n, 0n), connOO(30n, 10n), connOP(40n, 30n, 'DiffuseColor')],
    );
    const normalized = await convert('n5-uv-pivots', bytes);
    const tex = normalized.materials[0]!.baseColorTexture!;
    expect(tex.offset[0]).toBeCloseTo(0.25, 5);
    expect(tex.offset[1]).toBeCloseTo(0.25, 5);
    expect(tex.scale[0]).toBeCloseTo(0.5, 5);
    expect(tex.scale[1]).toBeCloseTo(0.5, 5);
  });

  test('N6: diagnoses real Pre-Extrapolation and Post-Extrapolation nodes in binary and ASCII', async () => {
    const take = animation(
      10,
      'Lcl Translation',
      [
        [0, 0],
        [1, 1],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const mkExt = (name: string): BinNode => ({
      name,
      children: [
        { name: 'Type', props: [{ kind: 'C', value: 1 }] },
        { name: 'Repetition', props: [{ kind: 'I', value: -1 }] },
      ],
    });
    const objs = take.objects.map(o =>
      o.name === 'AnimationCurve' ? { ...o, children: [...o.children!, mkExt('Pre-Extrapolation'), mkExt('Post-Extrapolation')] } : o,
    );
    const raw = Buffer.from(scene([object('Model', 10, 'M', 'Null'), ...objs], [connOO(10n, 0n), ...take.connections]));
    let at = 0;

    while ((at = raw.indexOf('TypeC', at)) !== -1) {
      raw[at + 5] = 0x52; // 'R' repeat
      at += 5;
    }

    const binNorm = await convert('n6-extrap-bin', Uint8Array.from(raw));
    expect(binNorm.diagnostics.some(d => d.code === 'unsupported-feature')).toBe(true);

    const asciiBytes = new TextEncoder().encode(`; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
Objects:  {
	Model: 10, "Model::M", "Null" {
	}
	AnimationStack: 900, "AnimStack::Take", "" {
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
		Post-Extrapolation:  {
			Type: R
			Repetition: -1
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
`);
    const asciiNorm = await convert('n6-extrap-ascii', asciiBytes);
    expect(asciiNorm.diagnostics.some(d => d.code === 'unsupported-feature')).toBe(true);
  });

  test('N7 & N8 & N16: preserves exact STEP timestamps, stepped InheritType=2 parent scale, and ConstantNext', async () => {
    // N7: 24 fps non-zero LocalStart without ULP rounding loss
    const keys = Array.from({ length: 20 }, (_, k) => [(2 + k * 3) / 24, k] as const);
    const takeStep = animation(10, 'Lcl Translation', keys, 0x2, [0, 0, 0, 0]);
    const objsStep = takeStep.objects.map(o =>
      o.name === 'AnimationStack'
        ? {
            ...o,
            children: [
              {
                name: 'Properties70',
                children: [
                  prop70BigInt('LocalStart', 'KTime', ktime(keys[0]![0])),
                  prop70BigInt('LocalStop', 'KTime', ktime(keys.at(-1)![0])),
                ],
              },
            ],
          }
        : o,
    );
    const stepNorm = await convert(
      'n7-step',
      scene([object('Model', 10, 'M', 'Null'), ...objsStep], [connOO(10n, 0n), ...takeStep.connections]),
    );
    const ch = stepNorm.animations[0]!.channels[0]!;
    expect(ch.interpolation).toBe('STEP');

    for (let k = 0; k < keys.length; k++) {
      expect(ch.values[k * 3]).toBe(k);
    }

    // N8: stepped parent scale with InheritType=2 child keeps child world scale = 1 across step
    const takeParent = animation(
      10,
      'Lcl Scaling',
      [
        [0, 1],
        [0.5, 4],
        [1, 4],
      ],
      0x2,
      [0, 0, 0, 0],
    );
    const pConns = [...takeParent.connections, connOP(903n, 902n, 'd|Y'), connOP(903n, 902n, 'd|Z')];
    const parentStepBytes = scene(
      [object('Model', 10, 'P', 'Null'), object('Model', 11, 'C', 'Null', [p70('InheritType', 'enum', 2)]), ...takeParent.objects],
      [connOO(10n, 0n), connOO(11n, 10n), ...pConns],
    );
    await withModel(parentStepBytes, model => {
      const inst = model.instantiate();
      inst.playAnimation(0);

      for (const t of [0.4, 0.47, 0.49, 0.51]) {
        inst.animator!.seek(t);
        inst.animator!.evaluate();
        expect(inst.getNode('C').getWorldMatrix().elements[0]).toBeCloseTo(1, 3);
      }

      inst.destroy();
    });

    // N16: ConstantNext holds the NEXT key value on [t_i, t_{i+1}]
    const takeNext = animation(
      10,
      'Lcl Translation',
      [
        [0, 1],
        [1, 2],
        [2, 3],
      ],
      0x102,
      [0, 0, 0, 0],
    );
    const nextBytes = scene([object('Model', 10, 'M', 'Null'), ...takeNext.objects], [connOO(10n, 0n), ...takeNext.connections]);
    const nextVals = await worldXAt(nextBytes, 'M', [0.5, 1.5]);
    expect(nextVals[0]).toBeCloseTo(2, 4);
    expect(nextVals[1]).toBeCloseTo(3, 4);
  });

  test('N9 & N10: honors omitted LocalStart=0 and AnimationCurveNode d|X/d|Y/d|Z defaults', async () => {
    const take = animation(
      10,
      'Lcl Translation',
      [
        [0.5, 1],
        [1, 2],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const objs = take.objects.map(o =>
      o.name === 'AnimationStack'
        ? { ...o, children: [{ name: 'Properties70', children: [prop70BigInt('LocalStop', 'KTime', ktime(1))] }] }
        : o,
    );
    const norm = await convert('n9-localstart', scene([object('Model', 10, 'M', 'Null'), ...objs], [connOO(10n, 0n), ...take.connections]));
    expect(norm.animations[0]!.duration).toBeCloseTo(1, 6);
    expect(norm.animations[0]!.channels[0]!.values[0]).toBeCloseTo(1, 6);

    const t2 = animation(
      10,
      'Lcl Translation',
      [
        [0, 0],
        [1, 1],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const o2 = t2.objects.map(o =>
      o.name === 'AnimationCurveNode'
        ? {
            ...o,
            children: [{ name: 'Properties70', children: [p70('d|X', 'Number', 0), p70('d|Y', 'Number', 7), p70('d|Z', 'Number', 0)] }],
          }
        : o,
    );
    const b2 = scene([object('Model', 10, 'M', 'Null'), ...o2], [connOO(10n, 0n), ...t2.connections]);
    await withModel(b2, model => {
      const inst = model.instantiate();
      inst.playAnimation(0);
      inst.animator!.seek(1);
      inst.animator!.evaluate();
      const e = inst.getNode('M').getWorldMatrix().elements;
      expect(e[12]).toBeCloseTo(1, 4);
      expect(e[13]).toBeCloseTo(7, 4);
      inst.destroy();
    });
  });

  test('N11: cooked decoder rejects all malformed payloads with FbxError and order-independent iterative depth check', async () => {
    const take = animation(
      10,
      'Lcl Translation',
      [
        [0, 0],
        [1, 1],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const base = (
      await cookSpatialFbx(
        scene(
          [object('Model', 10, 'Card', 'Mesh'), geometry(20, [0, 0, 0, 1, 0, 0, 1, 1, 0], [0, 1, -3]), ...take.objects],
          [connOO(10n, 0n), connOO(20n, 10n), ...take.connections],
        ),
      )
    ).bytes;

    const rewrite = (edit: (h: Record<string, unknown>) => void): Uint8Array => {
      const len = new DataView(base.buffer, base.byteOffset).getUint32(12, true);
      const h = JSON.parse(new TextDecoder().decode(base.subarray(16, 16 + len))) as Record<string, unknown>;
      edit(h);
      const json = new TextEncoder().encode(JSON.stringify(h));
      const al = (v: number): number => Math.ceil(v / 8) * 8;
      const payload = base.subarray(al(16 + len));
      const out = new Uint8Array(al(16 + json.byteLength) + payload.byteLength);
      out.set(base.subarray(0, 12));
      new DataView(out.buffer).setUint32(12, json.byteLength, true);
      out.set(json, 16);
      out.set(payload, al(16 + json.byteLength));

      return out;
    };

    const mutations: Array<(h: Record<string, unknown>) => void> = [
      h => {
        h['meshes'] = [null];
      },
      h => {
        h['materials'] = [null];
      },
      h => {
        h['textures'] = [null];
      },
      h => {
        h['animations'] = [null];
      },
      h => {
        delete (h['meshes'] as Array<{ primitives: Array<Record<string, unknown>> }>)[0]!.primitives[0]!['vertices'];
      },
      h => {
        (h['animations'] as Array<{ channels: Array<{ times: { byteLength: number } }> }>)[0]!.channels[0]!.times.byteLength = 12;
      },
      h => {
        (h['nodes'] as Array<Record<string, unknown>>)[0]!['meshIndex'] = 99;
      },
      h => {
        delete (h['nodes'] as Array<Record<string, unknown>>)[0]!['translation'];
      },
      h => {
        // Child-first 2000-node chain must fail with FbxError('limit')
        const n = 2000;
        const tmpl = (h['nodes'] as Array<Record<string, unknown>>)[0]!;
        h['nodes'] = Array.from({ length: n }, (_, k) => ({
          ...tmpl,
          meshIndex: undefined,
          name: `n${k}`,
          parentIndex: -1,
          children: k > 0 ? [k - 1] : [],
        }));
        h['rootNodes'] = [n - 1];
      },
    ];

    for (const mutate of mutations) {
      expect(() => decodeCookedSpatialModel(rewrite(mutate))).toThrow(FbxError);
    }
  });

  test('N12, N13 & N14: budgets empty strings/arrays, decodes per-line padded ASCII base64, and checks deep chains iteratively', async () => {
    // N12: empty strings & empty arrays charged to decode budget
    for (const kind of ['S', 'f'] as const) {
      const node: BinNode = {
        name: 'N',
        props: Array.from({ length: 1000 }, () => (kind === 'S' ? { kind: 'S' as const, value: '' } : { kind: 'f' as const, value: [] })),
      };
      const bytes = buildFbxBinary([...fbxHeaderNodes(), node]);
      expect(() => parseFbxStructure(bytes, { maxDecodedBytes: 10_000 })).toThrow(FbxError);
    }

    // N13: per-line padded ASCII base64 chunks ("iQ==" + "UE4=")
    const ascii = new TextEncoder().encode(`; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
Objects:  {
	Video: 50, "Video::V", "Clip" {
		Content: ,
			"iQ=="
			"UE4="
	}
}
`);
    const doc = await parseFbxDocument(ascii);
    const video = doc.nodes.find(n => n.name === 'Objects')!.children[0]!;
    const content = video.children.find(c => c.name === 'Content')!.properties[0]!;
    expect(content.kind).toBe('raw');
    expect(content.kind === 'raw' ? Array.from(content.value) : []).toEqual([0x89, 0x50, 0x4e]);

    // N14: 8000-node chain throws FbxError (not RangeError stack overflow)
    const count = 8000;
    const nodes = Array.from({ length: count }, (_, k) => object('Model', 1000 + k, `N${k}`, 'Null')).reverse();
    const links = Array.from({ length: count }, (_, k) => connOO(BigInt(1000 + k), k === 0 ? 0n : BigInt(999 + k)));
    const parsed = await parseFbxDocument(scene(nodes, links));
    expect(() => convertFbxDocument(parsed)).toThrow(FbxError);
  });

  test('B1, B2, M1, M2, M3, L1, L2 & L3: non-uniform auto, NextLeftSlope, ConstantNext pre-jump, clip-end STEP, AutoBreak bias, and cooked ranges', async () => {
    // B1: non-uniform key spacing Standard Auto (0x108) & Progressive without TI (0x4108)
    const nonUniformAuto = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1), ktime(4), ktime(5)]),
      Float64Array.from([0, 5, 6, 2]),
      Int32Array.from([0x108]),
      Float64Array.from([0, 0, 0, 0]),
      Int32Array.from([4]),
      0,
      'b1-auto',
    );
    // At key 1 (dtL=1, dtR=3, dvL=5, dvR=1): chord=6/4=1.5, sL=5, sR=1/3, delta=0.25
    // raw = 0.5*1.5 + 0.5*(5*0.75 + (1/3)*0.25) = 0.75 + 0.5*(3.75 + 1/12) = 2.6666667
    // On [0, 1] with v0=0, v1=5, m0=5, m1=8/3 at u=0.5: 0.5*(5) + 0.125*(5 - 8/3) = 2.5 + 7/24 = 2.7916667
    expect(evaluateFbxCurve(nonUniformAuto, 0.5)).toBeCloseTo(2.5 + 7 / 24, 5);

    // B2: User Cubic (0x408) followed by Constant (0x2) preserves NextLeftSlope from data[1]
    const userToConst = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1), ktime(2)]),
      Float64Array.from([0, 1, 1]),
      Int32Array.from([0x408, 0x2]),
      Float64Array.from([0, 0, 0, 0, 0, 0, 0, 0]),
      Int32Array.from([1, 2]),
      0,
      'b2-user-const',
    );
    // Both slopes 0 -> symmetric S-curve: at t=0.5 value is 0.5, at t=0.25 value is 3*0.0625 - 2*0.015625 = 0.15625
    expect(evaluateFbxCurve(userToConst, 0.25)).toBeCloseTo(0.15625, 6);

    // M3: AutoBreak (0x908) does NOT read bias as slope, and diagnoses both right and next-left auto-bias
    const autoBreak = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1), ktime(2)]),
      Float64Array.from([0, 1, 2]),
      Int32Array.from([0x908]),
      Float64Array.from([50, 0, 0, 0]),
      Int32Array.from([3]),
      0,
      'm3-autobreak',
    );
    expect(autoBreak.hasUnsupportedTangents).toBe(true);
    expect(evaluateFbxCurve(autoBreak, 0.5)).toBeCloseTo(0.5, 5);

    const leftBiasOnly = buildFbxCurveData(
      BigInt64Array.from([ktime(0), ktime(1), ktime(2)]),
      Float64Array.from([0, 1, 2]),
      Int32Array.from([0x108]),
      Float64Array.from([0, 25, 0, 0]),
      Int32Array.from([3]),
      0,
      'm3-leftbias',
    );
    expect(leftBiasOnly.hasUnsupportedTangents).toBe(true);

    // M1: ConstantNext does not ramp before interior key (t=0.99 must still equal 2, not 2.7)
    const takeNext = animation(
      10,
      'Lcl Translation',
      [
        [0, 1],
        [1, 2],
        [2, 3],
      ],
      0x102,
      [0, 0, 0, 0],
    );
    const nextBytes = scene([object('Model', 10, 'M', 'Null'), ...takeNext.objects], [connOO(10n, 0n), ...takeNext.connections]);
    const nearJump = await worldXAt(nextBytes, 'M', [0.01, 0.5, 0.99, 1, 1.99]);
    expect(nearJump[0]).toBeCloseTo(2, 4);
    expect(nearJump[1]).toBeCloseTo(2, 4);
    expect(nearJump[2]).toBeCloseTo(2, 4);
    expect(nearJump[3]).toBeCloseTo(3, 4);
    expect(nearJump[4]).toBeCloseTo(3, 4);

    // M2: STEP clip ending at exact 24fps frame 4 + k retains final key value (no ULP drop)
    const endKeys = Array.from({ length: 12 }, (_, k) => [(4 + k) / 24, k] as const);
    const takeEnd = animation(10, 'Lcl Translation', endKeys, 0x2, [0, 0, 0, 0]);
    const objsEnd = takeEnd.objects.map(o =>
      o.name === 'AnimationStack'
        ? {
            ...o,
            children: [
              {
                name: 'Properties70',
                children: [
                  prop70BigInt('LocalStart', 'KTime', ktime(endKeys[0]![0])),
                  prop70BigInt('LocalStop', 'KTime', ktime(endKeys.at(-1)![0])),
                ],
              },
            ],
          }
        : o,
    );
    const endNorm = await convert(
      'm2-step-end',
      scene([object('Model', 10, 'M', 'Null'), ...objsEnd], [connOO(10n, 0n), ...takeEnd.connections]),
    );
    const endCh = endNorm.animations[0]!.channels[0]!;

    expect(endCh.values[(endCh.times.length - 1) * 3]).toBe(endKeys.length - 1);

    // L1: cooked decoder rejects out-of-range material factors, invalid alphaMode, and negative duration with FbxError
    const baseCooked = (
      await cookSpatialFbx(
        scene(
          [object('Model', 10, 'Card', 'Mesh'), geometry(20, [0, 0, 0, 1, 0, 0, 1, 1, 0], [0, 1, -3]), object('Material', 30, 'Mat', '')],
          [connOO(10n, 0n), connOO(20n, 10n), connOO(30n, 10n)],
        ),
      )
    ).bytes;

    const patchCooked = (edit: (h: Record<string, unknown>) => void): Uint8Array => {
      const len = new DataView(baseCooked.buffer, baseCooked.byteOffset).getUint32(12, true);
      const h = JSON.parse(new TextDecoder().decode(baseCooked.subarray(16, 16 + len))) as Record<string, unknown>;
      edit(h);
      const json = new TextEncoder().encode(JSON.stringify(h));
      const al = (v: number): number => Math.ceil(v / 8) * 8;
      const payload = baseCooked.subarray(al(16 + len));
      const out = new Uint8Array(al(16 + json.byteLength) + payload.byteLength);
      out.set(baseCooked.subarray(0, 12));
      new DataView(out.buffer).setUint32(12, json.byteLength, true);
      out.set(json, 16);
      out.set(payload, al(16 + json.byteLength));

      return out;
    };

    expect(() =>
      decodeCookedSpatialModel(
        patchCooked(h => {
          (h['materials'] as Array<Record<string, unknown>>)[0]!['metallicFactor'] = 5;
        }),
      ),
    ).toThrow(FbxError);
    expect(() =>
      decodeCookedSpatialModel(
        patchCooked(h => {
          (h['materials'] as Array<Record<string, unknown>>)[0]!['alphaMode'] = 'INVALID';
        }),
      ),
    ).toThrow(FbxError);
    expect(() =>
      decodeCookedSpatialModel(
        patchCooked(h => {
          (h['materials'] as Array<Record<string, unknown>>)[0]!['baseColorFactor'] = [2, 0, 0, 1];
        }),
      ),
    ).toThrow(FbxError);
    expect(() =>
      decodeCookedSpatialModel(
        patchCooked(h => {
          (h['materials'] as Array<Record<string, unknown>>)[0]!['emissiveFactor'] = [-1, 0, 0];
        }),
      ),
    ).toThrow(FbxError);
    expect(() =>
      decodeCookedSpatialModel(
        patchCooked(h => {
          (h['materials'] as Array<Record<string, unknown>>)[0]!['normalScale'] = 1e300;
        }),
      ),
    ).toThrow(FbxError);

    // Negative BumpFactor preserves raw/cooked parity cleanly
    const negBumpRaw = scene(
      [
        object('Model', 10, 'Card', 'Mesh'),
        geometry(20, [0, 0, 0, 1, 0, 0, 1, 1, 0], [0, 1, -3]),
        object('Material', 30, 'NegBump', '', [p70('BumpFactor', 'double', -0.3)]),
      ],
      [connOO(10n, 0n), connOO(20n, 10n), connOO(30n, 10n)],
    );
    const negBumpCooked = (await cookSpatialFbx(negBumpRaw)).bytes;
    const negBumpRawScale = await withModel(negBumpRaw, m => m.materials[0]!.normalScale);
    const negBumpCookedScale = await withModel(negBumpCooked, m => m.materials[0]!.normalScale);
    expect(negBumpRawScale).toBeCloseTo(-0.3, 6);
    expect(negBumpCookedScale).toBeCloseTo(-0.3, 6);

    // L3: sheared InheritType=2 channel keeps consistent uncompensated scale without mid-clip snap
    const shearTake = animation(
      11,
      'Lcl Rotation',
      [
        [0, 0],
        [1, 90],
      ],
      0x4,
      [0, 0, 0, 0],
    );
    const shearConns = shearTake.connections.slice(0, 3).concat(connOP(903n, 902n, 'd|Z'));
    const shearBytes = scene(
      [
        object('Model', 10, 'P', 'Null', [p70('Lcl Scaling', 'Lcl Scaling', 1, 3, 1)]),
        object('Model', 11, 'C', 'Null', [p70('InheritType', 'enum', 2)]),
        ...shearTake.objects,
      ],
      [connOO(10n, 0n), connOO(11n, 10n), ...shearConns],
    );
    const shearNorm = await convert('l3-consistent-scale', shearBytes);
    const scaleCh = shearNorm.animations[0]!.channels.find(c => c.path === 'scale')!;
    expect(scaleCh.values[1]).toBeCloseTo(1, 5);
    expect(scaleCh.values[(scaleCh.times.length - 1) * 3 + 1]).toBeCloseTo(1, 5);
  });
});
