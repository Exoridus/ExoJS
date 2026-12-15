declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare const registerProcessor: (name: string, processor: typeof AudioWorkletProcessor) => void;

class DesktopAudioProbe extends AudioWorkletProcessor {
  private reported = false;

  public process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    for (const output of outputs) {
      for (const channel of output) {
        channel.fill(0);
      }
    }

    if (!this.reported) {
      this.port.postMessage({ processed: true });
      this.reported = true;
    }

    return true;
  }
}

registerProcessor('exo-desktop-probe', DesktopAudioProbe);
