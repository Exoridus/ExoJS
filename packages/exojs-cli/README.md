# @codexo/exojs-cli

Command line tools for ExoJS projects. Run the package with `npx`; there is nothing to install permanently and nothing pinned to an engine version.

```sh
npx --package @codexo/exojs-cli exo --help
```

## `exo serve [dir]`

Serves an already-built app over HTTP. It is a file server, not a toolchain: nothing is watched, bundled or transformed. What it adds over a generic static server is the part a built ExoJS app actually needs.

- The content types the engine's formats depend on. A generic server labels `.wasm`, `.ktx2` and `.exoa` `application/octet-stream`, and `WebAssembly.instantiateStreaming` then refuses the response rather than guessing.
- `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which is what makes `SharedArrayBuffer` and a high-resolution clock available.
- A fallback to `index.html` for a path that matches no file, so client-side routes resolve.

```sh
npx --package @codexo/exojs-cli exo serve dist --port 8080
npx --package @codexo/exojs-cli exo serve dist --no-spa
npx --package @codexo/exojs-cli exo serve dist --no-cross-origin-isolation   # for embedded third-party content
```

## `exo create [name]`

Scaffolds a new app. Identical to `npm create exo-app`: both run the same scaffolder over the same templates.

```sh
npx --package @codexo/exojs-cli exo create my-game --template game-starter
```

## `exo doctor [dir]`

Checks whether an installed project can run what it asks for: the Node version `@codexo/exojs` declares, a single package manager, one version line across the engine and its extensions, and browser targets that can reach WebGL2 and WebGPU. One line per check, with a command for each failure.

```sh
npx --package @codexo/exojs-cli exo doctor
```

## `exo assets pack <pack-description> [--manifest <path>]`

Packs the assets a JSON pack description lists into one `.exoa` container, which the engine unpacks in a single request through `loader.loadContainer()`.

```json
{
  "output": "../dist/level1.exoa",
  "assets": [
    { "source": "images/hero.png", "type": "texture", "file": "hero.png", "mime": "image/png" },
    { "source": "audio/jump.wav", "type": "sound", "file": "jump.wav" },
    { "source": "data/level1.json", "type": "json", "file": "level1.json" }
  ]
}
```

```sh
npx --package @codexo/exojs-cli exo assets pack assets/level1.json
```

`source` is the logical path the entry stands in for - the same string a network load would use, so a packed asset and a loose one are one identity. `file` is where the bytes are read from at pack time. Every path inside the description - `output` included - resolves against the description's own directory, which is why the example above writes into `dist/` from a description that lives in `assets/`.

The container is compressed in blocks that span several assets, so compression sees shared context across them, and each block is kept compressed only where that is actually smaller - already-compressed payload such as PNG, KTX2, audio and video is stored as it is. There is nothing to configure.

With `--manifest <path>`, the pack is written next to `output` under a content-addressed name (`level1.<hash>.exoa`) and the asset manifest at `<path>` is created or updated to point at it. Unlike the paths inside the description, `--manifest` resolves against the current directory, and the pack has to land inside the manifest's own directory - here both are `dist/`:

```sh
npx --package @codexo/exojs-cli exo assets pack assets/level1.json --manifest dist/assets.json
```

A pack file named after its own hash changes its URL exactly when its bytes change, so it can be served with an immutable cache lifetime, and the manifest is the one URL a client has to re-read. Packing each pack in its own invocation builds one manifest holding all of them; the pack is named after the description's optional `"name"`, or after the `output` file's stem. A pack file that a re-pack replaces is left on disk, because a deployment still serving the previous manifest is still handing out that name. The engine reads the manifest with `loader.loadManifest(url)` and loads a pack with `loader.loadContainer(manifest.pack('level1'))`.

Concurrent pack commands targeting the same manifest serialize their updates. Each successful invocation preserves the other pack names; for the same name, the last committed update wins. Complete pack bytes are published before the manifest points at them. The command waits up to ten seconds for another writer, then fails with the lock path rather than overwriting its work.

Coordination is for cooperating processes on one host, in the same process namespace, using a local filesystem. The adjacent `<manifest>.lock` directory records its owner's hostname and PID. A later invocation recovers a lock only when that local PID is proven absent; elapsed time alone never makes a lock stale. A foreign host, inaccessible process, reused live PID or unrecognizable owner record requires inspection before manual cleanup. A killed process can leave uniquely named `.tmp` files or private `.lock-*` directories; subsequent commands ignore them. Remove such leftovers only after confirming their writer has stopped. Network filesystems, cross-host writers and power-loss durability are outside this coordination contract.

## `exo assets types <asset-root> (--out <file> | --declarations) [--formats <module>] [--check] [--watch]`

Types what the authored files under `<asset-root>` contain, so lookups by a misspelled layer, tag, sprite or bone fail to compile. The formats come from the installed ExoJS packages' `/formats` entries, or from `--formats <module>`, whose default export lists them:

| File                                                                          | Typed names                                                                |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `*.tmj` (Tiled)                                                               | tile, image and object layers, tilesets, object types and their properties |
| `*.ldtk` (LDtk)                                                               | worlds, levels, layers, tilesets, entities and their fields                |
| `*.aseprite.json`                                                             | frame tags, layers, slices                                                 |
| `*.skeleton.json`                                                             | bones, slots, skins, attachments, constraints, animations                  |
| `*.spritesheet.json`                                                          | frame and animation names                                                  |
| `<name>.sprites.json` beside `<name>.ogg` (or `.mp3`, `.wav`, `.m4a`, `.aac`) | sound sprite names                                                         |

`--out` writes one module for projects without `@codexo/exojs-build`'s typed imports:

```sh
npx --package @codexo/exojs-cli exo assets types assets --out src/assets.generated.ts
```

Each file becomes an exported schema and a plain descriptor named after its root-relative path (`maps/world.tmj` becomes `mapsWorld` and `MapsWorldTileMap`); pass the descriptor to `load()` and the resource is typed with the schema. The module holds only types and plain objects, so importing it loads nothing. Descriptor sources are relative to the asset root, which should be the loader's base path.

`--declarations` writes the declaration beside each asset that typed imports resolve to (`world.d.tmj.ts`) and removes those of removed assets. Run it before `tsc` when the bundler has not, with the same format list the bundler config uses:

```sh
npx --package @codexo/exojs-cli exo assets types public --declarations --formats asset-formats.ts
```

The output is byte-stable and files are rewritten only when they change. `--check` writes nothing and exits 1 when the output is missing or stale, for CI. `--watch` regenerates after every burst of changes, including changes to referenced files outside the root, and reports malformed files without stopping. A one-shot run lists every file it cannot type as `<path>: <reason>` and exits non-zero.

## Versioning

This package is versioned independently of the engine. It is installed once and never pinned to an engine release, so its version says nothing about which `@codexo/exojs` a project uses.

## License

MIT © Codexo
