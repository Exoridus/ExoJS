// #region guide:generator-worker
import { fibonacci, GENERATOR_TAG, type GeneratorReply } from './shared';

self.onmessage = (event: MessageEvent<number>): void => {
  const reply: GeneratorReply = { tag: GENERATOR_TAG, value: fibonacci(event.data) };

  self.postMessage(reply);
};
// #endregion guide:generator-worker
