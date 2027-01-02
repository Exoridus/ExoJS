import { Application, Color, ResponsiveCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { AsepriteAssetType, AsepriteBinaryAssetType, type AsepriteSheet } from '@codexo/exojs/aseprite';
import { type AssetLoadHandle } from '@codexo/exojs/assets';
import { type AnimatedSprite, Graphics, type RenderingContext, ScaleModes, Text, View } from '@codexo/exojs/rendering';
import { TiledTileMapAssetType } from '@codexo/exojs/tiled';
import { TiledXmlTileMapAssetType } from '@codexo/exojs/tiled/xml';
import { type TileMap, TileMapNode, type TileMapObject, TileMapObjectKind } from '@codexo/exojs/tilemap';
import { assets } from '@codexo/exojs-assets';
import { choice, type DemoPanel, demoPanel, toggle } from '@examples/runtime';

const controls = {
  map: choice('Tiled map', ['TMX + TSX', 'TMJ']),
  sprite: choice('Cinder', ['Aseprite', 'JSON + PNG']),
  walls: toggle('Collision bounds', true),
};

const contains = (object: TileMapObject, x: number, y: number): boolean => {
  if (object.kind === TileMapObjectKind.Point) {
    return Math.hypot(x - object.x, y - object.y) <= 20;
  }

  if (object.kind === TileMapObjectKind.Ellipse) {
    const nx = (x - object.x - object.width / 2) / (object.width / 2);
    const ny = (y - object.y - object.height / 2) / (object.height / 2);

    return nx * nx + ny * ny <= 1;
  }

  return x >= object.x && x <= object.x + object.width && y >= object.y && y <= object.y + object.height;
};

class TiledMapImportScene extends Scene {
  private maps?: Record<typeof controls.map.value, TileMapNode>;
  private spirits?: Record<typeof controls.sprite.value, AnimatedSprite>;
  private readonly view = this.track(new View());
  private readonly overlay = this.track(new Graphics());
  private readonly labels: Text[] = [];
  private zones: readonly TileMapObject[] = [];
  private objects: readonly TileMapObject[] = [];
  private selectedId: number | null = null;
  private hud!: DemoPanel<typeof controls>;

  override init(): void {
    this.hud = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      onChange: () => this.showRoom(),
    });
    void this.loadRoom();
  }

  private async loadRoom(): Promise<void> {
    try {
      const tmx = this.loader.get({ type: TiledXmlTileMapAssetType, source: assets.tilemaps.tinyDungeonXml.source });
      const tmj = this.loader.get({ type: TiledTileMapAssetType, source: assets.tilemaps.tinyDungeon.source });
      const binary = this.loader.get({ type: AsepriteBinaryAssetType, source: assets.animations.cinder.source });
      const json = this.loader.get({ type: AsepriteAssetType, source: assets.animations.cinderAtlas.source });
      const roomAssets = { tmx, tmj, binary, json };
      const handles: AssetLoadHandle[] = Object.values(roomAssets);

      const progress = (): void => {
        const failed = handles.find(handle => handle.state === 'failed');
        const count = handles.filter(handle => handle.ready).length;
        this.hud.status(failed?.error?.message ?? `Loading maps and animations: ${count} / ${handles.length}`, failed ? 'error' : 'info');
      };

      progress();
      const queue = this.loader.load(roomAssets);
      queue.onProgress.add(progress);
      const room = await queue;

      if (this.lifecycleSignal.aborted) {
        return;
      }

      this.maps = { 'TMX + TSX': this.room(room.tmx), TMJ: this.room(room.tmj) };
      this.spirits = { Aseprite: this.spirit(room.binary), 'JSON + PNG': this.spirit(room.json) };
      this.showRoom();
      this.app.input.onPointerTap.add(this.onTap);
    } catch (error) {
      if (!this.lifecycleSignal.aborted) {
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
        this.hud.status(cause instanceof Error ? cause.message : String(cause), 'error');
      }
    }
  }

  private room(map: TileMap): TileMapNode {
    map.tilesets[0]!.texture!.texture.scaleMode = ScaleModes.Nearest;

    return this.track(new TileMapNode(map));
  }

  private spirit(sheet: AsepriteSheet): AnimatedSprite {
    sheet.spritesheet.texture.scaleMode = ScaleModes.Nearest;

    return this.track(sheet.createAnimatedSprite().setAnchor(0.5, 1).play('hover'));
  }

  private showRoom(): void {
    if (!this.maps || !this.spirits) {
      return;
    }

    const { map, sprite, walls } = this.hud.values;
    const room = this.maps[map].map;
    this.selectedId = null;
    this.zones = room.getObjectLayer('Zones')!.objects;
    this.objects = walls ? [...this.zones, ...room.getObjectLayer('Collisions')!.objects] : this.zones;
    const spawn = this.zones.find(object => object.type === 'spawn')!;
    this.spirits[sprite].setPosition(spawn.x, spawn.y);
    this.labels.forEach(label => label.destroy());
    this.labels.length = 0;

    for (const object of this.zones) {
      const label = new Text(object.name, { fillColor: new Color(30, 30, 48), fontSize: 13 });
      label
        .setAnchor(0.5)
        .setPosition(object.x + object.width / 2, object.y + object.height + (object.kind === TileMapObjectKind.Point ? 16 : 9));
      this.labels.push(label);
    }

    this.redrawZones();
    this.hud.status(`Ready 4 / 4   |   Click a cyan zone to inspect it.${walls ? '   Coral outlines show solid walls.' : ''}`);
  }

  private readonly onTap = (pointer: { x: number; y: number }): void => {
    const point = this.view.screenToWorld(pointer.x, pointer.y, this.app.width, this.app.height);
    const selected = this.objects.find(object => contains(object, point.x, point.y));

    if (!selected && this.selectedId === null) {
      return;
    }

    this.selectedId = selected?.id ?? null;
    this.redrawZones();
    const properties = selected
      ? Object.entries(selected.properties)
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(', ')
      : '';
    this.hud.status(
      selected
        ? `${selected.name} (${selected.type || selected.kind})${properties ? ` - ${properties}` : ''}`
        : `Loaded Tiny Dungeon: ${this.zones.length} objects in the Zones layer.`,
    );
  };

  private redrawZones(): void {
    this.overlay.clear();

    for (const object of this.objects) {
      const selected = object.id === this.selectedId;
      const wall = object.type === 'solid';
      this.overlay.lineWidth = selected ? 2 : 1;
      this.overlay.lineColor = selected ? new Color(255, 247, 140) : wall ? new Color(255, 116, 100) : new Color(63, 225, 238);
      this.overlay.fillColor = selected
        ? new Color(255, 191, 82, 0.28)
        : wall
          ? new Color(255, 116, 100, 0.1)
          : new Color(48, 166, 184, 0.14);

      if (object.kind === TileMapObjectKind.Point) {
        this.overlay.drawCircle(object.x, object.y, selected ? 6 : 4);
      } else if (object.kind === TileMapObjectKind.Ellipse) {
        this.overlay.drawEllipse(object.x + object.width / 2, object.y + object.height / 2, object.width / 2, object.height / 2);
      } else {
        this.overlay.drawRectangle(object.x, object.y, object.width, object.height);
      }
    }
  }

  override update(delta: Seconds): void {
    this.spirits?.Aseprite.update(delta);
    this.spirits?.['JSON + PNG'].update(delta);
  }

  override draw(context: RenderingContext): void {
    if (!this.maps || !this.spirits) {
      return;
    }

    const { width, height, canvas } = this.app;
    const { contentHeight, scale } = this.hud.fit(this.app, canvas as HTMLCanvasElement);
    const available = Math.max(1, contentHeight * scale);
    const zoom = Math.min(width / 400, available / 240);
    this.view.resize(width / zoom, height / zoom).setCenter(192, 112 + (height - available) / (2 * zoom));
    context.render(this.maps[this.hud.values.map], { view: this.view });
    context.render(this.overlay, { view: this.view });
    context.render(this.spirits[this.hud.values.sprite], { view: this.view });

    for (const label of this.labels) {
      context.render(label, { view: this.view });
    }
  }

  override destroy(): void {
    this.app.input.onPointerTap.remove(this.onTap);
    this.labels.forEach(label => label.destroy());
    super.destroy();
  }
}

const app = new Application({
  scenes: { TiledMapImportScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
  clearColor: new Color(28, 36, 46),
});

await app.start(TiledMapImportScene);
