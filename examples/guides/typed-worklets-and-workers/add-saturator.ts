// #region guide:add-saturator
import { registerAudioWorkletProcessor } from '@codexo/exojs/audio';

import { saturatorName } from './dsp';
import processorSource from './saturator.worklet.ts?worklet';

export const addSaturator = async (context: BaseAudioContext): Promise<AudioWorkletNode> => {
  await registerAudioWorkletProcessor(context, saturatorName, processorSource);

  return new AudioWorkletNode(context, saturatorName, { outputChannelCount: [1] });
};
// #endregion guide:add-saturator
