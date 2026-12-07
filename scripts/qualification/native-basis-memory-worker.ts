/** Memory-only observations around the frozen Node bridge and unchanged browser worker. */
import { setImmediate } from 'node:timers';
import { parentPort, workerData } from 'node:worker_threads';

import { memorySnapshot } from './native-basis-memory-common.ts';

const port = parentPort;
const options = workerData as { readonly bootstrap: string };

if (port === null) {
  throw new Error('The memory observation wrapper requires a worker parent port.');
}

const post = port.postMessage.bind(port);

port.postMessage = (value: unknown, transferList) => {
  const data = value as { readonly kind: string; readonly id?: number };
  const phase =
    data.kind === 'ready'
      ? 'worker-ready'
      : data.kind === 'started'
        ? 'worker-input-received-before-codec'
        : data.kind === 'result'
          ? 'worker-result-before-transfer-and-finally'
          : undefined;
  const observed = phase === undefined ? value : { ...data, memorySnapshot: memorySnapshot(phase) };

  if (transferList === undefined) {
    post(observed);
  } else if (Array.isArray(transferList)) {
    post(observed, transferList);
  } else {
    throw new Error('The frozen memory bridge must use its ordinary array transfer list.');
  }

  if (data.kind === 'result') {
    // Both worker implementations run their synchronous finally cleanup after
    // posting the result. A separate event-loop turn observes the completed
    // finally, without claiming that unreachable JS objects have been collected.
    setImmediate(() => {
      post({ kind: 'memory-after-finally', id: data.id, memorySnapshot: memorySnapshot('worker-next-turn-after-finally') });
    });
  }
};

await import(options.bootstrap);
