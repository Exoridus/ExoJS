# @codexo/exojs-aseprite

Load native Aseprite documents or exported JSON sprite sheets as typed ExoJS assets, preserving tagged animation sequences, frame timing, layers and slices.

## Install

```sh
npm install --save-exact @codexo/exojs @codexo/exojs-aseprite
```

The example targets the 0.23 line. Install matching minor versions of the adapter and its Core peer. The [format guide](https://exoridus.github.io/ExoJS/guide/assets/aseprite/) covers export settings and dependencies.

## Play a tagged animation

Put the exported JSON at `public/assets/sprites/hero.json` and keep its referenced image at the relative path in the export. Include a `walk` tag to see the animation. Replace `src/main.ts` in the minimal starter. Passing the asset class installs the type on first use.

```ts
import { Application, Scene } from '@codexo/exojs';
import { AsepriteSheet } from '@codexo/exojs-aseprite';

class CharacterScene extends Scene {
  override async load(): Promise<void> {
    const sheet = await this.loader.load({ type: AsepriteSheet, source: 'sprites/hero.json' });
    const character = sheet.createAnimatedSprite();

    if (sheet.clips.has('walk')) {
      character.play('walk');
    }
    character.setPosition(100, 100);
    this.root.addChild(character);
  }
}

const app = new Application({
  scenes: { CharacterScene },
  canvas: { width: 800, height: 600, mount: 'body' },
  loader: { basePath: new URL('assets/', document.baseURI).href },
});

await app.start(CharacterScene);
```

The scene loader holds the sheet and its texture while the character is in use. The animation system advances the attached sprite automatically. Both Array and Hash exports work. When removing the canvas from a host page, call `await app.destroy()`.

## Native documents

The optional `/binary` entry loads a standalone `.ase` or `.aseprite` file. No companion image is needed. This helper uses the application loader, so its texture can outlive a scene. Attach the returned sprite to the scene that will draw it.

```ts
import { Application } from '@codexo/exojs';
import { AsepriteBinaryAssetType } from '@codexo/exojs-aseprite/binary';

export async function loadHero(app: Application) {
  const sheet = await app.loader.load({ type: AsepriteBinaryAssetType, source: 'sprites/hero.aseprite' });
  const character = sheet.createAnimatedSprite();

  if (sheet.clips.has('walk')) {
    character.play('walk');
  }
  return character;
}
```

The result is the same `AsepriteSheet` as for JSON exports. The loader owns its generated sRGB texture. It packs untrimmed frames into one atlas, preserving their source dimensions and timing. Loading compressed cels requires `DecompressionStream`. The decoder supports raw, zlib and linked images, RGBA, grayscale and indexed color, nested groups, layer visibility, z-order, opacity and all 19 blend modes in the [Aseprite format](https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md). Tag, layer and slice text and colors are preserved. Editor-specific properties are ignored.

Tilemaps and tilesets, reference layers, precise cel bounds, external files, embedded ICC profiles and fixed gamma are rejected. Export these documents to JSON and PNG first. File, atlas and individual cel sizes are each capped at 64 MiB, with up to 4096 frames, 4096 layers, 64 levels of nesting and 8192 pixels per atlas side. Additional limits bound chunk counts, metadata and total compositing work.

To load bare paths or use the `asepriteBinary` id, install `asepriteBinaryExtension` from `@codexo/exojs-aseprite/binary` in the application's `extensions`. With both extensions installed, `AsepriteSheet` can select the format by its suffix. Use an explicit type such as `AsepriteBinaryAssetType` or `AsepriteAssetType` for ambiguous paths. To type bare native paths in that application, add this declaration.

```ts
import '@codexo/exojs';

declare module '@codexo/exojs/assets' {
  interface ExtensionKindMap {
    ase: 'asepriteBinary';
    aseprite: 'asepriteBinary';
  }
}
```

## Before using a JSON export

Always name the `AsepriteSheet` type explicitly. The adapter does not claim all `.json` files, so loading the same URL as a bare JSON path does not parse an Aseprite sheet.

Tag names must exist in the export. Direction expands the tag's frame sequence; per-frame hold durations take precedence over the display-average FPS. Clip repeat counts describe complete cycles, not the additional-repeat convention of a property tween.

A loader scope owns its asset claims, including the referenced image dependency. Scene teardown releases scene claims; manually destroying a shared texture is not the way to unload one character. The sheet's metadata does not automatically create gameplay colliders or UI behavior from slices.

## When to register types explicitly

Register `asepriteExtension` for ID-based `{ type: 'asepriteSheet' }` loads or bare `.aseprite.json` paths. Plain `.json` paths stay JSON.

## Typed asset imports

The `@codexo/exojs-aseprite/formats` entry exports `asepriteSheetImport` for `.aseprite.json` and `asepriteBinaryImport` for `.ase` and `.aseprite`. Register either or both with `@codexo/exojs-build`'s typed asset imports or `exo assets types` to import descriptors typed with the tag, layer and slice names inside each file. The native analyzer reads metadata in Node without inflating images. Pixel data is decoded at runtime.

## Documentation

[Aseprite guide](https://exoridus.github.io/ExoJS/guide/assets/aseprite/) · [Animation guide](https://exoridus.github.io/ExoJS/guide/rendering/animation/) · [AsepriteSheet API](https://exoridus.github.io/ExoJS/api/aseprite-sheet/) · [Hero sheet example](https://github.com/Exoridus/ExoJS/blob/next/examples/guides/aseprite/hero-sheet.ts)

## License

MIT © Codexo
