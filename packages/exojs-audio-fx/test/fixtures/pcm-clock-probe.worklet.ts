const register = globalThis.registerProcessor;

// Diagnostic control only: observe the real callback clock before delegating
// unmodified inputs to the production capture processor. Never repair timestamps.
globalThis.registerProcessor = (name, Processor) => {
  globalThis.registerProcessor = register;
  register(
    `${name}-clock-probe`,
    class extends Processor {
      #expectedFrame = -1;
      #confirmed = false;
      #reported = 0;
      #active = false;
      #ready = false;

      public constructor(options?: unknown) {
        super(options);
        const receive = this.port.onmessage;

        this.port.onmessage = event => {
          const command = event.data as { type: string; active?: boolean };

          if (command.type === 'state') {
            this.#active = command.active === true;
            this.#expectedFrame = -1;
            this.#confirmed = false;
          } else if (command.type === 'destroy') {
            this.#active = false;
          }

          receive?.call(this.port, event);
        };
      }

      public override process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
        const frames = inputs[0]?.[0]?.length ?? 0;

        // Establish that the render thread has received the graph connection
        // before the test starts its observation epoch.
        if (!this.#ready && frames > 0) {
          this.#ready = true;
          this.port.postMessage({ type: 'test-ready' });
        }

        const ahead = this.#expectedFrame >= 0 ? currentFrame - this.#expectedFrame : 0;
        this.#confirmed ||= this.#expectedFrame >= 0 && ahead === 0;
        const kind = frames === 0 ? 'empty' : ahead < 0 ? 'late' : ahead > 0 && this.#confirmed ? 'gap' : null;

        if (this.#active && this.#reported < 16 && kind !== null) {
          this.#reported++;
          this.port.postMessage({ type: 'test-clock', kind, currentFrame, currentTime, expectedFrame: this.#expectedFrame, frames });
        }

        if (this.#active && frames > 0) {
          this.#expectedFrame = Math.max(currentFrame, this.#expectedFrame) + frames;
        }

        return super.process(inputs, outputs, parameters);
      }
    },
  );
};

export {};
