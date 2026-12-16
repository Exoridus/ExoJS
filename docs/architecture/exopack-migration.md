# Migrating ExoA content to ExoPack

ExoPack extends the existing Loader with mounted, demand-driven storage. It replaces the acquisition model of new production content while preserving normal logical references, asset types, decoding, scopes and residency. Renaming an `.exoa` file to `.exopack` is not a conversion: the headers, indexes, block representation and trust metadata differ.

This development branch deliberately preserves the v0.22 ExoA reader/writer, legacy CLI invocation and `loadContainer()` API. The actual released v0.22 baseline must be reconciled and the replacement workflows qualified before those production paths can be retired. Until that release and integration gate is complete, ExoA removal is a documented migration blocker, not an already completed breaking change. This work does not introduce migration requirements into pending v0.22 qualification.

## The runtime change

The legacy API loads the container's asset set and gives the caller its ownership scope:

```ts
const level = await app.loader.loadContainer('/content/level.exoa');
// Every entry selected by that operation has been acquired through the Loader.
// Releasing the returned scope releases that operation's ownership claims.
level.destroy();
```

An ExoPack mount registers available sources and authenticates required metadata. It does not create an equivalent ownership claim for every entry. The existing scopes acquire the resources the application asks for:

```ts
import { AssetPack } from '@codexo/exojs/exopack';

const pack = new AssetPack('/content/base.exopack');
await app.loader.mount(pack);

const level = app.loader.createScope({ name: 'level-1' });
const player = await level.load('textures/player.png');
const theme = await level.load('audio/theme.ogg');

// Use player and theme through the application's ordinary resource APIs.
level.destroy();
app.loader.unmount(pack);
await pack.close();
```

If the old workflow depended on eagerly loading every entry, explicitly load the required generated catalog or a named group through the same scope. Do not equate mounting with preloading. Direct `pack.prefetch()` acquires selected blocks and can traverse dependency metadata, but it does not instantiate application-bound resources or create scope claims.

The Loader borrows an `AssetPack`. Unmounting removes it from future source resolution; already canonicalized acquisitions can finish, and resources owned by other scopes remain resident under the existing rules. Closing the pack is the source owner's separate action after borrowers and reads are finished. Several applications can share passive descriptors and can explicitly coordinate a shared pack source, while each application retains independent runtime ownership.

Mounts reject duplicate logical keys unless `{ collision: 'replace' }` is explicitly supplied. Replacing a provider changes future acquisitions; existing owners keep their current resource until release or explicit reload. A failed authentication, decryption or packed acquisition is an error and does not silently request a loose URL instead.

## Preserve the logical namespace

Keep the logical `source` from an ExoA entry as the new asset key when it already follows the portable key rules. Physical source paths and runtime URL bases are separate concerns:

| Existing concept                             | ExoPack equivalent                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| ExoA entry `source: 'textures/player.png'`   | Logical key `textures/player.png`.                                                               |
| Pack-description `file: '../art/player.png'` | File discovered under an explicit asset root, optionally given a logical prefix.                 |
| Loader base path `/game/assets/`             | The same loose-acquisition base, captured for logical-key registration when the pack is mounted. |
| Container URL `/download/level.exoa`         | Independent source URL such as `/download/base.exopack`.                                         |
| ExoA block/asset position                    | ExoPack spans and physical block positions; these are not resource identities.                   |
| Original source suffix                       | Logical key suffix; the actual cooked format is recorded separately.                             |
| Type/variant/resource-relevant options       | Existing asset identity distinctions; do not combine resources solely because their bytes match. |

For example, `{ root: './art', prefix: 'textures' }` maps `./art/player.png` to `textures/player.png`. The runtime need not expose an `art` directory. With loose development files served under `/game/assets/`, set the Loader's normal base path and the Vite asset source route consistently, then mount production content against that same logical base. Configure the base before mounting; changing a base afterward does not relabel an already registered mount.

The new portable key rules normalize Unicode to NFC and reject absolute paths, drive prefixes, backslashes, traversal, queries/fragments, empty path segments and control characters. Discovery additionally rejects keys that collide after case folding. Audit existing handwritten ExoA keys that contain leading slashes, query-based variants, or platform-specific paths rather than stripping them silently. Explicit external HTTP URLs continue to use ordinary loading and are not implicit aliases for mounted keys.

Relative dependencies remain relative to the parent asset's logical directory. `worlds/chapter1/level.tmj` can reference `../../shared/terrain.tsj` whether both files are in one pack or assigned to different packs. Configure roots and prefixes that preserve that logical relationship, and mount the required group set before use. The original source directory layout does not have to exist on the production server. The pipeline diagnoses known missing/excluded local dependencies; arbitrary custom schemas need an existing format analyzer or explicit rule dependency list.

## Rebuild from source content

Create one canonical project configuration instead of translating every old pack description into an independent configuration system:

```ts
// exo.config.ts
import { defineConfig } from '@codexo/exojs-build';

export default defineConfig({
  assets: {
    roots: [
      { root: './art', prefix: 'textures' },
      { root: './audio', prefix: 'audio' },
      { root: './data', prefix: 'data' },
    ],
    pack: { layout: 'patch', compression: 'auto' },
  },
});
```

Start with byte-preserving cooking and one pack. `exo assets types` generates definitions independently; `exo assets pack` includes complete roots, validates known dependencies and publishes the pack set. Compare the generated keys against the old ExoA entry sources before changing runtime mounts. Explicitly exclude authoring-only files such as Photoshop documents when the roots contain them; dynamic application strings are not inferred by source-code analysis.

After the identity migration works, add selected cooking rules. PNG-to-KTX2 preserves the logical key and texture resource type. A deliberate resource-type change requires an explicit rule/type definition and corresponding descriptors in loose development. Inspect and extract the resulting representation:

```sh
exo assets pack
exo assets inspect dist/assets/base.<fileHash>.exopack --json
exo assets verify dist/assets/base.<fileHash>.exopack
exo assets extract dist/assets/base.<fileHash>.exopack textures/player.png --out cooked-player
```

The `base.<fileHash>.exopack` name comes from the actual build report or deployment manifest. Its hash covers all physical bytes, including signatures. The manifest's separate `indexHash` describes the active index. Rotating a signing key preserves prior signed artifacts under their previous names. A PNG key cooked to KTX2 extracts as `textures/player.ktx2`; lossy source restoration is not promised. This release does not provide an ExoA-to-ExoPack binary converter. Rebuilding from the original source assets preserves information, ownership metadata and reproducible cooking settings. For content whose only remaining source is an ExoA archive, recover it with the existing qualified reader/export workflow and establish source files before rebuilding; do not feed unverified metadata to a new writer blindly.

## Typed imports and manifests

Typed relative asset imports still produce passive descriptors. Their sources now use the explicitly configured logical namespace, so check that old public-directory-relative keys agree with new roots and prefixes. Ordinary JSON/JavaScript modules and `?url`/`?raw` imports retain their bundler meaning. The generated project path map is optional; strict paths are an explicit project choice and require an explicit descriptor for truly dynamic or external strings.

ExoA's existing `AssetManifest` and `loader.loadManifest()` describe the legacy container workflow. The new `assets.manifest.json` is a deployment manifest containing ExoPack group paths, index hashes, optional flags and cross-group dependencies. It is not interchangeable with the old manifest. Applications or future application tooling select the required groups and construct/mount `AssetPack` objects explicitly. A single self-contained ExoPack needs no external manifest at all.

The old command remains recognizable during migration:

```sh
# Explicit positional pack description: legacy ExoA.
exo assets pack assets/level1.json --manifest dist/legacy-assets.json

# Project config: ExoPack.
exo assets pack --config exo.config.ts
```

An invocation without a positional description uses the new project pipeline. CI should pass `--config` explicitly while both workflows exist, and keep their deployment outputs separate.

## Qualification and retirement gate

Before removing the legacy path from a production application, qualify loose development, imported descriptors, dynamically addressed assets, parent-relative dependencies, duplicate-key policy, scene/scope release, lazy loading, installed package exports and the actual server's Range behavior. Protected content additionally needs independently trusted signing keys, valid/wrong-key cases, corrupted blocks and key-rotation checks. A block hash stored in an index is not proof that old ExoA acquisition verified it; ExoPack verifies its stated trust boundaries explicitly.

Keep the previous deployment manifest and immutable pack files available during rollout. ExoPack patch placement and block reconstruction concern active indexed content, whose authenticity requires trusted-signature verification; they are not a replacement for SteamPipe or a complete native updater. Use Steam's own depot updates for Steam-managed installations. Native transactional activation and rollback services remain the future updater's responsibility.

The [binary specification](exopack-format.md), [pipeline guide](exopack-pipeline.md), [pipeline qualification report](exopack-pipeline-qualification.md) and installed-consumer qualification artifacts document the implemented interfaces and evidence. Final legacy-code retirement must be a reviewed integration change against the actual released v0.22 baseline, with the old examples/exports/commands removed or redirected only after consumers have been qualified. This branch does not claim that gate has already passed.
