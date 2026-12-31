class ConstantStage extends AudioWorkletProcessor {
  public override process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    outputs[0]![0]!.fill(0.25);

    return true;
  }
}

registerProcessor('constant-stage', ConstantStage);
