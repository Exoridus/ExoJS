const worker = globalThis as typeof globalThis & { postMessage(message: unknown): void };
worker.addEventListener('message', async event => {
  const { add } = await import('./content-helper.ts');
  worker.postMessage({ result: add(event.data.a, event.data.b) });
});
