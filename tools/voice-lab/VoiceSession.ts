import { AudioInput, type AudioSystem } from '@codexo/exojs/audio';
import type { types as rtc } from 'mediasoup-client';
import { VoiceLink } from './VoiceLink.ts';

export interface VoiceAdmission {
  url: string;
  /** Return null for a definitive denial, reject on temporary unavailability. */
  ticket: () => Promise<string | null>;
  iceTransportPolicy?: RTCIceTransportPolicy;
  iceServers?: RTCIceServer[];
}

/** One owner per local stream. Reconnect restores listening only. */
export class VoiceSession {
  state: 'offline' | 'connecting' | 'online' | 'reconnecting' | 'denied' = 'offline';
  capture = 'Mic off';
  link: VoiceLink | undefined;
  muted = false;
  deaf = false;
  open = false;
  held = false;
  source: 'mic' | 'test' | undefined;
  private producer: rtc.Producer | undefined;
  private input: AudioInput | undefined;
  private request: AbortController | undefined;
  private generation = 0;
  private attempts = 0;
  private retry: number | undefined;
  private admission: VoiceAdmission;
  private mixer: AudioSystem;

  constructor(admission: VoiceAdmission, mixer: AudioSystem) {
    this.admission = admission;
    this.mixer = mixer;
  }

  async join() {
    const retry = this.state === 'reconnecting';
    this.leave();
    if (!retry) this.attempts = 0;
    const epoch = this.generation;
    this.state = this.attempts ? 'reconnecting' : 'connecting';
    const lost = (code: number) => {
      if (this.generation !== epoch) return;
      this.leave();
      if (code === 4003) {
        this.state = 'denied';
        return;
      }
      if (++this.attempts <= 4) {
        this.state = 'reconnecting';
        this.retry = window.setTimeout(() => void this.join(), 250 * 2 ** this.attempts);
      }
    };
    try {
      const ticket = await this.admission.ticket();
      if (this.generation !== epoch) return;
      if (!ticket) return lost(4003);
      const link = (this.link = new VoiceLink(this.admission.url, this.mixer, lost, () => this.stop()));
      await link.connect(ticket, this.admission.iceServers ?? [], this.admission.iceTransportPolicy);
      if (this.generation !== epoch) return;
      this.state = 'online';
      this.attempts = 0;
      link.notify('deaf', this.deaf);
    } catch {
      lost(1006);
    }
  }

  get transmitting() {
    return !!this.producer && !this.muted && !this.deaf && (this.open || this.held);
  }

  configure(flags: Partial<Pick<VoiceSession, 'muted' | 'deaf' | 'held' | 'open'>>) {
    const before = this.transmitting;
    Object.assign(this, flags);
    if (flags.deaf !== undefined && this.state === 'online') this.link?.notify('deaf', this.deaf);
    if (before !== this.transmitting) this.gate();
  }

  private gate() {
    if (!this.producer || !this.input) return;
    this.input.enabled = this.transmitting;
    this.link?.notify('transmit', this.transmitting);
  }

  /** Invoke only from an explicit capture gesture. */
  microphone(deviceId: string) {
    return this.acquire('mic', signal =>
      AudioInput.open({
        signal,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      }),
    );
  }

  testSignal(make: () => AudioInput) {
    return this.acquire('test', async () => make());
  }

  private async acquire(kind: 'mic' | 'test', make: (signal: AbortSignal) => Promise<AudioInput>) {
    const link = this.link;
    if (!link || this.state !== 'online' || this.request) return;
    const request = (this.request = new AbortController());
    this.capture = kind === 'mic' ? 'Waiting for permission' : 'Starting signal';
    try {
      const input = await make(request.signal);
      if (request.signal.aborted) {
        input.destroy();
        return;
      }
      this.input = input;
      input.enabled = false;
      const track = input.stream.getAudioTracks()[0]!;
      track.onended = () => {
        if (this.input === input) {
          this.stop();
          this.capture = 'Device ended';
        }
      };
      const producer = await link.publish(track);
      if (request.signal.aborted) {
        producer.close();
        return;
      }
      this.producer = producer;
      this.source = kind;
      this.capture = kind === 'mic' ? 'Mic ready' : 'Test signal';
      this.gate();
    } catch (e) {
      if (request.signal.aborted) return;
      this.stop();
      this.capture = e instanceof DOMException && e.name === 'NotAllowedError' ? 'Mic denied' : 'Input unavailable';
    }
  }

  stop() {
    this.request?.abort();
    this.request = undefined;
    this.held = false;
    this.open = false;
    this.source = undefined;
    this.capture = 'Mic off';
    if (this.input) {
      this.input.destroy();
      this.input = undefined;
      if (this.producer) {
        this.producer.close();
        this.producer = undefined;
        this.link?.notify('unpublish');
      } else {
        // A produce request may still complete. Retire the entire transport.
        this.link?.close();
        if (this.state === 'online') void this.join();
      }
    }
  }

  leave() {
    clearTimeout(this.retry);
    this.generation++;
    this.state = 'offline';
    this.stop();
    this.link?.close();
    this.link = undefined;
  }
}
