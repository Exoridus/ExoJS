globalThis.addEventListener('message', (event: MessageEvent<ArrayBuffer>) => {
  if (typeof createImageBitmap !== 'function') {
    globalThis.postMessage({ supported: false });

    return;
  }

  void createImageBitmap(new Blob([event.data], { type: 'image/jxl' })).then(
    bitmap => {
      const width = bitmap.width;
      bitmap.close();
      globalThis.postMessage({ width });
    },
    () => {
      globalThis.postMessage({ supported: false });
    },
  );
});
