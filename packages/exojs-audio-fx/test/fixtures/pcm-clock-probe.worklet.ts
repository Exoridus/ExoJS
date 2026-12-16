const register = globalThis.registerProcessor;

// Diagnostic control only: observe the real callback clock before delegating
// unmodified inputs to the production capture processor. Never repair timestamps.
globalThis.registerProcessor = (name, Processor) => {
  globalThis.registerProcessor = register;
  register(
    `${name}-clock-probe`,
    class extends Processor {
      private _expectedFrame = -1;
      private _reported = 0;
      private _active = false;
      private _ready = false;

      public constructor(options?: unknown) {
        super(options);
        const receive = this.port.onmessage;

        this.port.onmessage = event => {
          const command = event.data as { type: string; active?: boolean };

          if (command.type === 'state') {
            this._active = command.active === true;
            this._expectedFrame = -1;
          } else if (command.type === 'destroy') {
            this._active = false;
          }

          receive?.call(this.port, event);
        };
      }

      public override process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
        const frames = inputs[0]?.[0]?.length ?? 0;

        // Establish that the render thread has received the graph connection
        // before the test starts its observation epoch.
        if (!this._ready && frames > 0) {
          this._ready = true;
          this.port.postMessage({ type: 'test-ready' });
        }

        if (this._active && this._reported < 16 && (frames === 0 || (this._expectedFrame >= 0 && currentFrame !== this._expectedFrame))) {
          this._reported++;
          this.port.postMessage({ type: 'test-clock', currentFrame, currentTime, expectedFrame: this._expectedFrame, frames });
        }

        if (this._active && frames > 0) {
          this._expectedFrame = currentFrame + frames;
        }

        return super.process(inputs, outputs, parameters);
      }
    },
  );
};

export {};
