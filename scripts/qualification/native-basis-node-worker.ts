/** Node-only qualification bridge; the browser worker sources remain unchanged. */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

interface Envelope {
  readonly kind: string;
  readonly id?: number;
  readonly buffer?: ArrayBuffer;
  readonly captureMemory?: boolean;
}

const options = workerData as { readonly entry: string; readonly wasmPath: string; readonly observeCheckpoints?: boolean };
const port = parentPort;

if (port === null) {
  throw new Error('Basis Node qualification bridge requires a parent port.');
}

const surface = globalThis as unknown as {
  require: NodeJS.Require;
  __dirname: string;
  onmessage: (event: { data: Envelope }) => void;
  postMessage: (data: Envelope, transfer?: ArrayBuffer[]) => void;
};
const clock = (): number => performance.timeOrigin + performance.now();
const starts = new Map<number, { receivedAt: number; captureMemory: boolean }>();
let checkpointPosts = 0;
const originalFetch = globalThis.fetch;
surface.require = createRequire(import.meta.url);
surface.__dirname = dirname(fileURLToPath(options.entry));

if (options.observeCheckpoints === true) {
  const OriginalChannel = globalThis.MessageChannel;

  globalThis.MessageChannel = class extends OriginalChannel {
    public constructor() {
      super();
      const postMessage = this.port2.postMessage.bind(this.port2);
      Object.defineProperty(this.port2, 'postMessage', {
        value(message: unknown): void {
          checkpointPosts++;
          postMessage(message);
        },
      });
    }
  };
}

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);

  if (new URL(url).pathname.endsWith('/basis_transcoder.wasm')) {
    const bytes = Uint8Array.from(await readFile(options.wasmPath));

    return new Response(bytes.buffer, { headers: { 'Content-Type': 'application/wasm' } });
  }

  return originalFetch(input, init);
};

surface.postMessage = (data, transfer = []) => {
  const completedAt = clock();
  const start = data.id === undefined ? undefined : starts.get(data.id);
  port.postMessage(
    {
      ...data,
      measurement: {
        receivedAt: start?.receivedAt,
        completedAt,
        ...(options.observeCheckpoints === true ? { checkpointPosts } : {}),
        ...(start?.captureMemory === true ? { memory: process.memoryUsage() } : {}),
      },
    },
    transfer,
  );

  if (data.id !== undefined && ['result', 'error', 'cancelled', 'echo'].includes(data.kind)) {
    starts.delete(data.id);
  }
};

await import(options.entry);
port.on('message', (data: Envelope) => {
  if (data.id !== undefined && (data.kind === 'transcode' || data.kind === 'echo')) {
    starts.set(data.id, { receivedAt: clock(), captureMemory: data.captureMemory === true });
    checkpointPosts = 0;
  }

  if (data.kind === 'echo') {
    if (data.buffer === undefined) {
      throw new Error('Transfer probe requires an ArrayBuffer.');
    }

    surface.postMessage(data, [data.buffer]);
  } else {
    if (data.kind === 'transcode') {
      port.postMessage({ kind: 'started', id: data.id });
    } else if (data.kind === 'cancel') {
      const receivedAt = clock();
      port.postMessage({
        kind: 'cancel-received',
        id: data.id,
        measurement: { receivedAt, completedAt: receivedAt, ...(options.observeCheckpoints === true ? { checkpointPosts } : {}) },
      });
    }

    surface.onmessage({ data });
  }
});
