import { Application, bindProperty, Observable, Scene } from '@codexo/exojs';
import { type LoadingProgress, type LoadingQueue } from '@codexo/exojs/assets';
import { Sprite, Texture } from '@codexo/exojs/rendering';
import { Button, Label, ProgressBar, Stack } from '@codexo/exojs/ui';

const shared = { logo: { type: Texture, source: 'ui/logo.png' } };
const level = {
  ...shared,
  hero: { type: Texture, source: 'characters/hero.png' },
  terrain: { type: Texture, source: 'world/terrain.png' },
};

type LevelResources = { [Key in keyof typeof level]: Texture };

class LoadedLevelScene extends Scene {
  private resources!: LevelResources;

  override async load(): Promise<void> {
    // Acquire the destination scene's own claims before the loading scene ends.
    // These identities are already resident, so there is no second decode.
    this.resources = await this.assets.load(level);
  }

  override init(): void {
    this.root.addChild(
      new Sprite(this.resources.logo).setPosition(24, 24),
      new Sprite(this.resources.terrain).setPosition(64, 240),
      new Sprite(this.resources.hero).setPosition(320, 200),
    );
    this.ui.addChild(
      <Button
        x={24}
        y={360}
        label="Load another scene"
        onClick={() => {
          void this.app.scenes.change(GroupLoadingScene).catch(error => console.error('Scene change failed', error));
        }}
      />,
    );
  }
}

// #region guide:group-loading-screen
class GroupLoadingScene extends Scene {
  private readonly status = new Observable('Load the level when you are ready.');
  private readonly busy = new Observable(false);
  private readonly progress = new Observable<LoadingProgress>({ total: 3, loaded: 0, pending: 3, failed: 0 });
  private queue: LoadingQueue<LevelResources> | null = null;

  override init(): void {
    this.ui.addChild(
      <Stack x={40} y={80} spacing={16}>
        <Label text={this.status} />
        <ProgressBar width={480} value={this.progress.map(value => value.loaded / value.total)} />
        <Label text={this.progress.map(value => `${value.loaded} ready / ${value.total} assets; ${value.failed} unsuccessful`)} />
        <Stack direction="row" spacing={12}>
          <Button
            label="Load / retry"
            ref={button =>
              bindProperty(
                button,
                'enabled',
                this.busy.map(value => !value),
              )
            }
            onClick={() => void this.loadLevel()}
          />
          <Button label="Cancel" ref={button => bindProperty(button, 'enabled', this.busy)} onClick={() => this.queue?.cancel()} />
        </Stack>
      </Stack>,
    );
  }

  private async loadLevel(): Promise<void> {
    if (this.busy.value) {
      return;
    }

    // Every attempt has a lifetime. A failed or cancelled attempt releases its
    // successful partial loads too; the application's shared logo survives.
    const attempt = this.loader.createScope({ name: 'level-preload' });
    const queue = attempt.load(level);

    const update = (value: LoadingProgress): void => {
      this.progress.value = value;
    };

    this.queue = queue;
    this.busy.value = true;
    this.status.value = 'Loading resources; transfer sizes are not known.';
    update(queue.progress);
    queue.onProgress.add(update);

    try {
      await queue;

      if (!this.lifecycleSignal.aborted) {
        this.status.value = 'Resources ready. Opening the level...';
        await this.app.scenes.change(LoadedLevelScene);
      }
    } catch (error) {
      if (!this.lifecycleSignal.aborted) {
        if (error instanceof Error && error.name === 'AbortError') {
          this.status.value = 'Cancelled. You can try again.';
        } else {
          this.status.value = 'Loading failed. Correct the asset and retry.';
          console.error('Level assets failed to load', error);
        }
      }
    } finally {
      queue.onProgress.remove(update);
      attempt.destroy();
      this.queue = null;

      if (!this.lifecycleSignal.aborted) {
        this.busy.value = false;
      }
    }
  }

  override destroy(): void {
    this.queue?.cancel();
    super.destroy();
  }
}
// #endregion guide:group-loading-screen

/** Provide the three images in public/assets, then call this from the entry module. */
export const startGroupedLoading = async (): Promise<Application> => {
  const app = new Application({
    scenes: { GroupLoadingScene, LoadedLevelScene },
    canvas: { width: 640, height: 440, mount: document.body },
    loader: { basePath: 'assets/' },
  });

  try {
    await app.assets.load(shared);
    await app.start(GroupLoadingScene);

    return app;
  } catch (error) {
    await app.destroy();

    throw error;
  }
};
