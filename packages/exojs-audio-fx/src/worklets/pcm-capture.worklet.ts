interface CaptureSettings {
  channels: number;
  blockFrames: number;
  poolSize: number;
}

type CaptureCommand =
  | { type: 'state'; epoch: number; active: boolean }
  | { type: 'recycle'; slot: number; ticket: number; data: Float32Array<ArrayBuffer> }
  | { type: 'destroy' };

/** Pool storage moves between worklet and main thread. An empty pool drops new input immediately. */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly _channels: number;
  private readonly _frames: number;
  private readonly _blocks: Array<Float32Array<ArrayBuffer>>;
  private readonly _available: number[];
  private readonly _inFlight: number[];
  private _nextTicket = 0;
  private _slot = -1;
  private _active = false;
  private _destroyed = false;
  private _epoch = 0;
  private _sequence = 0;
  private _filled = 0;
  private _expectedFrame = -1;
  private _clockConfirmed = false;
  private _start = 0;
  private _dropped = 0;
  private _discontinuity = true;

  public constructor(options?: unknown) {
    super(options);
    const { channels, blockFrames, poolSize } = (options as { processorOptions: CaptureSettings }).processorOptions;
    this._channels = channels;
    this._frames = blockFrames;
    this._blocks = Array.from({ length: poolSize }, () => new Float32Array(channels * blockFrames));
    this._available = Array.from({ length: poolSize }, (_, index) => index);
    this._inFlight = Array<number>(poolSize).fill(-1);

    this.port.onmessage = event => {
      const command = event.data as CaptureCommand;

      switch (command.type) {
        case 'recycle':
          if (
            command.ticket >= 0 &&
            this._inFlight[command.slot] === command.ticket &&
            command.data.length === this._frames * this._channels
          ) {
            this._blocks[command.slot] = command.data;
            this._inFlight[command.slot] = -1;
            this._available.push(command.slot);
          }

          break;
        case 'state':
          this._active = command.active;
          this._epoch = command.epoch;
          this._sequence = 0;
          this._expectedFrame = -1;
          this._clockConfirmed = false;
          this._filled = 0;
          this._dropped = 0;
          this._discontinuity = true;
          break;
        case 'destroy':
          this._destroyed = true;
          this._blocks.length = 0;
          this._available.length = 0;
          this.port.onmessage = null;
          break;
      }
    };
  }

  public override process(inputs: Float32Array[][]): boolean {
    if (this._destroyed || !this._active) {
      return !this._destroyed;
    }

    const input = inputs[0];
    const frames = input?.[0]?.length ?? 0;

    // The browser skips the clock update while the main thread holds the graph
    // lock, so a contiguous quantum can still read an earlier frame. Only a clock
    // ahead of the rendered frames means that input is missing.
    const frame = Math.max(currentFrame, this._expectedFrame);

    this._clockConfirmed ||= currentFrame === this._expectedFrame;

    if (frames === 0 || (this._expectedFrame >= 0 && frame > this._expectedFrame)) {
      // Until the clock has matched once, the first timestamp may itself be late.
      // Restart the first block then: nothing was delivered that could be lost.
      if (this._clockConfirmed || this._sequence > 0) {
        this._dropped += this._filled + (frames === 0 ? 0 : frame - this._expectedFrame);
      }

      this._filled = 0;
      this._discontinuity = true;

      if (frames === 0) {
        return true;
      }
    }

    this._expectedFrame = frame + frames;

    let offset = 0;

    while (offset < frames) {
      if (this._slot < 0) {
        this._slot = this._available.pop() ?? -1;
      }

      if (this._slot < 0) {
        this._dropped += frames - offset;
        this._discontinuity = true;
        break;
      }

      if (this._filled === 0) {
        this._start = frame + offset;
      }

      const data = this._blocks[this._slot]!;
      const count = Math.min(frames - offset, this._frames - this._filled);

      for (let channel = 0; channel < this._channels; ++channel) {
        const source = input?.[channel];
        const dest = channel * this._frames + this._filled;

        if (!source) {
          data.fill(0, dest, dest + count);
        } else if (offset === 0 && count === source.length) {
          data.set(source, dest);
        } else {
          // A subarray here would allocate a view every time a quantum crosses a batch boundary.
          for (let i = 0; i < count; ++i) {
            data[dest + i] = source[offset + i]!;
          }
        }
      }

      this._filled += count;
      offset += count;

      if (this._filled === this._frames) {
        const ticket = this._nextTicket++;
        this._inFlight[this._slot] = ticket;
        this.port.postMessage(
          {
            type: 'data',
            data,
            slot: this._slot,
            ticket,
            startFrame: this._start,
            epoch: this._epoch,
            sequence: this._sequence++,
            droppedFrames: this._dropped,
            discontinuity: this._discontinuity,
          },
          [data.buffer],
        );
        this._slot = -1;
        this._filled = 0;
        this._dropped = 0;
        this._discontinuity = false;
      }
    }

    return true;
  }
}

registerProcessor('exojs-pcm-capture', PcmCaptureProcessor);

export {};
