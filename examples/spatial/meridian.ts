// Three playable characters in a courtyard: movement, climbing, combat, equipment, fire light and an inspection bench.
import { Application } from '@codexo/exojs';
import { Showcase, viewSize } from '@examples/meridian';
import { startExample } from '@examples/runtime';
import { spatialBackend } from '@examples/spatial-showcase';

const [width, height] = viewSize();
const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { main: Showcase },
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'none' } },
  canvas: { width, height, mount: document.body },
});

await startExample(app, async () => {
  try {
    await app.start();
    await app.scenes.change(Showcase);
    await window.show!.enterShowcase();
  } catch (error) {
    window.failed = String(error);

    throw error;
  }
});
