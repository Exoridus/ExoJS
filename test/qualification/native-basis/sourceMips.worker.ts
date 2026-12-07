import { sourceMipChain } from './sourceMipChain';

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<{ buffer: ArrayBuffer; width: number; height: number; srgb: boolean }>) => void;
  postMessage: (value: unknown, transfer?: Transferable[]) => void;
};

worker.onmessage = ({ data }) => {
  try {
    const levels = sourceMipChain(new Uint8Array(data.buffer), data.width, data.height, data.srgb);
    worker.postMessage(
      { levels },
      levels.map(level => level.data.buffer),
    );
  } catch (error) {
    worker.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
