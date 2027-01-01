import { AudioInput, type AudioSystem, getAudioContext, type InputVoice } from '@codexo/exojs/audio';
import type { types as rtc } from 'mediasoup-client';
import { type Point, range } from './relevance.ts';

interface Remote {
  consumer: rtc.Consumer;
  input: AudioInput;
  voice: InputVoice;
  analyser: AnalyserNode;
  audio: HTMLAudioElement;
}

export class VoiceLink {
  readonly tracks = new Map<string, Remote>();
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private serial = 0;
  private offers = new Map<string, string>();
  private up?: rtc.Transport;
  private down?: rtc.Transport;
  private socket: WebSocket;
  private mixer: AudioSystem;
  private deaf = true;
  private samples = new Float32Array(512);
  closed = false;

  constructor(url: string, mixer: AudioSystem, lost: (code: number) => void, stop: () => void) {
    this.mixer = mixer;
    const endpoint = new URL(url);
    if (endpoint.protocol !== 'wss:' && !(endpoint.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)))
      throw new Error('Expected secure voice signaling');
    this.socket = new WebSocket(endpoint);
    this.socket.onclose = e => {
      if (!this.closed) {
        this.close();
        lost(e.code);
      }
    };
    this.socket.onmessage = e => {
      const { id, op, key, data } = JSON.parse(e.data);
      if (op === 'add') void this.receive(key, data).catch(() => this.socket.close());
      else if (op === 'drop') this.drop(key, data);
      else if (op === 'stop' && !this.closed) stop();
      else {
        this.pending.get(id)?.resolve(data);
        this.pending.delete(id);
      }
    };
  }

  private ask<T>(op: string, data?: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.closed || this.socket.readyState !== 1 || this.pending.size >= 32 || this.socket.bufferedAmount > 65536)
        return reject(new Error('Offline'));
      const id = ++this.serial;
      const timer = setTimeout(() => {
        this.socket.close();
        reject(new Error('Timeout'));
      }, 6000);
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: e => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.socket.send(JSON.stringify({ id, op, data }));
    });
  }

  notify(op: 'deaf' | 'transmit' | 'unpublish', data?: boolean) {
    if (op === 'deaf') {
      this.deaf = !!data;
      if (data) for (const [key, id] of this.offers) this.drop(key, id);
    }
    void this.ask(op, data).catch(() => this.socket.close());
  }

  async connect(ticket: string, servers: RTCIceServer[], iceTransportPolicy: RTCIceTransportPolicy = 'all') {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Offline')), 5000);
      this.socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Offline'));
      };
    });
    const caps = await this.ask<rtc.RtpCapabilities>('join', ticket);
    const { Device } = await import('mediasoup-client');
    if (this.closed) return;
    const device = await Device.factory();
    await device.load({ routerRtpCapabilities: caps });
    const options = await this.ask<Record<'up' | 'down', rtc.TransportOptions>>('setup', device.recvRtpCapabilities);
    if (this.closed) return;
    this.up = device.createSendTransport({ ...options.up, iceServers: servers, iceTransportPolicy });
    this.down = device.createRecvTransport({ ...options.down, iceServers: servers, iceTransportPolicy });
    for (const dir of ['up', 'down'] as const) {
      const t = this[dir]!;
      t.on('connect', ({ dtlsParameters }, ok, fail) => void this.ask<void>(dir, dtlsParameters).then(ok, fail));
      t.on('connectionstatechange', state => {
        if (state === 'failed') this.socket.close();
        if (state === 'disconnected')
          setTimeout(() => {
            if (t.connectionState === 'disconnected') this.socket.close();
          }, 3000);
      });
    }
    this.up.on('produce', ({ rtpParameters }, ok, fail) => void this.ask<string>('publish', rtpParameters).then(id => ok({ id }), fail));
  }

  publish(track: MediaStreamTrack) {
    return this.up!.produce({ track, stopTracks: false, codecOptions: { opusStereo: false, opusFec: true, opusMaxAverageBitrate: 24000 } });
  }

  private async receive(key: string, options: rtc.ConsumerOptions) {
    if (this.deaf || !this.down || !options.id) return;
    this.offers.set(key, options.id);
    const consumer = await this.down.consume(options);
    if (this.closed || this.deaf || this.offers.get(key) !== consumer.id) {
      consumer.close();
      return;
    }
    const input = new AudioInput(new MediaStream([consumer.track]));
    // Keep Chromium's remote stream playout alive. Only the ExoJS bus is audible.
    const audio = new Audio();
    audio.muted = true;
    audio.srcObject = input.stream;
    void audio.play().catch(() => {});
    const voice = this.mixer.open(input, {
      position: { x: 0, y: 0 },
      distanceModel: 'linear',
      refDistance: 24,
      maxDistance: range.exit,
      volume: 0,
    });
    voice.routeTo(this.mixer.sound);
    const analyser = getAudioContext().createAnalyser();
    analyser.fftSize = this.samples.length;
    voice.output.connect(analyser);
    this.tracks.set(key, { consumer, input, voice, analyser, audio });
    await this.ask('ready', consumer.id);
  }

  place(key: string, point: Point) {
    const channel = this.tracks.get(key);
    if (!channel) return;
    channel.voice.position = point;
    if (channel.voice.volume === 0) channel.voice.volume = 0.85;
  }

  level(key: string) {
    const channel = this.tracks.get(key);
    if (!channel) return 0;
    channel.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const x of this.samples) sum += x * x;
    return Math.sqrt(sum / this.samples.length);
  }

  private drop(key: string, id: string) {
    if (this.offers.get(key) === id) this.offers.delete(key);
    const channel = this.tracks.get(key);
    if (!channel || channel.consumer.id !== id) return;
    this.tracks.delete(key);
    channel.audio.pause();
    channel.audio.srcObject = null;
    channel.voice.output.disconnect(channel.analyser);
    channel.voice.stop();
    channel.input.destroy();
    channel.consumer.close();
  }

  get receiving() {
    return this.down?.connectionState === 'connected';
  }

  get sending() {
    return this.up?.connectionState === 'connected';
  }

  async stats() {
    let rx = 0,
      tx = 0,
      rtt: number | undefined;
    for (const t of [this.up, this.down]) {
      if (!t || t.closed) continue;
      const report = await t.getStats();
      report.forEach(s => {
        if (s.type === 'inbound-rtp') rx += s.bytesReceived;
        if (s.type === 'outbound-rtp') tx += s.bytesSent;
        if (s.type === 'candidate-pair' && s.nominated && typeof s.currentRoundTripTime === 'number') rtt = s.currentRoundTripTime * 1000;
      });
    }
    return { rx, tx, rtt };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [key, id] of this.offers) this.drop(key, id);
    for (const request of this.pending.values()) request.reject(new Error('Closed'));
    this.pending.clear();
    this.socket.close();
    this.up?.close();
    this.down?.close();
  }
}
