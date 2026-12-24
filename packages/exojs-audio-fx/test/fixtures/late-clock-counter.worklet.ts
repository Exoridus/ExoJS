/** Counts render quanta whose native clock did not advance since the previous one. */
class LateClockCounter extends AudioWorkletProcessor {
  private _previous = -1;
  private _late = 0;

  private _stopped = false;

  public constructor(options?: unknown) {
    super(options);

    this.port.onmessage = () => {
      this._stopped = true;
    };
  }

  public override process(): boolean {
    if (currentFrame === this._previous) {
      this.port.postMessage(++this._late);
    }

    this._previous = currentFrame;

    return !this._stopped;
  }
}

registerProcessor('late-clock-counter', LateClockCounter);

export {};
