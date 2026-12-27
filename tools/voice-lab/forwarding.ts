import type { types as rtc } from 'mediasoup';
import type { WebSocket } from 'ws';
import { eligible, type Member, type Policy, range, sameChannel, select, type VoiceAccess } from './relevance.ts';

interface Edge {
  source: rtc.Producer;
  consumer?: rtc.Consumer;
  created: number;
  ready: boolean;
}

interface Peer {
  key: string;
  socket: WebSocket;
  up?: rtc.WebRtcTransport;
  down?: rtc.WebRtcTransport;
  caps?: rtc.RtpCapabilities;
  producer?: rtc.Producer;
  deaf: boolean;
  edges: Map<string, Edge>;
}

function send(socket: WebSocket, value: unknown) {
  if (socket.bufferedAmount > 65536) socket.terminate();
  else if (socket.readyState === 1) socket.send(JSON.stringify(value));
}

/** Server owns every forwarding edge. A peer can only acknowledge its own pending Consumer. */
export class Forwarding {
  readonly peers = new Map<string, Peer>();
  added = 0;
  removed = 0;
  private router: rtc.Router;
  private access: VoiceAccess;
  private policy: Policy;

  constructor(router: rtc.Router, access: VoiceAccess, policy: Policy = sameChannel) {
    this.router = router;
    this.access = access;
    this.policy = policy;
  }

  attach(socket: WebSocket) {
    let peer: Peer | undefined;
    let pending = 0;
    let queue = Promise.resolve();
    const timeout = setTimeout(() => socket.terminate(), 4000);
    socket.once('close', () => {
      clearTimeout(timeout);
      if (peer) this.remove(peer);
    });
    socket.on('message', (bytes, binary) => {
      if (binary || ++pending > 12) return socket.terminate();
      queue = queue
        .then(async () => {
          if (socket.readyState !== 1) return;
          const { id, op, data } = JSON.parse(bytes.toString());
          if (!Number.isSafeInteger(id)) throw new Error('Bad request');
          if (!peer) {
            const key = op === 'join' && typeof data === 'string' && this.access.redeem(data);
            if (!key || !this.access.read(key) || this.access.read(key)?.hidden || this.peers.has(key)) {
              socket.close(4003, 'Denied');
              return;
            }
            clearTimeout(timeout);
            peer = { key, socket, edges: new Map(), deaf: true };
            this.peers.set(key, peer);
            send(socket, { id, data: this.router.rtpCapabilities });
            return;
          }
          if (!this.live(peer)) return socket.terminate();
          send(socket, { id, data: await this.command(peer, op, data) });
        })
        .catch(() => socket.close(4002, 'Invalid voice request'))
        .finally(() => {
          pending--;
        });
    });
  }

  private live(p: Peer) {
    return this.peers.get(p.key) === p && !!this.access.read(p.key) && p.socket.readyState === 1;
  }

  private async transport(p: Peer, direction: 'up' | 'down') {
    const t = await this.router.createWebRtcTransport({ listenInfos: [{ protocol: 'udp', ip: '127.0.0.1' }], maxIncomingBitrate: 96000 });
    if (!this.live(p)) {
      t.close();
      return;
    }
    p[direction] = t;
    t.on('dtlsstatechange', state => {
      if (state === 'closed' || state === 'failed') p.socket.terminate();
    });
    const { id, iceParameters, iceCandidates, dtlsParameters } = t;
    return { id, iceParameters, iceCandidates, dtlsParameters };
  }

  private async command(p: Peer, op: string, data: unknown) {
    switch (op) {
      case 'setup': {
        if (p.caps || !data || typeof data !== 'object') break;
        p.caps = data as rtc.RtpCapabilities;
        return { up: await this.transport(p, 'up'), down: await this.transport(p, 'down') };
      }
      case 'up':
      case 'down':
        if (!p[op]) break;
        return p[op].connect({ dtlsParameters: data as rtc.DtlsParameters });
      case 'publish': {
        if (!p.up || p.producer || !this.access.read(p.key)?.publish) break;
        const params = data as rtc.RtpParameters;
        if (params.encodings?.length !== 1 || params.codecs?.length !== 1 || params.codecs[0]?.mimeType.toLowerCase() !== 'audio/opus')
          break;
        const producer = await p.up.produce({ kind: 'audio', rtpParameters: params, paused: true });
        if (!this.live(p) || !this.access.read(p.key)?.publish) {
          producer.close();
          break;
        }
        p.producer = producer;
        return producer.id;
      }
      case 'transmit':
        if (!p.producer || typeof data !== 'boolean') break;
        if (!data) return p.producer.pause();
        if (!this.access.read(p.key)?.publish) break;
        return p.producer.resume();
      case 'unpublish':
        this.stopPublishing(p);
        return;
      case 'deaf':
        if (typeof data !== 'boolean') break;
        p.deaf = data;
        if (p.deaf) for (const key of p.edges.keys()) this.drop(p, key);
        return;
      case 'ready':
        for (const [key, edge] of p.edges) {
          if (edge.consumer && edge.consumer.id === data && !edge.ready && this.permitted(p, key, edge)) {
            edge.ready = true;
            await edge.consumer.resume();
            if (!this.permitted(p, key, edge) && p.edges.get(key) === edge) this.drop(p, key);
            return;
          }
        }
        // A late ack after revocation is harmless.
        return;
    }
    throw new Error('Unsupported request');
  }

  private permitted(p: Peer, key: string, edge: Edge) {
    const a = this.access.read(p.key);
    const b = this.access.read(key);
    return (
      a &&
      b &&
      this.live(p) &&
      !p.deaf &&
      p.edges.get(key) === edge &&
      !edge.source.closed &&
      this.peers.get(key)?.producer === edge.source &&
      eligible(a, b, range.exit, this.policy)
    );
  }

  private async add(p: Peer, key: string, source: rtc.Producer) {
    const edge: Edge = { source, ready: false, created: performance.now() };
    p.edges.set(key, edge);
    try {
      const consumer = await p.down!.consume({ producerId: source.id, rtpCapabilities: p.caps!, paused: true });
      if (!this.permitted(p, key, edge)) {
        consumer.close();
        if (p.edges.get(key) === edge) this.drop(p, key);
        return;
      }
      edge.consumer = consumer;
      this.added++;
      const { id, producerId, kind, rtpParameters } = consumer;
      send(p.socket, { op: 'add', key, data: { id, producerId, kind, rtpParameters } });
    } catch {
      if (p.edges.get(key) === edge) {
        this.drop(p, key);
        if (!source.closed) p.socket.terminate();
      }
    }
  }

  private drop(p: Peer, key: string) {
    const edge = p.edges.get(key);
    p.edges.delete(key);
    if (edge?.consumer) {
      edge.consumer.close();
      this.removed++;
      send(p.socket, { op: 'drop', key, data: edge.consumer.id });
    }
  }

  private stopPublishing(p: Peer) {
    p.producer?.close();
    delete p.producer;
    for (const other of this.peers.values()) this.drop(other, p.key);
  }

  private remove(p: Peer) {
    // A replacement may already own this application session when the old close event arrives.
    if (this.peers.get(p.key) !== p) return;
    this.peers.delete(p.key);
    this.stopPublishing(p);
    for (const key of p.edges.keys()) this.drop(p, key);
    p.up?.close();
    p.down?.close();
  }

  revoke(key: string) {
    const p = this.peers.get(key);
    if (p) {
      this.remove(p);
      p.socket.close(4003, 'Revoked');
    }
  }

  update() {
    const members: Member[] = [];
    const prior = new Map<string, Set<string>>();
    for (const p of this.peers.values()) {
      const m = this.access.read(p.key);
      if (!m || m.hidden || (!m.publish && p.producer) || p.socket.readyState !== 1) {
        this.revoke(p.key);
        continue;
      }
      members.push({ ...m, listen: m.listen && !p.deaf && !!p.down, publish: m.publish && !!p.producer });
      prior.set(p.key, new Set(p.edges.keys()));
    }
    const next = select(members, prior, this.policy);
    for (const p of this.peers.values()) {
      const wanted = next.get(p.key);
      for (const [key, edge] of p.edges) {
        if (!wanted?.has(key)) this.drop(p, key);
        else if (!edge.ready && performance.now() - edge.created > 8000) p.socket.terminate();
      }
      for (const key of wanted ?? []) {
        const source = this.peers.get(key)?.producer;
        if (source && !p.edges.has(key)) void this.add(p, key, source);
      }
    }
  }
}
