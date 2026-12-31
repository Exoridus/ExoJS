import { MemoryConnection, NetworkPrediction, NetworkServer } from '@codexo/exojs/network';

import { authority, joinMission, mission, mix, pilot, type Point, type Reef } from '../network-lab/game.ts';
import { FaultLink } from './FaultLink.ts';
import type { Command, LinkStats, NetworkStats, Profile } from './protocol.ts';

const seed = 47;

const connect = (server: NetworkServer<import('../network-lab/game.ts').Helm, Reef>, profile: Profile, index: number) => {
  const [a, b] = MemoryConnection.pair();
  const up = new FaultLink(a, profile, seed + index * 2);
  const down = new FaultLink(b, profile, seed + index * 2 + 1);
  server.accept(down);
  const client = joinMission(up);

  return {
    up,
    down,
    client,
    prediction: new NetworkPrediction(client, pilot),
    boost: false,
    requested: 0,
    last: null as LinkStats['last'],
    corrections: 0,
  };
};

/** Two independently predicted clients. A separate latest-only probe avoids mixing delivery classes in the session protocol. */
export class Mission {
  private server = new NetworkServer(mission);
  private world: Reef = { divers: [], pairs: 0, charge: 0 };
  private clients: Array<ReturnType<typeof connect>> = [];
  private probe: FaultLink | undefined;
  private sink: MemoryConnection | undefined;
  private mode: NetworkStats['mode'] = 'predict';
  private profile: Profile = 'clean';
  private seq = 0;
  private high = 0;
  private late = 0;
  private time = 0;
  public targets: Point[] = [
    [265, 160],
    [735, 326],
  ];

  public constructor() {
    this.reset('clean');
  }

  public reset(profile: Profile) {
    this.close();
    this.profile = profile;
    this.time = this.seq = this.high = this.late = 0;
    this.world = { divers: [], pairs: 0, charge: 0 };
    this.server = new NetworkServer(mission);
    this.clients = [0, 1].map(i => connect(this.server, profile, i));
    const [source, sink] = MemoryConnection.pair();
    this.probe = new FaultLink(source, profile, seed + 4);
    this.sink = sink;
  }

  public close() {
    for (const p of this.clients) {
      p.prediction.close();
      p.down.close();
    }

    this.clients = [];
    this.server.close();
    this.probe?.close();
    this.probe = undefined;
    this.sink = undefined;
  }

  public command(cmd: Command, peer: number) {
    if (cmd === 'mobile' || cmd === 'clean' || cmd === 'burst') {
      this.reset(cmd);
    }

    if (cmd === 'disconnect') {
      this.close();
    }

    if (cmd === 'reconnect') {
      this.reset(this.profile);
    }

    if (cmd === 'predict' || cmd === 'interpolate' || cmd === 'snap') {
      this.mode = cmd;
    }

    const p = this.clients[peer - 1];

    if (cmd === 'boost' && p && !p.requested) {
      p.boost = true;
      const x = p.prediction.current?.[0] ?? 500;
      this.targets[peer - 1] = [x > 500 ? 150 : 850, peer === 1 ? 180 : 340];
    }
  }

  public advance(ms: number) {
    if (!this.clients.length) {
      return;
    }

    this.time += ms;

    if (Math.floor(this.time / 50) > this.seq) {
      this.probe?.send(String(++this.seq), 'latest');
    }

    this.probe?.advance(ms);

    for (let packet = this.sink?.receive(); packet; packet = this.sink?.receive()) {
      const seq = Number(packet.text);

      if (seq < this.high) {
        this.late++;
      }

      this.high = Math.max(this.high, seq);
    }

    for (const [i, p] of this.clients.entries()) {
      const { client, prediction } = p;
      p.up.advance(ms);
      p.down.advance(ms);
      const previous = client.latest;
      prediction.advance(ms, () => {
        const boost = p.boost;

        if (boost) {
          p.requested = client.sequence + 1;
          p.boost = false;
        }

        const [x, y] = this.targets[i]!;

        return { target: [Math.round(x), Math.round(y)], boost };
      });
      const next = client.latest;

      if (previous !== next && next) {
        const acknowledged = p.requested > 0 && next.acknowledged >= p.requested;

        if (prediction.correction > 0.001) {
          p.corrections++;
          p.last = [next.tick, next.acknowledged, prediction.replayed, prediction.correction, acknowledged ? p.requested : 0];
        }

        if (acknowledged) {
          p.requested = 0;
        }
      }

      p.up.advance(0);
    }

    this.server.advance(ms, (tick, players) => (this.world = authority(this.world, tick, players)));
  }

  public position(i: number): Point | undefined {
    const p = this.clients[i];

    if (!p) {
      return;
    }

    if (this.mode === 'predict') {
      return p.prediction.visible;
    }

    const latest = p.client.latest;

    if (!latest) {
      return;
    }

    const world = this.mode === 'snap' ? latest.value : p.client.sample(Math.max(0, latest.tick - 2.5), mix);

    return world?.divers.find(d => d.id === p.client.id)?.position;
  }

  public snapshot(): NetworkStats {
    return {
      profile: this.profile,
      seed,
      mode: this.mode,
      connected: this.clients.length === 2 && this.clients.every(p => p.client.state !== 'closed'),
      probes: [this.probe?.dropped ?? 0, this.probe?.duplicates ?? 0, this.late],
      peers: this.clients.map(({ client, up, down, prediction, last, corrections }) => ({
        id: client.id,
        tick: client.latest?.tick ?? 0,
        ack: client.latest?.acknowledged ?? 0,
        input: client.sequence,
        pending: prediction.pending,
        replay: prediction.replayed,
        rtt: prediction.rttMs ?? null,
        queued: up.waiting + down.waiting,
        bytes: up.bytes + down.bytes,
        retries: up.retries + down.retries,
        stalls: prediction.stalls,
        corrections,
        last,
      })),
    };
  }
}
