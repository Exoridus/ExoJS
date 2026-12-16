# ExoPack pipeline reference investigation

This investigation informs the native asset pipeline, logical addressing, discovery, import descriptors, generated definitions and development workflow. Sources were checked on 2026-12-15. The decisions below are ExoJS engineering conclusions, not claims that an upstream implementation provides ExoPack's guarantees. The binary format, cryptography and distribution layout have a separate investigation.

## PixiJS AssetPack

The inspected source is [AssetPack `14b74b7fb028f82235c52b5d51cf54e424240d5d`](https://github.com/pixijs/assetpack/tree/14b74b7fb028f82235c52b5d51cf54e424240d5d), which declares `@assetpack/core` version 1.7.0 and an MIT license. No upstream implementation is copied.

### Configuration and processing

[Configuration](https://pixijs.io/assetpack/docs/guide/configuration/) exposes an input directory, output directory, ignore patterns, cache settings, ordered processors and per-pattern asset settings. [`applySettingToAsset.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/utils/applySettingToAsset.ts) matches root-relative paths with minimatch and merges matching settings in declaration order. This offers a compact path from a small project to specialized texture settings.

The [processor overview](https://pixijs.io/assetpack/docs/guide/pipes/overview/) uses tags in filenames or configuration to select processing, and explicitly documents that pipe order matters. [`AssetPipe.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/pipes/AssetPipe.ts) provides `start`, `test`, `transform` and `finish` hooks over an asset tree. The [Pixi preset](https://pixijs.io/assetpack/docs/guide/getting-started/pixi/) arranges those processors and supplies resolution, compression, atlas and manifest defaults.

**Decision:** adopt conventional roots, glob-based rules, a small processor contract and carefully selected presets. Do not require filename tags, which mix the stable logical name with build policy. Do not expose a general ordered middleware graph when a single selected processor can produce the final representation. Configuration should describe the result and resource semantics. Specialized processors may manage their own necessary internal stages.

### Cooking capabilities

The [atlas processor](https://pixijs.io/assetpack/docs/guide/pipes/texture-packer/) combines packing, padding, trimming, rotation and resolution controls and can target conventional images or GPU texture encodings. Its output is designed for Pixi spritesheets, so reuse requires format compatibility rather than simply copying the pipeline. The [image processors](https://pixijs.io/assetpack/docs/guide/pipes/overview/) distinguish compression and resolution generation. Resolution variants are not a replacement for texture mip levels.

The [audio processor](https://pixijs.io/assetpack/docs/guide/pipes/ffmpeg/) wraps FFmpeg and can produce MP3 and Ogg. [`package.json`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/package.json) includes Sharp, GPU texture tools, FFmpeg and font conversion dependencies in the build package. These are build-time capabilities; none justifies a browser runtime dependency.

**Decision:** reuse existing ExoJS native representations and established optional command-line converters. Default to preserving source bytes and semantics. Texture processing must explicitly select color space, alpha policy, mipmaps and usage. Audio conversion must be requested, preserve channel and loop requirements, and record the tool version. Atlas creation is appropriate only where the consumer's addressing and sampling behavior are qualified; silently combining independently addressed images is unsafe.

### Cache and watch implementation

[`generateCacheName.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/utils/generateCacheName.ts) hashes the overall configuration and pipe default options. [`AssetCache.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/AssetCache.ts) stores an asset graph with source hashes, metadata, transformed children and statistics. [`getHash.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/utils/getHash.ts) uses CRC32 for this change detection; this is not cryptographic content authentication.

[`AssetWatcher.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/AssetWatcher.ts) tracks additions, modifications and deletions, coalesces events and serializes transformation passes. [`AssetPack.ts`](https://github.com/pixijs/assetpack/blob/14b74b7fb028f82235c52b5d51cf54e424240d5d/packages/assetpack/src/core/AssetPack.ts) processes changed assets with a concurrency bound of five and writes the graph after a pass. A missing configuration-specific cache causes it to remove the output directory.

**Decision:** adopt bounded work and event coalescing, with a dirty-again flag for edits arriving during processing. Cache each cooked representation using its source digest, dependency digests, processor identity and version, effective settings, target and native format/toolchain versions. This makes an unrelated rule change leave other assets warm. Verify cached output hashes. Publish complete files atomically and retain the prior valid output after failure. Never clear a user output directory because a cache is absent. Definition generation must remain separate from cooking and packaging.

## PixiJS Assets

The [resolver documentation](https://pixijs.com/8.x/guides/components/assets/resolver) separates unresolved candidates from the selected physical source and lets capabilities and preferences choose formats and resolution variants. [Manifests and bundles](https://pixijs.com/8.x/guides/components/assets/manifest) organize assets by use, while individual aliases remain loadable without loading an entire bundle.

The inspected [Loader](https://github.com/pixijs/pixijs/blob/279e1bbe570ed75f24371425715f4ec175f4f69f/src/assets/loader/Loader.ts) deduplicates promises by absolute URL, selects a parser, removes rejected entries and unloads through the parser that created the resource. Its [Cache](https://github.com/pixijs/pixijs/blob/279e1bbe570ed75f24371425715f4ec175f4f69f/src/assets/cache/Cache.ts) tracks aliases and derived entries in a global cache. [BackgroundLoader](https://github.com/pixijs/pixijs/blob/279e1bbe570ed75f24371425715f4ec175f4f69f/src/assets/BackgroundLoader.ts) routes work through that Loader with a small queue and foreground pause behavior.

**Decision:** preserve ExoJS's existing separation of source identity and resource identity. Physical URLs and content digests cannot replace logical identity or resource-relevant options. Keep application ownership and resource creation in Loader; a pack contributes acquisition and representation information. Groups describe loading or deployment intent, not mandatory eager decoding. Priorities should promote a shared in-flight request instead of issuing a duplicate download. Do not introduce a global runtime cache or a second loader.

## Unity Addressables and AssetBundles

The inspected documentation is [Addressables 2.7.6](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/index.html).

### Groups, labels and profiles

[Groups](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/groups-intro.html) control build locations, runtime locations and bundle packing. They exist as editor organization, while [labels](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/Labels.html) can support runtime selection. Packing by every label combination can produce many bundles. [Profiles](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/AddressableAssetsProfiles.html) supply build variables independently of logical addresses.

**Decision:** use one default content group, with optional explicit groups for levels, regions, shared content, update frequency or entitlement boundaries. Keep a filesystem root distinct from a logical prefix, an output path and a runtime URL. Reject overlapping ownership by default instead of making group order silently decide. Avoid combinatorial label-based pack generation. Build targets apply explicit settings, not a string-expression language.

### Dependencies and residency

[Asset dependencies](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/AssetDependencies.html) explains that implicit shared dependencies may be copied into every referencing bundle, creating multiple runtime instances; explicitly addressing the shared asset avoids that duplication. It also notes that loading an asset can load all dependent bundles. [Memory management](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/memory-assets.html) uses reference counts but cannot unload part of an AssetBundle, and warns about unload/reload churn at level transitions.

**Decision:** assign one logical asset to one output group and keep logical cross-pack dependencies. A dependency can be prefetched without decoding unrelated assets. ExoPack mount lifetime and byte-cache lifetime must not dictate resource ownership: an owned texture or model survives unmount. Physical byte deduplication may share immutable blocks while retaining separate logical and resource identities.

### Content updates

[Update builds](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/content-update-builds-overview.html) preserve a content-state artifact, produce a new catalog and retain references to unchanged bundles. They explicitly defer to platforms with their own patching mechanisms. [Update examples](https://docs.unity3d.com/Packages/com.unity.addressables@2.7/manual/content-update-examples.html) show the costs of changed bundles, duplicate outdated content and dependency-induced rebuilding.

**Decision:** keep deployment metadata distinct from each self-contained pack index. Stable block identities and physical layout should reduce amplification below whole-container granularity. Preserve previous build identity when constructing an update and avoid activating partly written content. Steam installations use SteamPipe for installation updates; ExoJS's reusable block contracts do not replace it. A full application updater remains a separate integration.

## Godot

### Import remapping and export presets

The [import process](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/import_process.html) keeps authored files and their import settings while placing converted resources in an internal directory. ResourceLoader resolves the logical resource to that representation; raw FileAccess to the original source may work in the editor and fail after export. Changes trigger reimport and missing generated content can be recreated.

[Exporting projects](https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html) offers all-content and selected-content-with-dependencies modes, build presets, a separate resource-only export and separate credential storage.

**Decision:** retain the authored logical key even when cooking changes the format. Select decoders from validated stored representation metadata. Include roots conservatively by default so constructed runtime paths remain valid. Explicit exclusions must not erase a known import or dependency silently. Keep credentials outside public project configuration and generated deployment reports.

### Packs, patches and mounting

[Packs, patches and mods](https://docs.godotengine.org/en/stable/tutorials/export/exporting_pcks.html) demonstrates packs with ordinary logical paths, optional patch packs, generic resource content and runtime mounts. It warns that later packs replace same-path resources by default, and that delta patches depend on exact prior files and mount order. It also separates mounting from the application's later load or script actions.

[PCKPacker](https://docs.godotengine.org/en/stable/classes/class_pckpacker.html) supports a separate target path, configurable alignment, payload encryption and optional encrypted directories.

**Decision:** adopt logical-to-physical remapping and explicit mounts, but reject silent last-mounted-wins behavior. Require a deliberate collision or replacement policy. Validate pack generations and dependencies, keep arbitrary payloads inert, and support large-asset blocks directly instead of requiring a growing chain of delta transforms at runtime. Encryption is optional and requires a separately specified authenticated design; an upstream encryption option is not evidence of equivalent authenticity guarantees.

## Vite, Rolldown and Rollup

[Static asset handling](https://vite.dev/guide/assets) normally returns URLs, performs hashing or inlining and preserves explicit `?url` and `?raw` workflows. ExoJS descriptor imports must therefore be opt-in by claimed format and configured root, not a replacement for every image or JSON import in an application.

[Glob import](https://vite.dev/guide/features#glob-import) requires literal patterns. Dynamic import support has syntactic limits and does not discover arbitrary runtime path strings. The same guide treats workers, worklets and WebAssembly as code with specific execution semantics.

**Decision:** discover content from roots and inclusion policy independently of JavaScript reachability. Normal relative imports stay supported. Leave generic JSON, JavaScript, TypeScript, query imports and worker/worklet transformations to their existing handlers. Storing JavaScript or WebAssembly as a pack payload must not execute it. A generated catalog may be a virtual module, but cannot be the sole way to discover dynamic content.

The [plugin API](https://vite.dev/guide/api-plugin) provides `resolveId`, `load`, `transform`, watch hooks and custom HMR notifications; virtual modules have explicit IDs. [Rollup's plugin contract](https://rollupjs.org/plugin-development/) provides watched dependencies and emitted assets. The [Vite environment API](https://vite.dev/guide/api-environment-plugins) distinguishes shared configuration hooks from per-environment work.

**Decision:** reuse the existing ExoJS import plugin and its structural Vite/Rollup contract. Register every content-analysis dependency with the bundler. Keep watching and generated-file writes scoped to the project, and avoid packaging the same shared content independently for client, worker and SSR builds. Generated declarations should be available before type checking, written only when bytes change, and checked without mutation in CI. HMR updates existing Loader resources through their established reload contract.

## Resulting design constraints

1. One canonical configuration model is consumed by library APIs, CLI commands and bundler integration. A one-root, one-pack project needs only the root and pack opt-in.
2. Logical keys are normalized independently of filesystem roots, runtime bases and container offsets. Multiple roots require unambiguous logical prefixes or a collision error.
3. Discovery includes configured content conservatively, follows known dependencies and rejects excluded required content. Arbitrary string construction is not guessed through source analysis.
4. Imported values and generated catalogs remain passive descriptors. The existing Loader owns acquisition, decoding, application resources and claims.
5. Definition generation uses a flat path-to-resource map, with optional strict path validation. Strictness must be tested against broad strings, misspelled literals and unions, not undermined by a permissive overload.
6. Incremental cooking caches effective per-asset inputs and tool versions, validates cache outputs and publishes atomically. Watching types never requires rebuilding packs.
7. Pack grouping, source variants, resource identity and physical deduplication remain separate decisions. Cross-pack references stay logical.
8. Default processing does not silently introduce lossy conversion, new runtime dependencies, obfuscation or implicit code execution.
