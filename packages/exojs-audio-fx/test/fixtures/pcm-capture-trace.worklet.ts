interface TraceEvent {
  /** `late`: the clock lags behind the rendered frames. `gap`: it is ahead of them. */
  kind: 'late' | 'gap' | 'empty' | 'pool';
  currentFrame: number;
  currentTime: number;
  expectedFrame: number;
  inputFrames: number;
  freeBlocks: number;
  filledFrames: number;
}

// Test-only read access to the capture processor's existing storage. No
// timestamps, samples, buffer credits or capture state are modified.
interface CaptureStorage {
  _available: number[];
  _filled: number;
  _slot: number;
  _frames: number;
}

const register = globalThis.registerProcessor;

globalThis.registerProcessor = (name, Processor) => {
  globalThis.registerProcessor = register;
  register(
    name,
    class extends Processor {
      #active = false;
      #expectedFrame = -1;
      #observedInput = false;
      #startupEmptyQuanta = 0;
      #reported = 0;
      #sentProbe = false;
      #pending: TraceEvent[] = [];

      public constructor(options?: unknown) {
        super(options);
        const receive = this.port.onmessage;
        const post = this.port.postMessage.bind(this.port);

        this.port.onmessage = event => {
          const command = event.data as { type: string; active?: boolean; earliestFrame?: number };

          if (command.type === 'state') {
            this.#active = command.active === true;
            this.#expectedFrame = Math.max(this.#expectedFrame, command.earliestFrame ?? -1);
            this.#observedInput = false;
            this.#startupEmptyQuanta = 0;
            this.#sentProbe = false;
            this.#pending = [];
          } else if (command.type === 'destroy') {
            this.#active = false;
          }

          receive?.call(this.port, event);
        };

        this.port.postMessage = (message, transfer) => {
          // Piggyback on the original packet. PcmCapture ignores these extra
          // test-only fields and continues to recycle the original transfer.
          if (!this.#sentProbe || this.#pending.length > 0) {
            post(
              {
                ...(message as object),
                testClockProbe: true,
                testStartupEmptyQuanta: this.#startupEmptyQuanta,
                testClockDiagnostics: this.#pending,
              },
              transfer,
            );
            this.#sentProbe = true;
            this.#pending = [];
          } else {
            post(message, transfer);
          }
        };
      }

      public override process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
        const inputFrames = inputs[0]?.[0]?.length ?? 0;

        // The state message can arrive one or more quanta before the render thread applies the input connection.
        if (this.#active && inputFrames === 0 && !this.#observedInput) {
          this.#startupEmptyQuanta++;
        } else if (this.#active) {
          const storage = this as unknown as CaptureStorage;
          const freeBlocks = storage._available.length;
          const filledFrames = storage._filled;
          const capacity = freeBlocks * storage._frames + (storage._slot < 0 ? 0 : storage._frames - filledFrames);
          const ahead = this.#expectedFrame >= 0 ? currentFrame - this.#expectedFrame : 0;
          const kind =
            inputFrames === 0
              ? 'empty'
              : this.#observedInput && ahead > 0
                ? 'gap'
                : inputFrames > capacity
                  ? 'pool'
                  : ahead < 0
                    ? 'late'
                    : null;

          if (kind !== null && this.#reported < 16) {
            this.#reported++;
            this.#pending.push({
              kind,
              currentFrame,
              currentTime,
              expectedFrame: this.#expectedFrame,
              inputFrames,
              freeBlocks,
              filledFrames,
            });
          }
        }

        if (!this.#active || inputFrames > 0) {
          this.#observedInput = this.#active;
          this.#expectedFrame = Math.max(currentFrame, this.#expectedFrame) + inputFrames;
        }

        return super.process(inputs, outputs, parameters);
      }
    },
  );
};

export {};
