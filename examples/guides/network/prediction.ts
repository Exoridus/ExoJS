// #region guide:prediction
import {
  MemoryConnection,
  type NetworkActionResult,
  NetworkAuthority,
  NetworkClient,
  NetworkPrediction,
  type NetworkProtocol,
  NetworkReplica,
  type NetworkSchema,
  NetworkServer,
} from '@codexo/exojs/network';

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

  const read = (phase: string) => {
    const current = prediction.current;

    if (current === undefined) {
      throw new Error('Expected the initial server snapshot before reading the predicted position.');
    }

    return {
      phase,
      server: position,
      local: current,
      pending: prediction.pending,
      replayed: prediction.replayed,
      correction: prediction.correction,
    };
  };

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

// #region guide:gate
const gate: NetworkSchema<boolean, 'open'> = {
  version: 1,
  state: {
    encode: value => value,
    decode(value) {
      if (typeof value !== 'boolean') {
        throw new Error('Invalid gate');
      }

      return value;
    },
  },
  action: {
    encode: action => action,
    decode(action) {
      if (action !== 'open') {
        throw new Error('Invalid intent');
      }

      return action;
    },
  },
};

export const openGate = (twice: boolean) => {
  const objects = new NetworkAuthority(gate, {
    epoch: 1,
    decide: (_player, object, action) => (action === 'open' && !object.state ? true : undefined),
  });
  const id = objects.spawn(false);
  const replica = new NetworkReplica(gate);
  const [local, remote] = MemoryConnection.pair();
  const server = new NetworkServer(protocol, { replication: objects });
  const client = new NetworkClient(local, protocol, { replication: replica });
  const results: NetworkActionResult[] = [];

  const pump = () => {
    client.poll(0);
    server.advance(34, () => 4);
    client.poll(0);
  };

  try {
    if (!server.accept(remote)) {
      throw new Error('Session unavailable');
    }

    pump();

    for (let i = 0; i < (twice ? 2 : 1); i++) {
      if (!replica.request(id, 'open', result => results.push(result))) {
        throw new Error('Request was not queued');
      }
    }

    const before = replica.get(id)?.state;
    pump();

    return { before, after: replica.get(id)?.state, results };
  } finally {
    client.close();
    server.close();
  }
};
// #endregion guide:gate
