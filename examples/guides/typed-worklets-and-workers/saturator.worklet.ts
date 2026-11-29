// #region guide:saturator-worklet
import { saturate, saturatorName } from './dsp';

declare abstract class AudioWorkletProcessor {
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

class SaturatorProcessor extends AudioWorkletProcessor {
  public override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];

    if (output) {
      for (let index = 0; index < output.length; index++) {
        output[index] = saturate(input?.[index] ?? 0, 4);
      }
    }

    return input !== undefined;
  }
}

registerProcessor(saturatorName, SaturatorProcessor);
// #endregion guide:saturator-worklet
