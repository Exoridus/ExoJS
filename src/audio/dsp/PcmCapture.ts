import { getAudioContext } from '#audio/audioContext';
import { registerAudioWorkletProcessor } from '#audio/worklet/registerWorklet';
import { Signal } from '#core/Signal';
import type { Seconds } from '#core/units';

import { AudioTap, type AudioTapSource } from './AudioTap';
import { ReadyGate } from './ReadyGate';
import captureSource from './worklets/pcmCapture.worklet.ts?worklet';

/** Borrowed source in the shared audio graph. Null disconnects the capture tap. */
export type PcmCaptureSource = AudioTapSource;

/** Tracks capture initialization, readiness and active recording separately from failure and destruction. */
export type PcmCaptureState = 'loading' | 'idle' | 'capturing' | 'failed' | 'destroyed';

/** Selects the capture source and channel count. Block size is measured in sample frames and pool size bounds the available blocks. */
export interface PcmCaptureOptions {
  source?: PcmCaptureSource;
  /** Discrete channel planes. Missing channels are zero-filled, excess channels are ignored. Defaults to mono. */
  channels?: 1 | 2;
  /** Frames per delivery, an integer from 256 through 65536. Defaults to 2048. */
  blockFrames?: number;
  /** Number of transferable blocks, an integer from 1 through 16. Defaults to 4. */
  poolSize?: number;
}

/** One full block of contiguous graph samples. Copy any samples needed after synchronous onData dispatch. */
export interface PcmCaptureBlock {
  /** Borrowed Float32 channel planes, each with exactly frames samples at the graph rate. */
  readonly channels: readonly Float32Array[];
  readonly frames: number;
  readonly sampleRate: number;
  /** Absolute frame of the block's first sample in the shared AudioContext. */
  readonly startFrame: number;
  /** startFrame / sampleRate, in seconds on the graph clock. */
  readonly contextTime: Seconds;
  /** Generation of the capture controls. */
  readonly epoch: number;
  /** Zero-based delivery index within this epoch. */
  readonly sequence: number;
  /** Known discarded or missing graph frames since the previous block in this epoch. */
  readonly droppedFrames: number;
  /** True for the first block in an epoch and immediately after an input or transport gap. */
  readonly discontinuity: boolean;
}

type CapturePacket = Pick<PcmCaptureBlock, 'startFrame' | 'epoch' | 'sequence' | 'droppedFrames' | 'discontinuity'> & {
  data: Float32Array<ArrayBuffer>;
  slot: number;
  ticket: number;
};

const workletName = 'exojs-pcm-capture';

/**
 * Captures a parallel tap as bounded planar PCM. Await ready and call start to
 * begin. A slow listener loses frames when the fixed buffer pool is exhausted.
 * Capture borrows its source and adds no route to the audio destination.
 */
export class PcmCapture {
  public readonly onData = new Signal<[PcmCaptureBlock]>();
  public readonly onError = new Signal<[Error]>();
  public readonly channels: 1 | 2;
  public readonly blockFrames: number;
  public readonly poolSize: number;

  private readonly _ready = new ReadyGate('PcmCapture was destroyed before becoming ready.');
  private readonly _tap = new AudioTap();
  private readonly _context: AudioContext;
  private _source: PcmCaptureSource;
  private _state: PcmCaptureState = 'loading';
  private _epoch = 0;
  private _node: AudioWorkletNode | null = null;

  public constructor(options: PcmCaptureOptions = {}) {
    this.channels = options.channels ?? 1;
    this.blockFrames = options.blockFrames ?? 2048;
    this.poolSize = options.poolSize ?? 4;

    if (this.channels !== 1 && this.channels !== 2) {
      throw new RangeError('PcmCapture channels must be 1 or 2.');
    }

    if (!Number.isInteger(this.blockFrames) || this.blockFrames < 256 || this.blockFrames > 65536) {
      throw new RangeError('PcmCapture blockFrames must be an integer from 256 through 65536.');
    }

    if (!Number.isInteger(this.poolSize) || this.poolSize < 1 || this.poolSize > 16) {
      throw new RangeError('PcmCapture poolSize must be an integer from 1 through 16.');
    }

    this._source = options.source ?? null;
    this._context = getAudioContext();
    this._context.addEventListener?.('statechange', this._onContextState);

    if (this._context.state === 'closed') {
      this._onContextState();
    } else {
      void this._load();
    }
  }

  /** Resolves once the node exists, rejects on setup failure or early destruction. */
  public get ready(): Promise<void> {
    return this._ready.promise;
  }

  public get state(): PcmCaptureState {
    return this._state;
  }

  public get epoch(): number {
    return this._epoch;
  }

  public get source(): PcmCaptureSource {
    return this._source;
  }

  public set source(value: PcmCaptureSource) {
    if (this._state === 'destroyed' || this._state === 'failed' || this._source === value) {
      return;
    }

    if (this._state === 'capturing') {
      if (value === null) {
        this._tap.destroy();
      } else {
        this._connect(value);
      }
    }

    this._source = value;
    this.reset();
  }

  /** Starts a new epoch. Returns false unless idle and ready. */
  public start(): boolean {
    if (this._state !== 'idle') {
      return false;
    }

    if (this._source !== null) {
      this._connect(this._source);
    }

    this._state = 'capturing';
    this.reset();

    return true;
  }

  /** Immediately suppresses queued delivery and discards any incomplete block. */
  public stop(): void {
    if (this._state === 'capturing') {
      this._tap.destroy();
      this._state = 'idle';
      this.reset();
    }
  }

  /** Starts a new epoch after a seek or other discontinuity, preserving the capture state. */
  public reset(): void {
    if (this._state !== 'destroyed' && this._state !== 'failed') {
      ++this._epoch;
      this._node?.port.postMessage({
        type: 'state',
        epoch: this._epoch,
        active: this._state === 'capturing' && this._source !== null,
        // A newly connected worklet can still see the clock from before the graph edit.
        earliestFrame: Math.round(this._context.currentTime * this._context.sampleRate),
      });
    }
  }

  public destroy(): void {
    if (this._state !== 'destroyed') {
      this._state = 'destroyed';
      this._ready.abort();
      this._dispose();
      this.onData.destroy();
      this.onError.destroy();
    }
  }

  private _connect(source: PcmCaptureSource): void {
    if (this._tap.source === null) {
      this._tap.attach(this._node!, this._context);
    }

    this._tap.source = source;
  }

  private async _load(): Promise<void> {
    try {
      await registerAudioWorkletProcessor(this._context, workletName, captureSource);

      if (this._state !== 'loading') {
        return;
      }

      const node = new AudioWorkletNode(this._context, workletName, {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: this.channels,
        channelCountMode: 'clamped-max',
        channelInterpretation: 'discrete',
        processorOptions: { channels: this.channels, blockFrames: this.blockFrames, poolSize: this.poolSize },
      });
      this._node = node;
      node.port.onmessage = (event: MessageEvent<CapturePacket>) => this._receive(node, event.data);
      node.onprocessorerror = () => this._fail(new Error('PcmCapture audio processor failed.'));
      this._state = 'idle';
      this._ready.resolve();
    } catch (error) {
      this._fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private _receive(node: AudioWorkletNode, packet: CapturePacket): void {
    const { data, startFrame, epoch, sequence, droppedFrames, discontinuity } = packet;

    try {
      if (this._state === 'capturing' && this._epoch === epoch) {
        const frames = this.blockFrames;
        const sampleRate = this._context.sampleRate;
        const channels = [data.subarray(0, frames)];

        if (this.channels === 2) {
          channels.push(data.subarray(frames));
        }

        this.onData.dispatch({
          channels,
          frames,
          sampleRate,
          startFrame,
          contextTime: (startFrame / sampleRate) as Seconds,
          epoch,
          sequence,
          droppedFrames,
          discontinuity,
        });
      }
    } finally {
      // Return stale blocks too: credits belong to the node, not to an epoch.
      node.port.postMessage({ type: 'recycle', slot: packet.slot, ticket: packet.ticket, data }, [data.buffer]);
    }
  }

  private readonly _onContextState = (): void => {
    if (this._context.state === 'closed') {
      this._fail(new Error('PcmCapture audio context closed.'));
    } else if (this._state === 'capturing') {
      // Graph time can freeze across a physical interruption, hiding the gap from the worklet.
      this.reset();
    }
  };

  private _fail(error: Error): void {
    if (this._state !== 'destroyed' && this._state !== 'failed') {
      this._state = 'failed';
      this._ready.fail(error);
      this._dispose();
      this.onError.dispatch(error);
    }
  }

  private _dispose(): void {
    this._context.removeEventListener?.('statechange', this._onContextState);
    this._source = null;
    this._tap.destroy();

    if (this._node !== null) {
      this._node.port.onmessage = null;
      this._node.onprocessorerror = null;
      this._node.port.postMessage({ type: 'destroy' });
      this._node.port.close?.();
      this._node.disconnect();
      this._node = null;
    }
  }
}
