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

## Asset Browser

Open Tools → Asset Browser. Press `/` to search across types, authors, file names and licenses. Clear the query to return to the active category. Use the up and down arrow keys in the list or Previous and Next below the image. On narrow screens use Library or Inspect. Escape dismisses the source view or a drawer.

- **Night gate** projects Greg Zaal's two environments through a native ShaderFilter. Tap the courtyard or use Pulse. Toggle Effect to compare the plate. The GLSL and WGSL buttons show the running sources. The aperture uses an analytic hemisphere and an approximate ground reflection at 70% of the frame. It has no scene depth intersections. Scanline and Fresnel terms adapt Daniel Ilett's [Basic Hologram](https://cc0shaders.com/2026-10-09-basic-hologram-001/) under [CC0](https://cc0shaders.com/why-cc0/). The reference archive `basic-hologram-godot-4.7.2.zip` contains `BasicHologram_Code/BasicHologram.gdshader` and a CC0 dedication. SHA-256 `db819fa5961ddcca1dab7408562fda3796b952692973292a0ed9f3442a1acb92`. The projection, pulse, arc pattern and distortion are original. No third-party shader runtime or source pack is required.
- **Ion drift** is an original native 2D VFX document. The two emitters borrow the existing CC0 Kenney Particle Pack maps. Data displays a document with your edited defaults. Preserve the relative layout under `vfx/` and `images/` when saving it outside this catalog.
- **Alloy plates** uses PbrMaterial3D on a sphere. Orbit and tilt it in the light. Enable Ion orbit to add an original, seeded 3D particle path around the surface and include the effect in Code. The normal map uses the OpenGL convention. The linear ORM texture supplies occlusion, roughness and metallic channels with one texture handle.
- **Models** instantiates glTF through GltfAssetType. Orbit, zoom and play embedded clips. Large scenes are loaded only on selection. Nonvisual buffers remain available for download.

On hosts with HTTP byte ranges the gate reads just the projection blocks. The inspector reports actual pack bytes, with separately loaded scene files listed below. A server that ignores ranges can return a complete file up to the catalog size. Seeking small emitters uses CPU simulation for consistency. For a pause longer than 59 seconds, the copied example uses a representative 1.55-second particle frame to stay within the native replay limit.

Use Save preset to inspect and save a JSON copy of the active controls. Import accepts the matching asset's settings only. Code creates TypeScript for an ExoJS workspace with the asset package available. The file download is the original catalog entry. Links for companions use their logical paths. Each ExoPack is self-contained and can also be opened in the separate ExoPack inspection tool.

### Rebuild the showcase packs

Use a built workspace, ImageMagick 7.1.1-43 Q16 with WebP, unzip and FFmpeg 7.1.6 with libwebp and the v360 filter. Download the following original files into `.workspace/open-assets/` with the listed base names. The preparation script verifies the exact input hashes. Never substitute a revised upstream archive without reviewing its contents and license.

| File                                                                                                  | Publisher and use                                                                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [zwinger_night_4k.hdr](https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/zwinger_night_4k.hdr)     | [Zwinger Night](https://polyhaven.com/a/zwinger_night), graded courtyard             |
| [zwinger_night_1k.hdr](https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/zwinger_night_1k.hdr)     | Greg Zaal, unmodified RGBE lighting, separate pack key                               |
| [fish_eagle_hill_2k.hdr](https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/fish_eagle_hill_2k.hdr) | [Fish Eagle Hill](https://polyhaven.com/a/fish_eagle_hill), portal destination       |
| [MetalPlates016A_1K-JPG.zip](https://ambientcg.com/get?file=MetalPlates016A_1K-JPG.zip)               | [Metal Plates 016 A](https://ambientcg.com/view?id=MetalPlates016A), five input maps |

From the repository root, run `node --import tsx scripts/prepare-open-assets.ts`. Check the receipts and compare `.workspace/cooked/` against the matching files under `examples/assets/packs/`. For a deliberate revision, update the hash-bearing names in the catalog and its media records, replace only the corresponding pack and regenerate the library. Encoding differences across native codec builds can change the hashes. No preparation tools or remote asset servers are used in the browser.
