# ExoJS asset library

For workspace examples and exported Playground projects only. For a standalone application, start with [loading your own assets](https://exoridus.github.io/ExoJS/guide/assets/loading-and-resources/). For an example, [set up the checkout](../../CONTRIBUTING.md#one-time-clone-setup) and choose a descriptor below.

This private workspace package supplies official examples, guides, Playground projects, and loader tests. Importing the library creates passive descriptors. The ExoJS loader acquires and owns the resources you ask it to load.

```ts
import { Scene } from '@codexo/exojs';
import { assets } from '@codexo/exojs-assets';
import { ship } from '@codexo/exojs-assets/textures';

export class AssetScene extends Scene {
  override async load(): Promise<void> {
    this.loader.get(ship);
    await this.loader.load(assets.music.atmosphericSynth);
  }
}
```

Textures, sounds, music, fonts, models, animations, tilemaps, atlases, effects, and videos have named category imports. The package is bundled with relevant Playground exports. The export also contains the exact required content bytes and attribution.

## Running with Vite

In the workspace, build the asset library with `pnpm --filter @codexo/exojs-assets build`. Use the same Vite plugin as the Playground scaffold in local examples.

```ts
import { assetLibrary } from '@codexo/exojs-assets/vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [assetLibrary()] });
```

The plugin keeps the paths needed by loaders that follow relative references, including external glTF resources, Tiled tilesets, Aseprite sheets and bitmap-font pages. Production Vite builds emit descriptors retained in the bundle and the files those descriptors require. A dynamic lookup or iteration may retain an entire category or catalog. Set `mediaRoot` to use a selective host directory such as the one supplied by a Playground export.

Maps, animations and models expose their source in an ordinary descriptor. Pass the `source` to the relevant extension when you need the parsed resource. For example, `assets.models.wayfarer.source` goes to `GltfAssetType` and `assets.tilemaps.tinyDungeonXml.source` goes to `TiledXmlTileMapAssetType`.

## Content and fixtures

Edit `catalog.json` and the canonical content under `examples/assets/`, then run `pnpm --filter @codexo/exojs-assets generate`. The generator produces descriptors, content hashes, dependency paths and attribution. The `media/` directory is generated for browser serving. Each manifest identifies its original content using SHA-256, so versioned hosts can keep older bytes when the logical path stays the same. Cooking tools can read the original logical paths and dependency closure from the manifest.

```ts
import { fixtures } from '@codexo/exojs-assets/fixtures';

const { descriptor, metadata } = fixtures.gltf.simpleSkin;
```

The technical fixture view uses the same descriptors and content as examples. The compact video clips identify their container, codec, color tags, frame count and duration. Decoder availability and HDR rendering depend on the browser and device. PNG, WebP and AVIF alpha describe the source files. Runtime premultiplication is controlled by the loader and upload path.

See [the manifest](manifest.json) for provenance and [third-party notices](THIRD_PARTY_NOTICES.md) for attribution and original license texts.
