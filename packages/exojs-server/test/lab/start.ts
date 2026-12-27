import { setTimeout as delay } from 'node:timers/promises';

import { serve } from './serve.ts';

const lab = await serve(Number(process.env.PORT ?? 8794), !process.argv.includes('--ws'));
console.log(`Open ${lab.origin} and ${lab.origin}/board in two tabs. Append ?ws for WebSocket.`);

const stop = async () => {
  lab.host.drain();
  await delay(500);
  await lab.stop();
};

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
