/** Development-only observation around the unchanged native worker and block codec. */
import '#assets/factories/basis/native/ktx2Native.worker';

import { UastcTranscoder } from '#assets/factories/basis/native/uastc/UastcTranscoder';

interface Envelope {
  readonly kind: string;
  readonly id?: number;
}

interface Active {
  readonly id: number;
  completedBlocks: number;
  startedAt?: number;
  cancelReceivedAt?: number;
}

const surface = globalThis as unknown as {
  onmessage: (event: MessageEvent<Envelope>) => void;
  postMessage: (data: unknown, transfer?: Transferable[]) => void;
};
const clock = (): number => performance.timeOrigin + performance.now();
const send = surface.postMessage.bind(surface);
const receive = surface.onmessage;
const transcodeBlock = UastcTranscoder.prototype.transcodeBlock;
let active: Active | undefined;

UastcTranscoder.prototype.transcodeBlock = function observedTranscodeBlock(
  this: UastcTranscoder,
  ...args: Parameters<UastcTranscoder['transcodeBlock']>
): void {
  transcodeBlock.call(this, ...args);

  if (active !== undefined) {
    active.completedBlocks++;

    if (active.startedAt === undefined) {
      active.startedAt = clock();
      send({ kind: 'qualification-started', id: active.id, qualification: { ...active } });
    }
  }
};

surface.postMessage = (data, transfer = []) => {
  const reply = data as Envelope;
  const observation = active?.id === reply.id ? active : undefined;
  send({ ...reply, qualification: observation === undefined ? undefined : { ...observation, completedAt: clock() } }, transfer);

  if (observation !== undefined && ['result', 'error', 'cancelled'].includes(reply.kind)) {
    active = undefined;
  }
};

surface.onmessage = event => {
  const { data } = event;

  if (data.kind === 'transcode' && data.id !== undefined) {
    active = { id: data.id, completedBlocks: 0 };
  } else if (data.kind === 'cancel' && active !== undefined && active.id === data.id) {
    active.cancelReceivedAt = clock();
    send({ kind: 'qualification-cancel-received', id: data.id, qualification: { ...active } });
  }

  receive(event);
};
