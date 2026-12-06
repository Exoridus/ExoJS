# @codexo/exojs-tiled

Load Tiled JSON maps into ExoJS's format-neutral tilemap runtime. Use this adapter for `.tmj` maps and their tilesets; use `@codexo/exojs/tilemap` alone for maps created directly in code.

## Install

```sh
npm install --save-exact @codexo/exojs @codexo/exojs-tiled
```

Core is a peer dependency and includes the tilemap runtime. Install Core and this adapter on compatible release lines.

## Load and render a map

Name the format's asset type class: `{ type: TiledTileMapAssetType, source: path }` resolves to a format-neutral runtime `TileMap`, and the first request installs the adapter's asset types on the loading `Application`. `TileMapNode` brings its own renderer, so no `extensions` entry is needed.

```ts
import { Application, Scene } from '@codexo/exojs';
import { TiledTileMapAssetType, TileMapNode } from '@codexo/exojs-tiled';

class MapScene extends Scene {
  override async load(): Promise<void> {
    const map = await this.loader.load({ type: TiledTileMapAssetType, source: 'maps/world.tmj' });

    this.root.addChild(new TileMapNode(map));
  }
}

const app = new Application({
  scenes: { MapScene },
  canvas: { width: 800, height: 600, mount: 'body' },
  loader: { basePath: new URL('assets/', document.baseURI).href },
});

await app.start(MapScene);
```

Serve `maps/world.tmj` and the files it references below the configured asset base URL. `{ type: TiledTileMapAssetType, source: path }` produces a generic `TileMap`; `{ type: TiledMap, source: path }` instead produces the parsed `TiledMap` for inspection or explicit `toTileMap()` conversion.

Bare suffix paths (`'maps/world.tmj'`) and id-addressed descriptors (`{ type: 'tileMap' }`, `{ type: 'tiledSource' }`) carry no runtime type and still need `extensions: [tiledExtension]` as an explicit opt-in.

## Migrating from extension registration

```diff
- import { tiledExtension } from '@codexo/exojs-tiled';
- const app = new Application({ extensions: [tiledExtension] });
- await loader.load({ type: 'tileMap', source: 'maps/world.tmj' });
- await loader.load({ type: 'tiledSource', source: 'maps/world.tmj' });
+ import { TiledMap, TiledTileMapAssetType } from '@codexo/exojs-tiled';
+ const app = new Application();
+ await loader.load({ type: TiledTileMapAssetType, source: 'maps/world.tmj' });
+ await loader.load({ type: TiledMap, source: 'maps/world.tmj' });
```

Importing the package no longer types bare `.tmj` paths in TypeScript. Reading a scene document that contains `TileMapNode` before any node was serialized needs `app.serializers.register(TileMapNode)`.

## Before using an authored map

The adapter reads JSON (`.tmj` / `.tsj` / `.tj` templates), not Tiled's XML export. Loading validates known fields and resolves referenced tilesets and images. A parsed source feature is not automatically a rendered gameplay feature: object layers contain data until your code spawns objects or creates colliders. Infinite maps require a chunk-streaming policy; loading the source document alone does not keep every tile resident.

Tileset resources acquired through the loader have loader-managed claims and dependencies. Do not manually destroy a shared tileset texture to unload one map. Give the map a scene or shorter-lived loader scope, and clean up the scene nodes that display it before releasing their required resources.

`TileMap`, `TileMapNode`, `TileMapView`, and the other runtime re-exports are the same bindings as in `@codexo/exojs/tilemap`, not independent adapter-specific classes.

## Isometric maps

`toTileMap()` converts standard Tiled isometric maps as well as orthogonal maps. It shares a `TileProjection` across the map, tile layers and object layers, with Tiled's horizontal origin (`map.height * tileWidth / 2`). Infinite maps retain signed chunk coordinates and stream through the same public chunk-source API. LDtk remains orthogonal.

Tiled object positions use logical pixels with `tileHeight` units per cell on both axes. Runtime object geometry stays in that logical space for physics. Use `objectLayer.getDisplayObject(object)` for placement and drawing; it projects shapes and applies group/layer display offsets. Imported object rotations are normalized to preserve Tiled's rotation after projection. Tile objects use Tiled's bottom-centre default alignment on isometric maps, retain their visual size and rotation, expose the image pivot as `rotationOrigin`, and keep the tileset drawing offset separate as on orthogonal maps.

See the **Isometric Landscape** example for Kenney artwork, cell picking, authored object colliders and an explicit physics presentation binding.

## Staggered and hexagonal maps

`toTileMap()` also converts staggered and hexagonal maps with Tiled's stagger axis, stagger index and hex side length. Cells draw and pick exactly as in the editor, objects stay in plain pixels as Tiled stores them, and hexagonal tiles may be flipped but not turned by 60° or 120°. Tile collision and grid navigation work on rectangular cells and throw for these grids.

## Collection-of-images tilesets and templates

A collection-of-images tileset converts to a runtime `TileSet` with one texture per tile, drawn at its own size and in cell order. Objects placed from JSON templates (`.tj`) are merged with their template when the map loads; XML templates (`.tx`) are rejected by name.

## Typed asset imports

The `@codexo/exojs-tiled/formats` entry exports `tileMapImport` for `@codexo/exojs-build`'s typed asset imports and `exo assets types`: `.tmj` files then import as descriptors typed with the names inside them. The entry loads in Node without a browser or an application.

## Learn more

- [Tiled maps guide](https://exoridus.github.io/ExoJS/en/guide/assets/tiled-maps/) explains the normal import workflow and format boundaries.
- [Infinite maps](https://exoridus.github.io/ExoJS/en/guide/rendering/infinite-maps/) explains chunk sources and residency.
- [Worlds and spawning](https://exoridus.github.io/ExoJS/en/guide/assets/worlds-and-spawning/) turns authored objects into owned game objects.
- [API reference](https://exoridus.github.io/ExoJS/en/api/tiled-map/) documents the parsed model; [TileMap](https://exoridus.github.io/ExoJS/en/api/tile-map/) documents the runtime model.

## License

MIT
