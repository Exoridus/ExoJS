import type { GltfMeshoptBuffer } from '../gltfMeshopt';
import { NativeMeshoptDecoder } from './NativeMeshoptDecoder';

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<{ id: number; views: GltfMeshoptBuffer[] }>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

const decoder = new NativeMeshoptDecoder();

worker.onmessage = async ({ data: { id, views } }) => {
  const outputs: Uint8Array[] = [];

  try {
    for (const { count, stride, source, mode, filter } of views) {
      // A worker has one owner at a time. Cancellation terminates it, so no timer yields are needed.
      outputs.push(await decoder.decodeGltfBufferAsync(count, stride, source, mode, filter));
    }

    worker.postMessage(
      { kind: 'decoded', id, outputs },
      outputs.map(output => output.buffer),
    );
  } catch (error) {
    worker.postMessage({ kind: 'error', id, index: outputs.length, message: error instanceof Error ? error.message : String(error) });
  }
};

worker.postMessage({ kind: 'ready' });
