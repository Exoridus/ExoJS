# @codexo/exojs-tiled

Load Tiled JSON (`.tmj`) and XML (`.tmx`) maps into ExoJS's format-neutral tilemap runtime. Use `@codexo/exojs/tilemap` alone for maps created directly in code.

## Install

```sh
npm install --save-exact @codexo/exojs @codexo/exojs-tiled
```

The example targets the 0.23 line. Install matching minor versions of the adapter and its Core peer. The [format guide](https://exoridus.github.io/ExoJS/guide/assets/tiled-maps/) covers export settings and dependencies.

## Load and render a map

Serve `public/assets/maps/world.tmj` and preserve the map's relative tileset and image paths. Use the XML entry below for TSX or TMX files. Replace `src/main.ts` in the minimal starter. Passing the asset class installs the type on first use.

```ts
import { Application, Scene } from '@codexo/exojs';
import { TiledTileMapAssetType } from '@codexo/exojs-tiled';
import { TileMapNode } from '@codexo/exojs/tilemap';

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

The scene loader owns the map. `TileMapNode` borrows it for drawing. Keep the loader scope alive for as long as the node is visible. When removing the canvas from a host page, call `await app.destroy()`.

Use `TiledMap` as the type instead of `TiledTileMapAssetType` to inspect the parsed source or call `toTileMap()` yourself.

Bare suffix paths (`'maps/world.tmj'`) and id-addressed descriptors (`{ type: 'tileMap' }`, `{ type: 'tiledSource' }`) carry no runtime type and still need `extensions: [tiledExtension]` as an explicit opt-in.

## Native Tiled XML and mixed projects

Import the XML adapter only in applications that need it. Both asset types share the same parsed source and dependencies for a given URL.

```ts
import { Application } from '@codexo/exojs';
import { TiledXmlSourceAssetType, TiledXmlTileMapAssetType } from '@codexo/exojs-tiled/xml';

export async function inspectMap(app: Application) {
  const map = await app.loader.load({ type: TiledXmlTileMapAssetType, source: 'maps/world.tmx' });
  const source = await app.loader.load({ type: TiledXmlSourceAssetType, source: 'maps/world.tmx' });

  return { map, source };
}
```

The first request returns a `TileMap`, the second a `TiledMap`. The XML types accept TMX maps and JSON maps (`.tmj` or `.json`) with any combination of TSX/TSJ tilesets and TX/TJ object templates. Resolve a tileset image relative to the file containing the tileset. Templates use the map's tileset numbering after loading. The default JSON types require JSON dependencies throughout.

When both adapters are installed, request the source model using `TiledSourceAssetType` from `@codexo/exojs-tiled` or `TiledXmlSourceAssetType` from `@codexo/exojs-tiled/xml`. A request by `TiledMap` alone is ambiguous because only the runtime types claim file suffixes.

For bare `.tmx` paths, install `tiledXmlExtension` from the same entry in `ApplicationOptions.extensions` and declare the binding in the application.

```ts
declare module '@codexo/exojs/assets' {
  interface ExtensionKindMap {
    tmx: 'tileMapXml';
  }
}
```

The XML reader handles CSV, XML tile elements and base64 (plain, gzip or zlib), including infinite-map chunks. Use external images. Embedded image data and zstd are unsupported.

Save TMX, TSX and TX files as UTF-8, with or without a BOM. The native reader checks XML 1.0 well-formedness without DTDs, custom entities, schema validation or namespace expansion. It treats colons as part of a name, so `x:map` does not match `map`. It accepts the five predefined entities and decimal and hexadecimal character references. Byte inputs may omit the encoding or declare UTF-8 (also UTF8, case-insensitive). For already decoded strings the reader checks declaration syntax only. Comments and processing instructions are ignored. The reader never resolves external resources. The loader still resolves Tiled dependencies.

Each XML file can contain up to 32 Mi UTF-16 code units, 128 levels, 500,000 elements, 1,000,000 attributes, 1,000,000 references and 1,000,000 text or CDATA fragments. A name can contain up to 4,096 UTF-16 code units. An element can have up to 1,024 attributes. Polygons and polylines share a limit of 500,000 points per file.

The XML adapter limits both native and mixed maps to 4,096 finite layers or chunks with 8,388,608 cells total and image collections to local tile IDs below 1,000,000.

## Reading scene documents

Importing the package no longer types bare `.tmj` paths in TypeScript. Reading a scene document that contains `TileMapNode` before any node was serialized needs `app.serializers.register(TileMapNode)`.

## Before using an authored map

Loading validates known fields and resolves referenced tilesets and images. Object layers contain data until your code spawns objects or creates colliders. Infinite maps require a chunk-streaming policy. Loading the source document alone does not keep every tile resident.

Tileset resources acquired through the loader have loader-managed claims and dependencies. Do not manually destroy a shared tileset texture to unload one map. Give the map a scene or shorter-lived loader scope, and clean up the scene nodes that display it before releasing their required resources.

`TileMap`, `TileMapNode`, `TileMapView`, and the other runtime re-exports are the same bindings as in `@codexo/exojs/tilemap`, not independent adapter-specific classes.

## Isometric maps

`toTileMap()` converts standard Tiled isometric maps as well as orthogonal maps. It shares a `TileProjection` across the map, tile layers and object layers, with Tiled's horizontal origin (`map.height * tileWidth / 2`). Infinite maps retain signed chunk coordinates and stream through the same public chunk-source API. LDtk remains orthogonal.

Tiled object positions use logical pixels with `tileHeight` units per cell on both axes. Runtime object geometry stays in that logical space for physics. Use `objectLayer.getDisplayObject(object)` for placement and drawing; it projects shapes and applies group/layer display offsets. Imported object rotations are normalized to preserve Tiled's rotation after projection. Tile objects use Tiled's bottom-centre default alignment on isometric maps, retain their visual size and rotation, expose the image pivot as `rotationOrigin`, and keep the tileset drawing offset separate as on orthogonal maps.

See the **Isometric Landscape** example for Kenney artwork, cell picking, authored object colliders and an explicit physics presentation binding.

## Staggered and hexagonal maps

`toTileMap()` also converts staggered and hexagonal maps with Tiled's stagger axis, stagger index and hex side length. Cells draw and pick exactly as in the editor, objects stay in plain pixels as Tiled stores them, and hexagonal tiles may be flipped but not turned by 60° or 120°. Tile collision and grid navigation work on rectangular cells and throw for these grids.

## Collection-of-images tilesets and templates

A collection-of-images tileset converts to a runtime `TileSet` with one texture per tile, drawn at its own size and in cell order. Objects placed from templates inherit fields and properties when the map loads. Instance properties override inherited ones by name.

## Typed asset imports

The Node-safe `@codexo/exojs-tiled/formats` entry exports `tileMapImport` for JSON and `tileMapXmlImport` for TMX. Register them in `@codexo/exojs-build`'s `assetTypes` for typed imports and `exo assets types`. When JSON maps reference XML files, use a single entry `{ ...tileMapXmlImport, extensions: ['tmx', 'tmj'] }` to generate XML-capable descriptors for both suffixes.

## Learn more

- [Tiled maps guide](https://exoridus.github.io/ExoJS/guide/assets/tiled-maps/) explains the normal import workflow and format boundaries.
- [Infinite maps](https://exoridus.github.io/ExoJS/guide/rendering/infinite-maps/) explains chunk sources and residency.
- [Worlds and spawning](https://exoridus.github.io/ExoJS/guide/assets/worlds-and-spawning/) turns authored objects into owned game objects.
- [API reference](https://exoridus.github.io/ExoJS/api/tiled-map/) documents the parsed model; [TileMap](https://exoridus.github.io/ExoJS/api/tile-map/) documents the runtime model.

## License

MIT
