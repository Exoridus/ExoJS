import { Application, type FrameBudget, type Scene } from '@codexo/exojs';
import { OffscreenPlatform } from '@codexo/exojs/platform';

// #region guide:create-worker-app
export const createWorkerApp = (surface: OffscreenCanvas) => {
  const platform = new OffscreenPlatform(surface);
  const app = new Application({
    platform,
    canvas: { element: surface, width: 800, height: 600 },
  });

  return app;
};
// #endregion guide:create-worker-app

// #region guide:queue-world
export const queueWorld = (scene: Scene, chunks: ReadonlyArray<{ place(): void }>) => {
  const buildWorld = (parts: ReadonlyArray<{ place(): void }>) =>
    function* (budget: FrameBudget): Generator<number, number> {
      let placed = 0;

      while (placed < parts.length) {
        do {
          parts[placed++]!.place();
        } while (placed < parts.length && budget.timeRemaining() > 0);

        yield placed / parts.length;
      }

      return placed;
    };

  const build = scene.coroutines.queue(buildWorld(chunks), { name: 'world' });

  build.done.then(
    placed => console.log(`Placed ${placed} chunks`),
    error => console.error(error),
  );

  return build;
};
// #endregion guide:queue-world

// #region guide:watch-frames
export const watchFrames = (application: Application) => {
  application.onFrame.add(time => {
    console.log(`Frame at ${time.toFixed(3)}s`);
  });

  application.onResize.add((width, height) => {
    console.log(`Canvas size ${width} x ${height}`);
  });
};
// #endregion guide:watch-frames
