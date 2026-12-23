/** Counts render quanta whose native clock did not advance since the previous one. */
class LateClockCounter extends AudioWorkletProcessor {
  private _previous = -1;
  private _late = 0;

  public override process(): boolean {
    if (currentFrame === this._previous) {
      this.port.postMessage(++this._late);
    }

    this._previous = currentFrame;

    return true;
  }
}

registerProcessor('late-clock-counter', LateClockCounter);

export {};
