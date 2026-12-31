import { LANE_WORDS } from './meshoptAttributes';
import type { GltfMeshoptBuffer } from './meshoptCodec';
import { decodeNativeMeshoptSync } from './NativeMeshoptDecoder';

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<{ id: number; views: GltfMeshoptBuffer[] }>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

const lanes = new Int32Array(LANE_WORDS);

worker.onmessage = ({ data: { id, views } }) => {
  const outputs: Uint8Array[] = [];

  try {
    for (const { count, stride, source, mode, filter } of views) {
      // A worker has one owner at a time. Cancellation terminates it, so synchronous decode needs no timer yields.
      outputs.push(decodeNativeMeshoptSync(count, stride, source, mode, filter, lanes));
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
