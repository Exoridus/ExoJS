import { Application, Color, ManualCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type LoaderScope } from '@codexo/exojs/assets';
import { type Music, type Sound, type Voice } from '@codexo/exojs/audio';
import { AudioAnalyser } from '@codexo/exojs/audio/dsp';
import { ldtkExtension, LdtkMap } from '@codexo/exojs/ldtk';
import { type Rectangle } from '@codexo/exojs/math';
import {
  AnimatedSprite,
  BitmapText,
  type BmFont,
  Graphics,
  type RenderingContext,
  type RenderNode,
  ScaleModes,
  Sprite,
  Spritesheet,
  type SpritesheetData,
  Text,
  Texture,
  View,
} from '@codexo/exojs/rendering';
import { tiledExtension, TiledTileMapAssetType } from '@codexo/exojs/tiled';
import { type TileMap, TileMapNode, TileMapObjectKind } from '@codexo/exojs/tilemap';
import { assets } from '@codexo/exojs-assets';
import { choice, type DemoControlSpec, domDemoPanel as demoPanel, slider, toggle, unitsPerCssPixel } from '@examples/runtime';

import { catalogMediaUrl } from '../shared/asset-browser/media.js';
import { openEffect, openGate, openSpatial } from '../shared/asset-browser/previews.js';
import { browserStyle } from '../shared/asset-browser/style.js';

// An asset browser for the standard demo catalog. It is an ordinary scene:
//
//   - The list is derived from `assets`; nothing
//     is fetched until an entry is selected.
//   - Every selection loads into a child `LoaderScope` of the scene. Selecting
//     something else destroys that scope, which cancels a load still in flight
//     and frees what it held - unless another scope holds the same asset.
//   - Each selection carries a generation number. A load that settles after a
//     newer selection is discarded before it can show, play or log anything.
//   - Nothing plays on selection. Play goes through `app.audio.onUnlock`, which
//     waits for the browser's autoplay gesture and is cancelled on switch.
//   - "Code" turns the current preview settings into a complete scene.

const STAGE = { width: window.innerWidth, height: window.innerHeight };
const PREVIEW = { x: 0, y: 0, width: STAGE.width, height: STAGE.height };
const PREVIEW_CENTER = { x: PREVIEW.x + PREVIEW.width / 2, y: PREVIEW.height / 2 };
const FONT = '"Segoe UI", system-ui, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';
const MANIFEST_URL = import.meta.resolve('@codexo/exojs-assets/manifest.json');

type Group = 'Effects' | 'Materials' | 'Models' | 'Textures' | 'Spritesheets' | 'Maps' | 'Audio' | 'Video' | 'Fonts' | 'Data';
type Kind =
  | 'gate'
  | 'material'
  | 'model'
  | 'effect'
  | 'binary'
  | 'texture'
  | 'svg'
  | 'spritesheet'
  | 'tiled'
  | 'ldtk'
  | 'sound'
  | 'music'
  | 'video'
  | 'font'
  | 'bmFont'
  | 'data';

interface BrowserItem {
  readonly id: string;
  readonly name: string;
  readonly group: Group;
  readonly kind: Kind;
  readonly key: string;
  /** The atlas JSON of a spritesheet; `key` is its image. */
  readonly atlasKey?: string;
}

/** The fields of the package's `manifest.json` this browser reads. */
interface Credit {
  readonly title: string;
  readonly author: string;
  readonly license: string;
  readonly source: string;
  readonly licenseUrl: string;
  readonly note?: string;
  readonly attribution?: string;
}

interface DemoManifest {
  readonly provenance: Readonly<Record<string, Credit>>;
  readonly files: ReadonlyArray<{ path: string; bytes: number; provenance: string }>;
  readonly entries: ReadonlyArray<{
    readonly key: string;
    readonly category: string;
    readonly format: string;
    readonly provenance: string;
    readonly transitive?: readonly string[];
    readonly preview?: string;
    readonly description?: string;
    readonly bytes: number;
    readonly path: string;
    readonly media?: {
      readonly sourceBytes?: number;
      readonly container?: string;
      readonly durationSeconds?: number;
      readonly dynamicRange?: string;
      readonly video?: {
        codec?: string;
        profile?: string;
        width?: number;
        height?: number;
        frameRate?: string;
        pixelFormat?: string;
        bitDepth?: number;
      };
      readonly audio?: { codec?: string; sampleRate?: number; channels?: number };
    };
  }>;
}

type Category = keyof typeof assets;
type Descriptor = { [C in Category]: (typeof assets)[C][keyof (typeof assets)[C]] }[Category];

const GROUP_OF: Record<Category, Group> = {
  textures: 'Textures',
  atlases: 'Spritesheets',
  animations: 'Spritesheets',
  tilemaps: 'Maps',
  sounds: 'Audio',
  music: 'Audio',
  videos: 'Video',
  fonts: 'Fonts',
  models: 'Models',
  effects: 'Effects',
  packs: 'Data',
};

const descriptors = new Map<string, Descriptor>(
  Object.entries(assets as Readonly<Record<Category, Readonly<Record<string, Descriptor>>>>).flatMap(([category, entries]) =>
    Object.entries(entries).map(([key, descriptor]) => [`${category}.${key}`, descriptor] as const),
  ),
);
const GROUP_ORDER: readonly Group[] = [
  'Effects',
  'Materials',
  'Models',
  'Textures',
  'Spritesheets',
  'Maps',
  'Audio',
  'Video',
  'Fonts',
  'Data',
];
const GROUP_GLYPH: Record<Kind, string> = {
  gate: 'Shader',
  effect: 'VFX',
  model: 'glTF',
  material: 'PBR',
  binary: 'Binary',
  texture: 'Image',
  svg: 'SVG',
  spritesheet: 'ATL',
  tiled: 'MAP',
  ldtk: 'MAP',
  sound: 'SND',
  music: 'MUS',
  video: 'VID',
  font: 'TTF',
  bmFont: 'FNT',
  data: '{ }',
};

const humanize = (key: string): string => {
  const words = key
    .replace(/^(sound|music|font)(?=[A-Z])/, '')
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
};

const kindOf = (descriptor: Descriptor, category: string): Kind => {
  if (category === 'effects' && descriptor.source.endsWith('.vfx.json')) {
    return 'effect';
  }

  if (category === 'models' && /\.gl(?:b|tf)$/i.test(descriptor.source)) {
    return 'model';
  }

  if (descriptor.type === 'binary') {
    return 'binary';
  }

  switch (descriptor.type) {
    case 'texture':
    case 'svg':
    case 'sound':
    case 'music':
    case 'video':
    case 'font':
    case 'bmFont':
      return descriptor.type as Kind;
    case 'json':
      if (category !== 'tilemaps') {
        return 'data';
      }

      return descriptor.source.endsWith('.ldtk') ? 'ldtk' : 'tiled';
    default:
      return 'data';
  }
};

/** An atlas JSON and its image are separate descriptors named `<name>Atlas` and `<name>Image`; the browser lists them as one spritesheet. */
const buildItems = (): BrowserItem[] => {
  const items: BrowserItem[] = [];

  for (const [reference, descriptor] of descriptors) {
    const [category, key] = reference.split('.') as [Category, string];
    const base = key.replace(/Image$/, '');
    const atlas = base === 'cinder' ? 'animations.cinderAtlas' : `atlases.${base}`;

    if (category === 'textures' && base !== key && descriptors.has(atlas)) {
      items.push({ id: base, name: humanize(base), group: 'Spritesheets', kind: 'spritesheet', key: reference, atlasKey: atlas });
      continue;
    }

    if ((category === 'atlases' && descriptors.has(`textures.${key}Image`)) || reference === 'animations.cinderAtlas') {
      continue;
    }

    if (reference === 'packs.nightGate' || reference === 'packs.alloy') {
      const gate = reference === 'packs.nightGate';
      items.unshift({
        id: reference,
        key: reference,
        name: gate ? 'Night gate' : 'Alloy plates',
        group: gate ? 'Effects' : 'Materials',
        kind: gate ? 'gate' : 'material',
      });
      continue;
    }

    const kind = kindOf(descriptor, category);

    items.push({
      id: reference,
      name: humanize(key),
      group: kind === 'data' || kind === 'binary' ? 'Data' : GROUP_OF[category],
      kind,
      key: reference,
    });
  }

  return items;
};

const ITEMS = buildItems();
const GROUPS = GROUP_ORDER.filter(group => ITEMS.some(item => item.group === group));

const fileName = (source: string): string => decodeURIComponent(source.slice(source.lastIndexOf('/') + 1));
const formatBytes = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const formatSeconds = (value: number): string => (Number.isFinite(value) ? `${value.toFixed(2)} s` : 'unknown');
const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

/** What the scene hands a preview: the selection's own scope and a way to ask whether it is still the current one. */
export interface PreviewContext {
  readonly area: typeof PREVIEW;
  readonly signal: AbortSignal;
  readonly source: string;
  readonly program: typeof program;
  readonly scene: AssetBrowserScene;
  readonly item: BrowserItem;
  readonly scope: LoaderScope;
  readonly manifest: DemoManifest['entries'][number] | undefined;
  isCurrent(): boolean;
}

/** What the scene asks of a preview once its assets are loaded. */
export interface Preview {
  prepare?(context: RenderingContext): void;
  /** Content drawn through the pan-and-zoom camera; its top-left is the world origin. */
  readonly world: RenderNode[];
  /** Content drawn in canvas pixels above the world. */
  readonly overlay: RenderNode[];
  /** The size of the world content, for fitting it into view; `null` when nothing pans. */
  readonly bounds: { readonly width: number; readonly height: number } | null;
  /** Canvas space reserved below world content for preview overlays. */
  readonly bottomInset?: number;
  readonly facts: ReadonlyArray<readonly [string, string]>;
  /** Mounts the controls. Runs only for the current selection, after every load settled. */
  mount(panel: PanelHost): void;
  update?(delta: Seconds): void;
  resize?(): void;
  /** A tap on the world content, in world coordinates. */
  tap?(x: number, y: number): void;
  /** Dynamic values that can diverge from their controls during playback. */
  preset?(): Readonly<Record<string, number>>;
  snippet(): string;
  /** Loads the raw JSON behind the preview, for the Data view. */
  data?(): Promise<unknown>;
  /** Stops playback and destroys what the preview created; loaded assets belong to the scope. */
  dispose(): void;
}

/** Mounts a preview's control panel inside the inspector column. */
type PanelHost = <const C extends Record<string, DemoControlSpec>>(
  options: Parameters<typeof demoPanel<C>>[0],
) => ReturnType<typeof demoPanel<C>>;

class AssetBrowserScene extends Scene {
  private readonly theme = document.createElement('style');
  private readonly license = document.createElement('select');
  private readonly credit = document.createElement('div');
  private readonly actions = document.createElement('div');
  private readonly status = document.createElement('div');
  private readonly toolbar = document.createElement('div');
  private readonly availability = document.createElement('div');
  private readonly detail = document.createElement('details');
  private readonly sourceDownload = document.createElement('button');
  private credits: DemoManifest['provenance'] = {};
  private files: DemoManifest['files'] = [];
  private request: AbortController | null = null;
  private sourceText = '';
  private codeRevision = 0;
  private priorFocus: HTMLElement | null = null;
  private readonly sidebar = document.createElement('nav');
  private readonly search = document.createElement('input');
  private readonly tabs = document.createElement('div');
  private readonly list = document.createElement('ul');
  private readonly inspector = document.createElement('aside');
  private readonly transport = document.createElement('div');
  private readonly navigation = document.createElement('span');
  private readonly zoomReadout = document.createElement('output');
  private readonly heading = document.createElement('h2');
  private readonly facts = document.createElement('dl');
  private readonly panelSlot = document.createElement('div');
  private readonly resident = document.createElement('details');
  private readonly codePanel = document.createElement('section');
  private readonly codeTitle = document.createElement('strong');
  private readonly code = document.createElement('pre');
  private readonly buttons = new Map<string, HTMLButtonElement>();

  private readonly view = new View(STAGE.width / 2, STAGE.height / 2, STAGE.width, STAGE.height);
  private readonly frame = new Graphics();
  private readonly message = new Text('', { fontSize: 22, fillColor: new Color(200, 214, 236), align: 'center' });
  private backdrop = new Color(32, 37, 50);

  private group: Group = GROUPS[0]!;
  private selected: BrowserItem | null = null;
  private generation = 0;
  private scope: LoaderScope | null = null;
  private preview: Preview | null = null;
  private panel: { dispose(): void } | null = null;
  private manifest = new Map<string, DemoManifest['entries'][number]>();
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private zoomTarget: ((zoom: number) => void) | null = null;
  private destroyed = false;

  override async load(): Promise<void> {
    // The package's manifest carries byte sizes and media metadata. It is
    // optional here: without it the inspector only shows what loading tells.
    try {
      const manifest = await this.loader.load({ type: 'json', source: MANIFEST_URL, parse: (raw: unknown) => raw as DemoManifest });

      this.credits = manifest.provenance;
      this.files = manifest.files;
      this.manifest = new Map(manifest.entries.map(entry => [`${entry.category}.${entry.key}`, entry]));
    } catch (error) {
      console.warn('The asset manifest is unavailable; sizes and media details are hidden.', error);
    }
  }

  override init(): void {
    this.theme.textContent = browserStyle;
    document.head.append(this.theme);
    this.mountSidebar();
    this.mountInspector();
    this.mountCodePanel();
    this.mountTransport();
    this.mountToolbar();
    window.addEventListener('keydown', this.keydown);
    window.addEventListener('pointerdown', this.outside);
    window.addEventListener('resize', this.resize);
    window.addEventListener('wheel', this.focusPreviewOnWheel, { capture: true, passive: true });
    this.resize();
    this.message.setAnchor(0.5).setPosition(PREVIEW_CENTER.x, PREVIEW_CENTER.y);
    this.app.input.onPointerDown.add(this.onPointerDown);
    this.app.input.onPointerMove.add(this.onPointerMove);
    this.app.input.onPointerUp.add(this.onPointerUp);
    this.app.input.onMouseWheel.add(this.onWheel);
    const requested = new URLSearchParams(window.location.search).get('asset');
    const initial =
      ITEMS.find(item => item.id === requested || item.key === requested || item.atlasKey === requested) ??
      ITEMS.find(item => item.kind === 'gate')!;
    this.showGroup(initial.group);
    // A paired spritesheet can be opened through either catalog descriptor. Keep that valid link intact.
    const linkKey = requested === initial.key || requested === initial.atlasKey ? requested : initial.id;
    void this.select(initial, linkKey);

    if (requested && requested !== initial.id && requested !== initial.key && requested !== initial.atlasKey) {
      this.availability.textContent = 'Unknown asset. Showing Night gate.';
    }
  }

  // --- Selection ------------------------------------------------------------

  async select(item: BrowserItem, linkKey = item.id): Promise<void> {
    const generation = ++this.generation;

    this.closePreview();
    this.selected = item;

    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'exo-asset-selection', key: linkKey }, window.location.origin);
    }

    this.markSelection();
    this.renderFacts(item, []);
    this.status.textContent = `Loading ${item.name}…`;
    this.status.dataset.state = 'loading';
    this.request = new window.AbortController();
    this.drag = null;
    this.inspector.scrollTop = 0;

    const scope = this.loader.createScope({ name: `preview:${item.id}` });
    const started = performance.now();

    this.scope = scope;

    const context: PreviewContext = {
      scene: this,
      area: PREVIEW,
      signal: this.request.signal,
      source: descriptors.get(item.key)!.source,
      program: (imports, body) => program(imports, body),
      item,
      scope,
      manifest: this.manifest.get(item.key),
      isCurrent: () => generation === this.generation && !this.destroyed,
    };

    try {
      const preview = await openPreview(context);

      // A newer selection destroyed this scope already; what the preview built
      // is dropped without ever being shown.
      if (!context.isCurrent()) {
        preview.dispose();

        return;
      }

      this.preview = preview;
      this.status.textContent = '';
      this.status.dataset.state = 'ready';
      this.renderFacts(item, preview.facts);
      this.mountPanel(preview);
      this.fit();
      this.renderResident();
      console.info(`Loaded ${item.name} (${item.kind}) in ${Math.round(performance.now() - started)} ms`);
    } catch (error) {
      if (!context.isCurrent() || isAbort(error)) {
        return;
      }

      this.closePreview();
      this.renderFacts(item, []);
      const retry = document.createElement('button');
      retry.textContent = 'Retry';
      retry.onclick = () => void this.select(item, linkKey);
      this.status.dataset.state = 'error';
      this.status.replaceChildren(`Could not load ${item.name}. Check the file or browser support. `, retry);
      this.renderResident();
      console.error(`Failed to load ${item.name}:`, error);
    }
  }

  private closePreview(): void {
    this.request?.abort();
    this.request = null;
    this.hideCode();
    this.panel?.dispose();
    this.panelSlot.replaceChildren();
    this.panel = null;
    this.zoomTarget = null;

    for (const control of [...this.transport.children]) {
      if (control !== this.navigation) {
        control.remove();
      }
    }

    this.backdrop = new Color(23, 28, 36);

    try {
      this.preview?.dispose();
    } finally {
      this.preview = null;
      // Destroying the scope cancels a load that is still running and releases
      // this selection's claims; assets another scope holds stay resident.
      this.scope?.destroy();
      this.scope = null;
    }
  }

  private mountPanel(preview: Preview): void {
    const host: PanelHost = options => {
      const panel = demoPanel({ ...options, corner: 'top-right' });

      Object.assign(panel.element.style, {
        position: 'static',
        maxWidth: 'none',
        minWidth: '0',
        padding: '10px',
        boxShadow: 'none',
        margin: '0',
      });

      // The shared panel is sized for a canvas corner; in this column the
      // sliders give way so every readout stays visible.
      for (const input of panel.element.querySelectorAll('input')) {
        input.style.minWidth = '0';
      }

      panel.element.classList.add('ab-fields');
      this.panelSlot.replaceChildren(panel.element);
      this.panel = panel;

      for (const label of ['Position', 'Volume']) {
        const input = panel.element.querySelector(`input[aria-label="${label}"]`);
        const row = input?.parentElement;

        if (row) {
          Object.assign(row.style, { flex: '1 1 150px', minWidth: '130px', margin: '0' });
          this.transport.insertBefore(row, this.navigation);
        }
      }

      for (const button of panel.element.querySelectorAll('button')) {
        if (['Play', 'Pause', 'Stop'].includes(button.textContent ?? '')) {
          Object.assign(button.style, { width: 'auto', margin: '0' });
          this.transport.insertBefore(button, this.navigation);
        }
      }

      this.addTransportActions();

      if (this.selected && ['gate', 'effect', 'model', 'material'].includes(this.selected.kind)) {
        const key = this.selected.key;
        const save = document.createElement('button');
        save.textContent = 'Save preset';
        save.onclick = () =>
          this.openCodePanel('Preset', JSON.stringify({ asset: key, controls: { ...panel.values, ...preview.preset?.() } }, null, 2));
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.hidden = true;
        const load = document.createElement('button');
        load.textContent = 'Import';
        load.onclick = () => input.click();

        input.onchange = async () => {
          const file = input.files?.[0];
          input.value = '';

          if (!file) {
            return;
          }

          try {
            if (file.size > 16384) {
              throw new Error('Preset too large');
            }

            const data = JSON.parse(await file.text()) as { asset?: unknown; controls?: Record<string, unknown> };

            if (this.panel !== panel) {
              return;
            }

            const values = data.controls;

            if (data.asset !== key || !values) {
              throw new Error('Wrong asset');
            }

            const edits = Object.entries(options.controls);

            for (const [name, spec] of edits) {
              const value = values[name];

              if (
                spec.kind === 'toggle'
                  ? typeof value !== 'boolean'
                  : spec.kind === 'choice'
                    ? typeof value !== 'string' || !spec.options.includes(value)
                    : typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max
              ) {
                throw new Error('Invalid parameter');
              }
            }

            for (const [name] of edits) {
              panel.set(name, values[name] as never);
            }

            panel.status('Preset applied', 'success');
          } catch {
            if (this.panel === panel) {
              panel.status('Choose a valid preset for this asset.', 'error');
            }
          }
        };

        this.actions.append(save, load, input);
      }

      return panel;
    };

    preview.mount(host);
  }

  bindZoom(target: ((zoom: number) => void) | null): void {
    this.zoomTarget = target;
  }

  setZoom(zoom: number, anchor = PREVIEW_CENTER): void {
    const before = this.view.screenToWorld(anchor.x, anchor.y, STAGE.width, STAGE.height);
    this.view.setZoom(zoom);
    const after = this.view.screenToWorld(anchor.x, anchor.y, STAGE.width, STAGE.height);
    this.view.setCenter(this.view.center.x + before.x - after.x, this.view.center.y + before.y - after.y);
    this.zoomTarget?.(zoom);
    this.updateZoomReadout();
  }

  private updateZoomReadout(): void {
    const scale = 1 / unitsPerCssPixel(this.app, this.app.canvas as HTMLCanvasElement);
    this.zoomReadout.value = `${Math.round(this.view.zoomLevel * scale * 100)}%`;
  }

  private mountTransport(): void {
    this.transport.className = 'ab-bar';
    this.transport.setAttribute('role', 'group');
    this.transport.setAttribute('aria-label', 'Preview controls');
    this.navigation.className = 'ab-step';

    for (const [label, direction] of [
      ['Previous', -1],
      ['Next', 1],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      Object.assign(button.style, chipStyle(false));
      button.addEventListener('click', () => this.stepAsset(direction));
      this.navigation.append(button);
    }

    this.transport.append(this.navigation);
    this.status.setAttribute('role', 'status');
    this.status.className = 'ab-status';
    document.body.append(this.status);
    document.body.append(this.transport);
  }

  private addTransportActions(): void {
    const actions: Record<string, () => void> = {
      ...(this.preview?.bounds
        ? { Fit: () => this.fit(), '1:1': () => this.setZoom(unitsPerCssPixel(this.app, this.app.canvas as HTMLCanvasElement)) }
        : {}),
    };

    for (const [label, run] of Object.entries(actions)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      Object.assign(button.style, chipStyle(false));
      button.addEventListener('click', run);
      this.transport.append(button);
    }

    if (this.selected?.kind === 'gate') {
      const hint = document.createElement('span');
      hint.className = 'ab-hint';
      hint.textContent = 'Tap the gate to pulse';
      this.transport.append(hint);
    }

    if (this.preview?.bounds) {
      this.transport.append(this.zoomReadout);
    }

    this.updateZoomReadout();
  }

  private stepAsset(direction: number): void {
    const items = this.visibleItems();
    const index = items.findIndex(item => item.id === this.selected?.id);
    const next = items[(index + direction + items.length) % items.length];

    if (next) {
      void this.select(next);
    }
  }

  private readonly resize = (): void => {
    const oldX = PREVIEW_CENTER.x;
    const oldY = PREVIEW_CENTER.y;
    const center = this.view.screenToWorld(oldX, oldY, STAGE.width, STAGE.height);
    const canvas = this.app.canvas as HTMLCanvasElement;
    const compact = window.innerWidth < 1040;
    STAGE.width = PREVIEW.width = Math.max(1, window.innerWidth - (compact ? 0 : this.sidebar.offsetWidth + this.inspector.offsetWidth));
    STAGE.height = PREVIEW.height = Math.max(1, window.innerHeight - this.transport.offsetHeight);
    Object.assign(canvas.style, {
      position: 'fixed',
      left: `${compact ? 0 : this.sidebar.offsetWidth}px`,
      top: '0',
      width: `${STAGE.width}px`,
      height: `${STAGE.height}px`,
    });
    PREVIEW_CENTER.x = PREVIEW.x + PREVIEW.width / 2;
    PREVIEW_CENTER.y = PREVIEW.height / 2;
    this.app.resize(STAGE.width, STAGE.height);
    this.view.width = STAGE.width;
    this.view.height = STAGE.height;
    this.lookAt(center.x, center.y);

    if (this.preview?.resize) {
      this.preview.resize();
    } else {
      for (const node of this.preview?.overlay ?? []) {
        node.setPosition(node.x + PREVIEW_CENTER.x - oldX, node.y + PREVIEW_CENTER.y - oldY);
      }
    }

    if (this.preview?.bounds) {
      this.fit();
    }

    this.message.setPosition(PREVIEW_CENTER.x, PREVIEW_CENTER.y);
    this.updateZoomReadout();
  };

  /** Puts world point (x, y) at the centre of the preview area. */
  lookAt(x: number, y: number): void {
    const zoom = this.view.zoomLevel;

    this.view.setCenter(x - (PREVIEW_CENTER.x - STAGE.width / 2) / zoom, y - (PREVIEW_CENTER.y - STAGE.height / 2) / zoom);
  }

  fit(): void {
    const bounds = this.preview?.bounds;

    if (!bounds) {
      this.view.setZoom(1);
      this.lookAt(0, 0);

      return;
    }

    const bottomInset = Math.min(this.preview?.bottomInset ?? 0, PREVIEW.height * 0.75);
    const zoom = Math.min(8, (PREVIEW.width * 0.9) / bounds.width, ((PREVIEW.height - bottomInset) * 0.82) / bounds.height);

    this.view.setZoom(zoom);
    this.lookAt(bounds.width / 2, bounds.height / 2 + bottomInset / (2 * zoom));
    this.zoomTarget?.(zoom);
    this.updateZoomReadout();
  }

  setBackdrop(color: Color): void {
    this.backdrop = color;
  }

  // --- Pointer: drag pans, wheel zooms, tap hits ----------------------------

  private readonly onPointerDown = (_pointer: unknown, x: number, y: number): void => {
    if (x >= PREVIEW.x && x <= PREVIEW.x + PREVIEW.width && y >= 0 && y <= PREVIEW.height) {
      this.drag = { x, y, moved: false };
    }
  };

  private readonly onPointerMove = (_pointer: unknown, x: number, y: number): void => {
    if (!this.drag || !this.preview?.bounds) {
      return;
    }

    const dx = x - this.drag.x;
    const dy = y - this.drag.y;

    if (this.drag.moved || Math.hypot(dx, dy) > 4) {
      const zoom = this.view.zoomLevel;

      this.view.setCenter(this.view.center.x - dx / zoom, this.view.center.y - dy / zoom);
      this.drag = { x, y, moved: true };
    }
  };

  private readonly onPointerUp = (_pointer: unknown, x: number, y: number): void => {
    const drag = this.drag;

    this.drag = null;

    if (drag && !drag.moved && this.preview?.tap) {
      // The four-argument form maps through the viewport at any zoom level;
      // the stage's design size stands in for the canvas size.
      const point = this.view.screenToWorld(x, y, STAGE.width, STAGE.height);

      this.preview.tap(point.x, point.y);
    }
  };

  private readonly focusPreviewOnWheel = (event: WheelEvent): void => {
    if (event.target === this.app.canvas) {
      (this.app.canvas as HTMLCanvasElement).focus({ preventScroll: true });
    }
  };

  private readonly onWheel = (_deltaX: number, deltaY: number): void => {
    if (!this.preview?.bounds) {
      return;
    }

    const point = this.app.input.getPrimaryPointerPosition();

    if (!point || point.x < PREVIEW.x || point.x > PREVIEW.x + PREVIEW.width || point.y > PREVIEW.height) {
      return;
    }

    const zoom = Math.min(32, Math.max(0.05, this.view.zoomLevel * Math.exp(-deltaY * 0.0015)));
    this.setZoom(zoom, point);
  };

  // --- Frame ----------------------------------------------------------------

  override update(delta: Seconds): void {
    this.preview?.update?.(delta);
  }

  override draw(context: RenderingContext): void {
    context.clear(this.backdrop);

    this.preview?.prepare?.(context);

    for (const node of this.preview?.world ?? []) {
      context.render(node, { view: this.view });
    }

    for (const node of this.preview?.overlay ?? []) {
      context.render(node, { view: context.screenView });
    }

    if (this.message.text) {
      context.render(this.message, { view: context.screenView });
    }
  }

  override destroy(): void {
    this.destroyed = true;
    this.generation += 1;
    this.closePreview();
    this.app.input.onPointerDown.remove(this.onPointerDown);
    this.app.input.onPointerMove.remove(this.onPointerMove);
    this.app.input.onPointerUp.remove(this.onPointerUp);
    this.app.input.onMouseWheel.remove(this.onWheel);
    window.removeEventListener('keydown', this.keydown);
    window.removeEventListener('pointerdown', this.outside);
    this.theme.remove();
    this.status.remove();
    this.toolbar.remove();
    this.sidebar.remove();
    this.inspector.remove();
    this.transport.remove();
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('wheel', this.focusPreviewOnWheel, true);
    this.codePanel.remove();
    this.frame.destroy();
    this.message.destroy();
    this.view.destroy();
    super.destroy();
  }

  openSource(title: string, text: string): void {
    this.openCodePanel(title, text);
  }

  private mountToolbar(): void {
    this.toolbar.className = 'ab-mobile';

    for (const [name, target] of [
      ['Library', this.sidebar],
      ['Inspect', this.inspector],
    ] as const) {
      const button = document.createElement('button');
      button.textContent = name;
      button.setAttribute('aria-expanded', 'false');
      button.onclick = () => this.drawer(target.classList.contains('open') ? null : target);
      this.toolbar.append(button);
    }

    document.body.append(this.toolbar);
  }

  private drawer(target: HTMLElement | null): void {
    for (const [i, panel] of [this.sidebar, this.inspector].entries()) {
      const open = target === panel && window.innerWidth < 1040;
      const returnFocus = panel.classList.contains('open') && panel.contains(document.activeElement);
      panel.classList.toggle('open', open);
      const button = this.toolbar.children[i] as HTMLButtonElement | undefined;
      button?.setAttribute('aria-expanded', String(open));

      if (open) {
        panel.querySelector<HTMLElement>('input,a,button')?.focus();
      } else if (returnFocus) {
        button?.focus();
      }
    }
  }

  private readonly keydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (this.codePanel.style.display === 'flex') {
        this.hideCode();
      } else {
        this.drawer(null);
      }
    }

    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault();
      this.drawer(this.sidebar);
      this.search.focus();
    }
  };
  private readonly outside = (event: PointerEvent): void => {
    if (
      event.target instanceof Node &&
      ![this.toolbar, this.sidebar, this.inspector, this.codePanel].some(el => el.contains(event.target as Node))
    ) {
      this.drawer(null);
    }
  };

  // --- Sidebar --------------------------------------------------------------

  private mountSidebar(): void {
    this.sidebar.className = 'ab-side';
    this.sidebar.setAttribute('aria-label', 'Demo assets');

    this.search.type = 'search';
    this.search.placeholder = `Search ${ITEMS.length} assets`;
    this.search.setAttribute('aria-label', 'Search assets');
    this.search.autocomplete = 'off';
    this.search.addEventListener('input', () => this.renderList());

    this.tabs.className = 'ab-types';
    this.tabs.setAttribute('role', 'group');
    this.tabs.setAttribute('aria-label', 'Asset types');

    for (const group of GROUPS) {
      const button = document.createElement('button');

      button.type = 'button';
      button.textContent = `${group} ${ITEMS.filter(item => item.group === group).length}`;
      button.dataset.group = group;
      Object.assign(button.style, chipStyle(false));
      button.addEventListener('click', () => {
        this.showGroup(group);
        const first = this.visibleItems()[0];

        if (first && first.group !== this.selected?.group) {
          void this.select(first);
        }
      });
      this.tabs.append(button);
    }

    Object.assign(this.list.style, { flex: '1 1 auto', overflowY: 'auto', listStyle: 'none', margin: '0', padding: '0' });
    this.list.setAttribute('aria-label', 'Assets');
    this.list.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return;
      }

      event.preventDefault();
      const visible = this.visibleItems();
      const index = visible.findIndex(item => item === this.selected);
      const next = visible[(index + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length];

      if (next) {
        void this.select(next);
        this.buttons.get(next.id)?.focus();
      }
    });

    this.license.setAttribute('aria-label', 'Filter by license');
    this.license.add(new Option('All licenses', ''));

    for (const id of [...new Set(Object.values(this.credits).map(record => record.license))].sort()) {
      this.license.add(new Option(id, id));
    }

    this.license.onchange = () => this.renderList();
    const header = document.createElement('h2');
    header.textContent = 'Library';
    const count = document.createElement('small');
    count.textContent = String(ITEMS.length);
    header.append(count);
    this.availability.setAttribute('role', 'status');
    this.sidebar.append(header, this.search, this.license, this.tabs, this.availability, this.list);
    document.body.append(this.sidebar);
  }

  private showGroup(group: Group): void {
    this.group = group;
    this.search.value = '';

    for (const button of this.tabs.querySelectorAll('button')) {
      button.style.cssText = '';
      button.setAttribute('aria-pressed', String(button.dataset.group === group));
    }

    this.renderList();
  }

  private visibleItems(): BrowserItem[] {
    const query = this.search.value.trim().toLowerCase();

    return ITEMS.filter(item => {
      if (!query && item.group !== this.group) {
        return false;
      }

      const entry = this.manifest.get(item.key);
      const credit = entry && this.credits[entry.provenance];

      if (this.license.value && this.license.value !== credit?.license) {
        return false;
      }

      return (
        !query ||
        [
          item.name,
          item.key,
          item.id,
          item.group,
          item.kind,
          item.atlasKey,
          entry?.path,
          credit?.license,
          credit?.author,
          credit?.title,
          entry?.description,
        ]
          .join(' ')
          .toLowerCase()
          .includes(query)
      );
    });
  }

  private renderList(): void {
    const visible = this.visibleItems();
    this.availability.textContent = visible.length ? '' : 'No matches. Try another name or license.';

    for (const tab of this.tabs.querySelectorAll('button')) {
      tab.setAttribute('aria-pressed', String(!this.search.value && tab.dataset.group === this.group));
    }

    this.buttons.clear();
    this.list.replaceChildren(
      ...visible.map(item => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        const glyph = document.createElement('span');
        const label = document.createElement('span');

        button.type = 'button';
        button.dataset.asset = item.id;
        glyph.textContent = GROUP_GLYPH[item.kind];
        glyph.setAttribute('aria-hidden', 'true');
        const entry = this.manifest.get(item.key);
        const previewKey = entry?.preview ? item.key : item.atlasKey;
        const previewEntry = previewKey ? this.manifest.get(previewKey) : undefined;
        glyph.className = 'ab-thumb';
        const thumbnail =
          previewKey && previewEntry?.preview
            ? catalogMediaUrl(descriptors.get(previewKey)!.source, previewEntry.path, previewEntry.preview)
            : entry && entry.bytes < 24000 && item.kind === 'texture' && entry.format !== 'ktx2'
              ? descriptors.get(item.key)?.source
              : undefined;

        if (thumbnail) {
          const image = document.createElement('img');
          image.loading = 'lazy';
          image.alt = '';
          image.src = thumbnail;
          image.onerror = () => glyph.replaceChildren(GROUP_GLYPH[item.kind]);
          glyph.replaceChildren(image);
        }

        label.textContent = item.name;
        const meta = document.createElement('small');
        meta.textContent = entry ? `${entry.format.toUpperCase()}  ·  ${formatBytes(entry.bytes)}` : item.group;
        label.append(meta);
        button.append(glyph, label);
        button.addEventListener('click', () => {
          void this.select(item);
          this.drawer(null);
        });
        this.buttons.set(item.id, button);
        row.append(button);

        return row;
      }),
    );
    this.markSelection();
  }

  private markSelection(): void {
    for (const [id, button] of this.buttons) {
      const current = id === this.selected?.id;

      button.setAttribute('aria-current', String(current));

      if (current) {
        button.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  // --- Inspector ------------------------------------------------------------

  private mountInspector(): void {
    this.inspector.className = 'ab-inspector';
    this.inspector.setAttribute('aria-label', 'Selected asset');
    this.actions.className = 'ab-actions';
    this.credit.className = 'ab-credit';
    const summary = document.createElement('summary');
    summary.textContent = 'File details';
    this.detail.append(summary, this.facts);
    this.detail.open = true;
    this.inspector.append(this.heading, this.actions, this.panelSlot, this.detail, this.credit, this.resident);
    document.body.append(this.inspector);
  }

  private renderFacts(item: BrowserItem, facts: ReadonlyArray<readonly [string, string]>): void {
    const manifest = this.manifest.get(item.key);
    const rows: Array<readonly [string, string]> = [
      ['Asset', `assets.${item.key}`],
      ['File', fileName(descriptors.get(item.key)!.source).replace(/\.[a-f0-9]{64}\./, '.')],
      ...(manifest?.media?.sourceBytes ? [['Input', formatBytes(manifest.media.sourceBytes)] as const] : []),
      ...(manifest
        ? [['Size', formatBytes(manifest.bytes + (item.atlasKey ? (this.manifest.get(item.atlasKey)?.bytes ?? 0) : 0))] as const]
        : []),
      ...facts,
    ];

    this.heading.textContent = item.name;
    this.credit.replaceChildren();
    this.actions.replaceChildren();
    const download = document.createElement('a');
    download.href = descriptors.get(item.key)!.source;
    download.download = fileName(download.href);
    download.textContent = item.atlasKey ? 'Image' : 'Download';
    this.actions.append(download);

    if (item.atlasKey) {
      const atlas = document.createElement('a');
      atlas.href = descriptors.get(item.atlasKey)!.source;
      atlas.download = fileName(atlas.href);
      atlas.textContent = 'Atlas';
      this.actions.append(atlas);
    }

    const record = manifest && this.credits[manifest.provenance];

    if (record) {
      const author = document.createElement('p');
      author.textContent = record.author;
      const origin = document.createElement('a');
      origin.textContent = record.title;
      const license = document.createElement('a');
      license.textContent = record.license;

      for (const [a, url] of [
        [origin, record.source],
        [license, record.licenseUrl],
      ] as const) {
        if (/^https?:\/\//.test(url)) {
          a.href = url;
        }

        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }

      this.credit.append(license, author, origin);
      const paths = new Set(manifest.transitive);
      const sceneEffect = item.kind === 'gate' ? this.manifest.get('effects.ionDrift') : undefined;

      if (sceneEffect) {
        paths.add(sceneEffect.path);

        for (const dependency of sceneEffect.transitive ?? []) {
          paths.add(dependency);
        }
      }

      const deps = this.files.filter(file => paths.has(file.path));

      if (deps.length) {
        rows.push([sceneEffect ? 'Scene files' : 'Linked files', `${deps.length} · ${formatBytes(deps.reduce((n, f) => n + f.bytes, 0))}`]);
      }

      if (deps.length) {
        const links = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = sceneEffect ? 'Download scene companions' : 'Download linked files';
        links.append(summary);

        for (const file of deps) {
          const a = document.createElement('a');
          a.textContent = file.path;
          a.href = catalogMediaUrl(descriptors.get(item.key)!.source, manifest.path, file.path);
          a.download = fileName(file.path);
          links.append(a);
        }

        this.credit.append(links);
      }

      for (const id of new Set(deps.map(f => f.provenance))) {
        const owner = this.credits[id];

        if (owner && owner !== record) {
          const note = document.createElement('p');
          note.textContent = `${owner.title} · ${owner.license}`;
          this.credit.append(note);
        }
      }

      for (const detail of [record.attribution, record.note]) {
        if (detail) {
          const p = document.createElement('p');
          p.textContent = detail;
          this.credit.append(p);
        }
      }
    } else {
      this.credit.textContent = 'License metadata unavailable';
    }

    if (item.kind === 'gate') {
      const shader = document.createElement('a');
      shader.href = 'https://cc0shaders.com/2026-10-09-basic-hologram-001/';
      shader.target = '_blank';
      shader.rel = 'noopener noreferrer';
      shader.textContent = 'Scanlines adapted from Basic Hologram · Daniel Ilett · CC0';
      this.credit.append(shader);
    }

    this.facts.replaceChildren(
      ...rows.flatMap(([term, value]) => {
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');

        dt.textContent = term;
        dd.textContent = value;
        dt.style.color = 'var(--mute)';
        Object.assign(dd.style, { margin: '0', overflowWrap: 'anywhere', color: 'var(--ink)' });

        return [dt, dd];
      }),
    );
  }

  /** Lists what the loader holds right now: the manifest plus the current selection, never an earlier one. */
  private renderResident(): void {
    const rows = this.app.loader.inspect();
    const summary = document.createElement('summary');
    const list = document.createElement('ul');

    summary.textContent = `Loader holds ${rows.length} asset${rows.length === 1 ? '' : 's'}`;
    summary.style.cursor = 'pointer';
    Object.assign(list.style, { margin: '6px 0 0', paddingLeft: '16px', font: `11px ${MONO}` });
    list.append(
      ...rows.map(row => {
        const entry = document.createElement('li');

        entry.textContent = `${fileName(row.locator)} (${row.state})`;

        return entry;
      }),
    );
    this.resident.dataset.residentCount = String(rows.length);
    this.resident.replaceChildren(summary, list);
  }

  // --- Code and data panel --------------------------------------------------

  private mountCodePanel(): void {
    const header = document.createElement('div');
    const copy = document.createElement('button');
    const close = document.createElement('button');

    this.codePanel.className = 'ab-code';
    this.codePanel.style.display = 'none';
    this.codePanel.setAttribute('aria-label', 'Code');
    Object.assign(header.style, { display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px' });
    this.codeTitle.style.flex = '1 1 auto';

    for (const [button, label] of [
      [copy, 'Copy'],
      [close, 'Close'],
    ] as const) {
      button.type = 'button';
      button.textContent = label;
      Object.assign(button.style, chipStyle(false));
    }

    copy.addEventListener('click', () => {
      void navigator.clipboard.writeText(this.sourceText).then(
        () => {
          copy.textContent = 'Copied';
          console.log(`Copied the ${this.codeTitle.textContent ?? 'code'} to the clipboard`);
        },
        (error: unknown) => console.warn('The clipboard refused the copy:', error),
      );
    });
    copy.addEventListener('blur', () => (copy.textContent = 'Copy'));
    close.addEventListener('click', () => this.hideCode());
    Object.assign(this.code.style, {
      margin: '0',
      padding: '0 12px 12px',
      overflow: 'auto',
      font: `13px/1.45 ${MONO}`,
      whiteSpace: 'pre',
      background: 'var(--color-code-bg, #11101c)',
      color: '#dce8ff',
    });
    this.code.tabIndex = 0;
    this.sourceDownload.textContent = 'Save';

    this.sourceDownload.onclick = () => {
      const name = this.codeTitle.textContent ?? 'Code';
      const extension = name === 'Code' ? 'ts' : name === 'Data' || name === 'Preset' ? 'json' : name.toLowerCase();
      const url = URL.createObjectURL(new Blob([this.sourceText], { type: 'text/plain' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.selected?.id ?? 'asset'}.${extension}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    header.append(this.codeTitle, copy, this.sourceDownload, close);
    this.codePanel.append(header, this.code);
    document.body.append(this.codePanel);
  }

  showCode(): void {
    if (this.preview) {
      this.openCodePanel('Code', this.preview.snippet());
    }
  }

  async showData(): Promise<void> {
    const preview = this.preview;
    const generation = this.generation;

    if (!preview?.data) {
      return;
    }

    this.openCodePanel('Data', 'Loading...', false);
    const revision = this.codeRevision;

    try {
      const data = await preview.data();

      if (generation !== this.generation || revision !== this.codeRevision) {
        return;
      }

      const text = JSON.stringify(data, null, 2);
      this.openCodePanel('Data', text);
    } catch (error) {
      if (generation === this.generation && revision === this.codeRevision && !isAbort(error)) {
        this.openCodePanel('Data', `Could not load the data: ${error instanceof Error ? error.message : String(error)}`, false);
      }
    }
  }

  private openCodePanel(title: string, text: string, ready = true): void {
    this.codeRevision++;

    if (this.codePanel.style.display === 'none') {
      this.priorFocus = document.activeElement as HTMLElement;
    }

    this.codeTitle.textContent = title;
    this.sourceText = ready ? text : '';
    this.sourceDownload.disabled = !ready;
    const copy = this.codePanel.querySelector('button');

    if (copy) {
      copy.disabled = !ready;
    }

    const limit = 60000;
    this.code.textContent =
      text.length > limit ? `${text.slice(0, limit)}\n… Preview truncated. Copy or save for the complete file.` : text;
    this.codePanel.style.display = 'flex';
    this.code.focus();
  }

  private hideCode(): void {
    this.codeRevision++;
    this.sourceText = '';
    this.code.textContent = '';

    if (this.codePanel.contains(document.activeElement)) {
      this.priorFocus?.focus();
    }

    this.codePanel.style.display = 'none';
  }
}

const chipStyle = (_active: boolean): Partial<CSSStyleDeclaration> => ({ cursor: 'pointer' });

// --- Previews ---------------------------------------------------------------

const openPreview = (context: PreviewContext): Promise<Preview> => {
  switch (context.item.kind) {
    case 'model':
    case 'material':
      return openSpatial(context);
    case 'gate':
      return openGate(context);
    case 'effect':
      return openEffect(context);
    case 'binary':
      return Promise.resolve({
        world: [],
        overlay: [],
        bounds: null,
        facts: [['Preview', 'Binary download only']],
        mount(host) {
          host({ title: 'Binary file', controls: {}, actions: { Code: () => context.scene.showCode() } });
          context.scene.openSource('Details', 'No visual decoder for this binary format. Download the file or open its usage code.');
        },
        snippet: () => dataSnippet(context.item),
        dispose() {
          /* No renderer or resource was created. */
        },
      });
    case 'texture':
    case 'svg':
      return openTexture(context);
    case 'spritesheet':
      return openSpritesheet(context);
    case 'tiled':
    case 'ldtk':
      return openMap(context);
    case 'sound':
    case 'music':
      return openAudio(context);
    case 'video':
      return openVideo(context);
    case 'font':
    case 'bmFont':
      return openFont(context);
    case 'data':
      return openData(context);
  }
};

const BACKDROPS = { Checker: null, Dark: new Color(32, 37, 50), Light: new Color(236, 239, 244), Black: new Color(0, 0, 0) } as const;
const BACKDROP_NAMES = Object.keys(BACKDROPS) as Array<keyof typeof BACKDROPS>;

/** A transparency checkerboard behind a `width` x `height` image. */
const checkerboard = (width: number, height: number): Graphics => {
  const graphics = new Graphics();
  const cell = Math.max(4, Math.round(Math.max(width, height) / 32));

  graphics.fillColor = new Color(58, 64, 78);
  graphics.drawRectangle(0, 0, width, height);
  graphics.fillColor = new Color(86, 93, 110);

  for (let y = 0; y < height; y += cell) {
    for (let x = (y / cell) % 2 === 0 ? 0 : cell; x < width; x += cell * 2) {
      graphics.drawRectangle(x, y, Math.min(cell, width - x), Math.min(cell, height - y));
    }
  }

  return graphics;
};

const openTexture = async ({ scene, item, scope }: PreviewContext): Promise<Preview> => {
  const descriptor = descriptors.get(item.key)!;
  const svg = descriptor.type === 'svg';
  // An SVG loads as an image element; a texture over it is this preview's to destroy.
  const texture = svg
    ? new Texture(await scope.load({ type: 'svg', source: descriptor.source, width: 150, height: 150 }))
    : await scope.load(descriptor as typeof assets.textures.ship);
  const sprite = new Sprite(texture);
  const backdrop = checkerboard(texture.width, texture.height);
  const state = { zoom: 1, nearest: false, backdrop: 'Checker' as keyof typeof BACKDROPS };

  return {
    world: [backdrop, sprite],
    overlay: [],
    bounds: { width: texture.width, height: texture.height },
    facts: [
      ['Pixels', `${texture.width} x ${texture.height}`],
      ['Format', svg ? 'SVG, rasterized at the requested size' : (fileName(descriptor.source).split('.').pop() ?? '').toUpperCase()],
    ],
    mount(host) {
      host({
        title: 'Texture',
        controls: {
          filtering: choice('Filtering', ['Linear', 'Nearest'] as const),
          backdrop: choice('Backdrop', BACKDROP_NAMES),
        },
        actions: { Code: () => scene.showCode() },
        onChange(key, _value, values) {
          state.nearest = values.filtering === 'Nearest';
          state.backdrop = values.backdrop;

          if (key === 'filtering') {
            // Sampling is per texture handle; this preview's scope owns this one.
            texture.scaleMode = state.nearest ? ScaleModes.Nearest : ScaleModes.Linear;
          } else if (key === 'backdrop') {
            backdrop.visible = values.backdrop === 'Checker';
            scene.setBackdrop(BACKDROPS[values.backdrop] ?? new Color(32, 37, 50));
          }
        },
      });

      scene.bindZoom(zoom => {
        state.zoom = zoom;
      });
    },
    snippet: () =>
      textureSnippet(item, {
        zoom: state.zoom,
        nearest: state.nearest,
        width: texture.width,
        height: texture.height,
      }),
    dispose() {
      sprite.destroy();
      backdrop.destroy();

      if (svg) {
        texture.destroy();
      }
    },
  };
};

const openSpritesheet = async ({ scene, item, scope }: PreviewContext): Promise<Preview> => {
  const [texture, data] = await Promise.all([
    scope.load(descriptors.get(item.key)! as typeof assets.textures.platformerCharactersImage),
    scope.load(descriptors.get(item.atlasKey!)! as typeof assets.atlases.platformerCharacters),
  ]);
  const sheet = new Spritesheet(texture, data as SpritesheetData);
  const names = [...sheet.frames.keys()];
  const animations = [...sheet.animations.keys()];
  const atlas = new Sprite(texture);
  const backdrop = checkerboard(texture.width, texture.height);
  const outlines = new Graphics();
  const strip = new Graphics();
  const frameLabel = new Text('', { fontSize: 15, fillColor: new Color(200, 214, 236) });
  const animationLabel = new Text('', { fontSize: 15, fillColor: new Color(200, 214, 236) });
  const animated = new AnimatedSprite(texture).setAnchor(0.5);
  const selectedSprite = new Sprite(texture).setAnchor(0.5);
  const inset = () => (PREVIEW.height >= 376 ? 220 : Math.floor(PREVIEW.height * 0.56));
  const frameBox = { x: PREVIEW.x + 12, y: 0, width: 0, height: 196 };
  const animationBox = { ...frameBox };
  const state = {
    animation: animations.length > 0 ? animations[0]! : 'Frame range',
    first: 0,
    last: Math.min(names.length - 1, 1),
    selected: 0,
    fps: 8,
    loop: true,
    scale: 1,
    bounds: true,
  };
  const clipFrames = (): string[] =>
    state.animation === 'Frame range'
      ? names.slice(Math.min(state.first, state.last), Math.max(state.first, state.last) + 1)
      : [...sheet.getAnimationFrameNames(state.animation)];

  const fitInBox = (sprite: Sprite, rect: Rectangle, box: typeof frameBox, scale: number): void => {
    // The two-line label takes the top 44 px of the box.
    const room = box.height - 52;

    sprite
      .setScale(Math.min(scale, (box.width - 20) / rect.width, room / rect.height))
      .setPosition(box.x + box.width / 2, box.y + 44 + (box.height - 44) / 2);
  };

  const layout = (): void => {
    frameBox.height = animationBox.height = Math.max(54, inset() - 24);
    frameBox.y = animationBox.y = PREVIEW.height - inset() + 12;
    frameBox.x = PREVIEW.x + 12;
    frameBox.width = animationBox.width = (PREVIEW.width - 36) / 2;
    animationBox.x = frameBox.x + frameBox.width + 12;
    strip.clear();
    strip.fillColor = new Color(11, 16, 25, 0.94);
    strip.drawRectangle(PREVIEW.x, frameBox.y - 12, PREVIEW.width, inset());
    strip.fillColor = new Color(24, 30, 44);

    for (const box of [frameBox, animationBox]) {
      strip.drawRectangle(box.x, box.y, box.width, box.height);
    }

    for (const [label, box] of [
      [frameLabel, frameBox],
      [animationLabel, animationBox],
    ] as const) {
      label.setPosition(box.x + 10, box.y + 6);
      label.layout = { maxWidth: box.width - 20, maxLines: 2, overflow: 'ellipsis', ellipsis: '...' };
    }

    fitInBox(selectedSprite, selectedSprite.textureFrame, frameBox, 4);
    fitInBox(animated, animated.textureFrame, animationBox, state.scale);
  };

  const redraw = (): void => {
    const range = new Set(clipFrames());

    outlines.clear();

    if (state.bounds) {
      for (const [name, rect] of sheet.frames) {
        const selected = names.indexOf(name) === state.selected;

        outlines.lineWidth = selected ? 3 : 1;
        outlines.lineColor = selected
          ? new Color(255, 214, 102)
          : range.has(name)
            ? new Color(127, 220, 160, 0.95)
            : new Color(127, 184, 255, 0.55);
        outlines.drawRectangle(rect.x, rect.y, rect.width, rect.height);
      }
    }

    const selectedName = names[state.selected]!;
    const selectedRect = sheet.getFrame(selectedName);

    selectedSprite.setTextureFrame(selectedRect);
    frameLabel.text = `Frame ${state.selected + 1}/${names.length}
${selectedName}, ${selectedRect.width} x ${selectedRect.height}`;

    const frames = clipFrames().map(name => sheet.getFrame(name));

    animated.setClips({ preview: { frames, fps: state.fps, repeat: state.loop ? -1 : 1 } }).play('preview', { restart: true });
    animationLabel.text = `Animation: ${state.animation === 'Frame range' ? `frames ${Math.min(state.first, state.last) + 1}-${Math.max(state.first, state.last) + 1}` : state.animation}
${frames.length} frames, ${state.fps} fps${state.loop ? ', loop' : ''}`;
    layout();
  };

  redraw();

  return {
    world: [backdrop, atlas, outlines],
    overlay: [strip, selectedSprite, animated, frameLabel, animationLabel],
    bounds: { width: texture.width, height: texture.height },
    get bottomInset() {
      return inset();
    },
    resize: layout,
    facts: [
      ['Atlas', `${texture.width} x ${texture.height} px`],
      ['Frames', String(names.length)],
      ['Animations', animations.length > 0 ? animations.join(', ') : 'none in the atlas data - pick a frame range'],
    ],
    mount(host) {
      const last = Math.max(0, names.length - 1);
      const frameName = (index: number): string => `#${Math.round(index) + 1}`;
      const controls = {
        animation: choice('Animation', ['Frame range', ...animations], state.animation),
        first: slider('First frame', { min: 0, max: last, step: 1, value: state.first, format: frameName }),
        last: slider('Last frame', { min: 0, max: last, step: 1, value: state.last, format: frameName }),
        fps: slider('FPS', { min: 1, max: 30, step: 1, value: state.fps, format: fps => `${fps}` }),
        loop: toggle('Loop', state.loop),
        scale: slider('Scale', { min: 0.25, max: 6, step: 0.25, value: state.scale, format: scale => `${scale}x` }),
        bounds: toggle('Frame bounds', state.bounds),
      };
      const handle = host({
        title: 'Spritesheet',
        controls,
        actions: {
          'Range from selected': () => handle.set('first', state.selected),
          'Range to selected': () => handle.set('last', state.selected),
          Code: () => scene.showCode(),
          Data: () => void scene.showData(),
        },
        onChange(key, _value, values) {
          Object.assign(state, {
            animation: values.animation,
            first: values.first,
            last: values.last,
            fps: values.fps,
            loop: values.loop,
            scale: values.scale,
            bounds: values.bounds,
          });
          redraw();
        },
      });

      handle.status('Click a frame in the atlas to select it.');
    },
    update(delta) {
      animated.update(delta);
    },
    tap(x, y) {
      const index = names.findIndex(name => sheet.getFrame(name).contains(x, y));

      if (index >= 0) {
        state.selected = index;
        redraw();
        console.log(`Frame ${index + 1}: ${names[index]}`);
      }
    },
    snippet: () => spritesheetSnippet(item, { ...state, frames: clipFrames() }),
    data: () => Promise.resolve(data),
    dispose() {
      animated.destroy();
      selectedSprite.destroy();
      atlas.destroy();
      backdrop.destroy();
      outlines.destroy();
      strip.destroy();
      frameLabel.destroy();
      animationLabel.destroy();
      sheet.destroy();
    },
  };
};

const openMap = async ({ scene, item, scope }: PreviewContext): Promise<Preview> => {
  const source = descriptors.get(item.key)!.source;
  const ldtk = item.kind === 'ldtk';
  // Tileset images resolve relative to the map file, which is why the map
  // loads from the catalog's absolute URL through the format's own type.
  const world = ldtk ? await scope.load({ type: LdtkMap, source }) : null;
  const levels: readonly TileMap[] = world ? world.levels : [await scope.load({ type: TiledTileMapAssetType, source })];
  const state = { level: 0, objects: true, zoom: 1, layers: new Map<string, boolean>() };
  const objects = new Graphics();
  let node: TileMapNode | null = null;
  const preview: Preview & { world: RenderNode[] } = {
    world: [],
    overlay: [],
    bounds: null,
    facts: [],
    mount(host) {
      const map = levels[state.level]!;
      const layerControls = Object.fromEntries(
        map.renderableLayers.map(layer => [`layer:${layer.name}`, toggle(`Layer ${layer.name}`, true)]),
      );
      host({
        title: ldtk ? 'LDtk world' : 'Tiled map',
        controls: {
          ...(levels.length > 1
            ? {
                level: choice(
                  'Level',
                  levels.map(level => level.name),
                ),
              }
            : {}),
          objects: toggle('Object shapes', state.objects),
          ...layerControls,
        },
        actions: { Code: () => scene.showCode(), Data: () => void scene.showData() },
        onChange(key, value) {
          if (key === 'level') {
            state.level = Math.max(
              0,
              levels.findIndex(level => level.name === value),
            );
            build();
            scene.fit();
          } else if (key === 'objects') {
            state.objects = value as boolean;
            objects.visible = state.objects;
          } else if (String(key).startsWith('layer:')) {
            const name = String(key).slice('layer:'.length);
            const layerNode = node?.getLayerNode(name);

            state.layers.set(name, value as boolean);

            if (layerNode) {
              layerNode.visible = value as boolean;
            }
          }
        },
      });

      scene.bindZoom(zoom => {
        state.zoom = zoom;
      });
    },
    snippet: () => mapSnippet(item, { level: levels[state.level]!.name, zoom: state.zoom, ldtk }),
    data: async () => scope.load(descriptors.get(item.key)! as typeof assets.tilemaps.harborPlazaMap),
    dispose() {
      node?.destroy();
      objects.destroy();
    },
  };

  const build = (): void => {
    const map = levels[state.level]!;

    node?.destroy();
    node = new TileMapNode(map);
    objects.clear();
    objects.lineWidth = 2;
    objects.lineColor = new Color(255, 191, 82, 0.9);
    objects.fillColor = new Color(255, 191, 82, 0.16);

    let count = 0;

    for (const layer of map.objectLayers) {
      for (const object of layer.objects) {
        count += 1;

        if (object.kind === TileMapObjectKind.Point) {
          objects.drawCircle(object.x, object.y, 6);
        } else if (object.kind === TileMapObjectKind.Ellipse) {
          objects.drawEllipse(object.x + object.width / 2, object.y + object.height / 2, object.width / 2, object.height / 2);
        } else {
          objects.drawRectangle(object.x, object.y, object.width, object.height);
        }
      }
    }

    objects.visible = state.objects;
    preview.world.splice(0, preview.world.length, node, objects);
    Object.assign(preview, {
      bounds: { width: map.pixelWidth ?? (map.width ?? 0) * map.tileWidth, height: map.pixelHeight ?? (map.height ?? 0) * map.tileHeight },
      facts: [
        ['Format', ldtk ? 'LDtk world' : 'Tiled map'],
        ...(levels.length > 1 ? [['Levels', levels.map(level => level.name).join(', ')] as const] : []),
        ['Tiles', `${map.width ?? 'unbounded'} x ${map.height ?? 'unbounded'} at ${map.tileWidth} x ${map.tileHeight} px`],
        ['Layers', map.renderableLayers.map(layer => layer.name).join(', ') || 'none'],
        ['Objects', String(count)],
      ],
    });
  };

  build();

  return preview;
};

const openAudio = async ({ scene, item, scope, isCurrent }: PreviewContext): Promise<Preview> => {
  const descriptor = descriptors.get(item.key)!;
  const music = descriptor.type === 'music';
  // A sound sprite ships its clip table as JSON next to the audio file.
  const spriteTable = 'sprites' in descriptor ? descriptor.sprites : null;
  const [playable, table] = await Promise.all([
    music ? scope.load(descriptor as typeof assets.music.atmosphericSynth) : scope.load(descriptor as typeof assets.sounds.uiClick),
    spriteTable
      ? scope.load({ type: 'json', source: spriteTable, parse: (raw: unknown) => raw as Record<string, { start: number; end: number }> })
      : Promise.resolve(null),
  ]);
  const clips = table ? Object.keys(table) : [];
  const audio = scene.app.audio;
  const state = { clip: clips[0] ?? '', volume: 0.8, loop: false };
  let voice: Voice | null = null;
  let pendingStart: (() => void) | null = null;
  let status: ((text: string) => void) | null = null;
  let reported = '';
  let positionPanel: { set(key: 'position', value: number): void } | null = null;
  let syncingPosition = false;
  const waveform = new Graphics();
  const playhead = new Graphics();
  const live = new Graphics();
  const analyser = new AudioAnalyser();
  const bright = new Color(127, 184, 255);
  const dim = new Color(127, 184, 255, 0.25);
  const muted = new Color(138, 160, 196);
  const buffer = music ? null : (playable as Sound).audioBuffer;
  const channels = buffer?.numberOfChannels ?? 0;
  const channelNames = channels === 2 ? ['L', 'R'] : Array.from({ length: channels }, (_, channel) => String(channel + 1));
  // A sound keeps its overview on top and the live signal in a strip below;
  // streamed music has no overview, so the live signal takes the middle.
  const signalHeight = () => Math.min(buffer ? 100 : 220, PREVIEW.height * 0.26);
  let scopeHeight = signalHeight();
  const waveformHeight = (): number => Math.min(channels > 1 ? 300 : 220, PREVIEW.height - 48 - scopeHeight - 32);
  const wave = { width: PREVIEW.width - 80, height: waveformHeight(), gap: 16, left: PREVIEW.x + 40 };
  const top = buffer ? PREVIEW_CENTER.y - (wave.height + 48 + scopeHeight) / 2 : PREVIEW_CENTER.y - scopeHeight / 2;
  const lane = { height: (wave.height - wave.gap * Math.max(0, channels - 1)) / Math.max(1, channels), top };
  const strip = { top: buffer ? top + wave.height + 48 : top, height: scopeHeight };
  const label = (text: string, y: number): Text =>
    new Text(text, { fontSize: 14, fontFamily: MONO, fillColor: muted }).setAnchor(1, 0.5).setPosition(wave.left - 10, y);
  const labels = [
    ...(channels > 1
      ? channelNames.map((name, channel) => label(name, lane.top + channel * (lane.height + wave.gap) + lane.height / 2))
      : []),
    ...(buffer
      ? [
          new Text('Live signal', { fontSize: 14, fontFamily: MONO, fillColor: muted })
            .setAnchor(0, 1)
            .setPosition(wave.left, strip.top - 8),
        ]
      : []),
  ];
  const caption = new Text(music ? 'Press Play to see the live signal' : '', { fontSize: 18, fillColor: muted });

  // A decoded sound draws one lane per channel: a min/max bar per column, with
  // the selected sprite clip highlighted across all lanes.
  const drawWaveform = (): void => {
    waveform.clear();

    if (!buffer) {
      return;
    }

    const clip = table && state.clip ? table[state.clip] : undefined;

    if (clip) {
      waveform.fillColor = new Color(127, 184, 255, 0.16);
      waveform.drawRectangle(
        wave.left + (clip.start / buffer.duration) * wave.width,
        lane.top,
        ((clip.end - clip.start) / buffer.duration) * wave.width,
        wave.height,
      );
    }

    for (let channel = 0; channel < channels; channel += 1) {
      const samples = buffer.getChannelData(channel);
      const middle = lane.top + channel * (lane.height + wave.gap) + lane.height / 2;
      const scale = lane.height / 2;

      waveform.fillColor = dim;
      waveform.drawRectangle(wave.left, middle - 0.5, wave.width, 1);
      waveform.fillColor = bright;

      for (let column = 0; column < wave.width; column += 2) {
        const from = Math.floor((column / wave.width) * samples.length);
        const to = Math.max(from + 1, Math.floor(((column + 2) / wave.width) * samples.length));
        let low = 0;
        let high = 0;

        for (let index = from; index < to; index += 1) {
          low = Math.min(low, samples[index]!);
          high = Math.max(high, samples[index]!);
        }

        waveform.drawRectangle(wave.left + column, middle - high * scale, 1.5, Math.max(1, (high - low) * scale));
      }
    }
  };

  // The analyser's window is the last few milliseconds the voice produced,
  // down-mixed to one channel - an oscilloscope, not a second overview.
  const drawLive = (signal: Float32Array | null): void => {
    const middle = strip.top + strip.height / 2;
    const scale = strip.height / 2;

    live.clear();
    live.fillColor = dim;
    live.drawRectangle(wave.left, middle - 0.5, wave.width, 1);

    if (!signal) {
      return;
    }

    live.fillColor = bright;

    for (let column = 0; column < wave.width; column += 2) {
      const from = Math.floor((column / wave.width) * signal.length);
      const to = Math.max(from + 1, Math.floor(((column + 2) / wave.width) * signal.length));
      let low = 0;
      let high = 0;

      for (let index = from; index < to; index += 1) {
        low = Math.min(low, signal[index]!);
        high = Math.max(high, signal[index]!);
      }

      live.drawRectangle(wave.left + column, middle - high * scale, 1.5, Math.max(1, (high - low) * scale));
    }
  };

  const drawPlayhead = (): void => {
    playhead.clear();

    if (!buffer || !voice || voice.ended || !('time' in voice)) {
      return;
    }

    // A sprite voice reports its time from the start of its clip.
    const offset = table && state.clip ? (table[state.clip]?.start ?? 0) : 0;
    const x = wave.left + ((offset + (voice as Voice & { time: number }).time) / buffer.duration) * wave.width;

    playhead.fillColor = Color.white;
    playhead.drawRectangle(x - 0.75, lane.top, 1.5, wave.height);
  };

  caption.setAnchor(0.5).setPosition(PREVIEW_CENTER.x, strip.top + strip.height + 40);
  drawWaveform();
  drawLive(null);

  const target = (): Sound | Music => (clips.length > 0 ? (playable as Sound).sprite(state.clip) : playable);
  const pausable = (candidate: Voice | null): (Voice & { paused: boolean; pause(): void; resume(): void }) | null =>
    candidate && 'pause' in candidate && 'resume' in candidate
      ? (candidate as Voice & { paused: boolean; pause(): void; resume(): void })
      : null;

  const play = (): void => {
    const current = pausable(voice);

    if (current && !current.ended && current.paused) {
      current.resume();

      return;
    }

    if (pendingStart || (voice && !voice.ended)) {
      return;
    }

    // Runs once audio is usable - at once when it already is, after the
    // visitor's first gesture otherwise. Removed again by Stop and on switch,
    // so a start that is still waiting never plays for another selection.
    pendingStart = () => {
      pendingStart = null;

      if (!isCurrent()) {
        return;
      }

      voice = audio.play(target(), { volume: state.volume, loop: state.loop });
      analyser.source = voice;
      console.log(`Playing ${item.name}${clips.length > 0 ? ` / ${state.clip}` : ''}`);
    };

    audio.onUnlock.add(pendingStart);

    if (audio.locked) {
      status?.('Waiting for the browser to allow audio...');
    }
  };

  const stop = (): void => {
    if (pendingStart) {
      audio.onUnlock.remove(pendingStart);
      pendingStart = null;
    }

    voice?.stop();
    voice = null;
    analyser.source = null;
  };

  return {
    world: [],
    overlay: [waveform, playhead, live, caption, ...labels],
    bounds: null,
    facts: [
      ['Kind', music ? 'Music, streamed from an audio element' : 'Sound, decoded into memory'],
      ['Duration', formatSeconds(playable.duration)],
      ...(buffer ? [['Channels', channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : String(channels)] as const] : []),
      ...(clips.length > 0 ? [['Clips', clips.join(', ')] as const] : []),
    ],
    mount(host) {
      const panel = host({
        title: music ? 'Music' : 'Sound',
        controls: {
          ...(clips.length > 0 ? { clip: choice('Clip', clips) } : {}),
          position: slider('Position', { min: 0, max: 100, step: 0.1, value: 0, format: position => `${position.toFixed(0)}%` }),
          volume: slider('Volume', { min: 0, max: 1, step: 0.05, value: state.volume, format: volume => `${Math.round(volume * 100)}%` }),
          loop: toggle('Loop', state.loop),
        },
        actions: {
          Play: play,
          Pause: () => {
            const current = pausable(voice);

            if (current && !current.ended) {
              current.pause();
            }
          },
          Stop: stop,
          Code: () => scene.showCode(),
        },
        onChange(key, value) {
          if (key === 'clip') {
            state.clip = value as string;
            stop();
            drawWaveform();
          } else if (key === 'position' && !syncingPosition && voice && 'time' in voice) {
            (voice as Voice & { time: number }).time = (target().duration * (value as number)) / 100;
          } else if (key === 'volume') {
            state.volume = value as number;

            if (voice) {
              voice.volume = state.volume;
            }
          } else if (key === 'loop') {
            state.loop = value as boolean;
          }
        },
      });

      positionPanel = panel;
      status = text => panel.status(text);
      panel.status('Press Play to listen.');
    },
    update() {
      const current = pausable(voice);
      const text = pendingStart
        ? audio.locked
          ? 'Waiting for the browser to allow audio...'
          : 'Starting...'
        : !voice || voice.ended
          ? 'Stopped'
          : current?.paused
            ? 'Paused'
            : 'Playing';

      if (text !== reported) {
        reported = text;
        status?.(text);
      }

      const playing = text === 'Playing' || text === 'Paused';

      caption.visible = !playing;
      drawLive(playing ? analyser.getWaveformFloat() : null);
      drawPlayhead();

      if (positionPanel && voice && 'time' in voice && target().duration > 0) {
        syncingPosition = true;
        positionPanel.set('position', ((voice as Voice & { time: number }).time / target().duration) * 100);
        syncingPosition = false;
      }
    },
    resize() {
      scopeHeight = strip.height = signalHeight();
      wave.width = PREVIEW.width - 80;
      wave.left = PREVIEW.x + 40;
      wave.height = waveformHeight();
      lane.height = (wave.height - wave.gap * Math.max(0, channels - 1)) / Math.max(1, channels);
      lane.top = buffer ? PREVIEW_CENTER.y - (wave.height + 48 + scopeHeight) / 2 : PREVIEW_CENTER.y - scopeHeight / 2;
      strip.top = buffer ? lane.top + wave.height + 48 : lane.top;
      labels.forEach((label, index) => {
        const channel = channels > 1 && index < channelNames.length;
        label.setPosition(
          channel ? wave.left - 10 : wave.left,
          channel ? lane.top + index * (lane.height + wave.gap) + lane.height / 2 : strip.top - 8,
        );
      });
      caption.setPosition(PREVIEW_CENTER.x, strip.top + strip.height + 40);
      drawWaveform();
    },
    snippet: () => audioSnippet(item, { ...state, music, clip: clips.length > 0 ? state.clip : null }),
    dispose() {
      stop();
      status = null;
      positionPanel = null;
      analyser.destroy();
      waveform.destroy();
      playhead.destroy();
      live.destroy();
      caption.destroy();
      labels.forEach(text => text.destroy());
    },
  };
};

const openVideo = async ({ scene, item, scope, manifest, isCurrent }: PreviewContext): Promise<Preview> => {
  const video = await scope.load(descriptors.get(item.key)! as typeof assets.videos.highRes);
  const element = video.videoElement;
  const meta = manifest?.media;
  const audio = scene.app.audio;
  const state = { muted: true, loop: true, rate: '1x' as '0.5x' | '1x' | '2x', zoom: 1 };
  let pendingStart: (() => void) | null = null;
  let panel: { set(key: 'position', value: number): void; status(text: string): void } | null = null;
  let syncing = false;
  let mounted = false;
  let since = 0;

  const play = (): void => {
    if (pendingStart || video.playing) {
      return;
    }

    // A muted video may start at once; one with sound waits for the gesture.
    if (video.muted) {
      video.play();
      console.log(`Playing ${item.name}`);

      return;
    }

    pendingStart = () => {
      pendingStart = null;

      if (isCurrent()) {
        video.play();
        console.log(`Playing ${item.name} with sound`);
      }
    };

    audio.onUnlock.add(pendingStart);
  };

  const cancelStart = (): void => {
    if (pendingStart) {
      audio.onUnlock.remove(pendingStart);
      pendingStart = null;
    }
  };

  const frameRate = meta?.video?.frameRate?.split('/').map(Number);
  const fps = frameRate?.length === 2 && frameRate.every(part => Number.isFinite(part) && part > 0) ? frameRate[0]! / frameRate[1]! : NaN;

  return {
    world: [video],
    overlay: [],
    bounds: { width: video.width, height: video.height },
    facts: [
      ['Resolution', `${element.videoWidth} x ${element.videoHeight}`],
      ['Duration', formatSeconds(video.duration)],
      ...(meta?.container ? [['Container', meta.container] as const] : []),
      ...(meta?.video?.codec ? [['Video', [meta.video.codec, meta.video.profile].filter(Boolean).join(' ')] as const] : []),
      ...(Number.isFinite(fps) && fps > 0 ? [['Frame rate', `${fps.toFixed(2).replace(/\.00$/, '')} fps`] as const] : []),
      ...(meta?.video?.pixelFormat
        ? [['Pixels', `${meta.video.pixelFormat}${meta.video.bitDepth ? `, ${meta.video.bitDepth}-bit` : ''}`] as const]
        : []),
      ...(meta?.audio?.codec ? [['Audio', `${meta.audio.codec}${meta.audio.channels ? `, ${meta.audio.channels} ch` : ''}`] as const] : []),
      // The file's dynamic range is metadata; the preview renders it through
      // the regular canvas pipeline either way.
      ...(meta?.dynamicRange ? [['Dynamic range', `${meta.dynamicRange} (file metadata)`] as const] : []),
    ],
    mount(host) {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
      const handle = host({
        title: 'Video',
        controls: {
          position: slider('Position', { min: 0, max: duration, step: duration / 200, value: 0, format: formatSeconds }),
          muted: toggle('Muted', state.muted),
          loop: toggle('Loop', state.loop),
          rate: choice('Speed', ['0.5x', '1x', '2x'] as const, state.rate),
        },
        actions: {
          Play: play,
          Pause: () => {
            cancelStart();
            video.pause();
          },
          Stop: () => {
            cancelStart();
            video.stop();
          },
          Code: () => scene.showCode(),
        },
        onChange(key, value) {
          if (key === 'position' && !syncing) {
            video.currentTime = value as number;
          } else if (key === 'muted') {
            state.muted = value as boolean;
            video.muted = state.muted;
          } else if (key === 'loop') {
            state.loop = value as boolean;
            video.loop = state.loop;
          } else if (key === 'rate') {
            state.rate = value as typeof state.rate;
            video.playbackRate = Number.parseFloat(state.rate);
          }
        },
      });

      panel = handle;
      mounted = true;
      video.applyOptions({ loop: state.loop, muted: state.muted });
      video.pause();
      scene.bindZoom(zoom => {
        state.zoom = zoom;
      });
      handle.status('Press Play to start.');
    },
    update(delta) {
      since += delta;

      if (panel && since >= 0.25) {
        since = 0;
        syncing = true;
        panel.set('position', video.currentTime);
        syncing = false;
        panel.status(pendingStart ? 'Waiting for the browser to allow audio...' : video.playing ? 'Playing' : 'Paused');
      }
    },
    snippet: () => videoSnippet(item, state),
    dispose() {
      cancelStart();
      panel = null;

      // The video belongs to the scope and may be shared with a newer preview
      // of the same asset, so only a preview that was mounted pauses it.
      if (mounted) {
        video.pause();
      }
    },
  };
};

const measureContext = document.createElement('canvas').getContext('2d');

const measureWidth = (text: string, font: string): number => {
  if (!measureContext) {
    return text.length * 0.6 * Number.parseFloat(font);
  }

  measureContext.font = font;

  return measureContext.measureText(text).width;
};

const SAMPLE_TEXT = 'The quick brown fox jumps over the lazy dog';

const openFont = async ({ scene, item, scope }: PreviewContext): Promise<Preview> => {
  const descriptor = descriptors.get(item.key)!;
  const bitmap = descriptor.type === 'bmFont';
  const font: BmFont | null = bitmap ? await scope.load(descriptor as typeof assets.fonts.kenneyBlocks) : null;
  const face: FontFace | null = bitmap ? null : await scope.load(descriptor as typeof assets.fonts.kenneyFuture);
  const family = face ? face.family.replaceAll('"', '') : '';
  const state = { text: SAMPLE_TEXT, size: 40, color: 'White' as 'White' | 'Gold' | 'Ink' };
  const colors = { White: Color.white, Gold: new Color(255, 214, 102), Ink: new Color(28, 32, 44) };
  const lines: Array<Text | BitmapText> = [];
  const preview: Preview & { overlay: RenderNode[] } = {
    world: [],
    overlay: [],
    bounds: null,
    facts: bitmap
      ? [['Kind', 'Bitmap font (.fnt with page textures)']]
      : [
          ['Family', family],
          ['Kind', 'Font face, registered with the document'],
        ],
    mount(host) {
      const panel = host({
        title: 'Font',
        controls: {
          size: slider('Size', { min: 10, max: 120, step: 2, value: state.size, format: size => `${size}px` }),
          color: choice('Colour', ['White', 'Gold', 'Ink'] as const),
        },
        actions: { Code: () => scene.showCode() },
        onChange(key, value) {
          if (key === 'size') {
            state.size = value as number;
          } else {
            state.color = value as typeof state.color;
            scene.setBackdrop(state.color === 'Ink' ? new Color(236, 239, 244) : new Color(32, 37, 50));
          }

          layout();
        },
      });
      const input = document.createElement('textarea');

      input.value = state.text;
      input.rows = 2;
      input.setAttribute('aria-label', 'Preview text');
      Object.assign(input.style, {
        width: '100%',
        boxSizing: 'border-box',
        marginTop: '8px',
        padding: '6px 8px',
        borderRadius: '0',
        border: '1px solid var(--line)',
        background: 'var(--panel)',
        color: 'inherit',
        font: `13px ${FONT}`,
        resize: 'vertical',
      });
      input.addEventListener('input', () => {
        state.text = input.value;
        layout();
      });
      input.addEventListener('change', () => console.log(`Preview text: "${input.value}"`));
      panel.element.append(input);
    },
    resize: () => layout(),
    snippet: () => fontSnippet(item, { ...state, bitmap }),
    dispose() {
      for (const line of lines) {
        line.destroy();
      }
    },
  };

  const layout = (): void => {
    for (const line of lines.splice(0)) {
      line.destroy();
    }

    const sizes = [state.size, Math.round(state.size * 0.6), Math.round(state.size * 0.4)];
    let y = 60;

    for (const size of sizes) {
      const line = font
        ? new BitmapText(state.text, font).setScale(size / 32)
        : new Text(state.text, { fontFamily: family, fontSize: size, fillColor: colors[state.color], maxWidth: PREVIEW.width - 64 });
      // Text lays out lazily, so the number of wrapped lines is measured with
      // the same font on a scratch 2D context rather than read back.
      const wrapped = font ? 1 : Math.ceil(measureWidth(state.text, `${size}px "${family}"`) / (PREVIEW.width - 64)) + 0.2;

      line.setPosition(PREVIEW.x + 32, y);
      lines.push(line);
      y += wrapped * size * 1.3 + 28;
    }

    preview.overlay.splice(0, preview.overlay.length, ...lines);
  };

  layout();

  return preview;
};

const openData = async ({ scene, item, scope }: PreviewContext): Promise<Preview> => {
  const data: unknown = await scope.load(descriptors.get(item.key)! as typeof assets.tilemaps.harborPlazaMap);

  return {
    world: [],
    overlay: [],
    bounds: null,
    facts: [['Kind', 'JSON document']],
    mount(host) {
      host({ title: 'Data', controls: {}, actions: { Data: () => void scene.showData(), Code: () => scene.showCode() } });
      void scene.showData();
    },
    snippet: () => dataSnippet(item),
    data: () => Promise.resolve(data),
    dispose() {
      // Nothing to release beyond the scope.
    },
  };
};

// --- Snippets ---------------------------------------------------------------
//
// Each snippet is a complete module: imports, one scene and the application,
// using only public ExoJS APIs and the demo catalog.

const round = (value: number, digits = 2): number => Number(value.toFixed(digits));

const program = (imports: string[], body: string): string =>
  `${[...imports, "import { assets } from '@codexo/exojs-assets';"].sort().join('\n')}

class PreviewScene extends Scene {
${body}
}

const app = new Application({
  scenes: { PreviewScene },
  canvas: { width: 1280, height: 720, mount: document.body },
});

await app.start(PreviewScene);
`;

const textureSnippet = (item: BrowserItem, state: { zoom: number; nearest: boolean; width: number; height: number }): string => {
  const svg = descriptors.get(item.key)!.type === 'svg';
  const scale = round(state.zoom);
  const rendering = [...(state.nearest ? ['ScaleModes'] : []), 'Sprite', ...(svg ? ['Texture'] : [])];
  const load = svg
    ? `    // An SVG loads as an image; the texture over it is yours to destroy.
    const image = await this.loader.load({ ...assets.${item.key}, width: ${state.width}, height: ${state.height} });
    const texture = new Texture(image${state.nearest ? ', { scaleMode: ScaleModes.Nearest }' : ''});`
    : state.nearest
      ? `    // Sampling is part of the texture handle, chosen when it is loaded.
    const texture = await this.loader.load({ ...assets.${item.key}, textureOptions: { scaleMode: ScaleModes.Nearest } });`
      : `    const texture = await this.loader.load(assets.${item.key});`;

  return program(
    ["import { Application, Scene } from '@codexo/exojs';", `import { ${rendering.join(', ')} } from '@codexo/exojs/rendering';`],
    `  override async load(): Promise<void> {
${load}
    const sprite = new Sprite(texture).setAnchor(0.5).setScale(${scale}).setPosition(640, 360);

    this.addChild(sprite);
  }`,
  );
};

const spritesheetSnippet = (
  item: BrowserItem,
  state: { animation: string; frames: string[]; fps: number; loop: boolean; scale: number },
): string => {
  const named = state.animation !== 'Frame range';
  const frames = named
    ? `sheet.getAnimationFrameNames(${JSON.stringify(state.animation)}).map(name => sheet.getFrame(name))`
    : `[${state.frames.map(name => JSON.stringify(name)).join(', ')}].map(name => sheet.getFrame(name))`;
  const aseprite = item.atlasKey === 'animations.cinderAtlas';
  const imports = aseprite
    ? ["import { AnimatedSprite } from '@codexo/exojs/rendering';", "import { AsepriteSheet } from '@codexo/exojs/aseprite';"]
    : ["import { AnimatedSprite, Spritesheet } from '@codexo/exojs/rendering';"];
  const load = aseprite
    ? `    const { spritesheet: sheet } = await this.loader.load({ type: AsepriteSheet, source: assets.${item.atlasKey}.source });`
    : `    const [texture, data] = await Promise.all([this.loader.load(assets.${item.key}), this.loader.load(assets.${item.atlasKey})]);
    const sheet = new Spritesheet(texture, data);`;

  return program(
    ["import { Application, Scene } from '@codexo/exojs';", ...imports],
    `  override async load(): Promise<void> {
${load}
    const sprite = new AnimatedSprite(sheet.texture, {
      preview: { frames: ${frames}, fps: ${state.fps}, repeat: ${state.loop ? -1 : 1} },
    });

    sprite.setAnchor(0.5).setScale(${round(state.scale)}).setPosition(640, 360);
    this.addChild(sprite);
    sprite.play('preview');
  }`,
  );
};

const mapSnippet = (item: BrowserItem, state: { level: string; zoom: number; ldtk: boolean }): string =>
  state.ldtk
    ? program(
        [
          "import { Application, Scene } from '@codexo/exojs';",
          "import { TileMapNode } from '@codexo/exojs/tilemap';",
          "import { LdtkMap } from '@codexo/exojs/ldtk';",
        ],
        `  override async load(): Promise<void> {
    // Tileset paths resolve against the world's URL, so load it from the catalog's absolute source.
    const world = await this.loader.load({ type: LdtkMap, source: assets.${item.key}.source });
    const level = world.getLevelByName(${JSON.stringify(state.level)}) ?? world.levels[0]!;

    this.addChild(new TileMapNode(level).setScale(${round(state.zoom)}));
  }`,
      )
    : program(
        [
          "import { Application, Scene } from '@codexo/exojs';",
          "import { TileMapNode } from '@codexo/exojs/tilemap';",
          "import { TiledTileMapAssetType } from '@codexo/exojs/tiled';",
        ],
        `  override async load(): Promise<void> {
    // Tileset images resolve against the map's URL, so load it from the catalog's absolute source.
    const map = await this.loader.load({ type: TiledTileMapAssetType, source: assets.${item.key}.source });

    this.addChild(new TileMapNode(map).setScale(${round(state.zoom)}));
  }`,
      );

const audioSnippet = (item: BrowserItem, state: { music: boolean; clip: string | null; volume: number; loop: boolean }): string =>
  program(
    ["import { Application, Scene } from '@codexo/exojs';"],
    `  override async load(): Promise<void> {
    const ${state.music ? 'music' : 'sound'} = await this.loader.load(assets.${item.key});

    // Browsers keep audio locked until the first click or key press;
    // onUnlock runs the handler as soon as playback is allowed.
    this.app.audio.onUnlock.add(() => {
      this.app.audio.play(${state.music ? 'music' : state.clip ? `sound.sprite(${JSON.stringify(state.clip)})` : 'sound'}, { volume: ${round(state.volume)}, loop: ${state.loop} });
    });
  }`,
  );

const videoSnippet = (item: BrowserItem, state: { muted: boolean; loop: boolean; rate: string; zoom: number }): string =>
  program(
    ["import { Application, Scene } from '@codexo/exojs';"],
    `  override async load(): Promise<void> {
    const video = await this.loader.load(assets.${item.key});

    video.applyOptions({ loop: ${state.loop}, muted: ${state.muted}, playbackRate: ${Number.parseFloat(state.rate)} });
    video.setAnchor(0.5).setScale(${round(state.zoom)}).setPosition(640, 360);
    this.addChild(video);
${
  state.muted
    ? '    // A muted video may start without a user gesture.\n    video.play();'
    : '    // With sound, playback waits for the gesture that unlocks audio.\n    this.app.audio.onUnlock.add(() => video.play());'
}
  }`,
  );

const fontSnippet = (item: BrowserItem, state: { text: string; size: number; bitmap: boolean }): string =>
  state.bitmap
    ? program(
        ["import { Application, Scene } from '@codexo/exojs';", "import { BitmapText } from '@codexo/exojs/rendering';"],
        `  override async load(): Promise<void> {
    const font = await this.loader.load(assets.${item.key});

    this.addChild(new BitmapText(${JSON.stringify(state.text)}, font).setScale(${round(state.size / 32)}).setPosition(40, 60));
  }`,
      )
    : program(
        ["import { Application, Color, Scene } from '@codexo/exojs';", "import { Text } from '@codexo/exojs/rendering';"],
        `  override async load(): Promise<void> {
    // Loading a font registers its face with the document.
    const face = await this.loader.load(assets.${item.key});
    const text = new Text(${JSON.stringify(state.text)}, {
      fontFamily: face.family.replaceAll('"', ''),
      fontSize: ${state.size},
      fillColor: Color.white,
    });

    this.addChild(text.setPosition(40, 60));
  }`,
      );

const dataSnippet = (item: BrowserItem): string =>
  program(
    ["import { Application, Scene } from '@codexo/exojs';"],
    `  override async load(): Promise<void> {
    const data = await this.loader.load(assets.${item.key});

    console.log(Object.keys(data as object));
  }`,
  );

const app = new Application({
  backend: { type: new URLSearchParams(location.search).get('backend') === 'webgpu' ? 'webgpu' : 'webgl2' },
  scenes: { AssetBrowserScene },
  canvas: { width: STAGE.width, height: STAGE.height, mount: document.body, sizing: new ManualCanvasSizing() },
  clearColor: new Color(32, 37, 50),
  // The browser also loads catalog descriptors whose bare .tmj/.ldtk suffix is only typed by these extensions.
  extensions: [tiledExtension, ldtkExtension],
});

Object.assign((app.canvas as HTMLCanvasElement).style, { width: '100%', height: '100%', display: 'block' });
await app.start(AssetBrowserScene);
