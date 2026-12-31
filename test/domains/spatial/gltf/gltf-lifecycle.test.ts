import { Scene } from '@codexo/exojs';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { Node3D } from '#rendering/3d/Node3D';

import { createGltfLoader, fixtureBytes, fixtureSource, type JsonRecord, triangleSource } from './gltfTestData';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('glTF cancellation and failure disposal', () => {
  test('external buffers stop streaming at their declared byte length before an oversized body is retained', async () => {
    const source = triangleSource();
    const length = source.buffers[0]!.byteLength;
    (source.json.buffers as JsonRecord[])[0]!.uri = 'oversized.bin';
    const cancel = vi.fn();
    let pulls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>(
              {
                pull(controller) {
                  pulls++;
                  controller.enqueue(new Uint8Array(length));
                },
                cancel,
              },
              { highWaterMark: 0 },
            ),
            { headers: { 'content-length': '1' } },
          ),
      ),
    );
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source: { json: source.json } })).rejects.toThrow(`maxBytes (${length})`);
      expect(pulls).toBe(2);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(loader.inspect().every(asset => asset.state !== 'ready')).toBe(true);
    } finally {
      loader.destroy();
    }
  });

  test('repeated mesh references cannot amplify a bounded model into unbounded instance primitives', async () => {
    const source = triangleSource();
    const mesh = (source.json.meshes as Array<{ primitives: JsonRecord[] }>)[0]!;
    mesh.primitives = Array.from({ length: 129 }, () => mesh.primitives[0]!);
    source.json.nodes = Array.from({ length: 129 }, () => ({ mesh: 0 }));
    source.json.scenes = [{ nodes: [0] }];
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow('expanded instance primitive count');
    } finally {
      loader.destroy();
    }
  });

  test('destroying the last scope cancels native external-buffer acquisition and leaves no retained asset claims', async () => {
    let dependencySignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string | URL | Request, options?: RequestInit) => {
        const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;

        if (url.endsWith('.gltf')) {
          return new Response(fixtureBytes('Triangle/Triangle.gltf'));
        }

        dependencySignal = options?.signal ?? undefined;

        return new Promise<Response>((_resolve, reject) => {
          const abort = (): void => reject(new DOMException('External glTF buffer acquisition aborted.', 'AbortError'));

          if (dependencySignal?.aborted === true) {
            abort();
          } else {
            dependencySignal?.addEventListener('abort', abort, { once: true });
          }
        });
      }),
    );
    const loader = createGltfLoader();
    const scope = loader.createScope();
    const pending = Promise.resolve(scope.load({ type: GltfAssetType, source: 'models/Triangle.gltf' }));
    void pending.catch(() => undefined);

    try {
      await vi.waitFor(() => expect(dependencySignal).toBeDefined());
      scope.destroy();
      await expect(pending).rejects.toThrow();
      expect(dependencySignal!.aborted).toBe(true);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('instance teardown attempts every resource after a listener throws, while borrowed model resources survive', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource('SimpleMorph') });
      const first = model.instantiate();
      const second = model.instantiate();
      first.meshes[0]!.onDestroy.add(() => {
        throw new Error('test instance teardown failure');
      });
      expect(() => first.destroy()).toThrow('test instance teardown failure');
      expect(first.destroyed).toBe(true);
      expect(first.animator!.destroyed).toBe(true);
      expect(first.morphWeights.get(0)!.destroyed).toBe(true);
      expect(first.nodes.every(node => node.destroyed)).toBe(true);
      expect(model.meshes[0]!.primitives[0]!.geometry.destroyed).toBe(false);
      expect(second.meshes[0]!.destroyed).toBe(false);
      expect(() => first.destroy()).not.toThrow();
      second.destroy();
    } finally {
      loader.destroy();
    }
  });

  test('tearing down an outgoing scene preserves a model used by the incoming scene', async () => {
    const loader = createGltfLoader();
    const scope = loader.createScope();
    const outgoing = new Scene();
    const incoming = new Scene();

    try {
      const model = await scope.load({ type: GltfAssetType, source: fixtureSource('SimpleSkin') });
      const first = model.instantiate();
      const second = model.instantiate();
      const outgoingRoot = outgoing.track(new Node3D());
      const incomingRoot = incoming.track(new Node3D());
      outgoing.attachComponentRoot(outgoingRoot).addChild(first);
      incoming.attachComponentRoot(incomingRoot).addChild(second);
      scope.destroy();

      outgoing._teardownInternals();
      expect(first.destroyed).toBe(true);
      expect(second.destroyed).toBe(false);
      expect(second.meshes[0]!.geometry.destroyed).toBe(false);
      expect(model.destroyed).toBe(false);

      incoming._teardownInternals();
      expect(second.destroyed).toBe(true);
      expect(model.destroyed).toBe(true);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('model disposal attempts shared morphs, geometry and materials after a destroy listener throws', async () => {
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: fixtureSource('SimpleMorph') });
      const primitive = model.meshes[0]!.primitives[0]!;
      primitive.morphTargets!.onDestroy.add(() => {
        throw new Error('test model teardown failure');
      });
      expect(() => model.destroy()).toThrow('test model teardown failure');
      expect(model.destroyed).toBe(true);
      expect(primitive.morphTargets!.destroyed).toBe(true);
      expect(primitive.geometry.destroyed).toBe(true);
      expect(primitive.material.destroyed).toBe(true);
      expect(() => model.instantiate()).toThrow('destroyed');
      expect(() => model.destroy()).not.toThrow();
    } finally {
      loader.destroy();
    }
  });
});
