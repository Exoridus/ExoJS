import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type LoaderScope } from '@codexo/exojs/assets';
import { AssetPack } from '@codexo/exojs/exopack';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { choice, demoPanel, startExample, toggle } from '@examples/runtime';

const width = 1280;
const contentHeight = 610;
const controls = {
  region: choice('Region', ['Amber', 'Azure'] as const, 'Amber'),
  mounted: toggle('Mounted', true),
  motion: toggle('Relay motion', true),
};
type Region = 'Amber' | 'Azure';
interface RegionDocument {
  title: string;
  width: number;
  height: number;
  palette: number[];
  cells: number[];
}
interface RelayDocument {
  label: string;
  color: number;
  radius: number;
  satellites: number;
}
interface RegionClaim {
  readonly scope: LoaderScope;
  readonly data: RegionDocument;
  readonly relay: RelayDocument;
}

// These tiny, authored schemas keep descriptors independent of the application.
const regionDocument = (raw: unknown): RegionDocument => {
  const data = raw as RegionDocument;

  if (
    data === null ||
    typeof data !== 'object' ||
    typeof data.title !== 'string' ||
    data.width !== 64 ||
    data.height !== 32 ||
    !Array.isArray(data.palette) ||
    data.palette.length !== 5 ||
    !data.palette.every(Number.isSafeInteger) ||
    !Array.isArray(data.cells) ||
    data.cells.length !== 2048 ||
    !data.cells.every(value => Number.isInteger(value) && value >= 0 && value < 5)
  ) {
    throw new Error('Invalid example region document.');
  }

  return data;
};

const relayDocument = (raw: unknown): RelayDocument => {
  const data = raw as RelayDocument;

  if (
    data === null ||
    typeof data !== 'object' ||
    typeof data.label !== 'string' ||
    !Number.isSafeInteger(data.color) ||
    data.radius !== 34 ||
    data.satellites !== 5
  ) {
    throw new Error('Invalid example relay document.');
  }

  return data;
};

const relayDescriptor = { type: 'json', source: 'shared/beacon.json', parse: relayDocument } as const;
const regionKey = (region: Region): string => `regions/${region.toLowerCase()}.json`;
const label = (text: string, x: number, y: number, size = 14, color = 0x92a6bc): Text =>
  new Text(text, { fontSize: size, fillColor: new Color(color), fontFamily: 'sans-serif' }).setPosition(x, y);
const kib = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;

class NativeExoPackScene extends Scene {
  // The checked-in filename contains the complete content hash. This explicitly
  // immutable URL remains safe on servers that emit weak development ETags.
  public readonly pack = new AssetPack(assets.packs.exopackContent.source, { source: { immutable: true } });
  public readonly regions: Record<Region, RegionClaim | null> = { Amber: null, Azure: null };
  public panel!: ReturnType<typeof demoPanel<typeof controls>>;
  public mounted = false;
  public busy = false;
  public mountBlocks = -1;
  public mountBytes = 0;
  public slice: Uint8Array<ArrayBuffer> | null = null;
  public sliceOffset = 0;
  public sliceReads = 0;
  private elapsed = 0;
  private clock = 0;
  private readonly islands = { Amber: new Graphics(), Azure: new Graphics() };
  private readonly relay = new Graphics().setPosition(640, 303);
  private readonly profile = new Graphics();
  private readonly telemetry = label('', 34, 103, 14, 0x9db7c7);
  private readonly leftState = label('', 50, 386, 13, 0xe7bd74);
  private readonly rightState = label('', 834, 386, 13, 0x80c7dc);
  private readonly relayState = label('', 528, 386, 13, 0x7ae2ce);
  private readonly streamState = label('No terrain payload has been requested.', 51, 474, 13, 0x83a0b4);
  private readonly status = label('', 34, 578, 13, 0xa6bac8);

  public override async load(): Promise<void> {
    try {
      await this.app.loader.mount(this.pack);
      this.mounted = true;
      this.mountBlocks = this.pack.stats.fetchedBlocks;
      this.mountBytes = this.pack.stats.sourceBytes;
      // Mounting reads only metadata. This is the first explicit payload load;
      // Azure, the large terrain asset and the reserved asset remain unloaded.
      await this.loadRegion('Amber');
    } catch (error) {
      this.app.loader.unmount(this.pack);
      await this.pack.close();

      throw error;
    }
  }

  public override init(): void {
    this.buildDashboard();
    this.panel = demoPanel({
      scene: this,
      title: 'NATIVE EXOPACK',
      layout: 'bar',
      hint: 'Load Azure to share the relay. Unmount while both regions are held, then release one owner. Read terrain independently in 1 KiB slices.',
      controls,
      actions: {
        'Load region': () => this.run(() => this.loadRegion(this.panel.values.region)),
        'Release region': () => this.run(() => this.releaseRegion(this.panel.values.region)),
        'Read next block': () => this.run(() => this.readSlice()),
      },
      onChange: (key, _value, values) => {
        if (key === 'mounted' && values.mounted !== this.mounted) {
          this.run(() => this.setMounted(values.mounted));
        }
      },
    });
    this.refresh();
    this.fit();
    this.track(this.app.onResize.subscribe(() => this.fit()));
    (window as Window & { __EXO_EXOPACK__?: unknown }).__EXO_EXOPACK__ = { app: this.app, scene: this };
  }

  public override update(delta: Seconds): void {
    this.elapsed += delta;
    this.clock += delta;

    if (this.panel.values.motion) {
      this.relay.rotation = this.elapsed * 0.18;
    }

    if (this.clock >= 0.25) {
      this.clock = 0;
      this.refreshCounters();
    }
  }

  public override async unload(): Promise<void> {
    this.app.loader.unmount(this.pack);
    this.releaseRegion('Amber');
    this.releaseRegion('Azure');
    delete (window as Window & { __EXO_EXOPACK__?: unknown }).__EXO_EXOPACK__;
    await this.pack.close();
  }

  public override destroy(): void {
    // Failed preparation skips unload; closing remains explicit and idempotent.
    this.app.loader.unmount(this.pack);
    void this.pack.close();
  }

  public async loadRegion(region: Region): Promise<void> {
    if (!this.mounted) {
      throw new Error('Mount the pack before acquiring a new region. Existing owners remain valid.');
    }

    if (this.regions[region] !== null) {
      return;
    }

    const scope = this.loader.createScope({ name: `region:${region.toLowerCase()}` });

    try {
      const [data, relay] = await Promise.all([
        scope.load({ type: 'json', source: regionKey(region), parse: regionDocument }),
        scope.load(relayDescriptor),
      ]);
      this.lifecycleSignal.throwIfAborted();
      this.regions[region] = { scope, data, relay };
      this.refresh();
    } catch (error) {
      scope.destroy();

      throw error;
    }
  }

  public releaseRegion(region: Region): void {
    this.regions[region]?.scope.destroy();
    this.regions[region] = null;
    this.refresh();
  }

  public async setMounted(mounted: boolean): Promise<void> {
    if (mounted) {
      await this.app.loader.mount(this.pack);
    } else {
      this.app.loader.unmount(this.pack);
    }

    this.mounted = mounted;
    this.refresh();
  }

  public async readSlice(): Promise<void> {
    // A native source can supply the same random-access contract. The reader
    // verifies only the required block; it never assembles this 64 KiB asset.
    // Start on page one: the first terrain bytes can share a physical block
    // with the tiny relay. Subsequent reads expose both new blocks and hits.
    this.sliceOffset = ((this.sliceReads + 1) % 16) * 4096 + 512;
    const before = this.pack.stats;
    this.slice = await this.pack.read('stream/terrain.bin', { offset: this.sliceOffset, length: 1024, signal: this.lifecycleSignal });
    this.sliceReads++;
    const after = this.pack.stats;
    this.streamState.text = `offset ${this.sliceOffset.toLocaleString()} / 65,536 bytes  |  returned 1,024  |  ${after.fetchedBlocks - before.fetchedBlocks} new block  |  source +${kib(after.sourceBytes - before.sourceBytes)}`;
    this.drawProfile();
    this.refreshCounters();
  }

  private run(operation: () => void | Promise<void>): void {
    if (this.busy) {
      this.panel.set('mounted', this.mounted);

      return;
    }

    this.busy = true;
    void Promise.resolve()
      .then(operation)
      .catch(error => {
        if (!this.lifecycleSignal.aborted) {
          this.panel.status(String(error), 'error');
        }
      })
      .finally(() => {
        this.busy = false;

        if (!this.lifecycleSignal.aborted) {
          this.panel.set('mounted', this.mounted);
        }
      });
  }

  private refresh(): void {
    this.drawRegion('Amber', 50, 181);
    this.drawRegion('Azure', 834, 181);
    this.drawRelay();
    this.refreshCounters();
  }

  private refreshCounters(): void {
    if (this.mountBlocks < 0) {
      return;
    }

    const stats = this.pack.stats;
    const rows = this.app.loader.inspect();
    const claims = rows.find(row => row.aliases.includes(relayDescriptor.source))?.claims ?? 0;
    const held = Number(this.regions.Amber !== null) + Number(this.regions.Azure !== null);
    this.telemetry.text = `${this.pack.count} indexed assets   /   mount: ${this.mountBlocks} payload blocks, ${kib(this.mountBytes)} metadata   /   acquired: ${stats.fetchedBlocks} blocks, ${kib(stats.sourceBytes)} source bytes`;
    this.leftState.text = this.regions.Amber === null ? 'NOT RESIDENT / no scope claims' : 'RESIDENT / Amber scope owns region + relay';
    this.rightState.text = this.regions.Azure === null ? 'NOT RESIDENT / no scope claims' : 'RESIDENT / Azure scope owns region + relay';
    this.relayState.text = `${claims} owner${claims === 1 ? '' : 's'} / ${held === 2 ? (this.regions.Amber?.relay === this.regions.Azure?.relay ? 'one shared object' : 'identity mismatch') : held === 1 ? 'one shared object' : 'released'}`;
    this.status.text = `${this.mounted ? 'MOUNTED' : 'UNMOUNTED'}  /  ${held} resident region${held === 1 ? '' : 's'}  /  ${kib(stats.decodedBytes)} verified block cache  /  unused/reserved.bin has no resource claim`;
  }

  private drawRegion(region: Region, x: number, y: number): void {
    const graphics = this.islands[region];
    const claim = this.regions[region];
    graphics.clear();
    graphics.lineWidth = 0;

    if (claim === null) {
      graphics.lineWidth = 1;
      graphics.lineColor = new Color(0x263e50);

      for (let at = 0; at <= 64; at += 4) {
        graphics.drawLine(x + at * 6, y, x + at * 6, y + 192);
      }

      for (let at = 0; at <= 32; at += 4) {
        graphics.drawLine(x, y + at * 6, x + 384, y + at * 6);
      }

      return;
    }

    const colors = claim.data.palette.map(value => new Color(value));

    for (let i = 0; i < claim.data.cells.length; i++) {
      graphics.fillColor = colors[claim.data.cells[i]];
      graphics.drawRectangle(x + (i % 64) * 6, y + Math.floor(i / 64) * 6, 6, 6);
    }

    graphics.fillColor = new Color(claim.relay.color);
    graphics.drawCircle(x + 192, y + 96, 7);
    graphics.lineWidth = 1;
    graphics.lineColor = new Color(0xd7ffed);
    graphics.drawLine(x + 180, y + 96, x + 204, y + 96).drawLine(x + 192, y + 84, x + 192, y + 108);
  }

  private drawRelay(): void {
    this.relay.clear();
    const data = this.regions.Amber?.relay ?? this.regions.Azure?.relay;
    this.relay.lineWidth = 1;
    this.relay.lineColor = new Color(data?.color ?? 0x314654, 0.8);
    this.relay.fillColor = new Color(0x12262e);
    this.relay.drawCircle(0, 0, 68).drawCircle(0, 0, data?.radius ?? 34);

    if (data === undefined) {
      return;
    }

    this.relay.fillColor = new Color(data.color);
    this.relay.drawCircle(0, 0, 10);

    for (let i = 0; i < data.satellites; i++) {
      const angle = (i / data.satellites) * Math.PI * 2;
      const x = Math.cos(angle) * 68;
      const y = Math.sin(angle) * 68;
      this.relay.drawLine(0, 0, x, y).drawCircle(x, y, 4);
    }
  }

  private drawProfile(): void {
    this.profile.clear();

    if (this.slice === null) {
      return;
    }

    this.profile.lineWidth = 0;

    for (let i = 0; i < 128; i++) {
      const value = this.slice[i * 8];
      this.profile.fillColor = new Color(i % 16 === 0 ? 0x75dfcf : 0x367787);
      this.profile.drawRectangle(52 + i * 9.15, 560 - value * 0.24, 7, value * 0.24);
    }
  }

  private fit(): void {
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const available = Math.max(1, viewport.contentHeight * viewport.scale);
    const zoom = Math.min(this.app.width / width, available / contentHeight);
    this.app.rendering.view.setCenter(width / 2, contentHeight / 2 + (this.app.height - available) / (2 * zoom)).setZoom(zoom);
  }

  private buildDashboard(): void {
    const surface = new Graphics();
    surface.lineWidth = 1;
    surface.lineColor = new Color(0x29414e);
    surface.fillColor = new Color(0x101f2a);
    surface.drawRoundedRectangle(34, 140, 416, 276, 10).drawRoundedRectangle(818, 140, 428, 276, 10);
    surface.fillColor = new Color(0x10232b);
    surface.drawRoundedRectangle(476, 140, 316, 276, 10);
    surface.fillColor = new Color(0x101e29);
    surface.drawRoundedRectangle(34, 433, 1212, 134, 10);
    surface.lineColor = new Color(0x4c827d);
    surface.drawLine(450, 303, 568, 303).drawLine(712, 303, 818, 303);
    this.root.addChild(surface);
    this.root.addChild(label('EXO / CONTENT OBSERVATORY', 35, 22, 11, 0x7594a6));
    this.root.addChild(label('One pack. Only the content you request.', 33, 48, 30, 0xe3edf4));
    this.root.addChild(label('AMBER ARCHIPELAGO', 50, 155, 12, 0xe6bc72));
    this.root.addChild(label('AZURE HIGHLANDS', 834, 155, 12, 0x7fc8de));
    this.root.addChild(label('SHARED RELAY', 571, 158, 12, 0x78dfcc));
    this.root.addChild(label('One logical resource; independent owners', 509, 190, 12, 0x8aa9b5));
    this.root.addChild(label('PARTIAL TERRAIN STREAM', 50, 449, 12, 0x9edbcf));
    this.root.addChild(this.islands.Amber, this.islands.Azure, this.relay, this.profile);
    this.root.addChild(this.telemetry, this.leftState, this.rightState, this.relayState, this.streamState, this.status);
  }
}

const app = new Application({
  scenes: { NativeExoPackScene },
  canvas: { width, height: 820, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x0b1720),
});

await startExample(app, () => app.start(NativeExoPackScene));
