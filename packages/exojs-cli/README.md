# @codexo/exojs-cli

Check a project, serve a built application or prepare assets with the `exo` executable. Use Node.js 24 or newer. From your project directory, run a one-off check with `npx --package @codexo/exojs-cli exo doctor`.

## Preview a production build

```sh
npm install --save-dev --save-exact @codexo/exojs-cli
npm run build
npx exo serve dist --port 8080
```

This assumes a build script that writes to `dist/`, as in the [Vite starter](https://exoridus.github.io/ExoJS/next/guide/getting-started/setup/). Open the printed address, then press Ctrl+C to stop the server. Run `npx exo --help` for the installed version's options. Check [deployment](https://exoridus.github.io/ExoJS/next/guide/shipping/deployment/) before sharing a build.

## `exo serve [dir]`

Serves an already-built app over HTTP. It is a file server, not a toolchain: nothing is watched, bundled or transformed. What it adds over a generic static server is the part a built ExoJS app actually needs.

- The content types the engine's formats depend on. A generic server labels `.wasm`, `.ktx2` and `.exopack` `application/octet-stream`, and `WebAssembly.instantiateStreaming` then refuses the response rather than guessing.
- `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which is what makes `SharedArrayBuffer` and a high-resolution clock available.
- A fallback to `index.html` for a path that matches no file, so client-side routes resolve.

File responses support byte ranges, strong SHA-256 ETags and `If-Match`, so an ExoPack with its default version-binding policy works through `exo serve`. Responses stream from an open file handle with bounded buffers. The preview server hashes a file once on first access to each observed filesystem version and caches up to 64 small version records; it does not retain entire packs in memory. That first hash is a sequential server-side read, even when the client requests only a small range. Publish changed content by atomic file replacement; the production pipeline already does so. A CDN or production content service can provide its own stable validators without this preview-server startup work.

```sh
npx --package @codexo/exojs-cli exo serve dist --port 8080
npx --package @codexo/exojs-cli exo serve dist --no-spa
npx --package @codexo/exojs-cli exo serve dist --no-cross-origin-isolation   # for embedded third-party content
```

## `exo create [name]`

Creates a project with the version of `create-exo-app` installed with the CLI. To select a specific starter version, pin it directly. For example, `npm create exo-app@0.23.1 my-game` runs the v0.23.1 starter.

```sh
npx --package @codexo/exojs-cli exo create my-game --template game-starter
```

## `exo doctor [dir]`

Checks whether an installed project can run what it asks for: the Node version `@codexo/exojs` declares, a single package manager, one version line across the engine and its extensions, and browser targets that can reach WebGL2 and WebGPU. One line per check, with a command for each failure.

```sh
npx --package @codexo/exojs-cli exo doctor
```

## Project assets and ExoPack

Run the shorter `exo` commands below in npm scripts or with `npx exo` after installing the CLI locally. Install `@codexo/exojs-build` as a dev dependency if your configuration imports it.

`exo assets init` creates a minimal project configuration, asset root and generated-type reference. The canonical `exo.config.ts` can be as small as:

```ts
import { defineConfig } from '@codexo/exojs-build';

export default defineConfig({ assets: { root: './assets', pack: true } });
```

Use `exo assets init --config exo.config.json` for a JSON configuration. Default initialization rejects any existing canonical config before creating files; an explicit `--config` can intentionally select a separate standalone destination. Configuration paths resolve from the config file, independently of the working directory. Automatic discovery rejects ambiguous competing files. The CLI loads configuration through Node ESM/type stripping: use erasable TypeScript and explicit local import extensions, without relying on bundler aliases or TypeScript path mappings.

```sh
exo assets init
exo assets types
exo assets types --watch
exo assets types --check
exo assets pack
exo assets analyze --target mobile --json
exo assets pack --target mobile --json
exo assets pack --watch
```

Complete asset-root inclusion is the default, so dynamic strings do not silently disappear from production. Include/exclude globs, multiple roots and prefixes, content groups, target overrides, cooking rules and generated path definitions use one configuration. Known references to excluded or missing content fail the build. `types` is independent of cooking; it follows additions, changes and deletions, preserves unchanged timestamps and exits 1 in `--check` mode when generated files are stale.

`pack` cooks only missing or changed representations, then writes one or more immutable `<group>.<fileHash>.exopack` files and atomically publishes `assets.manifest.json`. The file hash covers all physical bytes, including signatures; the manifest's separate `indexHash` describes the active asset index. Old files remain available for the previous deployment, including when a signing key rotates without changing logical content. With Vite's default output-directory cleanup, run `exo assets types && vite build && exo assets pack`, or configure separate output ownership.

The runtime mounts packs explicitly and loads the same logical references through its existing Loader. Mounting reads metadata; it does not instantiate every resource. Browser tools are optional, and ordinary loose-file loading remains available.

### Inspect, verify and extract

```sh
exo assets list game.exopack --json
exo assets inspect game.exopack --json
exo assets verify game.exopack
exo assets extract game.exopack textures/player.png --out extracted-player
exo assets unpack game.exopack --out extracted-game
exo assets diff old.exopack new.exopack --json
exo assets compact game.exopack --out compact.exopack
exo assets reconstruct old.exopack new.exopack --out staged.exopack
```

Extraction requires a new output directory and uses the actual cooked suffix. A logical PNG cooked to KTX2 extracts as KTX2; extraction does not reconstruct the original lossy source. Verification checks the active blocks and full asset hashes. Inspection and mounting never execute stored scripts. `reconstruct` demonstrates verified reuse of active blocks; obsolete patch gaps may be zero-filled, so whole physical files can differ while their validated active index and payload match. Publisher authenticity requires signature verification with independently trusted keys.

### Protected builds

The Linux filesystem nonce allocator can create a fresh raw AES-256 key and durable ledger together:

```sh
exo assets keygen content.key --nonce-dir /trusted/shared/nonces
exo assets pack --key-file content.key --key-id content-v1 --nonce-dir /trusted/shared/nonces
exo assets pack --sign-key-file publisher.pem --sign-key-id publisher-v1
exo assets verify game.exopack --trust-key-file publisher-public.pem --trust-key-id publisher-v1 --require-signature
```

Key files are explicit private inputs; key bytes are never command-line arguments, public config or reports. Encryption and signatures can be used together. Preserve and share the nonce ledger across every build using that key; losing or rolling back its state requires key rotation. This allocator rejects unsupported hosts before writing a key. Other platforms can use the build API with a platform-native durable nonce sequence. Reading protected packs, signature tooling and ordinary unencrypted packaging do not depend on the allocator.

The [complete content pipeline guide](https://github.com/Exoridus/ExoJS/blob/next/docs/architecture/exopack-pipeline.md) covers configuration, cooking, typed imports, strict paths, key providers, update contracts and current limitations. The [qualification report](https://github.com/Exoridus/ExoJS/blob/next/docs/architecture/exopack-pipeline-qualification.md) includes reproducible checks and actual KTX validation results.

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

The CLI and the engine have separate release schedules. Check the project's `package.json` for its engine version.

## License

MIT © Codexo
