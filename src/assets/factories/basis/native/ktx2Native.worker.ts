import { NativeBasisTranscoder } from './NativeBasisTranscoder';

interface Request {
  readonly kind: 'init' | 'transcode' | 'cancel';
  readonly id: number;
  readonly buffer: ArrayBuffer;
  readonly target: number;
  readonly width: number;
  readonly height: number;
  readonly levelCount: number;
  readonly hasAlpha: boolean;
  readonly mode: 'etc1s' | 'uastc';
}

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage: (data: unknown, transfer?: Transferable[]) => void;
};
// Codec checkpoints arrive every 256 blocks; a task turn costs far more than
// that check, so the worker yields (and observes cancellation) only after this
// much uninterrupted work, or after a checkpoint count that bounds work when
// the clock is coarsened (for example by fingerprinting protection).
const yieldIntervalMs = 2;
const maxCheckpointsPerTurn = 64;
const turns = new MessageChannel();
let resumeTurn: (() => void) | undefined;
let active: { id: number; cancelled: boolean } | undefined;

turns.port1.onmessage = () => {
  const resume = resumeTurn;
  resumeTurn = undefined;
  resume?.();
};

const transcode = async (request: Request): Promise<void> => {
  if (active !== undefined) {
    worker.postMessage({ kind: 'error', id: request.id, message: 'Basis worker accepts one active texture at a time.' });

    return;
  }

  const state = { id: request.id, cancelled: false };
  active = state;

  let lastYield = performance.now();
  let skipped = 0;

  const checkpoint = async (): Promise<void> => {
    if (++skipped < maxCheckpointsPerTurn && performance.now() - lastYield < yieldIntervalMs) {
      return;
    }

    skipped = 0;

    await new Promise<void>(resolve => {
      resumeTurn = resolve;
      turns.port2.postMessage(undefined);
    });
    lastYield = performance.now();

    if (state.cancelled) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
  };

  try {
    const transcoder = new NativeBasisTranscoder(request.buffer);
    const descriptor = transcoder.descriptor;
    const hasAlpha = descriptor.dfd.hasAlpha === true;

    if (
      descriptor.pixelWidth !== request.width ||
      descriptor.pixelHeight !== request.height ||
      descriptor.levelCount !== request.levelCount ||
      descriptor.universal !== request.mode ||
      hasAlpha !== request.hasAlpha
    ) {
      throw new Error('Basis payload contradicts its validated descriptor.');
    }

    const levels = await transcoder.transcode(request.target, checkpoint);

    if (!state.cancelled) {
      worker.postMessage(
        { kind: 'result', id: request.id, levels },
        levels.map(level => level.buffer),
      );
    }
  } catch (error) {
    if (!state.cancelled) {
      const message = error instanceof Error ? error.message : String(error);

      // Codec-stage messages name only the inner format; callers identify a failed load by the Basis prefix.
      worker.postMessage({
        kind: 'error',
        id: request.id,
        message: /\bBasis\b/.test(message) ? message : `Basis could not decode the universal payload: ${message}`,
      });
    }
  } finally {
    active = undefined;

    if (state.cancelled) {
      worker.postMessage({ kind: 'cancelled', id: request.id });
    }
  }
};

worker.onmessage = ({ data }) => {
  if (data.kind === 'init') {
    worker.postMessage({ kind: 'ready' });
  } else if (data.kind === 'cancel') {
    if (active?.id === data.id) {
      active.cancelled = true;
    }
  } else if (data.kind === 'transcode') {
    void transcode(data);
  }
};
