// #region guide:run-generator
import { InlineWorker } from '@codexo/exojs';

import workerSource from './generator.worker.ts?worker';
import type { GeneratorReply } from './shared';

export const startGenerator = (): (() => void) => {
  const generator = new InlineWorker(workerSource, { name: 'generator' });

  generator.worker.onmessage = (event: MessageEvent<GeneratorReply>): void => {
    console.log(event.data.value);
  };

  generator.worker.onerror = event => console.error(event.message);
  generator.postMessage(30);

  return () => generator.destroy();
};
// #endregion guide:run-generator
