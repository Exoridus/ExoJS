# @codexo/exojs-ldtk

Load LDtk projects into ExoJS's format-neutral tilemap and world runtime. Use an eager map for a small project or a project runtime for independently owned levels.

## Install

```sh
npm install --save-exact @codexo/exojs @codexo/exojs-ldtk
```

Core is a peer dependency and includes the tilemap runtime. Load by class: the adapter installs its asset types on the loading `Application` on first use, and `TileMapNode` brings its own renderer, so no `extensions` entry is needed.

```ts
import { Application, Scene } from '@codexo/exojs';
import { LdtkMap } from '@codexo/exojs-ldtk';
import { TileMapNode } from '@codexo/exojs/tilemap';

class LevelScene extends Scene {
  override async load(): Promise<void> {
    const world = await this.loader.load({ type: LdtkMap, source: 'levels/world.ldtk' });
    const level = world.getLevelByName('Level_0') ?? world.levels[0];

    if (level === undefined) {
      throw new Error('The LDtk project contains no loadable level.');
    }
    this.root.addChild(new TileMapNode(level));
  }
}

const app = new Application({
  scenes: { LevelScene },
  canvas: { width: 800, height: 600, mount: 'body' },
  loader: { basePath: new URL('assets/', document.baseURI).href },
});

await app.start(LevelScene);
```

Serve the project and its referenced files beneath the asset base. Each LDtk level becomes its own `TileMap`; loading a project does not automatically select or display every level.

## Eager or streamed?

`{ type: LdtkMap, source: path }` converts all levels up front. `{ type: LdtkProject, source: path }` exposes a world layout and a runtime that can acquire levels individually. External `.ldtkl` payloads are fetched when required; an embedded level's JSON is already part of the project document. Deferred conversion does not remove bytes that the initial document contains.

The project runtime supplies level ownership, not the game's streaming policy. Choose which levels to load, bound concurrency, and release their runtime handles when they are no longer needed. Use the Guide's failure and cancellation workflow rather than retaining non-null assertions against authored level names.

## Migrating from extension registration

```diff
- import { ldtkExtension } from '@codexo/exojs-ldtk';
- const app = new Application({ extensions: [ldtkExtension] });
- await loader.load({ type: 'ldtkMap', source: 'levels/world.ldtk' });
+ import { LdtkMap } from '@codexo/exojs-ldtk';
+ const app = new Application();
+ await loader.load({ type: LdtkMap, source: 'levels/world.ldtk' });
```

Importing the package no longer types bare `.ldtk` paths in TypeScript. Bare paths and the id-addressed `{ type: 'ldtkMap' }` / `{ type: 'ldtkProject' }` descriptors carry no runtime type and still need `extensions: [ldtkExtension]` as an explicit opt-in.

## Authored data and ownership

Tile rendering, entity spawning, IntGrid collision, and pathfinding are separate uses of authored data. A visible layer does not create a physics body automatically. `createLdtkIntGridCellSource` exposes cell data for the tilemap-physics bridge when that is the intended collision source.

A loader-acquired map and its texture dependencies remain claim-owned. `LdtkMap.destroy()` releases its owned runtime maps, not arbitrary scene nodes or shared loader textures. Remove displaying nodes at their owner boundary and release asset claims through their scope. Import the format-neutral rendering nodes, including `TileMapNode`, from `@codexo/exojs/tilemap`; the adapter owns LDtk loading and conversion.

## Typed asset imports

The `@codexo/exojs-ldtk/formats` entry exports `ldtkMapImport` and `ldtkProjectImport` for `@codexo/exojs-build`'s typed asset imports and `exo assets types`: `.ldtk` files then import as descriptors typed with the names inside them: the eager `LdtkMap` as the default export and the streaming `LdtkProject` as `project`. The entry loads in Node without a browser or an application.

## Documentation

[LDtk guide](https://exoridus.github.io/ExoJS/en/guide/assets/ldtk/) · [Worlds and level streaming](https://exoridus.github.io/ExoJS/en/guide/assets/worlds-and-spawning/) · [LdtkMap API](https://exoridus.github.io/ExoJS/en/api/ldtk-map/)

## License

MIT © Codexo
