import type { types as rtc } from 'mediasoup';
import type { WebSocket } from 'ws';
import { eligible, type Member, type Policy, range, sameChannel, select, type VoiceAccess } from './relevance.ts';

interface Edge {
  source: rtc.Producer;
  consumer?: rtc.Consumer;
  created: number;
  ready: boolean;
}

export interface ForwardingOptions {
  /** Bind only on loopback by default. Supply announcedAddress behind NAT. */
  listenInfos?: rtc.TransportListenInfo[];
  maxSockets?: number;
}

interface Peer {
  room: string;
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

  private readonly sockets = new Set<WebSocket>();
  private readonly limit: number;
  private readonly listenInfos: rtc.TransportListenInfo[];
  private closed = false;

  constructor(router: rtc.Router, access: VoiceAccess, policy: Policy = sameChannel, options: ForwardingOptions = {}) {
    this.limit = options.maxSockets ?? 64;
    this.listenInfos = options.listenInfos ?? [{ protocol: 'udp', ip: '127.0.0.1' }];
    if (!Number.isSafeInteger(this.limit) || this.limit < 1 || this.limit > 4096 || !this.listenInfos.length)
      throw new RangeError('Invalid voice configuration');
    this.router = router;
    this.access = access;
    this.policy = policy;
  }

  close() {
    this.closed = true;
    for (const peer of this.peers.values()) {
      this.remove(peer);
      peer.socket.close(1012, 'Service restart');
    }
    // Let close frames reach admitted clients. The heartbeat bounds a stalled handshake.
    for (const socket of this.sockets) if (socket.readyState === 1) socket.terminate();
  }

  attach(socket: WebSocket) {
    socket.on('error', () => socket.terminate());
    if (socket.readyState !== 1) return;
    if (this.closed || this.sockets.size >= this.limit) return socket.terminate();
    this.sockets.add(socket);
    let at = performance.now(),
      credits = 60;
    let alive = true;
    const pulse = setInterval(() => {
      if (!alive || socket.readyState !== 1) socket.terminate();
      else {
        alive = false;
        socket.ping();
      }
    }, 5000);
    pulse.unref();
    socket.on('pong', () => {
      alive = true;
    });
    let peer: Peer | undefined;
    let pending = 0;
    let queue = Promise.resolve();
    const timeout = setTimeout(() => socket.terminate(), 4000);
    socket.once('close', () => {
      clearInterval(pulse);
      this.sockets.delete(socket);
      clearTimeout(timeout);
      if (peer) this.remove(peer);
    });
    socket.on('message', (bytes, binary) => {
      const now = performance.now();
      credits = Math.min(60, credits + (now - at) * 0.06) - 1;
      at = now;
      if (binary || credits < 0 || !Buffer.isBuffer(bytes) || bytes.byteLength > 16384 || ++pending > 12) return socket.terminate();
      queue = queue
        .then(async () => {
          if (this.closed || socket.readyState !== 1) return;
          const { id, op, data } = JSON.parse(bytes.toString());
          if (!Number.isSafeInteger(id)) throw new Error('Bad request');
          if (!peer) {
            const key = op === 'join' && typeof data === 'string' && this.access.redeem(data);
            const member = key ? this.access.read(key) : undefined;
            if (!key || !member || member.key !== key || !member.room || member.hidden || (!member.listen && !member.publish)) {
              socket.close(4003, 'Denied');
              return;
            }
            // Only a fresh, authorized grant may displace a half-open connection.
            // Retire the old media before installing the new owner. Never retry the displaced side.
            const previous = this.peers.get(key);
            if (previous) {
              this.remove(previous);
              previous.socket.close(4003, 'Replaced');
            }
            clearTimeout(timeout);
            peer = { key, room: member.room, socket, edges: new Map(), deaf: true };
            this.peers.set(key, peer);
            send(socket, { id, data: this.router.rtpCapabilities });
            return;
          }
          if (!this.live(peer)) {
            // A queued request may run after a room change, before the next policy update.
            // Remove by identity so an old socket can never revoke a replacement.
            this.remove(peer);
            socket.close(4003, 'Revoked');
            return;
          }
          send(socket, { id, data: await this.command(peer, op, data) });
        })
        .catch(() => socket.close(4002, 'Invalid voice request'))
        .finally(() => {
          pending--;
        });
    });
  }

  private live(p: Peer) {
    const m = this.access.read(p.key);
    return (
      this.peers.get(p.key) === p &&
      m?.key === p.key &&
      m.room === p.room &&
      !m.hidden &&
      (m.publish || m.listen) &&
      p.socket.readyState === 1
    );
  }

  private async transport(p: Peer, direction: 'up' | 'down') {
    if (!this.live(p)) return;
    const t = await this.router.createWebRtcTransport({
      listenInfos: this.listenInfos,
      enableTcp: this.listenInfos.some(info => info.protocol === 'tcp'),
      maxIncomingBitrate: 96000,
    });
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
        if (typeof data !== 'boolean') break;
        if (!this.access.read(p.key)?.publish) return this.restrictPublishing(p);
        if (!p.producer) break;
        return data ? p.producer.resume() : p.producer.pause();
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
      this.peers.get(key)?.room === b.room &&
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

  private restrictPublishing(p: Peer) {
    if (!p.producer) return;
    this.stopPublishing(p);
    send(p.socket, { op: 'stop' });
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
      if (!m || !this.live(p)) {
        this.revoke(p.key);
        continue;
      }
      if (!m.publish) this.restrictPublishing(p);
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
