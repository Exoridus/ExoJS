import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AssetCache, AssetCacheMissError, ConnectivityPolicyResolver, IndexedDbStore } from '@codexo/exojs/assets';
import { type RenderingContext, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { demoPanel, toggle } from '@examples/runtime';

const cache = new AssetCache({
  stores: new IndexedDbStore('exojs-playground-offline-demo'),
  policy: new ConnectivityPolicyResolver(),
});

const warmAsset = assets.atlases.genericInputPrompts;
const coldAsset = assets.atlases.keyboardMouseInputPrompts;

class CachedAssetsScene extends Scene {
  private readonly result = this.track(
    new Text('Choose Warm to cache the generic prompts.', { fillColor: Color.white, align: 'center' }),
  ).setAnchor(0.5);
  private panel!: ReturnType<typeof demoPanel>;
  private busy = false;
  private warmed = false;
  private lastWidth = 0;

  override init(): void {
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls: { offline: toggle('Offline policy', false) },
      actions: {
        Warm: () => {
          if (!this.warmed) {
            void this.run('Warm', () => this.app.loader.cacheSource(warmAsset));
          } else {
            void this.run('Clear', () => cache.clear());
          }
        },
        'Load generic': () => {
          void this.request(warmAsset, 'Generic prompts');
        },
        'Load keyboard': () => {
          void this.request(coldAsset, 'Keyboard prompts');
        },
      },
      onChange: (key, value) => {
        if (key === 'offline') {
          this.app.connectivity.mode = value ? 'offline' : 'online';
        }
      },
    });
  }

  private async run(action: 'Warm' | 'Clear', task: () => Promise<unknown>): Promise<void> {
    if (this.busy) {
      return;
    }

    this.busy = true;
    this.result.text = `${action} in progress...`;

    try {
      await task();
      this.warmed = action === 'Warm';
      this.panel.actions.Warm!.label = this.warmed ? 'Clear cache' : 'Warm';
      this.result.text =
        action === 'Warm' ? 'Source stored without making an asset resident.' : 'Cache cleared. Retry while offline to see a miss.';
    } catch (error) {
      this.result.text = `${action} failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busy = false;
    }
  }

  private async request(asset: typeof warmAsset, name: string): Promise<void> {
    if (this.busy) {
      return;
    }

    this.busy = true;
    this.result.text = `Loading ${name}...`;
    const scope = this.loader.createScope({ name: `request:${name}` });

    try {
      await scope.load(asset);
      this.result.text = `${name}: loaded under ${this.app.connectivity.mode} policy.`;
    } catch (error) {
      this.result.text =
        error instanceof AssetCacheMissError
          ? `${name}: cache miss, no network request.`
          : `${name}: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      scope.destroy();
      this.busy = false;
    }
  }

  override draw(context: RenderingContext): void {
    const { width, contentHeight, scale } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.result.style.fontSize = Math.min(24, width / 22) * scale;

    if (this.lastWidth !== width) {
      this.lastWidth = width;
      this.result.layout = { maxWidth: (width - 32) * scale };
    }

    this.result.setPosition(this.app.width / 2, (contentHeight / 2) * scale);
    context.render(this.result);
  }

  override destroy(): void {
    this.app.connectivity.mode = 'auto';
    this.panel?.dispose();
    cache.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { CachedAssetsScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(12, 20, 32),
  loader: { cache },
});

await app.start(CachedAssetsScene);
