import type { DesktopRuntime } from '@codexo/exojs-runtime-contracts';

import { recordFeature } from './telemetry.ts';

export const ioSamples = {
  profile: 'functional-byte-verification',
  comparisonOrder: 'browser sequential, native sequential, native concurrent batches',
  cacheState: 'uncontrolled OS cache; HTTP responses bypass browser cache',
  bytesPerRead: 4096,
  fileBytes: 0,
  nativeRangeMs: [] as number[],
  browserRangeMs: [] as number[],
  concurrentNativeBatchMs: [] as number[],
};

const check = async (name: string, operation: () => Promise<string>): Promise<void> => {
  try {
    recordFeature(name, 'pass', await operation());
  } catch (error) {
    recordFeature(name, 'fail', error instanceof Error ? error.message : String(error));
  }
};

const bytesMatch = (bytes: Uint8Array, offset: number): void => {
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] !== (offset + index) % 251) {
      throw new Error(`Unexpected content byte at ${offset + index}.`);
    }
  }
};

export const runContentChecks = async (desktop: DesktopRuntime | null): Promise<void> => {
  await check('Dynamic JavaScript module', async () => {
    const module = await import('./content-helper.ts');

    if (module.add(17, 25) !== 42) {
      throw new Error('Dynamically imported function returned the wrong result.');
    }

    return 'A separately emitted ES module executed.';
  });
  await check(
    'Module worker',
    () =>
      new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./modules/worker.js', document.baseURI), { type: 'module' });
        const timer = setTimeout(() => {
          worker.terminate();
          reject(new Error('Module worker timed out.'));
        }, 10_000);
        worker.onmessage = event => {
          clearTimeout(timer);
          worker.terminate();

          if (event.data.result === 42) {
            resolve('Module worker and its dynamic dependency executed.');
          } else {
            reject(new Error('Unexpected module worker response.'));
          }
        };
        worker.onerror = event => {
          clearTimeout(timer);
          worker.terminate();
          reject(new Error(event.message));
        };
        worker.postMessage({ a: 17, b: 25 });
      }),
  );
  await check('Streaming WASM', async () => {
    const module = await WebAssembly.instantiateStreaming(fetch('./assets/add.wasm'));
    const add = module.instance.exports.add as (a: number, b: number) => number;

    if (add(17, 25) !== 42) {
      throw new Error('WASM returned the wrong result.');
    }

    return 'WebAssembly.instantiateStreaming accepted the native application/wasm response.';
  });
  await check('SharedArrayBuffer', async () => {
    if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
      throw new Error('The local response did not establish cross-origin isolation.');
    }

    const memory = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(memory, 0, 42);

    if (Atomics.load(memory, 0) !== 42) {
      throw new Error('Shared atomic memory returned the wrong value.');
    }

    return 'COOP/COEP and secure context established shared atomic memory.';
  });
  await check('Web Crypto', async () => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('abc')));
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');

    if (actual !== expected) {
      throw new Error('Web Crypto SHA-256 known-answer check failed.');
    }

    return 'Browser-native SHA-256 matched an independent known answer.';
  });
  await check(
    'XMLHttpRequest',
    () =>
      new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('GET', './assets/manifest.json');
        request.responseType = 'json';
        request.timeout = 10_000;
        request.onload = () =>
          request.status === 200 && request.response.fixture === 'loose-content'
            ? resolve('Local JSON loaded through XMLHttpRequest.')
            : reject(new Error('Unexpected XHR response.'));
        request.onerror = () => reject(new Error('XHR failed.'));
        request.ontimeout = () => reject(new Error('XHR timed out.'));
        request.send();
      }),
  );
  await check(
    'IndexedDB',
    () =>
      new Promise((resolve, reject) => {
        const name = 'exo-desktop-qualification';
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('check');
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed.'));
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction('check', 'readwrite');
          transaction.objectStore('check').put(42, 'answer');
          transaction.onerror = () => {
            database.close();
            reject(transaction.error ?? new Error('IndexedDB write failed.'));
          };
          transaction.oncomplete = () => {
            const read = database.transaction('check').objectStore('check').get('answer');
            read.onsuccess = () => {
              database.close();
              indexedDB.deleteDatabase(name);
              read.result === 42
                ? resolve('Origin-isolated IndexedDB write and read completed.')
                : reject(new Error('IndexedDB returned the wrong value.'));
            };
            read.onerror = () => {
              database.close();
              reject(read.error ?? new Error('IndexedDB read failed.'));
            };
          };
        };
      }),
  );
  await check('Browser range fetch', async () => {
    for (let index = 0; index < 24; index++) {
      const start = 173 + ((index * 154_858_63) % 3_900_000);
      const before = performance.now();
      const response = await fetch('./assets/random.bin', { headers: { Range: `bytes=${start}-${start + 4095}` }, cache: 'no-store' });
      const bytes = new Uint8Array(await response.arrayBuffer());
      ioSamples.browserRangeMs.push(performance.now() - before);

      if (response.status !== 206 || bytes.length !== 4096) {
        throw new Error('Static range response was not a 206 response with 4096 bytes.');
      }

      bytesMatch(bytes, start);
    }

    return '24 verified 4 KiB random reads through ordinary browser fetch.';
  });

  if (desktop === null) {
    recordFeature('Native random access', 'unsupported', 'This browser has no native host service.');

    return;
  }

  await check('Native random access', async () => {
    const source = await desktop.openFile('content', 'assets/random.bin');
    ioSamples.fileBytes = Number(source.size);

    try {
      for (let index = 0; index < 24; index++) {
        const offset = 173 + ((index * 154_858_63) % 3_900_000);
        const before = performance.now();
        const bytes = await source.read(BigInt(offset), 4096);
        ioSamples.nativeRangeMs.push(performance.now() - before);
        bytesMatch(bytes, offset);
      }

      for (let batch = 0; batch < 4; batch++) {
        const before = performance.now();
        const reads = Array.from({ length: 8 }, (_, index) => source.read(BigInt((batch * 8 + index) * 4096), 4096));
        const outputs = await Promise.all(reads);
        ioSamples.concurrentNativeBatchMs.push(performance.now() - before);
        outputs.forEach((bytes, index) => bytesMatch(bytes, (batch * 8 + index) * 4096));
      }
    } finally {
      source.close();
    }

    return '24 verified random reads and four eight-request batches; reference bytes are not ExoPack.';
  });
};

export const runAudioCheck = async (): Promise<void> => {
  const context = new AudioContext();

  try {
    await context.resume();
    await context.audioWorklet.addModule(new URL('./modules/audio-worklet.js', document.baseURI));
    const node = new AudioWorkletNode(context, 'exo-desktop-probe');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('AudioWorklet render callback timed out.')), 5000);
      node.port.onmessage = event => {
        if (event.data.processed === true) {
          clearTimeout(timer);
          resolve();
        }
      };
      node.connect(context.destination);
    });
    node.disconnect();
    recordFeature(
      'AudioWorklet',
      'pass',
      `Worklet processed after user activation at ${context.sampleRate} Hz. No physical audio latency claim.`,
    );
    const blob = new Blob(
      [
        'class ExoBlobProbe extends AudioWorkletProcessor { process() { this.port.postMessage({processed:true}); return false; } } registerProcessor("exo-desktop-blob-probe", ExoBlobProbe);',
      ],
      { type: 'text/javascript' },
    );
    const blobUrl = URL.createObjectURL(blob);

    try {
      await context.audioWorklet.addModule(blobUrl);
      const blobNode = new AudioWorkletNode(context, 'exo-desktop-blob-probe');

      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Blob AudioWorklet render callback timed out.')), 5000);
          blobNode.port.onmessage = event => {
            if (event.data.processed === true) {
              clearTimeout(timer);
              resolve();
            }
          };
          blobNode.connect(context.destination);
        });
        recordFeature(
          'Blob AudioWorklet',
          'pass',
          'A Blob-backed JavaScript module processed, matching the transport used by existing ExoJS worklet registration.',
        );
      } finally {
        blobNode.disconnect();
        blobNode.port.close();
      }
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch (error) {
    recordFeature('AudioWorklet', 'fail', error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    await context.close();
  }
};
