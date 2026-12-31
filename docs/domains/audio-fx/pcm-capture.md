# Capture planar PCM

`PcmCapture` taps a voice, bus, existing MediaStream or AudioNode in the shared AudioContext. It captures the PCM at that point in the graph, including any processing upstream. Obtaining permission, starting a source, and routing audio to speakers are separate actions.

```ts
import { PcmCapture } from '@codexo/exojs/audio/dsp';

export const captureStream = async (stream: MediaStream) => {
  const capture = new PcmCapture({ source: stream, channels: 2, blockFrames: 2048, poolSize: 4 });
  try {
    await capture.ready;
    capture.onData.add(block => {
      // Read both planes before returning. Copy with slice() if another owner needs samples later.
      const [left, right] = block.channels;
      console.log(block.contextTime, left[0], right[0], block.droppedFrames);
    });
    capture.start();
    return capture;
  } catch (error) {
    capture.destroy();
    throw error;
  }
};
```

Call `destroy()` when the owner ends. The caller retains stream track ownership throughout. Capture adds a parallel, zero-output worklet. It neither requests a microphone nor connects a monitor. Keep an existing audible route in place if playback is independently desired. Use `InputVoice.record` for recording through MediaRecorder.

## Delivery and backpressure

| Option      | Default | Range                                                         |
| ----------- | ------- | ------------------------------------------------------------- |
| channels    | 1       | 1 or 2 discrete planes                                        |
| blockFrames | 2048    | 256..65536 whole frames per plane                             |
| poolSize    | 4       | 1..16 transferable buffers, including any buffer being filled |

Each `onData` callback borrows an array of Float32 planes synchronously. All views share one buffer. Treat it as read-only and leave transfer to the capture. Data needed for later work must be copied inside the callback, before returning or awaiting. A throwing listener still returns the buffer to the worklet. A consumer that retains copies must bound its own storage.

The worklet fills exactly `blockFrames` contiguous samples per channel across render quanta. The first configured channels pass through, missing channels contain zero, and an entirely disconnected input produces no block. It uses the shared graph sample rate without resampling. At 48 kHz, the defaults yield a block every 42.7 ms and up to 170.7 ms of in-flight/partially collected frames. Browser message delivery can add delay. The payload pool holds `4 * channels * blockFrames * poolSize` bytes. Transfer uses ordinary ArrayBuffers and works without cross-origin isolation.

When all buffers are in flight, the worklet drops new frames until a buffer returns. It never waits and never queues additional payloads. Partial tails are discarded on stop, reset, source change, graph gap or destruction. No final short block or loss report is emitted if capture ends before another full block.

## Time and continuity

`startFrame` is the first sample's absolute integer frame on the shared graph. `contextTime` equals `startFrame / sampleRate` in seconds. Neither field measures hardware capture time, microphone latency, speaker latency, or when JavaScript receives the block. The number of frames in `frames` is per channel.

A successful `start()`, active `stop()`, explicit `reset()`, source identity change, and observed context state change while capturing advance `epoch`. Reassigning the same source preserves continuity. Graph time may freeze while media is physically interrupted. Starting a new epoch on suspension/resumption avoids stitching across that interruption. When an upstream node seeks or changes its media without changing node identity, call `reset()` explicitly.

`sequence` counts delivered blocks from zero within each epoch. `discontinuity` marks the first block and the first block after missing input or pool exhaustion. `droppedFrames` counts omitted input and known missing graph frames since the preceding delivery in the same epoch. This includes a discarded partial block when a graph interruption occurs. Measurement begins with the first observed input in each epoch. Resetting an epoch intentionally discards its pending deliveries and counters. Check both `epoch` and `discontinuity` before joining two blocks.

## Lifecycle

Construction begins asynchronous worklet registration. `ready` settles when the node exists and does not guarantee that the context is running. Honor browser activation and resume requirements. `start()` returns true only in the ready, idle state. `stop()` takes effect for listeners immediately and permits restarting. `reset()` preserves active/idle state. Assigning `null` disconnects the source while preserving the capture state. Assign another source to resume delivery while capturing.

A setup error rejects `ready`; a processor error or closed context marks the capture failed and dispatches `onError`. Create a new capture after failure. Destroying during setup rejects pending readiness with `AbortError`; repeated destruction is safe. Loading, stop, failure and destruction preserve caller-owned tracks and source nodes.
