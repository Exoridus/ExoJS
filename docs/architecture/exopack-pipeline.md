# Native asset production pipeline

[Loader guide](https://exoridus.github.io/ExoJS/guide/assets/loading-and-resources/) · [Build plugin](../../packages/exojs-build/GUIDE.md) · [CLI](../../packages/exojs-cli/README.md) · [Pipeline qualification](exopack-pipeline-qualification.md)

ExoPack is a storage source for the existing Loader. The build pipeline discovers logical assets, optionally cooks their bytes, and writes one or more independently mountable containers. Loose-file applications continue to work without this package, a CLI invocation, encryption, or a container. The runtime entry is `@codexo/exojs/exopack`; the build package and external encoders belong in development dependencies.

The [binary specification](exopack-format.md) defines the container and trust boundaries. [Comparative findings](exopack-research-pipeline.md) explain the roots, groups, descriptors, and processing decisions. This document describes the implemented project workflow and its limits.

## Minimal project

```ts
// exo.config.ts
import { defineConfig } from '@codexo/exojs-build';

export default defineConfig({
  assets: {
    root: './assets',
    pack: true,
  },
});
```

```sh
exo assets init
exo assets types --watch
exo assets types --check
exo assets pack
```

`init` creates the configuration, asset directory, initial project definitions, and a declaration reference in `src/exo-assets.d.ts` when `src` exists, otherwise `exo-env.d.ts`. Include that reference file in the project's TypeScript program. Existing authored files are never overwritten. Default initialization rejects any existing canonical configuration before writing files; use `--config` when intentionally creating a separate standalone configuration. Definitions are generated independently of cooking and packaging, so a clean checkout can run `exo assets types` before its type check.

`pack` generates definitions, validates known dependencies, cooks changed representations, writes immutable files such as `base.<fileHash>.exopack`, then atomically publishes `dist/assets/assets.manifest.json`. `fileHash` is SHA-256 over every physical byte, including authentication metadata; `indexHash` separately identifies the active asset index. Signing-key rotation therefore publishes a different artifact while preserving the previous signed file and URL, even when its logical content is unchanged. A self-contained pack needs no deployment manifest to be mounted. The deployment manifest becomes useful when several groups must be selected together. Its paths are relative to the manifest. Earlier immutable pack files remain available for clients still using the previous manifest; retention and deletion are deployment responsibilities.

For a Vite application, run asset packaging after a bundler that empties `dist`, for example `exo assets types && vite build && exo assets pack`. Asset discovery does not inspect arbitrary JavaScript string expressions. Every non-hidden regular file under an asset root is conservatively included unless the configuration excludes it.

```ts
import { AssetPack } from '@codexo/exojs/exopack';

const pack = new AssetPack('/assets/base.<fileHash>.exopack');
await app.loader.mount(pack);

const player = await app.loader.load('textures/player.png');
```

The pack filename comes from the build report or deployment manifest. A PNG logically addressed as `textures/player.png` may contain KTX2 bytes. The container records the actual stored format; the runtime decoder receives that representation metadata. A processor cannot silently change the declared resource type: texture cooking remains a texture operation.

Mounting registers sources without loading resources. Choose the lifetime before loading. The example above holds the player texture for the application. For level ownership, skip the app-level load and set `assets.types.catalog` to `'./level.ts'` in the project configuration. For a project containing just that level, load the generated descriptors in one scope after mounting all required groups. For a larger project, select only that level's descriptors and dependencies.

```ts
import { assets } from './level';

const level = app.loader.createScope({ name: 'level' });
try {
  const resources = await level.load(assets);
  await playLevel(resources['textures/player.png']);
} finally {
  level.destroy();
  app.loader.unmount(pack);
  await pack.close();
}
```

Only close a shared pack once all borrowers and reads are finished. Prefetching blocks does not create scope claims.

## One configuration model

The CLI discovers exactly one `exo.config.ts`, `.mts`, `.js`, `.mjs`, or `.json`, or a standalone `exopack.config.ts`/`.json`. Standalone configurations use the same `{ assets: ... }` model. Several discovered files cause a diagnostic requiring `--config`, so configuration priority never silently depends on a filename. Configurations load directly through Node ESM and Node 24's TypeScript type stripping. Use erasable TypeScript and explicit extensions on local configuration imports; the CLI does not apply Vite aliases, extensionless bundler resolution, or TypeScript path mappings. Configurations are trusted project code; untrusted content files are never imported or executed during discovery.

| Setting              | Meaning and default                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root`               | One filesystem asset root, default `./assets`. Mutually exclusive with `roots`.                                                                                 |
| `roots`              | Explicit `{ root, prefix?, include?, exclude? }` records. A prefix establishes a logical namespace, not a physical directory requirement.                       |
| `include`, `exclude` | Case-sensitive globs over logical keys after prefixes. Root-level globs instead match paths relative to that root.                                              |
| `rules`              | Ordered matching rules. Later fields override earlier fields; `options` merge shallowly and explicit dependency arrays accumulate.                              |
| `groups`             | Named, independently mountable packs selected by logical-key globs. Unassigned content goes into `base`.                                                        |
| `output`             | Output directory, default `./dist/assets`. Named targets use a subdirectory unless they override `output`.                                                      |
| `pack`               | `true`, `false`, or `{ compression, layout, blockSize, alignment, domain }`. The pipeline's pack operation rejects `false`; discovery/types/cook remain usable. |
| `types`              | `true`, `false`, or `{ out, strict, declarations, catalog }`. Default `.exo/assets.d.ts`, permissive paths, import declarations enabled, no catalog.            |
| `cache`              | `true`, `false`, or a cache directory. Default `.exo/cache/assets`. Disabling reuse uses instance-owned temporary outputs.                                      |
| `targets`            | Named `{ rules, output, pack }` overrides. Target rules are appended to common rules. `default` selects common settings.                                        |
| `concurrency`        | Maximum parallel hashing/cooking operations, default 4, accepted range 1 through 64.                                                                            |
| `maxSourceBytes`     | Limit for a processor's in-memory `read()`/`readDependency()`, default 256 MiB. Copying, file hashing and container writing stream larger inputs.               |

Unknown asset options and invalid setting values fail with field-specific diagnostics. No secret key is permitted in the JSON configuration model. Programmatic callers supply protection through `AssetPipelineOptions.packOptions`; the CLI reads keys from separate files.

```ts
export default defineConfig({
  assets: {
    roots: [
      { root: './art', prefix: 'textures' },
      { root: './worlds', prefix: 'worlds' },
      { root: './audio', prefix: 'audio' },
    ],
    exclude: ['**/*.psd', '**/*.blend', '**/drafts/**'],
    groups: [
      { name: 'shared', include: ['textures/shared/**', 'audio/ui/**'] },
      { name: 'chapter1', include: ['worlds/chapter1/**', 'textures/chapter1/**'] },
      { name: 'hires', include: 'textures/hires/**', optional: true },
    ],
    rules: [
      { include: '**/*.json', processor: 'json' },
      { include: 'textures/**/*.png', processor: 'ktx2', options: { usage: 'color' } },
      { include: 'textures/ui/**', options: { usage: 'ui' } },
      { include: 'textures/pixels/**', options: { usage: 'pixel-art' } },
      { include: 'textures/**/*normal.png', options: { usage: 'normal' } },
    ],
    pack: { layout: 'patch', compression: 'auto', domain: 'my-game-content' },
    types: { strict: true, catalog: './src/generated/assets.ts' },
    targets: {
      mobile: { rules: [{ include: 'textures/backgrounds/**', options: { scale: 0.5 } }] },
      desktop: {},
    },
  },
});
```

Rules match logical keys; a glob does not define a namespace. A target changes effective processing settings without changing the source key. Identical source/dependency/settings/tool identities safely share cooked blobs across target names. Pixel art forbids scaling and lossy codecs, so a target scaling rule should select only suitable content.

A deployment output directory belongs to one target. The defaults give named targets separate directories; explicit `output` overrides must preserve that separation. A previous deployment manifest with a different target is rejected instead of being overwritten or reused as the wrong target.

## Identities, dependencies and groups

Logical keys use `/`, Unicode NFC, and case-sensitive matching. Empty segments, traversal segments, drive prefixes, backslashes, queries/fragments, NUL and control characters are rejected. Discovery also rejects case-folded or NFC collisions so content remains portable to case-insensitive installed filesystems. It does not traverse symlinks: configure their targets as explicit roots. Hidden directories and `node_modules`, generated declarations, the configured output, and the cooking cache are excluded from discovery.

Known relative dependencies are resolved against the logical parent location. Discovery inspects glTF JSON buffer/image URIs, spritesheet and Aseprite image references, Tiled JSON references, LDtk references, native spatial material/prefab textures, and persisted typed references in supported native structured JSON. Installed format analyzers contribute their own file dependencies and sidecar sources. A required dependency that is missing or excluded fails the build. Absolute HTTP(S) dependencies stay external and are never fetched implicitly by the build. Dependencies that a custom processor reads must be declared in its matching rule.

The pipeline records glTF JSON dependencies as data; this does not add a glTF importer or advertise geometry cooking absent from the qualified engine baseline. GLB dependency extraction, arbitrary script dependency analysis, XML references beyond installed format analyzers, and arbitrary unknown JSON schemas require an analyzer or explicit rule dependencies. Metadata inspection is bounded at 16 MiB; oversized known structured files require explicit dependencies. Large generic binary/JSON payloads remain streamable without metadata traversal.

Each included asset belongs to exactly one group. Matching two groups is an error. Shared dependencies are assigned once; they are not duplicated into every referencing pack. The manifest records cross-group dependency names and optional status. Dependency cycles are represented, not automatically broken or replicated; applications mount the required group set before use. `optional` is deployment metadata, not permission to omit a required runtime dependency.

An explicit `type` rule establishes a different declared interpretation. Generated imports select the corresponding known runtime type or a supplied `AssetImportFormat`. Custom overrides without an import-format definition fail when a typed descriptor cannot be generated. For deliberate overrides of ordinary suffix inference, use the generated/explicit descriptor in loose development as well; a handwritten loose `.ogg` path still follows the Loader's ordinary Sound inference. Default cooking changes representation only, preserving equivalent typed imports, bare paths and mounted assets.

## Typed imports and dynamic addressing

```ts
import player from '../assets/textures/player.png';
import theme from '../assets/audio/theme.ogg';

const texture = await app.loader.load(player);
const sound = await app.loader.load(theme);
```

An import emits a frozen plain descriptor. Importing it performs no network request, decoding, GPU allocation, application binding, or ownership claim. The same descriptor can be passed independently to different applications. Runtime asset classes are references in descriptors; they are not instantiated by importing the asset.

`nativeAssetImports` provides core texture/audio descriptors. Existing package `/formats` entries supply spritesheets, sound sprites, skeletons, VFX, Tiled, LDtk and Aseprite schemas. `spatialAssetImports` describes the existing native geometry, material and spatial prefab formats without importing spatial runtime code into Node. The CLI resolves installed format packages and includes optional spatial descriptors when that entry is available. Additional format definitions remain the existing small `AssetImportFormat` contract.

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { exojs, nativeAssetImports } from '@codexo/exojs-build';
import { spritesheetImport } from '@codexo/exojs/assets/formats';
import project from './exo.config';

export default defineConfig({
  publicDir: false,
  plugins: [
    exojs({
      assets: project.assets,
      assetTypes: [...nativeAssetImports, spritesheetImport],
      assetBasePath: '/content/',
    }),
  ],
});
```

With canonical `assets` settings, Vite serves discovered loose source files by logical key. Set `app.loader.basePath = '/content/'` for this example. The middleware uses the discovery map, streams file bodies, handles HEAD and bounded single byte ranges, and passes unrelated routes to Vite. Root prefixes therefore work even when their corresponding directories do not physically exist under the web root. The URL prefix is separate from build roots and never enters descriptors. The legacy `assetRoot`/public-directory integration remains available. Rollup can transform the same relative imports; its enclosing server/deployment owns URL routing.

This source route exists in development. A loose-file production deployment must copy its files under the corresponding logical URL paths, for example through Vite's normal public directory or an existing deployment copy step. The canonical multi-root plugin does not automatically emit every discovered file into a production bundle. The ExoPack production workflow instead publishes the packs through `AssetPipeline.pack()`.

Ordinary `.json`, JavaScript and TypeScript modules are not intercepted. `?url`, `?raw`, worker and worklet query imports retain their existing bundler behavior. A statically imported asset excluded by configuration fails the build instead of becoming a missing production resource.

Project definitions augment the existing `ProjectAssetMap` and `ProjectAssetOptions` interfaces. The flat map gives known paths appropriate resource types, including existing content schemas, without constructing combinations of directory-name unions. The optional catalog exports passive descriptors and dependency arrays. Import declaration files continue to use TypeScript's `allowArbitraryExtensions` naming.

With `strict: true`, unknown literals, broad `string`, unresolved template-literal paths, and groups containing unknown paths are rejected. There is no broad public string overload that cancels strictness. Explicit descriptors are the intentional dynamic/external escape:

```ts
declare const characterId: string;

const dynamic = await app.loader.load({
  type: 'texture',
  source: `characters/${characterId}.png`,
});
```

The default non-strict mode preserves handwritten dynamic strings. Conservative inclusion keeps matching files in the build regardless of how their paths are constructed. Generated outputs are deterministic, unchanged files retain their timestamps, and deletions remove only declarations bearing the generator's ownership header. `--check` writes nothing and returns exit code 1 when output is stale. Watch mode serializes passes, handles additions/renames/deletions and reloads the project config without building packs for a types-only watch.

## Cooking, caches and extension contract

The default `copy` path preserves source bytes. `json` validates UTF-8 and JSON syntax, then removes only whitespace outside quoted strings. Original numeric and string tokens remain intact, including negative zero, large exponents and escaped characters. It uses the existing native data format and does not invent a second scene/material/animation serialization. Audio stays in its authored codec with its loop/channel/timing metadata untouched. There is no automatic lossy conversion, atlas generation, audio resampling, or mesh/skeleton redesign.

### Production textures and models

Use `exo assets analyze --target mobile --json` to cook into the cache and inspect each logical key without publishing. Follow with `exo assets pack --target mobile --json` to reuse verified blobs and measure the actual pack sizes. To compare profiles, run each target against the same source tree. No processor rewrites its input.

```ts
import { defineConfig } from '@codexo/exojs-build';

export default defineConfig({
  assets: {
    root: 'assets',
    rules: [
      { include: ['models/**/*.glb', 'models/**/*.gltf'], processor: 'gltf' },
      { include: 'tiles/**/*.png', processor: 'ktx2', options: { usage: 'pixel-art' } },
      { include: 'surface/**/*-orm.png', processor: 'ktx2', options: { usage: 'orm', zstd: 3 } },
    ],
    targets: {
      mobile: {
        rules: [{ include: 'models/**/*.glb', options: { preset: 'balanced', scale: 0.5 } }],
        budgets: { cookedBytes: 64000000, estimatedGpuBytes: 128000000, triangles: 500000 },
      },
      desktop: { rules: [{ include: 'models/**/*.glb', options: { preset: 'high-quality' } }] },
    },
  },
});
```

The default copy path needs no native tool. The `ktx2` processor requires [Khronos KTX Software](https://github.com/KhronosGroup/KTX-Software) 4.4.2 or newer on PATH. The adapter uses `ktx create` with one encoder thread. For JPEG, WebP, AVIF or JPEG XL input, install ImageMagick 7 with the corresponding delegate (`magick -version`). This path decodes frame zero to a private 8-bit PNG. Use static LDR images, preconvert unusual ICC profiles, and supply 8-bit PNG directly for exact data. Pin binaries in CI. The recipe includes platform, architecture, tool versions and hashes of explicitly configured executable paths. Cross-platform bit identity is not guaranteed. Run `node scripts/qualification/exopack-ktx.ts --ktx /path/to/ktx` for repeatability and validator checks.

| Usage                                       | Default recipe                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `color`                                     | Convert to sRGB and BT.709, UASTC quality 2, full mip chain.                                                                             |
| `base-color`, `emissive`                    | Interpret samples as sRGB and BT.709 per glTF, UASTC with mips.                                                                          |
| `normal`                                    | Linear RGB, no primaries, UASTC quality 4. Mips are opt-in. Filtering normalizes RGB and rejects alpha-bearing inputs. No X/Y repacking. |
| `metallic`, `roughness`, `occlusion`, `orm` | Linear data, no primaries, UASTC and mips. Preserve authored lanes including R occlusion, G roughness and B metallic.                    |
| `ui`, `transparent`                         | Straight sRGB RGBA8 without mips. Transparent edges require offline alpha-aware filtering before cooking.                                |
| `pixel-art`                                 | sRGB RGBA8, no scaling, lossy codec or mips. Use nearest sampling at runtime.                                                            |
| `data`, `alpha-mask`, `sdf`, `msdf`         | Linear RGBA8, no primaries, scaling, lossy codec or mips. Author threshold coverage and distance fields in the source.                   |

Use `codec: 'none' | 'uastc' | 'etc1s'`, `colorSpace`, `mipmaps`, `quality` and `scale` within those constraints. Only UASTC supports optional `zstd`. ETC1S is for color. The runtime Basis transcoder is native TypeScript in a module worker. The offline encoders stay outside browser bundles. For small or flat sprites, compare against copying the PNG before adopting KTX2.

### glTF recipes

The `gltf` rule validates source and output with the Khronos validator and stores a single GLB under the original key (`spatial-gltf`). The default `compatibility` preset retains images and repacks equal binary payloads once. Add `meshopt: true` to losslessly compress eligible views when the encoded payload is smaller. `balanced` and `high-quality` enable meshopt and require both texture tools. Balanced uses ETC1S on opaque color and UASTC on data. High quality uses UASTC quality 4. Both generate mips. Scaling embedded images is explicit and must leave dimensions divisible by four.

Only embedded PNG/JPEG images in recognized material slots are candidates. Masked and blended color, conflicting roles, external images and incompatible dimensions keep their original representation. Keep shared external images out of standalone KTX2 rules. External local buffers are embedded in the GLB and remain separate assets under conservative root inclusion. The pipeline tracks their hashes and group dependencies. No node joining, material merging, geometry simplification, hierarchy changes or animation rewriting occurs. Export without named buffers, buffer extras, optional meshopt fallback data or unknown extensions. Existing KHR meshopt and glTF AVIF require `experimental: true`. Neither is generated. Supply standard LDR sources without Draco or HDR Basis. The validator does not understand every extension. Inspect its warnings and run an import test on target devices.

Choose a [glTF decoder](gltf-assets.md#mesh-compression) for meshopt assets. The experimental native TypeScript decoder is included in the glTF entry point. For the WASM path, install `meshoptimizer` in the consuming app and configure it on first load.

```ts
import { GltfAssetType } from '@codexo/exojs/gltf';
import { MeshoptDecoder } from 'meshoptimizer/decoder';

const type = new GltfAssetType(MeshoptDecoder);
const model = await loader.load({ type, source: 'models/hero.glb' });
```

Reports separate measured source and cooked bytes, pack storage, cache status and elapsed time. The optional budgets above apply before pack publication, with target limits overriding individual project limits. Cooked bytes include every entry before pack compression. GPU and triangle totals cover analyzed processor outputs only. GPU estimates use RGBA8 (one source level for standalone images, full chains for glTF rasters), 16 bytes per 4x4 Basis target block per mip, and decoded non-image buffer views. Shared resources across models may count repeatedly. Pre-encoded images without validator dimensions are omitted. These are planning estimates, independent of actual device formats, upload staging, driver allocations and the Loader's decoded resource limit.

Custom processing is deliberately small:

```ts
import { AssetPipeline, defineConfig, type AssetProcessor } from '@codexo/exojs-build';

const processor: AssetProcessor = {
  id: 'my-company.text',
  version: '1',
  async process(context) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await context.read());
    return { bytes: new TextEncoder().encode(text.replaceAll('\r\n', '\n')), format: 'txt' };
  },
};

const project = defineConfig({
  assets: { root: './assets', rules: [{ include: '**/*.txt', processor: processor.id }] },
});
const pipeline = new AssetPipeline(project, { processors: [processor] });
try {
  const report = await pipeline.pack();
  console.log(report.manifestPath);
} finally {
  await pipeline.close();
}
```

A processor returns exactly one byte buffer or file plus its actual stored format. It preserves the declared logical type. `context.output` is a private staging file for streaming tools, `context.read()` is bounded, and `readDependency(key)` accepts only declared local dependencies. `identity()` supplies additional external tool/version details. The contract is trusted build code and is not a filesystem sandbox. A processor must be deterministic for its declared inputs, version and identity, and must bump its version for output-affecting implementation changes.

Cooking cache keys cover the pipeline contract, logical key, source SHA-256, direct dependency hashes, processor identity/version, effective options, logical type and source format. Logical keys remain distinct even when source bytes match; identical cooked blobs can share content-addressed storage. Cache blobs are hashed before reuse. An altered source during a cook fails the build rather than publishing an ambiguous snapshot. Interrupted temporary writes are ignored; blobs publish atomically before their recipe metadata, so concurrent builders cannot read partial outputs. Two concurrent builders may redundantly cook the same missing recipe, but publish complete results.

The local cooking cache is trusted build infrastructure. Hash verification catches damaged blobs; it does not authenticate a malicious actor who can rewrite both recipes and blobs. Do not mount an unauthenticated remote cache as this trusted directory. Signing happens after cooking and therefore cannot protect against a compromised build host. Remote authenticated compiler-cache protocols remain a future integration.

## Inspection, protection and updates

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

Inspection validates the index and required authentication but does not decode payload resources. Full verification checks all active blocks and full asset hashes. Extraction requires a new destination, stages it, and publishes only after successful validation. It uses the cooked suffix, so `textures/player.png` stored as KTX2 extracts as `textures/player.ktx2`; it never promises to recreate lossy source PNGs. Unsafe paths, case collisions and symlink ancestors are rejected.

Use `exo assets keygen content.key --nonce-dir /trusted/shared/nonces` once for a fresh AES-256 key. Protected builds use `--key-file content.key --key-id content-v1 --nonce-dir /trusted/shared/nonces`. The ledger must be shared by every writer using that actual key, preserved durably, and never rolled back, cloned or reinitialized. Lost state requires a new key. This filesystem nonce allocator currently requires Linux local-filesystem durability; it rejects other hosts before creating a key. Other platforms can use the writer API with their own durable `AssetPackNonceSequence`. Unencrypted cooking/packaging, signature operations and protected content reading do not depend on this Linux allocator. Signing uses `--sign-key-file publisher.pem --sign-key-id publisher-v1`; verification uses an independently provisioned `--trust-key-file publisher-public.pem --trust-key-id publisher-v1`, optionally `--require-signature`. AES input is 32 raw bytes; signature keys use Ed25519 PEM. The CLI prints identifiers and paths, never key contents. Formats unsupported by the environment fail explicitly.

Per-asset `encrypt: false` permits public and protected payloads in the same container. Enable signatures and independently trusted verification keys when the asset index must be authentic; a hash alone does not authenticate its publisher, and block encryption is a separate capability. Keys are not written into packs, public config, catalogs, reports or caches. Encrypted payload reuse is delegated to the writer's nonce/security-domain rules. Authorization services and entitlement proofs remain external key-provider responsibilities; client-side encryption does not prevent extraction by an authorized client.

Both compact and patch builds reuse the previous matching deployment group when available, preserving qualified unchanged ciphertext without allocating a new nonce. Dropping required signing or encryption options fails without replacing the active manifest. A deliberate fresh protection policy uses a new or empty output directory; there is no implicit downgrade or reset flag. The patch layout additionally retains unchanged active blocks at their prior offsets and appends changed content. `compact` reclaims obsolete bytes and requires a signing key when signed metadata changes. For Steam depots or other stable-filename distributions, call `writeAssetPack(path, inputs, { layout: 'patch', previous })` directly: the file path can remain constant, while the pipeline's deployment publication uses immutable filenames. Steam-managed applications continue to use Steam's deployment and update mechanisms.

`reconstruct` demonstrates verified block reuse from a base file while acquiring missing active blocks from a target file. It reproduces validated active content and layout; obsolete patch gaps may be zero-filled, so the complete physical file need not be byte-for-byte identical to the target. A reconstructed file can therefore have the target's `indexHash` and valid signature while its `fileHash` differs. If republished, compute its own artifact hash and filename; never serve different bytes under the target's immutable file-hash URL. `indexHash` identifies the active index, not a digest of obsolete bytes; authenticity requires verification of a signature against independently trusted keys. A future updater can compare manifests, stage missing blocks, verify the staged version, atomically activate a deployment manifest, and retain the prior manifest for recovery. Download transport, entitlement policy, installation transactions, rollback retention and commercial updater services are outside this command.

## Current boundaries

There is no arbitrary asset tree-shaker, application bundler, atlas producer, automatic GLB/native-geometry conversion, audio transcoder, encrypted index, license service, or implicit script execution. `pack --watch` watches authored assets and config; the Vite plugin handles source descriptors and loose development routing, and the existing asset-reload integration handles live resource replacement. The pipeline does not own the complete `exo dev`/`exo build` lifecycle.
