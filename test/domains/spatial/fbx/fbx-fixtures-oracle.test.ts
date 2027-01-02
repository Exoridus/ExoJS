// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Loader } from '#assets/Loader';
import { FbxAssetType } from '#importers/fbx/FbxAssetType';
import { cookSpatialFbx, decodeCookedSpatialModel } from '#importers/fbx/fbxCooked';
import { FbxModel } from '#importers/fbx/FbxModel';
import { Vector3 } from '#math/Vector3';
import { Texture } from '#rendering/texture/Texture';

const fixtureDir = resolve(process.cwd(), 'test/domains/spatial/fbx/fixtures');

interface FixtureManifest {
  readonly sources: Readonly<
    Record<string, { readonly repository: string; readonly commit: string; readonly license: string; readonly licenseFile: string }>
  >;
  readonly files: Readonly<
    Record<string, { readonly source: string; readonly nativeVersion: number; readonly sha256: string; readonly bytes: number }>
  >;
}

interface OracleEntry {
  readonly version: number;
  readonly ascii: boolean;
  readonly creator: string;
  readonly unit_meters: number;
  readonly nodes: ReadonlyArray<{ readonly name: string; readonly node_to_world: readonly number[] }>;
  readonly meshes: ReadonlyArray<{
    readonly name: string;
    readonly num_triangles: number;
    readonly world_bounds_min?: readonly [number, number, number];
    readonly world_bounds_max?: readonly [number, number, number];
    readonly num_skin_deformers: number;
  }>;
  readonly materials: ReadonlyArray<{
    readonly name: string;
    readonly pbr_base_color: readonly [number, number, number];
    readonly pbr_roughness: number;
    readonly pbr_metalness: number;
  }>;
  readonly textures: ReadonlyArray<{ readonly name: string; readonly content_size: number }>;
  readonly anim_stacks: ReadonlyArray<{
    readonly name: string;
    readonly time_begin: number;
    readonly time_end: number;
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
}

const manifest = JSON.parse(readFileSync(resolve(fixtureDir, 'manifest.json'), 'utf8')) as FixtureManifest;
const oracleReference = JSON.parse(readFileSync(resolve(fixtureDir, 'oracle-reference.json'), 'utf8')) as Readonly<
  Record<string, OracleEntry>
>;
const fixtureNames = Object.keys(manifest.files).sort();

const stubTextureDecode = (): (() => void) => {
  const prevCreateImageBitmap = globalThis.createImageBitmap;
  (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = vi.fn(() =>
    Promise.resolve({ width: 1, height: 1, close: vi.fn() }),
  );

  return () => {
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = prevCreateImageBitmap;
  };
};

describe('FBX 7.4 real DCC fixtures vs independent ufbx oracle', () => {
  test('fixture files match their pinned SHA-256 provenance manifest', () => {
    expect(fixtureNames.length).toBeGreaterThanOrEqual(15);

    for (const file of fixtureNames) {
      const bytes = readFileSync(resolve(fixtureDir, file));
      const expected = manifest.files[file]!;
      expect(expected.nativeVersion).toBe(7400);
      expect(manifest.sources[expected.source]).toBeDefined();
      expect(bytes.byteLength).toBe(expected.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(expected.sha256);
    }
  });

  test.each(fixtureNames)('matches ufbx oracle geometry, world transforms, and cook round-trip for %s', async file => {
    const restoreBitmap = stubTextureDecode();
    const loader = new Loader();
    const raw = readFileSync(resolve(fixtureDir, file));
    const oracle = oracleReference[file]!;

    try {
      // 1. Direct runtime load from raw FBX bytes
      const directModel = await loader.load({ type: FbxAssetType, source: Uint8Array.from(raw).buffer });
      expect(directModel).toBeInstanceOf(FbxModel);
      expect(directModel.metadata.version).toBe(7400);
      expect(directModel.metadata.sourceFormat).toBe(oracle.ascii ? 'ascii' : 'binary');

      // 2. Offline cook -> decode -> runtime load from internal cooked spatial-model bytes
      const cooked = await cookSpatialFbx(raw);
      expect(cooked.format).toBe('spatial-model');
      expect(cooked.type).toBe('spatial-fbx');
      // Deterministic cooking: two cooks produce identical bytes.
      const cookedAgain = await cookSpatialFbx(raw);
      expect(cookedAgain.bytes).toEqual(cooked.bytes);

      const decodedNormalized = decodeCookedSpatialModel(cooked.bytes);
      expect(decodedNormalized.metadata.triangleCount).toBe(directModel.metadata.triangleCount);

      const cookedModel = await loader.load({ type: FbxAssetType, source: cooked.bytes.slice().buffer });
      const instance = cookedModel.instantiate();

      // Compare every authored node's world matrix against ufbx oracle (< 1e-6).
      for (const oracleNode of oracle.nodes) {
        const exoNode = instance.getNode(oracleNode.name);
        const world = exoNode.getWorldMatrix().elements;

        for (let k = 0; k < 16; k++) {
          expect(world[k]).toBeCloseTo(oracleNode.node_to_world[k]!, 5);
        }
      }

      // Compare aggregate triangle count against ufbx oracle.
      const expectedTriangles = oracle.meshes.reduce((sum, mesh) => sum + mesh.num_triangles, 0);
      expect(cookedModel.metadata.triangleCount).toBe(expectedTriangles);
      expect(directModel.metadata.triangleCount).toBe(expectedTriangles);

      // Compare world-space mesh bounding boxes against ufbx oracle (< 1e-5).
      for (let mi = 0; mi < oracle.meshes.length; mi++) {
        const oMesh = oracle.meshes[mi]!;

        if (oMesh.world_bounds_min === undefined || oMesh.world_bounds_max === undefined) {
          continue;
        }

        const modelNodeIndex = cookedModel.nodes.findIndex(n => n.meshIndex === mi);

        if (modelNodeIndex < 0) {
          continue;
        }

        const wm = instance.nodes[modelNodeIndex]!.getWorldMatrix();
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        const point = new Vector3();

        for (const prim of cookedModel.meshes[mi]!.primitives) {
          const verts = prim.geometry.vertices;

          for (let v = 0; v < prim.geometry.vertexCount; v++) {
            point.set(verts[v * 18]!, verts[v * 18 + 1]!, verts[v * 18 + 2]!);
            wm.transformPoint(point, point);
            min[0] = Math.min(min[0]!, point.x);
            min[1] = Math.min(min[1]!, point.y);
            min[2] = Math.min(min[2]!, point.z);
            max[0] = Math.max(max[0]!, point.x);
            max[1] = Math.max(max[1]!, point.y);
            max[2] = Math.max(max[2]!, point.z);
          }
        }

        for (let axis = 0; axis < 3; axis++) {
          expect(min[axis]).toBeCloseTo(oMesh.world_bounds_min[axis]!, 5);
          expect(max[axis]).toBeCloseTo(oMesh.world_bounds_max[axis]!, 5);
        }
      }

      // Embedded texture parity check
      const embeddedOracle = oracle.textures.filter(t => t.content_size > 0);
      expect(cookedModel.textureDefinitions.filter(t => t.embeddedBytes !== undefined).length).toBe(embeddedOracle.length);

      if (file === 'blender_293_embedded_textures_7400_binary.fbx') {
        expect(cookedModel.textures.length).toBeGreaterThan(0);
        expect(cookedModel.textures[0]).toBeInstanceOf(Texture);
      }

      instance.destroy();
    } finally {
      loader.destroy();
      restoreBitmap();
    }
  });

  test('matches ufbx_evaluate_scene bone poses and skinned vertex bounds across all clips on Blender 7.4 sausage', async () => {
    const file = 'blender_279_sausage_7400_binary.fbx';
    const raw = readFileSync(resolve(fixtureDir, file));
    const oracle = oracleReference[file]!;
    const loader = new Loader();

    try {
      const model = await loader.load({ type: FbxAssetType, source: Uint8Array.from(raw).buffer });
      expect(model.skins).toHaveLength(1);
      expect(model.animations).toHaveLength(3);

      const instance = model.instantiate();
      const pose = instance.skeletons[0]!;
      const prim = model.meshes[0]!.primitives[0]!;
      const sw = prim.skinWeights!;
      const verts = prim.geometry.vertices;

      for (let stackIdx = 0; stackIdx < oracle.anim_stacks.length; stackIdx++) {
        const stack = oracle.anim_stacks[stackIdx]!;
        expect(model.animations[stackIdx]!.name).toBe(stack.name);

        for (const ev of stack.eval ?? []) {
          instance.playAnimation(stack.name);
          instance.animator!.seek(Math.min(ev.time, model.animations[stackIdx]!.duration));
          instance.animator!.evaluate();
          pose.update();

          for (const oNode of ev.nodes) {
            const exoNode = instance.getNode(oNode.name);
            const wm = exoNode.getWorldMatrix().elements;

            for (let k = 0; k < 16; k++) {
              expect(wm[k]).toBeCloseTo(oNode.node_to_world[k]!, 5);
            }
          }

          const oBounds = ev.skinned_bounds![0]!;
          const eMin = [Infinity, Infinity, Infinity];
          const eMax = [-Infinity, -Infinity, -Infinity];
          const ws = pose.worldSkinningMatrices;

          for (let v = 0; v < prim.geometry.vertexCount; v++) {
            const px = verts[v * 18]!;
            const py = verts[v * 18 + 1]!;
            const pz = verts[v * 18 + 2]!;
            let sx = 0;
            let sy = 0;
            let sz = 0;

            for (let inf = 0; inf < sw.influences; inf++) {
              const w = sw.weights[v * sw.influences + inf]!;

              if (w === 0) {
                continue;
              }

              const j = sw.joints[v * sw.influences + inf]! * 16;
              sx += w * (ws[j]! * px + ws[j + 4]! * py + ws[j + 8]! * pz + ws[j + 12]!);
              sy += w * (ws[j + 1]! * px + ws[j + 5]! * py + ws[j + 9]! * pz + ws[j + 13]!);
              sz += w * (ws[j + 2]! * px + ws[j + 6]! * py + ws[j + 10]! * pz + ws[j + 14]!);
            }

            eMin[0] = Math.min(eMin[0]!, sx);
            eMin[1] = Math.min(eMin[1]!, sy);
            eMin[2] = Math.min(eMin[2]!, sz);
            eMax[0] = Math.max(eMax[0]!, sx);
            eMax[1] = Math.max(eMax[1]!, sy);
            eMax[2] = Math.max(eMax[2]!, sz);
          }

          for (let axis = 0; axis < 3; axis++) {
            expect(eMin[axis]).toBeCloseTo(oBounds.min[axis]!, 5);
            expect(eMax[axis]).toBeCloseTo(oBounds.max[axis]!, 5);
          }
        }
      }

      instance.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('binary and ASCII Maya 7.4 cube twins produce equivalent normalized geometry and transforms', async () => {
    const binCooked = await cookSpatialFbx(readFileSync(resolve(fixtureDir, 'maya_cube_7400_binary.fbx')));
    const asciiCooked = await cookSpatialFbx(readFileSync(resolve(fixtureDir, 'maya_cube_7400_ascii.fbx')));

    expect(binCooked.normalized.metadata.triangleCount).toBe(asciiCooked.normalized.metadata.triangleCount);
    expect(binCooked.normalized.metadata.vertexCount).toBe(asciiCooked.normalized.metadata.vertexCount);
    expect(binCooked.normalized.metadata.unitScaleMeters).toBeCloseTo(asciiCooked.normalized.metadata.unitScaleMeters, 9);
    expect(binCooked.normalized.materials.map(m => m.name)).toEqual(asciiCooked.normalized.materials.map(m => m.name));
    expect(binCooked.normalized.materials[0]!.baseColorFactor).toEqual(asciiCooked.normalized.materials[0]!.baseColorFactor);
    expect(binCooked.normalized.meshes[0]!.primitives[0]!.vertices).toEqual(asciiCooked.normalized.meshes[0]!.primitives[0]!.vertices);
  });

  const oracleBin = resolve(process.cwd(), '.workspace/ufbx-oracle/oracle');
  const requireOracle = process.env['EXO_REQUIRE_UFBX_ORACLE'] === '1';

  test.skipIf(!requireOracle && !existsSync(oracleBin))(
    'live local ufbx oracle agrees with pinned snapshot (set EXO_REQUIRE_UFBX_ORACLE=1 to require)',
    () => {
      if (!existsSync(oracleBin)) {
        throw new Error(`EXO_REQUIRE_UFBX_ORACLE=1 is set, but compiled oracle binary was not found at ${oracleBin}.`);
      }

      const live = JSON.parse(
        execFileSync(oracleBin, [resolve(fixtureDir, 'blender_340_z_up_7400_binary.fbx'), '--convert-axes']).toString(),
      ) as OracleEntry;
      const pinned = oracleReference['blender_340_z_up_7400_binary.fbx']!;
      expect(live.version).toBe(pinned.version);
      expect(live.meshes[0]!.num_triangles).toBe(pinned.meshes[0]!.num_triangles);
    },
  );
});
