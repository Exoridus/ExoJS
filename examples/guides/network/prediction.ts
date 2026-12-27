// #region guide:prediction
import { MemoryConnection, NetworkClient, NetworkPrediction, type NetworkProtocol, NetworkServer } from '@codexo/exojs/network';

const coordinate = {
  encode: (x: number) => x,
  decode(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.abs(value) > 10) {
      throw new Error('Invalid coordinate');
    }

    return value;
  },
};

const protocol: NetworkProtocol<number, number> = {
  version: 1,
  inputMode: 'step',
  input: {
    encode: (step: number) => step,
    decode(value) {
      if (value !== 1 && value !== -1) {
        throw new Error('Invalid step');
      }

      return value;
    },
  },
  snapshot: coordinate,
};

export const replayMove = (blocked: boolean) => {
  const [local, remote] = MemoryConnection.pair();
  const server = new NetworkServer(protocol, { tickRate: 20, maxPeers: 1 });
  const client = new NetworkClient(local, protocol);
  const move = (x: number, step: number) => x + step;
  const prediction = new NetworkPrediction(client, {
    select: x => x,
    step: move,
    distance: (before, after) => Math.abs(after - before),
  });
  let position = 4;
  const tick = () =>
    server.advance(50, (_, players) => {
      const input = players[0]?.input ?? 0;
      position = Math.min(blocked ? 4 : 10, move(position, input));

      return position;
    });
  const read = (phase: string) => ({
    phase,
    server: position,
    local: prediction.current,
    pending: prediction.pending,
    replayed: prediction.replayed,
    correction: prediction.correction,
  });

  try {
    if (!server.accept(remote)) {
      throw new Error('Session unavailable');
    }

    prediction.advance(0);
    tick();
    prediction.advance(0);
    const start = read('Join');
    prediction.advance(50, () => 1);
    prediction.advance(50, () => -1);
    const sent = read('Right, left');
    tick();
    prediction.advance(0);
    const replay = read('Ack 1');
    tick();
    prediction.advance(0);

    return [start, sent, replay, read('Ack 2')];
  } finally {
    prediction.close();
    server.close();
  }
};
// #endregion guide:prediction
