# Changelog

All notable changes to ExoJS are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.23.1] - 2026-12-30

### Changed

- **BREAKING: Retire ExoA containers and the legacy manifest workflow.** Use ExoPack for production packs through `Loader.mount()` and `exo assets pack`; loose-file loading and authored asset references remain supported.

### Fixed

- **Isolate backend lifecycle observers and retain bounded recovery.** WebGL2 and WebGPU loss/restoration listener failures no longer prevent other observers from releasing resources or trigger another acquisition after successful WebGPU recovery. Application-level observer failures are reported through the existing error pipeline.
- **Preserve reactive notification order after cancellation.** Unsubscribing during a batch or a listener callback no longer lets deeper computations run before their sources. Cancelling queued work releases its owner without searching the queue.
- **Make bundle budgets reproducible across checkouts.** The size gate and CI summary now measure the same relative imports and report gzip sizes to the byte.

## [0.23.0] - 2026-12-29

### Changed

- **BREAKING: Adapt light assignment per camera by default.** `SpatialEnvironment` now uses `lightingMode = 'auto'` and admits up to 256 combined point and punctual lights, including effects. Set `maxPointLights = 8` before adding lights to restore the former limit. Choose `fixed` or `clustered` to select a strategy explicitly. ([#1412](https://github.com/Exoridus/ExoJS/pull/1412))
- **BREAKING: Organize public runtime imports by domain.** Import runtime modules from subpaths such as `@codexo/exojs/lighting/2d` and `@codexo/exojs/lighting/3d`. The updated guides, Playground auto-imports and interactive blog use the same public entries. ([#1402](https://github.com/Exoridus/ExoJS/pull/1402))
- **BREAKING: Compose native shader includes and share typed filter programs.** ([#1367](https://github.com/Exoridus/ExoJS/pull/1367))
- **BREAKING: Integrate native articulations and move registered worlds to the host clock.** ([#1329](https://github.com/Exoridus/ExoJS/pull/1329))

### Added

- **Introduce native musical timelines, expressive instruments and beat intelligence.** ([#1306](https://github.com/Exoridus/ExoJS/pull/1306))
- **Replicate typed gameplay objects and validate player intents.** ([#1395](https://github.com/Exoridus/ExoJS/pull/1395))
- **Inspect sounding intervals, shape phrases and align Studio attacks.** ([#1392](https://github.com/Exoridus/ExoJS/pull/1392))
- **Budget texture and geometry refinements and expose fresh GPU samples.** ([#1373](https://github.com/Exoridus/ExoJS/pull/1373))
- **Compose and audition Studio phrases in a scoped agent session.** ([#1389](https://github.com/Exoridus/ExoJS/pull/1389))
- **Sundial homepage, brand and curated Playground gallery.** ([#1388](https://github.com/Exoridus/ExoJS/pull/1388))
- **Add opt-in native agent audition to Music Studio.** ([#1385](https://github.com/Exoridus/ExoJS/pull/1385))
- **Reconcile client predictions and compare both pilot views in Undertow.** ([#1384](https://github.com/Exoridus/ExoJS/pull/1384))
- **Add transport-neutral co-op sessions and the Undertow WebSocket lab.** ([#1383](https://github.com/Exoridus/ExoJS/pull/1383))
- **Anchor clip contacts and warp root motion through character traversal.** ([#1382](https://github.com/Exoridus/ExoJS/pull/1382))
- **Drive collision-checked character traversal and solve hand and foot contacts.** ([#1379](https://github.com/Exoridus/ExoJS/pull/1379))
- **Curate discovery and put interaction in the scene.** ([#1369](https://github.com/Exoridus/ExoJS/pull/1369))
- **Render glTF transmission and volume with depth-aware refraction.** ([#1381](https://github.com/Exoridus/ExoJS/pull/1381))
- **Instance independently animated characters with a shared pose atlas.** ([#1376](https://github.com/Exoridus/ExoJS/pull/1376))
- **Render glTF instance batches, punctual lights and material variants.** ([#1377](https://github.com/Exoridus/ExoJS/pull/1377))
- **Add opt-in conservative occlusion to CPU and WebGPU visibility.** ([#1378](https://github.com/Exoridus/ExoJS/pull/1378))
- **Share crowd orders and clearance-aware routes with bounded dense steering.** ([#1380](https://github.com/Exoridus/ExoJS/pull/1380))
- **Add advanced PBR layers and glTF material contracts.** ([#1370](https://github.com/Exoridus/ExoJS/pull/1370))
- **Add multi-level 3D navigation, profiles and traversal actions.** ([#1375](https://github.com/Exoridus/ExoJS/pull/1375))
- **Share weighted 2D flow fields and steer crowds through movement adapters.** ([#1372](https://github.com/Exoridus/ExoJS/pull/1372))
- **Add fixed-step cloth and convex fracture in 2D and 3D.** ([#1366](https://github.com/Exoridus/ExoJS/pull/1366))
- **Add native Music Studio authoring and project export.** ([#1357](https://github.com/Exoridus/ExoJS/pull/1357))
- **Establish optional native Windows desktop host.** ([#1311](https://github.com/Exoridus/ExoJS/pull/1311))
- **Add the Meridian playable-character showcase.** ([#1365](https://github.com/Exoridus/ExoJS/pull/1365))
- **Integrate adaptive geometry and coarse-first ExoPack.** ([#1360](https://github.com/Exoridus/ExoJS/pull/1360))
- **Add clustered lights and speed up populations, culling, skinning and picking.** ([#1351](https://github.com/Exoridus/ExoJS/pull/1351))
- **Add an optional light3d effect layer for spatial effects.** ([#1336](https://github.com/Exoridus/ExoJS/pull/1336))
- **Cook semantic textures and validated meshopt models with project budgets.** ([#1326](https://github.com/Exoridus/ExoJS/pull/1326))
- **Complete the Asset Foundation.** ([#1325](https://github.com/Exoridus/ExoJS/pull/1325))
- **Integrate native 3D physics foundation, I.5 optimizations and Phase II.** ([#1323](https://github.com/Exoridus/ExoJS/pull/1323))
- **Native ExoPack, asset cooking and production content tooling.** ([#1313](https://github.com/Exoridus/ExoJS/pull/1313))
- **Versioned web platform, compact API navigation and preview foundations.** ([#1314](https://github.com/Exoridus/ExoJS/pull/1314))
- **Publish versioned ExoJS developer skills and API data.** ([#1322](https://github.com/Exoridus/ExoJS/pull/1322))
- **Unify the ExoJS example asset library.** ([#1318](https://github.com/Exoridus/ExoJS/pull/1318))

### Fixed

- **Retry every child after a failed Spatial preparation.** ([#1344](https://github.com/Exoridus/ExoJS/pull/1344))
- **Reuse shadow blocks and inline single Radiance candidates.** ([#1398](https://github.com/Exoridus/ExoJS/pull/1398))
- **Preserve skeletal stretch through small and collapsed parent scales.** Weighted meshes, poses and sockets keep the rotation-free inheritance rules even when one axis collapses. ([#1397](https://github.com/Exoridus/ExoJS/pull/1397))
- **Validate benchmark leases and defer excess spatial effect lights.** ([#1406](https://github.com/Exoridus/ExoJS/pull/1406))
- **Silence sampled voices before their attack ramps.** ([#1394](https://github.com/Exoridus/ExoJS/pull/1394))
- **Share clustered light lists and bound texture uploads.** ([#1374](https://github.com/Exoridus/ExoJS/pull/1374))
- **Separate full polar bins from endpoint coverage.** ([#1387](https://github.com/Exoridus/ExoJS/pull/1387))
- **Address radiance transport tables with shifts and masks.** ([#1386](https://github.com/Exoridus/ExoJS/pull/1386))
- **Preserve glTF fallback animation and resolve escaped dependencies across ExoPack.** ([#1368](https://github.com/Exoridus/ExoJS/pull/1368))
- **Release direct symbol identities.** ([#1364](https://github.com/Exoridus/ExoJS/pull/1364))
- **Integrate CPU lightmap profiling and optimization.** ([#1362](https://github.com/Exoridus/ExoJS/pull/1362))
- **Integrate v0.23 correctness changes.** ([#1361](https://github.com/Exoridus/ExoJS/pull/1361))
- **Qualify island-local solver profiles.** ([#1359](https://github.com/Exoridus/ExoJS/pull/1359))
- **Normalize and interpolate quaternions.** ([#1358](https://github.com/Exoridus/ExoJS/pull/1358))
- **Retain pending adopted load handles.** ([#1356](https://github.com/Exoridus/ExoJS/pull/1356))
- **Track native Aseprite and Tiled XML asset dependencies.** ([#1334](https://github.com/Exoridus/ExoJS/pull/1334))
- **Snapshot process trees without WMI in the supervisor.** ([#1333](https://github.com/Exoridus/ExoJS/pull/1333))

### Documentation

- **Generate the API reference from TypeScript.** The versioned site shares verified assets across channels. The downloadable site serves the blog and its assets at their public paths. ([#1411](https://github.com/Exoridus/ExoJS/pull/1411))

## [0.22.0] - 2026-12-15

### Documentation

- **Record final v0.22.0 parity and changelog.**

### Changed

- **BREAKING: Evolve the native 2D foundation for v0.22.** Drawables can parent nodes directly. `Camera2D` owns pose and projection. Custom renderers can use `getRenderTint()` for inherited color and opacity. Scene serialization writes version 5 and reads versions 4 and 5. ([#1286](https://github.com/Exoridus/ExoJS/pull/1286))

### Added

- **Integrate v0.22 runtime hardening, native Spatial content, lighting and VFX.** The opt-in Spatial entries add glTF and GLB import, reusable model resources, physically based materials, environment lighting, skinning, morph targets and animation blending. Spatial particles, trails and distortion share scene depth and color. The 2D radiance path reuses its transport index and uploads changed regions. Backend resources are isolated across applications and released on teardown. ([#1312](https://github.com/Exoridus/ExoJS/pull/1312))
- **Integrate native Aseprite and Tiled XML formats.** ([#1293](https://github.com/Exoridus/ExoJS/pull/1293))
- **Integrate shared asset format contracts.** ([#1292](https://github.com/Exoridus/ExoJS/pull/1292))
- **Native 3D rendering and HD-2D production APIs.** ([#1291](https://github.com/Exoridus/ExoJS/pull/1291))
- **V0.22 unified native VFX integration.** ([#1285](https://github.com/Exoridus/ExoJS/pull/1285))

### Fixed

- **Keep Radiance Rooms controls within the toolbar budget.** Pause and resume use a dedicated action alongside the four rendering controls. The Space shortcut follows native focus. ([#1315](https://github.com/Exoridus/ExoJS/pull/1315))
- **Invalidate retained captures made during context loss.** ([#1296](https://github.com/Exoridus/ExoJS/pull/1296))
- **Harden depth attachments and native renderer SDK.** ([#1290](https://github.com/Exoridus/ExoJS/pull/1290))
- **V0.22 lifecycle, ownership and context-loss hardening.** ([#1288](https://github.com/Exoridus/ExoJS/pull/1288))
- **Avoid quadratic Phaser teardown.** ([#1280](https://github.com/Exoridus/ExoJS/pull/1280))
- **Reduce docs sidebar markup.** ([#1279](https://github.com/Exoridus/ExoJS/pull/1279))

### Limitations

- Optional Spatial diffuse illumination samples visible screen-space surfaces on supported views. Its coverage is limited to those samples, and depth-loaded views retain direct lighting. ([#1302](https://github.com/Exoridus/ExoJS/pull/1302))
- Firefox WebGPU video upload and stress device-loss checks retain the known informational limitations from the runtime qualification. ([#1310](https://github.com/Exoridus/ExoJS/pull/1310))

### Documentation

- **Record Radiance correction and final browser parity.**
- **Record changelog and browser parity for v0.22.0.**

## [0.21.0] - 2026-12-07

### Changed

- **BREAKING: Integrate reactive core and native JSX.** Observable readers and owned effects update persistent scene nodes. `Conditional` manages branch lifetime and `ForEach` preserves keyed rows. Widget bindings coalesce work until reads, layout, input or rendering demand it. ([#1261](https://github.com/Exoridus/ExoJS/pull/1261))
- **BREAKING: Native asset integration, typed asset contents and asset type generation.** The loader accepts class-based descriptors and typed path-backed `AssetRef` handles. Vite and Rollup imports expose authored names for configured formats. `exo assets types` generates declarations or typed descriptor modules for Tiled, LDtk, Aseprite, native skeletons, spritesheets and sound sprites. ([#1262](https://github.com/Exoridus/ExoJS/pull/1262))
- **BREAKING: Integrate native inheritance, mesh shapes, clipping and slot blend modes.** ([#1215](https://github.com/Exoridus/ExoJS/pull/1215))
- **BREAKING: Render at the displayed canvas density and integrate the Guide milestones.** ([#1183](https://github.com/Exoridus/ExoJS/pull/1183))
- **BREAKING: Construct native behaviors.** ([#1178](https://github.com/Exoridus/ExoJS/pull/1178))
- **BREAKING: Compose rigs and native completion.**
- **BREAKING: Scene-owned lighting, automatic light registration and OccluderComponent.** ([#1157](https://github.com/Exoridus/ExoJS/pull/1157))

### Added

- **Qualify exact release builds and publish benchmark provenance.** Profiles can record the measured release commit, source tree and production executable fingerprint. ([#1265](https://github.com/Exoridus/ExoJS/pull/1265))
- **Ship native TypeScript Basis transcoding.** Universal KTX2 textures use a lazy TypeScript worker. ETC1S/BasisLZ and UASTC LDR 4x4 keep authored mip levels, transfer and alpha metadata, with supported Zstd payloads and an RGBA8 fallback. ([#1263](https://github.com/Exoridus/ExoJS/pull/1263))
- **Integrate v0.21 native APIs and recipes.** Scene-owned physics, movement and navigation, camera rigs and scene-clock sequences support native gameplay workflows. ([#1241](https://github.com/Exoridus/ExoJS/pull/1241))
- **Integrate adaptive geometry and native strokes.** `Graphics` supports local and screen widths, minimum screen widths, caps, joins and dash patterns. ([#1246](https://github.com/Exoridus/ExoJS/pull/1246))
- **Integrate v0.21 shadows, surface lighting and transmission.** Scene lighting adds native shadows, normal surfaces and transmission. ([#1242](https://github.com/Exoridus/ExoJS/pull/1242))
- **Compose source effects, scene emitters and reusable recordings.** ([#1244](https://github.com/Exoridus/ExoJS/pull/1244))
- **Integrate native capture, analysis and scheduling.** ([#1240](https://github.com/Exoridus/ExoJS/pull/1240))
- **Support native multisampled color targets.** ([#1245](https://github.com/Exoridus/ExoJS/pull/1245))
- **Integrate runtime lifecycle, native APIs and asset reload.** ([#1214](https://github.com/Exoridus/ExoJS/pull/1214))
- **Integrate native animation, skeleton runtime and Spine support.** ([#1190](https://github.com/Exoridus/ExoJS/pull/1190))
- **Integrate the example-first workspace.** ([#1184](https://github.com/Exoridus/ExoJS/pull/1184))
- **Native property bindings and observable JSX props.** ([#1163](https://github.com/Exoridus/ExoJS/pull/1163))
- **Compose scene-owned components.** ([#1166](https://github.com/Exoridus/ExoJS/pull/1166))
- **Generator-first Sequencer for orchestration on the scene clock.** ([#1158](https://github.com/Exoridus/ExoJS/pull/1158))
- **Observable values with struct, batch and live templates.** ([#1162](https://github.com/Exoridus/ExoJS/pull/1162))
- **Native JSX construction runtime.** ([#1161](https://github.com/Exoridus/ExoJS/pull/1161))
- **System lifecycle context and component query filters.** ([#1156](https://github.com/Exoridus/ExoJS/pull/1156))
- **Typed scene-graph search with Container.find and findAll.** ([#1160](https://github.com/Exoridus/ExoJS/pull/1160))

### Fixed

- **Keep demo asset exports installable.** Runnable Playground exports include the demo-assets tarball for projects that use the catalog. The package accepts projects pinned to either the 0.20 or 0.21 engine line. The Full ZIP also includes this tarball.
- **Bind provenance to the exact tag.**
- **Pack publishable workspace archives.** The `@codexo/exojs-build`, `@codexo/exojs-cli` and `@codexo/eslint-plugin-exojs` tools advance to 0.2.0. The build preset composes decorator lowering before asset imports and the shader, worker and worklet plugins, with strict Rollup option typing.
- Preserve fractional edges while projecting rectangular clips before scissor rounding. Both backends keep thin borders at fractional positions.
- **Reuse circle fill authoring templates.** ([#1254](https://github.com/Exoridus/ExoJS/pull/1254))
- **Reuse WebGPU passes for cached quads.** ([#1253](https://github.com/Exoridus/ExoJS/pull/1253))
- **Render defaulted parameters with compiler arity.** ([#1249](https://github.com/Exoridus/ExoJS/pull/1249))
- **Define Forward illumination at light apexes.** ([#1250](https://github.com/Exoridus/ExoJS/pull/1250))
- **Consolidate v0.21 compatible runtime corrections.** ([#1239](https://github.com/Exoridus/ExoJS/pull/1239))
- **Preserve audio progress and scene task lifetimes.** ([#1219](https://github.com/Exoridus/ExoJS/pull/1219))
- **Preserve movement, native UI and recovery lifecycles.** ([#1218](https://github.com/Exoridus/ExoJS/pull/1218))
- **Hash gallery runtime files in repository path order.**
- **Release texture lifetime subscriptions on eviction.** ([#1202](https://github.com/Exoridus/ExoJS/pull/1202))
- **Reduce rectangle bounds transform allocations.** ([#1197](https://github.com/Exoridus/ExoJS/pull/1197))
- **Reduce fractional transform allocation.** ([#1193](https://github.com/Exoridus/ExoJS/pull/1193))
- **Guard camera and sequence gameplay lifecycles.** ([#1192](https://github.com/Exoridus/ExoJS/pull/1192))
- **Track occluder ownership per source.** ([#1191](https://github.com/Exoridus/ExoJS/pull/1191))
- **Run skeleton allocations outside coverage.** ([#1195](https://github.com/Exoridus/ExoJS/pull/1195))
- **Oversample the distance field of small text by default.** ([#1177](https://github.com/Exoridus/ExoJS/pull/1177))
- **Let a WebGL2 retained Text group re-record after its first recording.** ([#1155](https://github.com/Exoridus/ExoJS/pull/1155))

### Performance

- **Expand eligible strokes automatically on the GPU.** Existing `Graphics` calls use native WebGL2 and WebGPU expansion for supported projected solid strokes. Other strokes use native CPU geometry. In the matched RTX 5070 Ti zoom-line workload with 4,000 strokes, CPU submission fell by 3.10-3.40 ms on WebGL2 and 2.60-2.80 ms on WebGPU. ([#1264](https://github.com/Exoridus/ExoJS/pull/1264))
- In the RTX 5070 Ti comparison with the native asset integration as its baseline, observable fanout fell from 107-112 ms to 13-14 ms under WebGL2 and from 108-114 ms to 14-16 ms under WebGPU across two repetitions. The measured widget workload eliminated `Graphics.clear()` calls for background updates. [Measurement evidence](https://github.com/Exoridus/ExoJS/pull/1261#issuecomment-7488794531)

### Security and dependencies

- Update the relevant patch dependencies and use DOMPurify 3.5.1 through Monaco's ESM path in the Playground. Pin compatible patched versions of affected private build and verification dependencies. ([#1275](https://github.com/Exoridus/ExoJS/pull/1275))

### Migration

- Use the `@codexo/exojs` subpath imports for the runtime modules consolidated in v0.20. The legacy forwarding packages continue serving Core 0.20.x. [Runtime migration guide](https://exoridus.github.io/ExoJS/en/guide/getting-started/migration-v020/)
- Rename Tiled's `TileMapAssetType` to `TiledTileMapAssetType`. Register the corresponding adapter explicitly when loading bare `.tmj` or `.ldtk` paths by suffix. Use a string-wide collection type for editable tables that may drop declared names. [Typed asset contents](https://exoridus.github.io/ExoJS/en/guide/assets/typed-asset-contents/)
- Select `jsx: 'react-jsx'` and `jsxImportSource: '@codexo/exojs'` for native scene JSX. Keep React's JSX runtime in React host files. Use file-level `@jsxImportSource` or separate TypeScript projects when an application uses both. Lower standard decorators with `exojs()` or TypeScript. [Native JSX guide](https://exoridus.github.io/ExoJS/en/guide/runtime/jsx-construction/)
- Move two-way control writes from `onChange` to `onInput`. Write to the source while it owns the control value. Remove the binding before assigning the control value directly. Model-to-view commits are silent. [Native JSX guide](https://exoridus.github.io/ExoJS/en/guide/runtime/jsx-construction/)
- Use `Tween.play()` for fluent calls or pass `Tween.start()`'s `TweenRun` to `waitFor` in place of `tweenOperation`. Instantiate camera behavior classes directly. Re-test pixel-dependent layouts because responsive and capped sizing follow the displayed canvas density.
- Register lighting systems with `scene.systems` and attach `OccluderComponent` to geometry. Give concurrent voices distinct effect instances or route them through one shared bus. Structural `Voice` adapters must expose `effects`, `effectsReady`, `onEffectError` and `processedOutput`.
- Keep existing `.ktx2` load calls. Same-origin deployments can omit the Basis-specific WASM CSP permission. The native worker uses `worker-src 'self'` and loads from the package or Full ZIP.

### Limitations

- The Basis transcoder supports universal 2D KTX2 in ETC1S or UASTC LDR. Asset pipelines targeting HDR, arrays, cubemaps or standalone Basis streams need a different format or loader.
- The bundler infers names for configured asset formats and emits descriptors relative to the configured asset root. Set the application's asset base URL accordingly on subpath deployments.

### Documentation

- **Update native transcoder CSP guidance.**
- **Permanent package-size and visual-evidence policy.** ([#1167](https://github.com/Exoridus/ExoJS/pull/1167))

## [0.20.0] - 2026-11-27

### Changed

- **BREAKING: Consolidate v0.20 runtime, demo assets and playground.** Import tilemap, particles, audio-fx, physics, tilemap-physics, lighting and pathfinding from the matching `@codexo/exojs` subpaths. The old npm names forward to Core and require a `0.20.x` Core peer. Replace classic script-tag bundles with ESM imports or an import map. [Runtime migration guide](https://exoridus.github.io/ExoJS/en/guide/getting-started/migration-v020/). ([#861](https://github.com/Exoridus/ExoJS/pull/861))
- **BREAKING: Describe every asset with one plain { type, source, ...options } object.** Replace `Asset.type()`, `new Asset()`, typed tuples and type-bound asset builders with `{ type, source, ...options }` descriptors. Use `parse` to validate and type JSON assets. [Asset migration guide](https://exoridus.github.io/ExoJS/en/guide/assets/migrating-to-model-b-plus/). ([#1148](https://github.com/Exoridus/ExoJS/pull/1148))
- **BREAKING: Separate finite Music from live AudioStream.** ([#1146](https://github.com/Exoridus/ExoJS/pull/1146))
- **BREAKING: Unify asset loading behind one load() on every owner.** ([#1144](https://github.com/Exoridus/ExoJS/pull/1144))
- **BREAKING: Use logical-pixel effects and adaptive SDF reach.** ([#1129](https://github.com/Exoridus/ExoJS/pull/1129))
- **BREAKING: Refuse untrusted Video sources and keep destroyed polygons readable.** ([#1082](https://github.com/Exoridus/ExoJS/pull/1082))
- **BREAKING: Defer pending voice graphs until activation and unlock.** ([#1065](https://github.com/Exoridus/ExoJS/pull/1065))
- **BREAKING: Settle the assets and platform audit findings.** ([#1055](https://github.com/Exoridus/ExoJS/pull/1055))
- **BREAKING: Resolve the grouped geometry and public-type findings.** ([#1056](https://github.com/Exoridus/ExoJS/pull/1056))
- **BREAKING: Group voice lifecycle, analyser and beat-timing corrections.** ([#1058](https://github.com/Exoridus/ExoJS/pull/1058))
- **BREAKING: Expose Gradient.stops entries as read-only.** ([#1053](https://github.com/Exoridus/ExoJS/pull/1053))
- **BREAKING: ApplyImpulse takes both application-point coordinates or neither.** ([#988](https://github.com/Exoridus/ExoJS/pull/988))
- **BREAKING: Add live rhythm evidence contracts.** ([#858](https://github.com/Exoridus/ExoJS/pull/858))
- **BREAKING: Prevent init after preparation cancellation.** ([#847](https://github.com/Exoridus/ExoJS/pull/847))
- **BREAKING: Validate the hosted fixed-step clock.** ([#845](https://github.com/Exoridus/ExoJS/pull/845))
- **BREAKING: Publish input after every state is sampled.** ([#843](https://github.com/Exoridus/ExoJS/pull/843))
- **BREAKING: Honor scene availability from resource start.** ([#842](https://github.com/Exoridus/ExoJS/pull/842))
- **BREAKING: Commit scene navigation at the frame boundary and let a pause finish the current step.** ([#836](https://github.com/Exoridus/ExoJS/pull/836))
- **BREAKING: Authoring fidelity for Tiled, LDtk and Aseprite.** ([#824](https://github.com/Exoridus/ExoJS/pull/824))
- **Improve visual quality, interaction and lifecycle.** ([#1139](https://github.com/Exoridus/ExoJS/pull/1139))
- **Remove the unused retained-group instance patch and primitive type name table.** ([#1051](https://github.com/Exoridus/ExoJS/pull/1051))
- **Drop the unreachable sprite slot-count assertion and pin the invariant in a test.** ([#1037](https://github.com/Exoridus/ExoJS/pull/1037))
- **Name the primitive size mapping for what it holds (component counts).** ([#1038](https://github.com/Exoridus/ExoJS/pull/1038))
- **Remove the unreachable unbaked branch of the mesh vertex writer.** ([#1020](https://github.com/Exoridus/ExoJS/pull/1020))
- **Make typings.d.ts the canonical build-constant declaration.** ([#1006](https://github.com/Exoridus/ExoJS/pull/1006))
- **BREAKING: Unify CollisionResponse projection normals from shapeA to shapeB.** ([#943](https://github.com/Exoridus/ExoJS/pull/943))
- **Use the pinned TypeScript 7.1 beta native toolchain for development.** TypeDoc keeps its isolated TypeScript 6 toolchain, and residual ESLint rules remain active. ([#1136](https://github.com/Exoridus/ExoJS/pull/1136))

### Added

- **Animate GIF, APNG and WebP on ordinary Texture handles.** ([#1149](https://github.com/Exoridus/ExoJS/pull/1149))
- **Create a curated playable developer experience.** ([#1140](https://github.com/Exoridus/ExoJS/pull/1140))
- **Add FrameSource and VideoTexture as one dynamic texture path.** ([#1147](https://github.com/Exoridus/ExoJS/pull/1147))
- **Migrate playground examples to path-backed assets and generate JS from TS.** ([#1128](https://github.com/Exoridus/ExoJS/pull/1128))
- **Integrate Model B+ V1 runtime.** ([#1125](https://github.com/Exoridus/ExoJS/pull/1125))
- **Gate frozen document history and migration purity.** ([#1124](https://github.com/Exoridus/ExoJS/pull/1124))
- **Add versioned document migrations.** ([#1123](https://github.com/Exoridus/ExoJS/pull/1123))
- **Automatic host provenance, dual-backend standards and safe run directories.** ([#1110](https://github.com/Exoridus/ExoJS/pull/1110))
- **Shade registered normal surfaces under radiance lighting.** ([#1102](https://github.com/Exoridus/ExoJS/pull/1102))
- **Integrate bounded competitive benchmarks.** ([#1080](https://github.com/Exoridus/ExoJS/pull/1080))
- **Cut borrowed closed shapes out of retained drawings.** ([#961](https://github.com/Exoridus/ExoJS/pull/961))
- **Draw live, borrowed math shapes as retained Graphics entries.** ([#960](https://github.com/Exoridus/ExoJS/pull/960))
- **Tag each DPR probe cell with the run it belongs to.** ([#1017](https://github.com/Exoridus/ExoJS/pull/1017))
- **Add an optional destroy() to the Renderer interface.** ([#1011](https://github.com/Exoridus/ExoJS/pull/1011))
- **Add PixelFX scene transitions demo.** ([#977](https://github.com/Exoridus/ExoJS/pull/977))
- **Refine camera and physics pilots.** ([#883](https://github.com/Exoridus/ExoJS/pull/883))
- **Add the Widget Lab developer tool.** ([#884](https://github.com/Exoridus/ExoJS/pull/884))
- **Improve playground usability and example quality.** ([#882](https://github.com/Exoridus/ExoJS/pull/882))
- **Curate collection and preserve learning paths.** ([#872](https://github.com/Exoridus/ExoJS/pull/872))
- **Curate animation and text.** ([#873](https://github.com/Exoridus/ExoJS/pull/873))
- **Finish shared curation foundation.** ([#868](https://github.com/Exoridus/ExoJS/pull/868))
- **Curate sprite animation and text layout.** ([#867](https://github.com/Exoridus/ExoJS/pull/867))
- **Playground quality and experience sweep.** ([#860](https://github.com/Exoridus/ExoJS/pull/860))
- **Expose application shutdown outcomes.** ([#849](https://github.com/Exoridus/ExoJS/pull/849))
- **Use an authored gameplay map.** ([#846](https://github.com/Exoridus/ExoJS/pull/846))
- **Deliver action edges to one fixed step.** ([#844](https://github.com/Exoridus/ExoJS/pull/844))
- **Character movement with surface-aware locomotion.** ([#821](https://github.com/Exoridus/ExoJS/pull/821))
- **Kinematic movement, navigation agents and tile-map navigation.** ([#819](https://github.com/Exoridus/ExoJS/pull/819))

### Fixed

- **Cast finite LineLight shadows from four emitter positions.** ([#1142](https://github.com/Exoridus/ExoJS/pull/1142))
- **Scope source hygiene to the validation base.** ([#1153](https://github.com/Exoridus/ExoJS/pull/1153))
- **Replay the boss cinematic on keydown.** ([#1152](https://github.com/Exoridus/ExoJS/pull/1152))
- **Make editing and recovery reliable.** ([#1138](https://github.com/Exoridus/ExoJS/pull/1138))
- **Batch four ordered atlas textures per draw.**
- **Shade Forward LineLight as a capsule.** ([#1137](https://github.com/Exoridus/ExoJS/pull/1137))
- **Keep lightmap silhouettes at their sub-bin position.** ([#1135](https://github.com/Exoridus/ExoJS/pull/1135))
- **Release owned contexts and reuse capability evidence.** ([#1133](https://github.com/Exoridus/ExoJS/pull/1133))
- **Dependency-aware validation and toolchain acceleration.** ([#1131](https://github.com/Exoridus/ExoJS/pull/1131))
- **Remediate v0.20 runtime and documentation audits.** ([#1130](https://github.com/Exoridus/ExoJS/pull/1130))
- **Preserve pointer button snapshots and gate standard UI activation.** ([#1127](https://github.com/Exoridus/ExoJS/pull/1127))
- **Drop claims of a child that lands in an unscoped container.** ([#1126](https://github.com/Exoridus/ExoJS/pull/1126))
- **Make Windows regression tests portable.** ([#1122](https://github.com/Exoridus/ExoJS/pull/1122))
- **Narrow core unit tests to the import graph of an engine change.** ([#1120](https://github.com/Exoridus/ExoJS/pull/1120))
- **Check only the pushed files in the local format gate.** ([#1121](https://github.com/Exoridus/ExoJS/pull/1121))
- **Run only tooling checks locally for CI tooling changes.** ([#1118](https://github.com/Exoridus/ExoJS/pull/1118))
- **Diagnose abandoned validation locks and recover them explicitly.** ([#1117](https://github.com/Exoridus/ExoJS/pull/1117))
- **Keep bench results out of the example lane and run cheap gates first.** ([#1116](https://github.com/Exoridus/ExoJS/pull/1116))
- **Resolve replayed draw bounds only when the optimizer reads them.** ([#1115](https://github.com/Exoridus/ExoJS/pull/1115))
- **Keep the fixed-function Multiply path on opaque-cleared render textures.** ([#1114](https://github.com/Exoridus/ExoJS/pull/1114))
- **Include full ExoJS color presentation.** ([#1108](https://github.com/Exoridus/ExoJS/pull/1108))
- **Capture transition frames in the working color format.** ([#1107](https://github.com/Exoridus/ExoJS/pull/1107))
- **Retry an interrupted broad-phase sync.** ([#1105](https://github.com/Exoridus/ExoJS/pull/1105))
- **Derive lightmap shadow clearance from the fragment footprint.** ([#1091](https://github.com/Exoridus/ExoJS/pull/1091))
- **Clip radiance transport stretches per axis without indexed vectors.** ([#1103](https://github.com/Exoridus/ExoJS/pull/1103))
- **Skip the mask superblock level when the raster geometry is dense.** ([#1101](https://github.com/Exoridus/ExoJS/pull/1101))
- **Call the radiance WebGPU bounce only where a raster surface was hit.** ([#1100](https://github.com/Exoridus/ExoJS/pull/1100))
- **Use coarser transport grid cells for sparse Radiance scenes.** ([#1099](https://github.com/Exoridus/ExoJS/pull/1099))
- **Stop rebuilding WebGPU bind groups and backdrop textures.** ([#1097](https://github.com/Exoridus/ExoJS/pull/1097))
- **Intern the BMFont attribute patterns.** ([#1098](https://github.com/Exoridus/ExoJS/pull/1098))
- **Skip exact tests and index syncs that cannot change the answer.** ([#1096](https://github.com/Exoridus/ExoJS/pull/1096))
- **Skip unused static mesh streams.** ([#1095](https://github.com/Exoridus/ExoJS/pull/1095))
- **Associate a straight-alpha sample on the WebGL2 stages.** ([#1081](https://github.com/Exoridus/ExoJS/pull/1081))
- **Preserve external distance-font metadata.** ([#1067](https://github.com/Exoridus/ExoJS/pull/1067))
- **Restore program ownership across disposal and normalization.** ([#1075](https://github.com/Exoridus/ExoJS/pull/1075))
- **Honor overlapping bursts and repeatable sub-emissions.** ([#1077](https://github.com/Exoridus/ExoJS/pull/1077))
- **Keep Float32 cost metadata and pruning consistent.** ([#1076](https://github.com/Exoridus/ExoJS/pull/1076))
- **Repair tangent arcs, curve flattening and fill geometry.** ([#1078](https://github.com/Exoridus/ExoJS/pull/1078))
- **Retain source version through Scene and Prefab reads.** ([#1066](https://github.com/Exoridus/ExoJS/pull/1066))
- **Group-local spatial index for dense retained nodes (W002-05).** ([#1062](https://github.com/Exoridus/ExoJS/pull/1062))
- **Use canvas owner realm for text input and frame scheduling.** ([#1064](https://github.com/Exoridus/ExoJS/pull/1064))
- **Diagnose conflicting options across acquisition paths.** ([#1063](https://github.com/Exoridus/ExoJS/pull/1063))
- **Serialize concurrent asset manifest updates.** ([#1060](https://github.com/Exoridus/ExoJS/pull/1060))
- **Avoid allocation reports from deferred callback bodies.** ([#1061](https://github.com/Exoridus/ExoJS/pull/1061))
- **Group layout, interaction and debug correctness repairs.** ([#1057](https://github.com/Exoridus/ExoJS/pull/1057))
- **Land the qualified WebGL2/WebGPU backend fixes.** ([#1054](https://github.com/Exoridus/ExoJS/pull/1054))
- **Sample the working target at highp in the WebGL2 output pass.** ([#1052](https://github.com/Exoridus/ExoJS/pull/1052))
- **Make Home and End in a wrapped TextArea go to the ends of the current row.** ([#1034](https://github.com/Exoridus/ExoJS/pull/1034))
- **Weld mesh outline corners by distance across cell boundaries.** ([#1029](https://github.com/Exoridus/ExoJS/pull/1029))
- **Ignore the RepeatingSprite scroll offset on stretched axes on the shader path.** ([#1045](https://github.com/Exoridus/ExoJS/pull/1045))
- **Solve WheelJoint against live sub-step geometry and solver soft factors.** ([#1048](https://github.com/Exoridus/ExoJS/pull/1048))
- **Solve and warm-start WeldJoint against live sub-step geometry.** ([#1047](https://github.com/Exoridus/ExoJS/pull/1047))
- **Key the scalable sprite pipeline and sampler caches without per-flush strings.** ([#1042](https://github.com/Exoridus/ExoJS/pull/1042))
- **Compute capsule ray hits exactly so a near-tangent ray no longer misses.** ([#1036](https://github.com/Exoridus/ExoJS/pull/1036))
- **Pack the mask compositor projection with packAffineMat4.** ([#1039](https://github.com/Exoridus/ExoJS/pull/1039))
- **Keep same-named uniform block struct members distinct.** ([#1041](https://github.com/Exoridus/ExoJS/pull/1041))
- **Do not charge discarded custom texture uniforms against the mesh slot budget.** ([#1040](https://github.com/Exoridus/ExoJS/pull/1040))
- **Discard partial reflection state when shader finalize throws.** ([#1044](https://github.com/Exoridus/ExoJS/pull/1044))
- **Build the PrismaticJoint perpendicular and angular lock from the solver soft factors.** ([#1046](https://github.com/Exoridus/ExoJS/pull/1046))
- **Clear the GPU timer's last frame time when a readback is rejected.** ([#1043](https://github.com/Exoridus/ExoJS/pull/1043))
- **Reject unrecognized resource declarations in reflectComputeBindings.** ([#1030](https://github.com/Exoridus/ExoJS/pull/1030))
- **Keep the existing subtree when deserializeInto fails mid-document.** ([#1035](https://github.com/Exoridus/ExoJS/pull/1035))
- **Reject an InputScope that is already on another SceneInputs stack.** ([#1032](https://github.com/Exoridus/ExoJS/pull/1032))
- **Fail the structural gate when no guarded cell was compared.** ([#1031](https://github.com/Exoridus/ExoJS/pull/1031))
- **End a snapped navigation at an out-of-space destination as unreachable.** ([#1027](https://github.com/Exoridus/ExoJS/pull/1027))
- **Restore the timer probe's global patches when setup throws before the measured run.** ([#1019](https://github.com/Exoridus/ExoJS/pull/1019))
- **Require same-origin JSON and a known Host on the dpr-probe submit endpoint.** ([#1007](https://github.com/Exoridus/ExoJS/pull/1007))
- **Persist and validate the run plan identity across reports, checkpoints and aggregation.** ([#1014](https://github.com/Exoridus/ExoJS/pull/1014))
- **Treat area-less polygons as non-colliding in intersection and collision queries.** ([#1021](https://github.com/Exoridus/ExoJS/pull/1021))
- **Keep LutFilter uLutSize in sync with the cube size passed to setLut.** ([#1015](https://github.com/Exoridus/ExoJS/pull/1015))
- **State the load on every comparison row instead of one headline count.** ([#1013](https://github.com/Exoridus/ExoJS/pull/1013))
- **Reject an invalid fontSize, lineHeight or outlineWidth in TextStyle.** ([#1012](https://github.com/Exoridus/ExoJS/pull/1012))
- **Cache Material.bindKey instead of re-deriving it on every read.** ([#1008](https://github.com/Exoridus/ExoJS/pull/1008))
- **Spell the adapter key separator as an escape instead of a raw NUL byte.** ([#1018](https://github.com/Exoridus/ExoJS/pull/1018))
- **Type VertexArrayObject.attributes as readonly.** ([#1010](https://github.com/Exoridus/ExoJS/pull/1010))
- **Reuse one scratch rect in getScissorRect.** ([#1009](https://github.com/Exoridus/ExoJS/pull/1009))
- **Register the material dispose hook once per material in the WebGL2 sprite and WebGPU mesh renderers.** ([#1005](https://github.com/Exoridus/ExoJS/pull/1005))
- **Register the sprite material dispose hook once per material.** ([#1004](https://github.com/Exoridus/ExoJS/pull/1004))
- **Forward the format argument through dpr-probe instrumentation.** ([#1003](https://github.com/Exoridus/ExoJS/pull/1003))
- **Drop the unused pass stencil flag from the pass coordinator.** ([#994](https://github.com/Exoridus/ExoJS/pull/994))
- **Clear pooled entries on a replayed spliced group scope.** ([#1000](https://github.com/Exoridus/ExoJS/pull/1000))
- **Re-read marked items of carried nested containers when an ancestor is re-derived.** ([#997](https://github.com/Exoridus/ExoJS/pull/997))
- **Size the timer-probe timestamp query budget for the declared encoder count.** ([#999](https://github.com/Exoridus/ExoJS/pull/999))
- **Reject an invalid pixelRatio in production builds.** ([#996](https://github.com/Exoridus/ExoJS/pull/996))
- **Accept foreign-realm Uint8Array and ArrayBuffer in DataTexture.** ([#995](https://github.com/Exoridus/ExoJS/pull/995))
- **Honor child stencil attachments.** ([#991](https://github.com/Exoridus/ExoJS/pull/991))
- **Preserve foreign float uploads.** ([#993](https://github.com/Exoridus/ExoJS/pull/993))
- **Return a shadow color copy.** ([#992](https://github.com/Exoridus/ExoJS/pull/992))
- **Wrap unspaced Southeast Asian scripts at word boundaries.** ([#990](https://github.com/Exoridus/ExoJS/pull/990))
- **Return a snapshot from ColorMatrixFilter.matrix.** ([#989](https://github.com/Exoridus/ExoJS/pull/989))
- **Release ObservableSize callbacks, validate bulk tile rectangles, reject mistyped DataTexture views.** ([#987](https://github.com/Exoridus/ExoJS/pull/987))
- **Map the pointer stack through the camera and screen UI, keep the interpolation pair on CCD correction.** ([#986](https://github.com/Exoridus/ExoJS/pull/986))
- **Rebuild when a transform row patch throws and keep capture state all-or-nothing.** ([#985](https://github.com/Exoridus/ExoJS/pull/985))
- **Bound mesh attribute reads, honor vertex view offsets, keep filters on self-assignment.** ([#984](https://github.com/Exoridus/ExoJS/pull/984))
- **Dedupe selected node counts, canonical plan hashes, unknown timer checks, reject blank integers.** ([#983](https://github.com/Exoridus/ExoJS/pull/983))
- **Atomic spritesheet parse, guarded frame removal, enforced maxLines and tabSize.** ([#982](https://github.com/Exoridus/ExoJS/pull/982))
- **Dedupe promoted background acquisitions and validate Aseprite frame data.** ([#981](https://github.com/Exoridus/ExoJS/pull/981))
- **Validate vocoder band count, frequency range and Q.** ([#980](https://github.com/Exoridus/ExoJS/pull/980))
- **Isolate pointer-lock listener failures and close the input window when frame sampling fails.** ([#979](https://github.com/Exoridus/ExoJS/pull/979))
- **Validate beat detector options and granular history buffers.** ([#978](https://github.com/Exoridus/ExoJS/pull/978))
- **Session 6 extensions and bench remediation bundle.** ([#972](https://github.com/Exoridus/ExoJS/pull/972))
- **Session 6 core remediation bundle.** ([#971](https://github.com/Exoridus/ExoJS/pull/971))
- **Resolve lifecycle, rollback, backdrop and sampler defects across both backends.** ([#968](https://github.com/Exoridus/ExoJS/pull/968))
- **Resolve tiled, tilemap, pathfinding, particles and bench defects.** ([#967](https://github.com/Exoridus/ExoJS/pull/967))
- **Resolve teardown, clip, collision, asset option and Basis retry defects.** ([#970](https://github.com/Exoridus/ExoJS/pull/970))
- **Resolve voice send, text input, React lifecycle and bench probe defects.** ([#969](https://github.com/Exoridus/ExoJS/pull/969))
- **End and delete a still-open GPU timer query when a frame skips endFrame.** ([#966](https://github.com/Exoridus/ExoJS/pull/966))
- **Reserve accessor-internal uniform field names and keep generated GLSL below #version after a block comment.** ([#965](https://github.com/Exoridus/ExoJS/pull/965))
- **Resize MultiRenderTarget attachments and views together and let renderers detach geometry dispose callbacks.** ([#964](https://github.com/Exoridus/ExoJS/pull/964))
- **Keep the authority of a protocol-relative base when resolving Tiled references.** ([#963](https://github.com/Exoridus/ExoJS/pull/963))
- **Keep TileAnimator from restoring animated tiles the caller removed or replaced.** ([#962](https://github.com/Exoridus/ExoJS/pull/962))
- **Mirror diagonal tiles on the destination axes like Tiled.** ([#959](https://github.com/Exoridus/ExoJS/pull/959))
- **Follow late video metadata, apply mute and volume before audio setup and report onStart once playback starts.** ([#958](https://github.com/Exoridus/ExoJS/pull/958))
- **Re-derive an anchored NineSliceSprite origin when it is resized.** ([#957](https://github.com/Exoridus/ExoJS/pull/957))
- **Keep quoted '>' and self-closing roots intact when resizing SVG markup and detach the source from a destroyed audio send.** ([#956](https://github.com/Exoridus/ExoJS/pull/956))
- **Reject contradictory before/after system constraints when the system is added.** ([#955](https://github.com/Exoridus/ExoJS/pull/955))
- **Skip systems removed during teardown, invalidate the view transform on rotation-only reset and stop zero-sweep arcs duplicating vertices.** ([#954](https://github.com/Exoridus/ExoJS/pull/954))
- **Treat CRLF as a line separator and keep numeric DataTexture defaults when options are undefined.** ([#953](https://github.com/Exoridus/ExoJS/pull/953))
- **Share font option inference with peek, refetch content-encoded container prefixes and read undefined key-value entries as null.** ([#952](https://github.com/Exoridus/ExoJS/pull/952))
- **Reject foreign AxisAction descriptors, keep stack child sizes across direction changes and sync dropdown labels and text-input hints.** ([#951](https://github.com/Exoridus/ExoJS/pull/951))
- **Bound empty polygons, keep size defaults, stop owning borrowed quadtree bounds and reject unknown blend modes.** ([#950](https://github.com/Exoridus/ExoJS/pull/950))
- **Keep the GPU timing window open across mid-frame flushes and account the persistent slot uniform buffer.** ([#948](https://github.com/Exoridus/ExoJS/pull/948))
- **Reject unresolved action patterns, roll back multi-entry rebinds and harden video loading.** ([#949](https://github.com/Exoridus/ExoJS/pull/949))
- **Validate body options and skip non-finite emitters, tear down a failed vocoder and size image layers by node scale.** ([#946](https://github.com/Exoridus/ExoJS/pull/946))
- **Freeze text style overrides, fix panel fill reset and tag pasted text for undo.** ([#947](https://github.com/Exoridus/ExoJS/pull/947))
- **Compare layers by instance and bound lighting, contact and Tiled loading edge cases.** ([#945](https://github.com/Exoridus/ExoJS/pull/945))
- **Drop removed active clips, reject ancestor masks and validate uniform block keys.** ([#944](https://github.com/Exoridus/ExoJS/pull/944))
- **Upload int uniforms as integer bits and fix sprite UV insets, RTL kerning and quad index limits.** ([#942](https://github.com/Exoridus/ExoJS/pull/942))
- **Validate analyser, beat detector and ring modulator options and contain teardown failures.** ([#941](https://github.com/Exoridus/ExoJS/pull/941))
- **Roll back partial set-up and fix small renderer correctness gaps.** ([#938](https://github.com/Exoridus/ExoJS/pull/938))
- **Roll back partial scene setup and isolate lifecycle and input failures.** ([#936](https://github.com/Exoridus/ExoJS/pull/936))
- **Contain teardown and listener failures and validate effect, physics and lighting options.** ([#939](https://github.com/Exoridus/ExoJS/pull/939))
- **Reject invalid zoom, NaN regions and sizes, and make teardown exception-safe.** ([#940](https://github.com/Exoridus/ExoJS/pull/940))
- **Contain playback failures and settle key-value store edge cases.** ([#937](https://github.com/Exoridus/ExoJS/pull/937))
- **Preserve rejected rebind state.** ([#935](https://github.com/Exoridus/ExoJS/pull/935))
- **Reject fallback serializer conflicts.** ([#934](https://github.com/Exoridus/ExoJS/pull/934))
- **Drop destroyed persistent slot stores from the backend registry.** ([#933](https://github.com/Exoridus/ExoJS/pull/933))
- **Release mesh draw-call references after flush and disconnect.** ([#931](https://github.com/Exoridus/ExoJS/pull/931))
- **Index more than 256 active uniforms.** ([#930](https://github.com/Exoridus/ExoJS/pull/930))
- **Estimate the closest-to-end voice from the live playhead.** ([#932](https://github.com/Exoridus/ExoJS/pull/932))
- **Preserve Windows command arguments.** ([#929](https://github.com/Exoridus/ExoJS/pull/929))
- **Retain bounded cleanup diagnostics.** ([#927](https://github.com/Exoridus/ExoJS/pull/927))
- **Preserve subtitle line percentages.** ([#928](https://github.com/Exoridus/ExoJS/pull/928))
- **Distinguish font descriptor resources.** ([#926](https://github.com/Exoridus/ExoJS/pull/926))
- **Release nested stack size constraints.** ([#925](https://github.com/Exoridus/ExoJS/pull/925))
- **Retry failed core registration.** ([#924](https://github.com/Exoridus/ExoJS/pull/924))
- **Rebuild shader filter resources after context loss.** ([#923](https://github.com/Exoridus/ExoJS/pull/923))
- **Align persistent WebGPU render texture UVs.** ([#922](https://github.com/Exoridus/ExoJS/pull/922))
- **Isolate shader filter blending.** ([#921](https://github.com/Exoridus/ExoJS/pull/921))
- **Await owned process cleanup.** ([#918](https://github.com/Exoridus/ExoJS/pull/918))
- **Wait safely for validation resources.** ([#919](https://github.com/Exoridus/ExoJS/pull/919))
- **Settle lifetimes and preserve saved data.** ([#913](https://github.com/Exoridus/ExoJS/pull/913))
- **Release cancelled pending sends.** ([#917](https://github.com/Exoridus/ExoJS/pull/917))
- **Preserve paused repeat cycles.** ([#916](https://github.com/Exoridus/ExoJS/pull/916))
- **Isolate compiled Playground models.** ([#915](https://github.com/Exoridus/ExoJS/pull/915))
- **Preserve cancellation and tween ownership.** ([#914](https://github.com/Exoridus/ExoJS/pull/914))
- **Validate untrusted numeric and style fields.** ([#912](https://github.com/Exoridus/ExoJS/pull/912))
- **Validate data boundaries and snapshots.** ([#911](https://github.com/Exoridus/ExoJS/pull/911))
- **Correct hints, listener isolation and debug overflow.** ([#909](https://github.com/Exoridus/ExoJS/pull/909))
- **Handle degenerate paths and index limits.** ([#908](https://github.com/Exoridus/ExoJS/pull/908))
- **Correct raycasts, spectra and light cookies.** ([#907](https://github.com/Exoridus/ExoJS/pull/907))
- **Correct signed manifest URLs, XML errors and error bodies.** ([#905](https://github.com/Exoridus/ExoJS/pull/905))
- **Reject malformed versions and mesh geometry.** ([#904](https://github.com/Exoridus/ExoJS/pull/904))
- **Clamp dropdown state and honour disabled containers.** ([#906](https://github.com/Exoridus/ExoJS/pull/906))
- **Read declaration exports and ignore static hooks.** ([#903](https://github.com/Exoridus/ExoJS/pull/903))
- **Tilemap references, bounds, and math edge cases.** ([#902](https://github.com/Exoridus/ExoJS/pull/902))
- **CLI input validation and pathfinding edge guards.** ([#901](https://github.com/Exoridus/ExoJS/pull/901))
- **Importer format and validation corrections.** ([#900](https://github.com/Exoridus/ExoJS/pull/900))
- **Benchmark runtime, capture and provenance correctness (waves D/E).** ([#897](https://github.com/Exoridus/ExoJS/pull/897))
- **Benchmark lifecycle and report-ingestion correctness (wave C).** ([#896](https://github.com/Exoridus/ExoJS/pull/896))
- **Benchmark argument, report and page correctness (wave B).** ([#895](https://github.com/Exoridus/ExoJS/pull/895))
- **Correct P3 benchmark reporting and physics timeout findings.** ([#894](https://github.com/Exoridus/ExoJS/pull/894))
- **Preserve replay and texture upload ordering.** ([#893](https://github.com/Exoridus/ExoJS/pull/893))
- **Preserve cache and batch invalidation.** ([#892](https://github.com/Exoridus/ExoJS/pull/892))
- **Make startup and resource ownership resilient.** ([#891](https://github.com/Exoridus/ExoJS/pull/891))
- **Preserve audio resources and voice state.** ([#890](https://github.com/Exoridus/ExoJS/pull/890))
- **Preserve physics and particle ownership.** ([#889](https://github.com/Exoridus/ExoJS/pull/889))
- **Contain asset and lifecycle failures.** ([#888](https://github.com/Exoridus/ExoJS/pull/888))
- **Preserve rendering resource lifetimes.** ([#887](https://github.com/Exoridus/ExoJS/pull/887))
- **Stop stale startup and retained replay.** ([#886](https://github.com/Exoridus/ExoJS/pull/886))
- **Preserve capture blend composition.** ([#870](https://github.com/Exoridus/ExoJS/pull/870))
- **Let the renderer advance the reactive scene shake.** ([#879](https://github.com/Exoridus/ExoJS/pull/879))
- **Address P1 acceptance regressions.** ([#866](https://github.com/Exoridus/ExoJS/pull/866))
- **Bind the sampler texture unit.** ([#871](https://github.com/Exoridus/ExoJS/pull/871))
- **Retain Shift state for Tab events.** ([#869](https://github.com/Exoridus/ExoJS/pull/869))
- **Map pointer coordinates over the unzoomed design space in screenToWorld.** ([#862](https://github.com/Exoridus/ExoJS/pull/862))
- **Start voices and buses at their requested volume.** ([#859](https://github.com/Exoridus/ExoJS/pull/859))
- **Preserve movement and overlap state.** ([#856](https://github.com/Exoridus/ExoJS/pull/856))
- **Render each platformer tile.** ([#853](https://github.com/Exoridus/ExoJS/pull/853))
- **Preserve atomic input and teardown state.** ([#852](https://github.com/Exoridus/ExoJS/pull/852))
- **Batch safe image-collection tiles.** ([#851](https://github.com/Exoridus/ExoJS/pull/851))
- **Continue scene voice teardown after errors.** ([#850](https://github.com/Exoridus/ExoJS/pull/850))
- **Use the hosted gameplay clock consistently.** ([#848](https://github.com/Exoridus/ExoJS/pull/848))
- **Number the beat lookahead from the next bar position and announce each schedule once.** ([#854](https://github.com/Exoridus/ExoJS/pull/854))
- **End a stopped scene's system pass at once and refuse navigation after destruction began.** ([#838](https://github.com/Exoridus/ExoJS/pull/838))
- **Name extension installation, not import, in the missing-renderer error.** ([#840](https://github.com/Exoridus/ExoJS/pull/840))
- **End an animated sprite's advance when an onFrame handler changes its playback.** ([#837](https://github.com/Exoridus/ExoJS/pull/837))
- **Keep scene and application teardown going past a throwing cleanup step.** ([#834](https://github.com/Exoridus/ExoJS/pull/834))
- **Reject comparison paths that no flag claims.** ([#833](https://github.com/Exoridus/ExoJS/pull/833))
- **Stack overhanging orthogonal tile artwork in Tiled order across chunks.** ([#832](https://github.com/Exoridus/ExoJS/pull/832))
- **Reject unsupported projections.** ([#831](https://github.com/Exoridus/ExoJS/pull/831))
- **Decide rounded overlap near corners by the true core distance.** ([#823](https://github.com/Exoridus/ExoJS/pull/823))
- **Keep internal movement interfaces out of the published declarations.** ([#825](https://github.com/Exoridus/ExoJS/pull/825))
- **Keep components active across a same-scene reparent.** ([#818](https://github.com/Exoridus/ExoJS/pull/818))
- **Prevent extra scroll beneath Playground at desktop height.** ([#1001](https://github.com/Exoridus/ExoJS/pull/1001))

### Documentation

- **Streamline guidance and add engineering ownership.** ([#1111](https://github.com/Exoridus/ExoJS/pull/1111))
- **Document reviewed CI-first batch push workflow.** ([#1049](https://github.com/Exoridus/ExoJS/pull/1049))
- **Scope the support-body exclusion comment to the carry pass.** ([#1028](https://github.com/Exoridus/ExoJS/pull/1028))
- **Advertise loader.get() for JSON data descriptors in the generated catalog.** ([#1016](https://github.com/Exoridus/ExoJS/pull/1016))
- **Require targeted visual evidence for visible Playground and rendering changes.** ([#976](https://github.com/Exoridus/ExoJS/pull/976))
- **Define worktree layout and cache lifecycle.** ([#910](https://github.com/Exoridus/ExoJS/pull/910))
- **Coordinate parallel and stacked pull requests.** ([#899](https://github.com/Exoridus/ExoJS/pull/899))
- **Improve wording and complete reviewed rewrites.**
- **Correct verified API contracts.**
- **State what a bundled build emits and how maps load.** ([#864](https://github.com/Exoridus/ExoJS/pull/864))
- **State that an application's systems are destroyed after its loader.** ([#841](https://github.com/Exoridus/ExoJS/pull/841))
- **State that velocity writes do not wake a body and that declarations need bundler resolution.** ([#839](https://github.com/Exoridus/ExoJS/pull/839))

## [0.19.1] - 2026-10-07

### Changed

- **BREAKING: Keep stereo through worklet effects and make effect readiness and parameter ranges truthful.** ([#813](https://github.com/Exoridus/ExoJS/pull/813))

### Fixed

- **Settle BeatDetector.ready, own worklet aux inputs and isolate effect setup failures at unlock.** ([#815](https://github.com/Exoridus/ExoJS/pull/815))
- **Release destroyed worklet processors and settle AudioEffect.ready on failure and destroy.** ([#814](https://github.com/Exoridus/ExoJS/pull/814))
- **Map the world plane onto the panner's horizontal plane.** ([#811](https://github.com/Exoridus/ExoJS/pull/811))

## [0.19.0] - 2026-10-05

### Changed

- **BREAKING: Add scene components and render Scene.root by default.** ([#807](https://github.com/Exoridus/ExoJS/pull/807))
- **BREAKING: Establish the linear-light color and texture pipeline.** ([#792](https://github.com/Exoridus/ExoJS/pull/792))
- **BREAKING: Add GPU simulation parity.** ([#786](https://github.com/Exoridus/ExoJS/pull/786))
- **BREAKING: Add realtime PCM and typed GPU readback.** ([#785](https://github.com/Exoridus/ExoJS/pull/785))
- **BREAKING: Integrate curated example overhaul, flip bound physics rotation.** ([#776](https://github.com/Exoridus/ExoJS/pull/776))

### Added

- **Add removable bodies and PhysicsBodyComponent.** ([#809](https://github.com/Exoridus/ExoJS/pull/809))
- **Support Basis Universal KTX2 textures.** ([#803](https://github.com/Exoridus/ExoJS/pull/803))
- **Pin generated projects to the engine release line.** ([#796](https://github.com/Exoridus/ExoJS/pull/796))
- **Support Tiled isometric maps.** ([#787](https://github.com/Exoridus/ExoJS/pull/787))

### Fixed

- **Keep deferred commands and first-activation placement through failures.** ([#810](https://github.com/Exoridus/ExoJS/pull/810))
- **Request a fresh adapter per device.** ([#805](https://github.com/Exoridus/ExoJS/pull/805))
- **Emit end events when live contacts are removed.** ([#808](https://github.com/Exoridus/ExoJS/pull/808))
- **Link scaffolder bin before build.** ([#801](https://github.com/Exoridus/ExoJS/pull/801))
- **Derive the build line from the package directory.** ([#798](https://github.com/Exoridus/ExoJS/pull/798))
- **Stop treating the app scaffolder as an engine extension.** ([#797](https://github.com/Exoridus/ExoJS/pull/797))
- **Supervise validation lanes and clean up owned processes.** ([#789](https://github.com/Exoridus/ExoJS/pull/789))
- **Run structural gate for particle-package changes and record TF simulation.** ([#790](https://github.com/Exoridus/ExoJS/pull/790))
- **Promote stable retained replay.** ([#784](https://github.com/Exoridus/ExoJS/pull/784))
- **Complete core rendering integrity.** ([#782](https://github.com/Exoridus/ExoJS/pull/782))
- **Complete persistent slot roadmap.** ([#781](https://github.com/Exoridus/ExoJS/pull/781))
- **Keep earlier dynamic mesh draws intact on Firefox native GL.** ([#777](https://github.com/Exoridus/ExoJS/pull/777))

### Documentation

- **Record render-bundle spike.** ([#783](https://github.com/Exoridus/ExoJS/pull/783))
- **Consolidate guides and polish documentation entry points.** ([#778](https://github.com/Exoridus/ExoJS/pull/778))

## [0.18.0] - 2026-09-22

### Changed

- **BREAKING: Replace the job scheduler with frame-budgeted coroutines and add a postFrame phase.** ([#757](https://github.com/Exoridus/ExoJS/pull/757))
- **BREAKING: Blend each attachment of a multi-target draw on its own terms.** ([#755](https://github.com/Exoridus/ExoJS/pull/755))
- **BREAKING: Expose a render target's depth as a sampleable texture.** ([#749](https://github.com/Exoridus/ExoJS/pull/749))
- **BREAKING: Name the renderer SDK seam members and state their contract.** ([#743](https://github.com/Exoridus/ExoJS/pull/743))
- **BREAKING: Blur by Gaussian strength, one draw per sweep.** ([#730](https://github.com/Exoridus/ExoJS/pull/730))
- **BREAKING: Make .exoa a block container.** ([#705](https://github.com/Exoridus/ExoJS/pull/705))
- **BREAKING: Refuse a material that under-declares fragment outputs.** ([#704](https://github.com/Exoridus/ExoJS/pull/704))
- **BREAKING: Give the WebGL2 shader types their prefix and the neutral name to the source.** ([#695](https://github.com/Exoridus/ExoJS/pull/695))
- **Give every application its own changed-record index.** ([#741](https://github.com/Exoridus/ExoJS/pull/741))
- **Run the sampled chunk worker through InlineWorker.** ([#738](https://github.com/Exoridus/ExoJS/pull/738))
- **Split Application into focused collaborators.** ([#734](https://github.com/Exoridus/ExoJS/pull/734))

### Added

- **Preselect the largest load where ExoJS leads.** ([#773](https://github.com/Exoridus/ExoJS/pull/773))
- **Add a standing non-blocking pixel reader on both backends.** ([#760](https://github.com/Exoridus/ExoJS/pull/760))
- **Add a frame pass slot and run filter chains as a pass.** ([#758](https://github.com/Exoridus/ExoJS/pull/758))
- **Address packs by content and resolve them through a manifest.** ([#750](https://github.com/Exoridus/ExoJS/pull/750))
- **Add BloomFilter with a soft-knee threshold, a downsample chain and an additive glow.** ([#751](https://github.com/Exoridus/ExoJS/pull/751))
- **Cut the benchmarks page to the comparison, drive the joint scene and refuse an unresolved median.** ([#753](https://github.com/Exoridus/ExoJS/pull/753))
- **Read a container block by block over byte ranges.** ([#744](https://github.com/Exoridus/ExoJS/pull/744))
- **Add GraphicsPath for reusable, resolution-independent shapes.** ([#740](https://github.com/Exoridus/ExoJS/pull/740))
- **Correlate audio time with the frame clock and timestamp beat analysis.** ([#739](https://github.com/Exoridus/ExoJS/pull/739))
- **Own the lifetime of a worker built from a bundled source string.** ([#737](https://github.com/Exoridus/ExoJS/pull/737))
- **Announce every started application to dev tooling.** ([#735](https://github.com/Exoridus/ExoJS/pull/735))
- **Finalize reference benchmarks and connected-body collision control.** ([#732](https://github.com/Exoridus/ExoJS/pull/732))
- **Add a public point hit test, and the benchmark arm that measures it.** ([#729](https://github.com/Exoridus/ExoJS/pull/729))
- **Resolve runs against a workload catalog and qualify every comparison against its clock.** ([#728](https://github.com/Exoridus/ExoJS/pull/728))
- **Lead the benchmarks page with a scoreboard and drawn ratios.** ([#727](https://github.com/Exoridus/ExoJS/pull/727))
- **Put the benchmark numbers first and fold the practice text.** ([#725](https://github.com/Exoridus/ExoJS/pull/725))
- **Tighten the landing page hero and repair the install block.** ([#724](https://github.com/Exoridus/ExoJS/pull/724))
- **@codexo/eslint-plugin-exojs - four rules, an engine namespace and a published home.** ([#706](https://github.com/Exoridus/ExoJS/pull/706))
- **@codexo/exojs-cli - serve, create, doctor and assets pack.** ([#700](https://github.com/Exoridus/ExoJS/pull/700))
- **ExoJS ESLint rules for the mistakes types cannot reach.** ([#697](https://github.com/Exoridus/ExoJS/pull/697))
- **Typed shader uniforms with a canonical std140 layout.** ([#693](https://github.com/Exoridus/ExoJS/pull/693))

### Fixed

- **Share one WebGPU adapter per GPU object.** ([#774](https://github.com/Exoridus/ExoJS/pull/774))
- **Replace malformed wordmark.** ([#770](https://github.com/Exoridus/ExoJS/pull/770))
- **Skip radiance smoke on software.** ([#768](https://github.com/Exoridus/ExoJS/pull/768))
- **Serialize software-rendered smokes.** ([#767](https://github.com/Exoridus/ExoJS/pull/767))
- **Preserve WebGPU transport split boundaries.** ([#766](https://github.com/Exoridus/ExoJS/pull/766))
- **Clean up benchmark lifecycles.** ([#764](https://github.com/Exoridus/ExoJS/pull/764))
- **Rebuild radiance transport and harden lighting v2.** ([#762](https://github.com/Exoridus/ExoJS/pull/762))
- **Warm-start revolute joints on the live arms.** ([#761](https://github.com/Exoridus/ExoJS/pull/761))
- **Keep the renderer SDK seam interfaces in the shipped declarations.** ([#754](https://github.com/Exoridus/ExoJS/pull/754))
- **Keep a sleeping world out of the joint, body and broad-phase loops.** ([#748](https://github.com/Exoridus/ExoJS/pull/748))
- **Keep the changed-record window bounded without a frame loop.** ([#745](https://github.com/Exoridus/ExoJS/pull/745))
- **Keep the dev server's watcher off sync and build output.** ([#726](https://github.com/Exoridus/ExoJS/pull/726))
- **Draw the theme toggle as moon and sun icons again.** ([#723](https://github.com/Exoridus/ExoJS/pull/723))
- **Playground preview scaling, single spinner, Many Lights landing page.** ([#721](https://github.com/Exoridus/ExoJS/pull/721))
- **Keep a sprite's scale when its deferred texture arrives.** ([#720](https://github.com/Exoridus/ExoJS/pull/720))
- **Keep retained products through a live entry's effect change; bench: mask-clip-animated.** ([#719](https://github.com/Exoridus/ExoJS/pull/719))
- **Keep a WebGL2 buffer store's size across prefix uploads.** ([#718](https://github.com/Exoridus/ExoJS/pull/718))
- **Keep slot marks in stream order, gate the clean-frame discovery, drain the active renderer before a slot draw.** ([#717](https://github.com/Exoridus/ExoJS/pull/717))
- **Cut the persistent slot stream around live entries.** ([#714](https://github.com/Exoridus/ExoJS/pull/714))
- **Diagnose a blank example in the smoke and retry it in a fresh browser.** ([#713](https://github.com/Exoridus/ExoJS/pull/713))
- **Carry untouched items and groups through a structure delta; bench: merge runs into results.json.** ([#712](https://github.com/Exoridus/ExoJS/pull/712))
- **Refuse a selection value the shell split into words.** ([#711](https://github.com/Exoridus/ExoJS/pull/711))
- **Re-discover only the scopes a structural change touched.** ([#707](https://github.com/Exoridus/ExoJS/pull/707))
- **Compile the templates against the engine, and gate it.** ([#708](https://github.com/Exoridus/ExoJS/pull/708))
- **Keep UniformBlockData in the shipped declarations.** ([#699](https://github.com/Exoridus/ExoJS/pull/699))

### Documentation

- **Refresh project documentation.** ([#765](https://github.com/Exoridus/ExoJS/pull/765))
- **Write prose in long lines, and keep it out of the code lanes.** ([#736](https://github.com/Exoridus/ExoJS/pull/736))
- **Show the wordmark instead of the icon mark.** ([#722](https://github.com/Exoridus/ExoJS/pull/722))

## [0.17.0] - 2026-09-05

### Changed

- **BREAKING: Retain filtered and clipped scopes, coalesce WebGPU row patches, add hitArea and move culling to RenderNode.** ([#681](https://github.com/Exoridus/ExoJS/pull/681))
- **BREAKING: Multi-stop gradients, caps and slant variants, decorations, line clamping, case mapping and tab stops.** ([#682](https://github.com/Exoridus/ExoJS/pull/682))
- **BREAKING: Name the renderer and audio SDK seams, tag the rest @internal.** ([#672](https://github.com/Exoridus/ExoJS/pull/672))
- **BREAKING: Name punctuation keys after their code on both surfaces.** ([#667](https://github.com/Exoridus/ExoJS/pull/667))
- **BREAKING: Strip internals from the declaration emit.** ([#668](https://github.com/Exoridus/ExoJS/pull/668))
- **BREAKING: Take every public duration input in seconds.** ([#666](https://github.com/Exoridus/ExoJS/pull/666))
- **BREAKING: Unify add/remove mutator verbs and reject unknown asset suffixes at the literal.** ([#661](https://github.com/Exoridus/ExoJS/pull/661))
- **Tag package-private members @internal.** ([#673](https://github.com/Exoridus/ExoJS/pull/673))

### Added

- **Show examples without guide markers and with one-line imports.** ([#683](https://github.com/Exoridus/ExoJS/pull/683))
- **Add JobScheduler for frame-budgeted generator jobs.** ([#679](https://github.com/Exoridus/ExoJS/pull/679))
- **Unicode-safe layout, browser-native shaping, and soft-wrapping TextArea.** ([#677](https://github.com/Exoridus/ExoJS/pull/677))
- **Add the @codexo/exojs-pathfinding extension package.** ([#676](https://github.com/Exoridus/ExoJS/pull/676))
- **When policy for SceneInteraction, optional GLSL vertex stage, DropShadowFilter guide.** ([#671](https://github.com/Exoridus/ExoJS/pull/671))
- **Transition authoring kit, and release phase state when a session ends.** ([#670](https://github.com/Exoridus/ExoJS/pull/670))
- **V-axis orientation uniform for shader filters, and DisplacementFilter.** ([#669](https://github.com/Exoridus/ExoJS/pull/669))
- **Add the @codexo/exojs-lighting extension package.** ([#664](https://github.com/Exoridus/ExoJS/pull/664))
- **Expose world position and basis to custom sprite materials.** ([#659](https://github.com/Exoridus/ExoJS/pull/659))
- **Add DropShadowFilter and fix the vertical mirror in WebGPU shader filter passes.** ([#660](https://github.com/Exoridus/ExoJS/pull/660))
- **Periodic BurstSpawn and TrailParticles render mode.** ([#656](https://github.com/Exoridus/ExoJS/pull/656))
- **Frame budgets, GPU frame timing and asset cache inspection.** ([#658](https://github.com/Exoridus/ExoJS/pull/658))
- **DPR watcher, hit-ordered scroll wheel, pointer lock, animated widget backgrounds.** ([#657](https://github.com/Exoridus/ExoJS/pull/657))

### Fixed

- **Raise the contact push-out cap to its pixel-scale value and sleep settled piles.** ([#680](https://github.com/Exoridus/ExoJS/pull/680))
- **Let the package policy accept Core's sideEffects allowlist.** ([#665](https://github.com/Exoridus/ExoJS/pull/665))
- **Typed renderer bindings, buffered SceneAudio fades, Color.fromCss, LDtk enum fields.** ([#655](https://github.com/Exoridus/ExoJS/pull/655))
- **Pause-aware scene animations and abortable in-flight navigation.** ([#654](https://github.com/Exoridus/ExoJS/pull/654))

### Documentation

- **Bring the README up to the 0.17 surface.** ([#684](https://github.com/Exoridus/ExoJS/pull/684))
- **Show the brand mark and the companion.** ([#663](https://github.com/Exoridus/ExoJS/pull/663))
- **Add the which-call-when table to the loading guide.** ([#662](https://github.com/Exoridus/ExoJS/pull/662))

## [0.16.2] - 2026-09-03

### Added

- **`Spritesheet.removeFrame(name)` and `Stack.removeItem(item)`.**

### Fixed

- **Two class doc comments no longer erase their class from the published declarations under `stripInternal`.**
- **A material drawn into a multi-attachment target now gets a dev-build warning when its fragment shader under-declares outputs.**
- **`RenderTexturePool` keys pooled textures by format as well as size.**
- **`SharedAbort` dropped its unused multi-holder API.**
- **A press that hits no interactive node now clears keyboard focus.**
- **An infinitely repeating `Tween` releases its target once that target is destroyed.**
- **The fixed-timestep spiral-of-death guard now scales with `fixedTimeStep`.**
- **A `Sprite` whose frame was set before its texture finished loading gets the right UVs.**
- **Tile layers on WebGL2 sample their own tileset again when a sprite is drawn between them.**
- **`Text` and `BitmapText` honour `blendMode` on both backends.**
- **Sprites and meshes on WebGL2 draw with the blend mode they declare, even when another renderer type is interleaved.**
- **Nine-slice sprites on WebGL2 pick up a texture whose payload changed under a stable identity, and keep their own blend mode.**
- **Particle systems on WebGL2 pick up a texture whose payload arrives after the first draw.**
- **A payload of one to three bytes is sniffed as `text/plain` instead of throwing.**
- **`WebStorageStore.set()` rejects on a full quota instead of throwing synchronously.**
- **A blocked IndexedDB open no longer leaks the connection it later gets.**
- **A container that packs one source twice is rejected instead of unpacked.**
- **Two sources that differ only in a `|` are two assets again.**
- **`awaitBackground()` settles for every caller, and for a queue an eviction emptied.**
- **A `get()` or `load()` reaching a source while its container is unpacking joins the unpack.**
- **A container that fails while unpacking releases what it already claimed.**
- **A destroyed `LoaderScope` refuses to claim.**
- **Releasing a font or an image frees what it owns.**
- **An asset unloaded mid-fetch frees the resource its factory had already built.**
- **A failed or cancelled `music`/`video` load cleans up after itself.**
- **A `fetchOptions.signal` set on the loader aborts asset loads too.**
- **Options a later `get()` loses are diagnosed in development.**
- **A `stop()` made while `start()` is still loading is no longer overwritten when the startup run settles.**
- **A destroyed `Application` stays destroyed.**
- **`Application.destroy()` waits for a scene navigation that is still in flight.**
- **A destroyed scene graph is no longer pinned by the changed-record index.**
- **A system removed and added back inside the same frame stays registered.**
- **`SystemRegistry.remove()` reports the truth for a buffered add.**
- **Loader claims are released last on both scene teardown paths.**
- **A manual `Application.update()` no longer forks the frame loop.**
- **`SceneNode.destroy()` and `RenderNode.destroy()` are idempotent.**
- **Audio objects created while the context is locked again are set up on the next unlock.**
- **An effect that never finishes its setup no longer silences the bus it is attached to.**
- **A worklet effect whose module fails to load degrades to a passthrough.**
- **A rejected `AudioContext.resume()` is logged instead of surfacing as an unhandled rejection.**
- **Audio zones only colour spatial voices.**
- **`AudioZone.height` is documented as the half-band it is.**
- **A per-call `repeat` on `AnimatedSprite.play()` no longer leaks into the next clip.**
- **A single-frame `AnimatedSprite` clip completes.**
- **`TweenSystem.clear()` and `destroy()` stop the tickers they drop.**
- **A `TweenSequencer` delay stage carries its overshoot into the next stage.**
- **A rebuilt particle GPU state no longer delivers garbage death contexts.**
- **`RateSpawn` recovers from a negative rate sample.**
- **An out-of-range `ParticleWriter.frame` no longer wraps onto a valid frame.**
- **A particle system is no longer culled by the size of one particle.**
- **The WebGPU compute path samples the texture frame the CPU path does.**
- **Two update modules of the same class are reported by name instead of breaking WebGPU only.**
- **A focused text field no longer blanks the keyboard and wheel pipeline.**
- **Text input works again in browsers that ship `EditContext`.**
- **Backspace deletes backwards under the `EditContext` backend.**
- **An IME commit passes the same gates a typed insert does.**
- **A text field forgets modifier keys when it loses focus.**
- **A read-only text field can be selected whole again.**
- **Text-field shortcuts answer to `Meta`.**
- **A second finger no longer drags every slider, scrollbar and text selection.**
- **`GlyphAtlas.clear()` no longer leaks pages or leaves other nodes drawing stale glyphs.**
- **A drag or pointer capture no longer survives a scene transition with no button held.**
- **Colour-glyph (emoji) quads sample the glyph, not a texel span that includes its padding.**
- **Tab, Enter and Escape no longer reach an outgoing scene during a transition.**
- **A hidden focused node releases focus, and releasing one `Shift` key no longer flips `Tab`'s direction.**
- **A `Gamepad`-owned binding on a non-gamepad channel is rejected instead of silently behaving differently from `Application.input`.**
- **`GamepadButtonChannel` no longer admits reserved, token-less channels.**
- **`BitmapText` no longer accepts a `fontSize` option it silently ignores.**
- **A justified line's reported width matches what was actually drawn.**
- **A stylus's twist angle no longer drifts as it approaches full rotation.**
- **A destroyed chain collider could keep answering broad-phase queries forever.**
- **`PhysicsWorld.step()` dropped every fixed step's contact and sensor events except the last.**
- **`PhysicsWorld.add()` could leave a body permanently half-attached.**
- **Destroying two colliders of the same dynamic body from one event callback could leave it massless.**
- **A tile layer's rendering stopped following its offset once mutated at runtime.**
- **A body added while `PhysicsWorld.destroy()` was running from inside that same dispatch was never marked destroyed.**
- **A second `PhysicsWorld` no longer inherits the first world's "already warned about this bullet shape" state.**
- **A renderer bound to more than one drawable type connects, disconnects and pre-warms once, not once per bound type.**
- **A duplicate renderer target across two bindings no longer leaves an earlier, valid binding's renderer already created.**
- **A guide-content-only change now runs the unit lane, which is what validates it.**
- **`packages/exojs-bench/test/.**
- **`cacheAsTexture` no longer risks a bundler tree-shaking away the module that makes it work.**
- **`Sprite`, `Video` and the sprite serializer no longer hand the shared `Rectangle.temp` scratch across a call into node code.**

## [0.16.1] - 2026-09-02

### Fixed

- **A still-loading texture no longer halts the application under WebGPU.**
- **A dirty mark on one channel no longer erases an unread mark on another.**
- **Nine-slice and repeating sprites rebuild when a deferred texture lands.**
- **A `Mesh` no longer draws while its texture is still loading.**

### Added

- **`isSampleableTexture`**
- **`AudioSystem.onPlaybackBlocked`**
- **The playground asks for that gesture.**

## [0.16.0] - 2026-09-01

The scene-model release. `Application`'s frame loop, scene lifecycle, and navigation are rebuilt around a normative multiphase `System` contract, a typed scene registry with scene-key navigation, pause with a per-binding availability policy, retention (suspend a scene instead of destroying it, restore it later without re-running `load()`/`init()`), transparent preload, and a class-based, composable `SceneTransition` system. This is a pre-1.0 release and includes intentional breaking changes; see **Changed** and **Removed**.

### Added

- **`Color` takes packed numbers and hex strings.**

- **The shared `Color` corners are frozen in development builds.**

- **`DeepReadonly<T>` — `readonly` applied at every level.**

- **Audio sprite tables can live in a sidecar file.**

- **Three error classes where callers were told to match on message text.**

- **A world runtime and a map object spawner — levels stream, authored objects become entities.**

- **`@codexo/exojs-tilemap-physics` — tilemap collision geometry as physics bodies.**

- **Collision authored per cell reaches the same bridge.**

- **`toConvexPolygonShapes` is public API.**

- **Continuous collision now covers the whole shape set.**

- **`ChainShape` — connected boundary geometry that a body can slide along.**

- **`SegmentShape` — zero-thickness boundary geometry, and a dynamic body must now carry mass.**

- **`CapsuleShape` — exact capsule geometry for characters and rounded bodies.**

- **`triangulate` is exported from the core math surface.**

- **Bound nodes can be drawn between fixed steps instead of snapping to the latest one.**

- **A world-level contact modifier decides what a contact does this step.**

- **Particles are addressed by channel, and a death is a snapshot.**

- **Particle modules can be changed while particles are in flight.**

- **`music` and `video` assets actually stream.**

- **Asset ownership is explicit and safe for several consumers at once.**

- **`AssetLoaderContext.scope` owns an asset's sub-assets.**

- **Effects declare the bounds they produce.**

- **HiDPI runtime text — `Text.pixelRatio`.**

- **Multiphase `System` contract.**
- **Typed, bidirectional scene registry and scene-key navigation.**
- **`Scene<Data, AppLike>` and `ApplicationOf<T>`.**
- **`app.scenes.pause()`/`resume()`**
- **`when: 'active' | 'paused' | 'always'` on `scene.tweens`/`scene.audio`.**
- **Scene retention.**
- **Preload.**
- **`unload(Target, { instance? })` — unified scene discard.**
- **`SceneTransition` system.**
- **`PhasedSceneTransition`.**
- **Core built-in transitions.**
- **`Scene.onActivate`/`Scene.onSuspend`.**
- **Extension app-system bindings.**
- **`Scene.interaction`/`Scene.audio` facades.**
- **`PhysicsWorld.fixedUpdate()`**
- **Scene-less applications.**
- **`Assets.compose(...catalogs)` and `Assets.extend(base, entries)`.**
- **`ChordAction` and `SequenceAction`.**
- **`|` alternation in `ChordAction`/`SequenceAction` patterns.**
- **`when` on a scene-owned `ActionMap`**
- **`Loader.inspect()` and `AssetInspection`.**
- **Native JS protocol conformance.**
- **`FadeSceneTransitionOptions`**
- **Side-specific keyboard modifier channels.**
- **`Sound.sprite(name)` — the public way to play a named audio sprite.**
- **`AudioManager.onUnlock` runs every handler exactly once, as soon as audio is usable.**
- **`Extension.install(app)` and `ExtensionDisposer` — extensions have a lifetime of their own.**

### Fixed

- **The rendering-parity matrix now proves correctness somewhere, not only agreement.**

- **Two empty frames no longer count as cross-backend parity.**

- **A typed asset failure no longer loses its class on the way out of the loader.**

- **Attaching the same audio effect twice built a feedback loop.**

- **A `GamepadMapping` with two controls on one channel silently dropped one of them.**

- **`triangulate()` and `buildPath()` accepted an odd-length coordinate list.**

- **A single-point contact under very high acceleration sank without bound.**

- **The block contact solve allocated on every call.**

- **Every real LDtk file failed validation.**

- **Maps authored in Tiled 1.9 were rejected outright.**

- **Eight public exports were missing from the full IIFE bundle.**

- **Ear clipping no longer clips across a vertex sitting on the diagonal it introduces.**

- **The physics debug overlay draws the geometry the broad phase actually holds.**

- **Two colliders on the same body no longer collide with each other.**

- **Capture quantisation no longer drops a pixel at a fractional edge.**

- **A resized render target is viewed from its own centre.**

- **SDF text edges follow the density their own normal lands on.**

- **SDF text antialiases against the pixel it lands on.**

- **The runtime glyph atlas is filtered linearly.**
- **An effect capture no longer repaints the application background.**

### Changed

- **BREAKING - `Ease` is a const namespace object, not a class.**

- **BREAKING - the scene errors moved out of `SceneTypes`.**

- **BREAKING - `MaterialKey` lives with the material system.**

- **`RenderItemVisibility` and the WebGPU retained-group resources are split by symbol.**

- **BREAKING - the five core `*Manager` classes are now `*System`.**

- **BREAKING - the `MathUtils` namespace is gone.**

- **BREAKING - `Color` keeps eleven named constants instead of 142.**

- **BREAKING - `Color.toRgba()` is now `Color.toRgba8()`.**

- **BREAKING - `Color.toString()` no longer takes a `prefixed` argument.**

- **The default clear colour is opaque black.**

- **BREAKING - three noun-only function exports are renamed.**

- **BREAKING — canvas sizing is a policy object, not a mode string.**

- **BREAKING — a physics `Shape` no longer promises mass.**

- **BREAKING — one AABB protocol and one point protocol across core and packages.**

- **BREAKING — one canonical identity is resolved before every fetch.**

- **BREAKING — asset containers claim through normal residency, `.exoa` is version 2.**

- **BREAKING — `inspect()` walks the residency, not the claim map.**

- **BREAKING — canvas compositing is one backend-neutral option.**
- **`Text.measure` no longer rasterizes.**
- **BREAKING — effect and cache render targets now inherit the surface resolution.**

- **BREAKING — `RenderNode.cacheAsBitmap` is now `RenderNode.cacheAsTexture`.**
- **The Core source export condition is now `@codexo/exojs-source`.**
- **BREAKING — `Material.sampler` is now a real base-texture binding override.**
- **BREAKING — `Material` binding schemas are fixed at construction.**
- **`WebGpuInstanceArena` renamed `WebGpuPassArena` and exported from `renderer-sdk`.**
- **BREAKING — `SceneManager` renamed `SceneDirector`, `app.scene` renamed `app.scenes`.**
- **BREAKING — scene construction and navigation are constructor- or key-based, not instance-based.**
- **BREAKING — `setScene()`/`restoreScene()` renamed `change()`/`restore()`, and their `(data?, options?)` variadic argument pair collapses into one options object.**
- **BREAKING — `releaseScene()` renamed `unload()`, with explicit disambiguation instead of a silent priority order.**
- **BREAKING — the `transition` option no longer accepts a config object.**
- **BREAKING — `scene.paused` is no longer a writable field.**
- **BREAKING — `load`/`init` hooks take `data`, not a `Loader`.**
- **BREAKING — `System.destroy()` is optional.**
- **BREAKING — user app systems no longer reserve order `100`-`500`.**
- **BREAKING — `scene.systems` is attach-gated.**
- **`Application.start()`'s startup sequencing.**
- **`@codexo/exojs-physics`:.**
- **BREAKING — `Container.children` returns a frozen snapshot, not the live array.**
- **BREAKING — `SceneNode.parent` is no longer directly writable.**
- **BREAKING — `FadeSceneTransition`'s constructor is options-only.**
- **BREAKING (runtime) — `Loader.release(object)` now throws.**
- **BREAKING — a value asset's `parse()` must be synchronous.**
- **Gesture occurrences (pinch/rotate/long-press) are queued on the input frame journal.**
- **BREAKING — keyboard channels resolve from the physical key (`KeyboardEvent.code`), fixing bindings on non-US layouts.**
- **BREAKING — `Scene.init`, the frame hooks and the `System` phases must be synchronous, enforced by the type system and by a hard failure in every build.**

### Removed

- **BREAKING — `Segment` is removed.**

- **BREAKING — `ShapeLike` is no longer exported.**

- **BREAKING — `Loader.release()` is removed.**

- **BREAKING — playing a `Sound` before the autoplay unlock is now a no-op.**
- **BREAKING — `Sound.clip()` no longer throws on a not-yet-loaded sound.**
- **BREAKING — `Sound._createSpriteVoice` removed.**
- **BREAKING — `Extension.systems` and `ApplicationSystemBinding` removed.**
- **BREAKING — `Scene.onLoad`/`Scene.onUnload` removed.**
- **BREAKING — `super.destroy()` in a `Scene` subclass is no longer necessary.**
- **BREAKING — `Loader.unload()`/`Loader.unloadAll()` removed.**

### Performance

- **The default rendering path is retained automatically.**
- **Moving nodes no longer throw the retained frame away.**
- **Fixed: a retained group could patch the wrong transform row.**
- **Text batches can span up to eight atlas textures per draw.**
- **WebGPU text flushes share one render pass and one submit.**
- **WebGPU tile chunks cost one render pass per frame, not one per flush.**
- **WebGPU particle draws share one render pass and one submit.**
- **A frame that ends on a mesh no longer pays an extra pass and submit for the next frame's clear.**
- **A fully mask-clipped tile-chunk flush no longer opens (or counts) an empty render pass.**
- **`Container` caches its paint order and child-index lookups.**
- **The retained-text quad-index buffer starts at 1024 quads, not 64.**
- **A tint change rewrites one row instead of throwing the recording away.**

- **A moved node writes one entry instead of climbing its ancestor chain.**

- **A root drawn to two render targets in one frame keeps its retention.**

### Fixed

- **Custom WebGPU `SpriteMaterial` shaders now honour `Texture.premultiplyAlpha`.**
- **Retained `SpriteMaterial` batches now keep live uniforms and material textures on WebGPU and WebGL2.**
- **Text draws past 16384 quads no longer silently corrupt.**
- **A single `Text`/`BitmapText` node with more than 16384 visible glyphs on one atlas page no longer silently corrupts.**
- **Writing to `view.viewport` directly now invalidates the camera.**
- **Particles no longer render through a stale viewport on WebGPU.**
- **A paused voice is no longer the pool's preferred eviction victim.**
- **Pausing a voice whose source had already played out no longer strands it.**
- **`AudioManager.destroy()` drops its subscription to the global `onAudioContextReady`**
- **Each `Application` now gets its own spatial listener.**
- **Scene pause now actually stops `Sound` playback.**
- **A `Sound.clip()`/`Sound.sprite()` sub-sound now survives eviction and reload.**
- **`SceneInteraction.suspend()`/`resume()`**
- **`SceneAudio.play()`**
- **A throwing lifecycle listener.**
- **Multi-touch gesture recognition.**
- **Spatial audio voice lifecycle and math.**
- **A failed catalog leaf can be retried.**
- **`Loader.inspect()` reports `'failed'`, not `'ready'`,.**
- **A child's `zIndex` write no longer invalidates `Container.children`.**
- **`Container.addChild()`/`addChildAt()` reject an already-`destroy()`ed child.**
- **`WebGpuMeshRenderer.onDisconnect()` no longer destroys buffers a still-open pass draws against.**
- **`WebGpuTextRenderer`'s shared retained quad-index buffer no longer grows out from under a still-open pass.**

### Docs

- **Added the **Chords and sequences** input guide chapter covering `ChordAction`/`SequenceAction` pattern syntax, timing options, and their interaction with the scene availability gate.**
- **Migrated `examples/`, `@codexo/exojs-react`, the `create-exo-app` game-starter template, and the `runtime`/`recipes`/`integrations` guides to the `change()`/`restore()`/`unload()`/`preload()` navigation API and the class-based `SceneTransition`/`PhasedSceneTransition` system.**
- **Fixed a batch of guide chapters across `assets`/`audio`/`debugging`/`effects`/ `getting-started`/`input`/`recipes`/`rendering`/`runtime` that still taught the removed `load(loader)`/`init(loader)` scene-hook signature; samples now match `load(data)`/`init(data)` and reach the loader through `this.loader` (scene-scoped) or `this.app.loader` (application-lifetime).**

## [0.15.3] - 2026-07-09

Adds floating-point offscreen render targets, unblocking multi-pass feedback
effects — velocity/flow fields, HDR intensity accumulators, high-precision
feedback trails — that band or die out when quantized to 8-bit intermediates.
Supported on **both** the WebGL2 and WebGPU backends.

### Added

- **Float `RenderTexture` color formats.** `new RenderTexture(w, h, { format })`
  now accepts `'rgba16f'` / `'rgba32f'` alongside the default `'rgba8'` (fully
  backward compatible — every existing call site is unchanged). Float targets
  default to `nearest` sampling; `RenderTexture.format` exposes the format. On
  WebGL2 the target is a floating-point color attachment via
  `EXT_color_buffer_float`; on WebGPU `rgba16float`/`rgba32float` are core
  color-renderable (no device feature required).
- **`RenderingContext.supportsColorFormat(format)`** (and the corresponding
  `RenderBackend` method) to query float-render-target support before
  allocating. `CaptureOptions.format` threads the format through
  `RenderingContext.capture`. On WebGL2, requesting a float format without
  `EXT_color_buffer_float` throws a clear, actionable error at render-target
  preparation rather than yielding a silently broken framebuffer — callers
  choose their own fallback (no automatic format negotiation).

### Fixed

- **WebGPU offscreen render pipelines now match the bound target's color
  format.** `renderTargetFormat` previously reported `rgba8unorm` for every
  offscreen target, so pipelines built from it mismatched a non-`rgba8`
  attachment. (Latent until float targets existed; required for the above.)

## [0.15.2] - 2026-07-04

Bugfix release. Ten defects found by the coverage-fleet passes on the v0.16
line, back-ported: seven in the engine, three in the extension packages.

### Fixed

- **`Application` dropped the `seed` option.** The constructor's options
  literal omitted the field, so deterministic seeding of the per-Application
  RNG was a documented no-op.
- **`Application` dropped `fixedTimeStep`.** Same root cause: the options
  literal omitted the field, so the fixed-step loop always ran at the 60 Hz
  default regardless of configuration.
- **`Loader.backgroundLoad()` re-entrancy.** Calling it again while a
  background load was in flight double-queued not-yet-started entries,
  letting `onProgress` report `loaded > total`.
- **`Loader.registerManifest()` option comparison.** Re-registering a manifest
  with deeply-equal options of a shared class prototype was rejected,
  contradicting the documented contract. The structural compare now covers
  same-prototype instances and compares `Date`s by timestamp; exotic
  containers stay reference-compared.
- **`Tween` repeat overshoot dropped.** `update()` clamped elapsed time before
  computing cycle overflow, so overshoot past a cycle boundary was silently
  discarded instead of carrying into the next cycle.
- **`AudioManager.onUnlock` never fired for late-constructed managers.** When
  the shared `AudioContext` was already running at construction time, the
  manager's own buses consumed the one-shot ready signal first; the unlock
  signal is now dispatched on a microtask in that case.
- **Gamepad ghost slot on double disconnect.** With the compact slot strategy,
  two disconnects in a single poll used a stale snapshot and left a ghost
  `connected` pad; the sweep now resolves browser indices against the live map.
- **`PrismaticJoint` accepted a zero-length axis.** `Math.hypot(0, 0) || 1`
  only guarded the division; the local axis stayed `(0, 0)` and the joint
  constrained nothing (the body free-fell). A zero-length or non-finite axis
  now throws a `RangeError`, matching the package's config-validation
  convention.
- **`WheelJoint` accepted a zero-length axis.** Same root cause and fix as
  `PrismaticJoint` (no suspension, no lateral lock).
- **`TiledMap` rejected objects with gid 0.** Gid 0 is the documented
  empty-cell sentinel and tile-layer data already treats it that way, but the
  object-layer coverage check reported it as "not covered by any tileset". The
  check now masks the flip bits and accepts 0 as "no tile".

## [0.15.1] - 2026-07-04

Bugfix release. Twelve engine defects back-ported from the v0.16 line —
notably several long-standing collision-detection and vector-math errors
that affect physics-adjacent code.

### Fixed

- **Collision: circle-vs-polygon false negatives.** `Collision.intersects.circlePoly`
  used a sign-inverted frame transform, so circles deep inside a polygon or
  overlapping most of its edges/vertices were reported as _not_ intersecting;
  a second defect in the right-Voronoi exclusion measured the distance to the
  wrong vertex. Both now mirror the (correct) `Collision.resolve.polygonCircle`.
- **Collision: circle-vs-circle MTV magnitude.** `Collision.resolve.circleCircle`
  scaled the _unnormalized_ center delta by the overlap, making `projectionV`'s
  magnitude `distance × overlap` instead of `overlap` as documented (and as
  every other resolver computes it).
- **Positioned polygons.** `Polygon.project()` and `Polygon.contains()` (via
  `Collision.intersects.pointPoly`) ignored the polygon's `x`/`y` position, so
  every SAT path and point containment test was wrong for polygons placed via
  their position instead of baked-in point coordinates.
- **Vector angle convention.** The `angle` getter measured from the positive
  Y-axis (`atan2(x, y)`) while the angle/length setters and `PolarVector` use
  the standard X-axis convention. The getter now returns `atan2(y, x)`: setting
  `angle` rotates as documented, setting `length` preserves direction, and
  `PolarVector.fromVector(v).toVector()` round-trips again.
- **`ObservableVector.angle`/`length` accessors.** Setter-only overrides
  shadowed the inherited getters, so reads returned `undefined` and the setters
  NaNed the vector. The getters are now declared alongside the overrides.
- **Text: justify with monospace fonts.** `align: 'justify'` detected word
  boundaries by comparing glyph advances against the space glyph, which breaks
  down when every glyph shares the same advance. Boundaries are now detected
  from the characters themselves.
- **Root-absolute sub-asset paths.** The BmFont page, Tiled TMJ→TSJ→image, and
  Aseprite sheet-image resolvers stripped the leading slash from root-absolute
  bases, so sub-assets 404ed when an app was deployed under a sub-path.
- **Anchored sprites across texture-frame changes.** `AnimatedSprite` kept a
  stale pixel origin when switching from the full atlas to a frame (rendering
  far off-canvas), and origins were derived from world bounds, double-applying
  scale when the anchor was set after transforming. Origins now re-derive from
  local bounds on frame changes.
- **Debug layers invisible.** `BoundingBoxesLayer`, `HitTestLayer`,
  `PerformanceLayer`, and `RenderPassInspectorLayer` built colors with 0..1
  components where `Color` expects 0..255, drawing black-on-black.
- **Shape outline gaps.** Stroked `Graphics` primitives (`drawRectangle`,
  `drawCircle`, …) never stroked the closing segment, leaving every outline
  visibly open at its start corner.
- **Spatializable position setter.** `Voice.position` now accepts any `{ x, y }`
  point (values are copied), matching the documented usage for moving a live
  spatial voice.

## [0.15.0] - 2026-07-02

The rendering-views and audio-effects release. Core's render surface is
reworked around `View` (folding in `Camera`), a scoped `PassContext` that
stops pass callbacks from leaking state across targets, and multi-view
viewport parity between WebGL2 and WebGPU (split-screen, picture-in-picture,
minimaps). `@codexo/exojs-audio-fx` gains ten new insert effects and a
flagship-hardened `BeatDetector` (correct tempo tracking across 50–300 BPM,
92–99% recall, 1–4 ms beat offsets). `@codexo/exojs-ldtk`, `-aseprite`, and
`-tiled` reach format completeness (multi-world LDtk, Aseprite frame
direction/repeat/slices, structured Tiled/LDtk property values). This is a
pre-1.0 release and includes intentional breaking changes; see **Changed**
and **Removed**.

### Added

- **View API.** `View.from(options)` (`center`/`size`/`viewport`/`rotation`/
  `zoom`) and a fluent `View.setViewport(x, y, w, h)` using SFML-style
  normalized (0..1) viewport rectangles, enabling split-screen,
  picture-in-picture, and minimap compositions (#217).
- **Scoped pass context.** `DrawContext` and `PassContext` give a pass
  callback a read-only `target`/`view` and route `clear`/`render`/`renderTo`/
  `draw*` through the owning `RenderingContext`, so a callback can no longer
  reset the active view or leak draws onto another target (#217).
- **`@codexo/exojs-audio-fx` — ten new insert effects.** Native:
  `DistortionEffect`, `PhaserEffect`, `FlangerEffect`, `TremoloEffect`
  (auto-pan), `PingPongDelayEffect`, `LimiterEffect`, `AutoWahEffect`,
  `RingModulatorEffect`, `ConvolutionEffect` (real impulse-response
  convolution via `ConvolverNode`). Worklet: `BitCrusherEffect`. Each follows
  the dry/wet-gain, bypass-until-ready, ramped-setter template (#219, #221).
- **`WorkletEffect` dry/wet gain-staging primitive.** Dry/wet fan-out and a
  `wet` getter/setter move into the `WorkletEffect` base class, plus
  dry-latency compensation (a dry-path `DelayNode` time-aligned to each
  worklet's algorithmic latency); `PitchShiftEffect`, `GranularEffect`, and
  `VocoderEffect` migrate to emit pure wet through the shared base (#220).
- **`PitchShiftEffect` SOLA algorithm** replacing the previous approach, with
  acoustic-contract tests across the worklet effects (#218).
- **`BeatDetector` flagship hardening.** Octave-error fix (mean-subtracted
  ACF, log-Gaussian metric prior, subdivision-aware super-harmonic penalty,
  and 3:2/2:3 hysteresis), adaptive onset detection, a bounded PLL phase
  tracker, dual fast/stable tempo windows, and provisional/locked beat
  states. Correct tempo across 50–300 BPM (previously locked to a
  sub-harmonic above ~90 BPM), recall 92–99% (previously 11–42%), beat
  offsets 1–4 ms. A seeded synthetic testbench and committed golden baseline
  make the detector objectively measurable (#221).
- **`AnimatedSprite.repeat`** — finite N-cycle playback (`-1` loops
  indefinitely, `1` plays once, `N` plays exactly N cycles), replacing
  `loop: boolean`. Aseprite `direction` (pingpong/reverse) frame expansion,
  `slices` exposure, per-frame `frameDurations` (hold-frame timing), and
  `frameOffsets` (trim/`spriteSourceSize` anchoring) (#222).
- **LDtk format completeness.** External `.ldtkl` level resolution, IntGrid
  value exposure, level `fieldInstances`, entity pivot correction, and
  multi-world support (`worlds[]` flattened with an `ldtkWorldIid` tag,
  single-world docs unaffected) (#222).
- **Structured `TilePropertyValue` variants** (Point/EntityRef/Tile) for LDtk
  fields and Tiled `object`/`class`-typed custom properties, previously
  dropped or left untagged (#222).
- **`WheelJoint` suspension-travel limit** (`enableLimit`/`lowerTranslation`/
  `upperTranslation`), matching `PrismaticJoint`'s existing limit (#224).
- **React `useSignal` hook** bridges an engine `Signal` into React via
  `useSyncExternalStore`; `ExoCanvas`/`useExoApplication` gain an `onError`
  counterpart to `onReady`, wired to `Application.onError` (#224).
- **WebGPU CI lane** now runs against Mesa lavapipe (a real Vulkan software
  rasterizer) as a required, blocking check, with real GPU-side pixel
  readback and a WGSL compile-coverage test mirroring the existing GLSL one
  (#222).

### Changed

- **BREAKING — `Camera` folded into `View`.** The `Camera` class is removed;
  `RenderingContext.camera` becomes `RenderingContext.view` (the `view` alias
  is gone). `screenView` is unchanged (#217).
- **BREAKING — `CallbackRenderPass` callbacks receive a `PassContext`**
  instead of the raw `RenderingContext`. The previous allocating `renderTo`
  is renamed `capture()`; a new caller-owned `renderTo` (accepting `target`,
  `view`, and `clear`) and coordinator-routed `context.clear(color)` are
  added (#217).
- **Graphics fill is now opt-in.** `drawRectangle`/`drawCircle`/etc. no
  longer build a hidden opaque-black fill mesh by default — outline-only
  shapes stop silently painting a fill (#217).
- **Multi-view viewport parity.** WebGL2 partial top-left viewports
  (split-screen/picture-in-picture/minimap) no longer land at the wrong edge
  (GL's viewport origin is bottom-left); WebGPU's pass coordinator now
  applies the active view's viewport to match. Any view used in a render
  ticks its follow/shake automatically next frame — `trackView`/`untrackView`
  are now only an escape hatch (#217).
- **Raw `console.*` calls routed through the DEV-gated logger.**
  `Tween`/`Application`/`SceneManager`/`HTMLText` warnings and errors go
  through `logger`/`warnOnce` instead of `console.*`, so they no longer ship
  in production builds (#216).
- **`LimiterEffect.ratio`/`.knee`** are now configurable, matching sibling
  `CompressorEffect` (defaults unchanged) (#224).
- **German (`de/`) locale pages** render the real English content directly
  instead of a "translation coming soon" stub (#224).

### Removed

- **BREAKING — `PhysicsWorldOptions.interpolation` and
  `BindingOptions.drive: 'node-to-body'`** — both were documented as
  "reserved, no effect yet" and referenced nowhere (#224).

### Fixed

- **WebGL2 text rendering.** `WebGl2TextRenderer` bypassed the backend's
  texture-unit cache when binding its node-data texture; when text rendered
  first in a frame the atlas bound to the wrong unit and every glyph went
  transparent (#215).
- **Gamepad input froze after connect.** `InputManager.updateGamepads` never
  re-read `navigator.getGamepads()` for already-connected pads; button/axis
  state is now polled fresh every frame (#215).
- **WebGPU shader filters rendered a black screen** (`crt-scanlines`,
  `chromatic-aberration`) when the canvas' preferred texture format differed
  from the filter's offscreen `rgba8unorm` output — `WebGpuShaderFilter`
  cached its pipeline against whichever format was bound at first use instead
  of its own output texture's format (#226).
- Audio-fx ducking logged a spurious `setTargetAtTime` out-of-range warning
  every frame; its attack/release params are `[0,1]` smoothing coefficients,
  not times (#215).
- Several playground examples (svg-drawable, trail-feedback,
  tiled-physics-actor) fixed: a 0×0 rasterized SVG texture, a render-target
  feedback loop, and a broken relative import in the playground's import map
  (#215).

### Docs

- Audio effects guide extended with all ten effects added in #218–#221;
  README quickstart switched to the `load()` lifecycle hook (#223).
- Guide coverage catch-up: the full 18-mode W3C blend suite, `Tooltip`/
  `ScrollContainer` widgets, loader progress signals and `Logger`, live
  `sizingMode`/`clearColor`, `cullArea`, `fixedUpdate`/`frameAlpha`, and the
  IIFE/CDN bundle path (#225).

## [0.14.0] - 2026-06-26

The architecture and hardening release. Two new packages —
`@codexo/exojs-physics` (a native 2D physics world with a TGS-Soft solver) and
`@codexo/exojs-audio-fx` (the audio effect suite, extracted from core) — join the
lockstep set. Core gains a UI layer, scene-graph serialization with prefabs,
immediate-mode rendering, an ordered System scheduler, and a multi-instance-safe
foundation. The type system reaches its strictest configuration
(`noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` across all packages,
zero `as any`, zero `ts-ignore`). Save-slot persistence moves to a new
`KeyValueStore` surface with three swappable backends. This is a pre-1.0 release
and includes intentional breaking changes; see **Changed** and **Removed**.

### Added

- **`@codexo/exojs-physics` — native 2D physics.** Circles, boxes, capsules, and
  convex polygons; static, kinematic, and dynamic bodies; SAP broadphase; manifold
  narrow-phase; warm-started TGS-Soft solver (sub-stepped soft-constraint, 2×2
  block normal LCP) stable to 20+ box stacks. Contact graph, collision events,
  spatial queries, scene-graph binding, and a `/debug` draw subpath. Allocation
  measured and halved per step (V8 heap-sampler verified); the dynamics surface
  (`velocity`, `applyForce`/`Torque`/`Impulse`) is fully public (#131, #140, #141,
  #142, #143, #155, #156, #177, #180, #181).
- **`@codexo/exojs-audio-fx` — audio effect package.** Extracted from core: the
  `*Effect` suite, `AudioAnalyser`, `BeatDetector`, worklets, and DSP helpers.
  Core keeps the audio engine and effect base classes (#133).
- **UI core.** `scene.ui` with a `Widget`/`Label`/`Panel`/`Button`/`ProgressBar`
  set, row/column/stack layout and anchoring, a `FocusManager` with keyboard
  navigation, and `app.focus` (#138).
- **Scene-graph serialization.** `SerializationRegistry`, `NodeSerializer`, and
  `Prefab` with `Scene.serialize`/`deserialize`; serializers for containers,
  sprites, text, meshes, graphics, nine-slice/repeating sprites, animated sprites,
  bitmap text, video, and UI widgets. Tilemap nodes serialize through an extension
  binding. Pair with a `KeyValueStore` for save-slot persistence (#144, #145, #146,
  #147, #148).
- **`KeyValueStore` interface + three backends.** `WebStorageStore` wraps
  `localStorage`/`sessionStorage` with JSON serialization. `IndexedDbKeyValueStore`
  stores values via structured clone — `Blob`s and `ArrayBuffer`s round-trip
  natively. `MemoryStore` is an in-process `Map` for tests and ephemeral state.
  All three share one `async` interface; swapping backends is a one-line change
  (#178).
- **Binary asset containers.** `Loader.loadContainer(url)` fetches a single
  archive, injects each entry directly into the cache, and triggers `onLoaded`
  callbacks — one HTTP request in place of N individual asset fetches. A
  `build-container` script bundles assets at build time (#179).
- **Immediate-mode rendering.** `RenderingContext.drawGeometry` for one-off
  geometry and `RenderBatch` + `drawBatch` for instanced draws collapsing to a
  single draw call (#150, #151, #159).
- **System scheduler.** `app.systems` and `scene.systems` run the core managers
  as ordered systems with deterministic tick bands (#134).
- **Design-space coordinates.** Automatic DPR handling, letterbox sizing, and
  `canvas`-mount / `sizingMode` options on `Application` (#130).
- **Typed tilemap object layers.** Object layers and queries converted from Tiled
  object groups, plus an `ObjectKind` `as const` schema and a generic
  `ObjectLayer<S>` with `byType`/`byKind`/`where` (#132, #157).
- **GPU resource accounting in `RenderStats`.** `gpuMemoryBytes` tracks an
  accumulated VRAM estimate; `textureUploadBytes` and `bufferUploadBytes` count
  bytes transferred each frame (#173).
- **Combined Tiled + physics examples** with an `ObjectLayer`→collider bridge
  (#160), a rebuilt example catalog on a shared runtime helper kit, and a live
  hero example with an expandable playground preview.

### Changed

- **Audio re-architecture.** `Sound`/`AudioStream`/`AudioGenerator` descriptors
  with a voice capability matrix; the audio singleton is gone and `AudioFilter`
  becomes `AudioEffect`. Playback defers until the autoplay gesture unlocks
  audio (#133).
- **Multi-instance foundation.** `Destroyable`/`DisposalScope` for deterministic
  teardown; `Interaction`, `Audio`, `Random`, and the serializer registry are
  app-owned rather than process singletons; `ObservableVector` sheds per-node
  closures (#133, #134, #154).
- **BREAKING — API hygiene.** Value-type footgun fixes (`Matrix.getInverse`,
  `Color.toRgba`, honest `Rectangle` types), curated barrels, and namespaced
  utilities (`MathUtils`, `MeshBuilder`, `Sweep`, `Collision`, …) (#135).
- **BREAKING — `Random` engine.** Mersenne Twister replaced with xoshiro128\*\*
  and SplitMix32 seeding; the `iteration` getter is removed (#137).
- **BREAKING — physics body construction.** `new PhysicsBody({ colliders })` +
  `world.add`/`world.attach` replace `createBody`/`createStaticCollider` (#156).
- **BREAKING — physics solver config.** `velocityIterations`/`positionIterations`
  replaced by `subStepCount` (default 4), `contactHertz` (default 30), and
  `dampingRatio` (default 10) for the TGS-Soft solver (#181).
- **BREAKING — rendering barrel.** Backend renderer internals move behind the
  `@codexo/exojs/renderer-sdk` subpath; the root barrel is curated (#153).
- **BREAKING — `Text` constructor.** The multi-argument overload is removed in
  favour of `new Text(text, options?)` (#165).
- **BREAKING — `System.update` signature.** All system `update` methods now
  receive `(delta: Time)` (#164).
- **BREAKING — `SerializationRegistry` is app-owned.** Access through
  `app.serializers`; the process-singleton accessor is removed (#164).
- **BREAKING — `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`
  enabled.** Both flags are now `true` across all packages. Code that indexed
  arrays without narrowing will need guards or non-null assertions (#171).
- **Render-plan performance.** `DrawCommand`, `MaterialKey`, and `ScopeEntry`
  objects are pooled; static 1,000-sprite scenes shed ~55 % of per-frame
  allocation. `RenderPlanOptimizer` overlap grouping goes O(n²) → O(n) via a
  `Map`-based index — 10,000-sprite / 8-texture scenes optimize in ~2.3 ms vs
  ~14 ms (~6×), grouping bit-identical (#173, #175).
- **Production bundle size.** A `terser` `pure_funcs` pass strips dev-assert
  calls from production builds; `exo.esm.js` shrinks from 1.66 MB to 625 KB
  (#172).
- **Strict lint and type rules.** `noUnusedLocals`/`noUnusedParameters` enforced;
  `@vitest/eslint-plugin` flags non-awaited promise assertions and focused tests;
  explicit barrel re-exports replace wildcards throughout (#163, #166, #167, #168).
- **Site islands migrated from Lit to React** (#149); a shared `Registry<K,V>`
  primitive backs constructor-keyed dispatch (#136).

### Removed

- **BREAKING — scene stack.** `SceneStackMode`, `SceneParticipation`,
  `pushScene`, and `popScene` are removed in favor of one active scene with
  `setScene`, fade transitions, and `scene.paused` (#139).

### Fixed

- Physics contact pair keys no longer collide past 65,536 body IDs (#155).
- New and mutated textures upload correctly after their first bind, and pointer
  coordinates map to backing-store pixels when the canvas is scaled (#130).
- Deserialization validates the data boundary on entry — malformed or absent
  fields no longer reach node constructors. `NineSliceSprite.slices` absent no
  longer throws; non-object children in a serialized scene are silently skipped
  (#177).

### Docs

- Text API guide corrected: stale property names removed, property table
  rewritten, mutation-sync behaviour documented (#183).
- Storage and serialization guides written for the `KeyValueStore` surface (#183).
- `SceneManager` API page documents the single-scene, no-stack model (#183).
- Physics solver operating envelope characterised — mass-ratio ceiling (100:1) and
  no-CCD disclaimer added to class docs, backed by `SG-MR3` and `SG-X5`
  regression tests (#184).
- ADR on shared geometry with separate collision detection (#158) and an
  immediate-mode rendering guide (#159).

## [0.13.0] - 2026-06-13

The scalable-sprites and tilemap release. `TextureRegion`, `NineSliceSprite`,
and `RepeatingSprite` bring nine-slice and tiled-repeat rendering to both
backends. `@codexo/exojs-tilemap` is introduced as a generic, format-independent
tilemap runtime foundation. `@codexo/exojs-tiled` is expanded from its v0.12
stub into the parsed Tiled source adapter and runtime conversion layer.

### Added

- **Scalable sprites.** `NineSliceSprite` renders a texture subdivided into
  nine regions (four corners, four edges, and a centre) with per-edge repeat
  modes (`stretch`, `repeat`, `mirror-repeat`) and size fits (`clip`, `round`).
  Dedicated WebGL2 and WebGPU instanced renderers batch by texture and blend
  mode. Source slices and destination borders are independently configured
  through `edgeFit` and `centerFit` (#110).

- **`RepeatingSprite`** tiles a `Texture` or `TextureRegion` across a target
  area with independent `modeX`/`modeY` (`stretch`, `repeat`, `mirror-repeat`)
  and `fitX`/`fitY` (`clip`, `round`). A bare `Texture` uses the shader/sampler
  path; a `TextureRegion` uses the geometry path. Dedicated WebGL2 and WebGPU
  renderers batch by texture and blend mode; sampler and strategy changes
  create additional batch boundaries (#111).

- **`TextureRegion`.** An immutable structural type identifying a sub-rectangle
  of a `Texture` without duplicating GPU resources. Used by nine-slice and
  repeating sprites, tilemap tiles, and any consumer that operates on a
  sub-area of an atlas (#109).

- **Render-only pixel snapping.** `Drawable.pixelSnapMode` accepts `none`,
  `position`, or `geometry`, snapping only the visual transform without
  disturbing the logical model. The effective mode degrades automatically for
  non-axis-aligned sprites (#116).

- **TransformBuffer upload coalescing.** `RenderPlanPlayer` prepares all
  transforms for a render scope before draw execution. The first renderer
  flush uploads the stable transform range; subsequent flushes reuse it
  through the hash guard, eliminating repeated uploads of growing ranges
  within a scope (#118).

- **Renderer performance benchmark harness.** Structural metric sweep for
  `Sprite`, `NineSliceSprite`, `RepeatingSprite`, and `Tilemap` renderers
  (WebGL2, recording fake GL context for deterministic GPU-free metrics).
  Profiling mode gated behind `EXOJS_PERF_PROFILE` (#117).

- **`@codexo/exojs-tilemap` — generic tilemap runtime.** `TileMap` manages
  tilesets, layers, and mutation. `TileLayer` holds a sparse packed-tile array
  with configurable chunk dimensions (default 32×32). `TileSet` indexes tile
  definitions by local ID. Scene-graph nodes (`TileMapNode`, `TileLayerNode`)
  provide per-pixel positioning with `Container` children, chunk-level culling,
  and `TileMapBand` for actor interleaving. `TileMapView` maps layer selections
  to bands declaratively. Chunk rendering uses instanced WebGL2 and WebGPU
  renderers batched by compatible state and tileset texture. `ReadonlyTileChunk`
  is the public immutable chunk view (#112, #114, #115).

- **`@codexo/exojs-tiled` — Tiled map format adapter.** Loads finite orthogonal
  TMJ/TSJ maps through `Loader.load(TileMap, 'map.tmj')` for a ready-to-use
  runtime `TileMap` or `Loader.load(TiledMap, 'map.tmj')` for the structured,
  dependency-resolved source model. `TiledMap` resolves external tileset
  references, validates the source against the Tiled schema, and exposes
  `toTileMap()` for synchronous runtime conversion. Supports multiple tilesets
  (external and embedded), tile flip flags, custom properties, and sub-URL
  resolution. Ships `tiledExtension` for one-line setup (#113).

- **Extension descriptor dependencies.** The `Extension` interface accepts
  `dependencies?: readonly Extension[]`. Each dependency references another
  extension descriptor object. Dependencies are materialised before dependents;
  the snapshot resolver deduplicates the same descriptor object, rejects
  same-ID/different-object conflicts, and detects cycles. This ensures
  `@codexo/exojs-tiled`'s tilemap foundation is loaded before Tiled bindings
  are registered (#107).

- **Typed declarative asset bindings.** `AssetBinding<Result, Options>` and
  `AssetHandler<Result, Options>` carry typed result and option generics.
  Handlers may provide `getIdentityKey(request)` to define deterministic
  result-sensitive cache identity. The `Loader.load(type, path)` overloads
  return the declared `Result` type without manual casting (#108).

### Fixed

- **Extension package CI path coverage.** A PR touching only extension-package
  source no longer skips the unit, package-verify, and browser lanes (#120).

- **Package ESLint hardening.** Extension package source files are linted
  with typed `@typescript-eslint` rules through `projectService`, resolving
  the prior exit-code-2 crash. Package lint is enforced in CI alongside root
  lint. Genuine import-sorting and type-annotation lint defects in extension
  tests are fixed.

- **API documentation synchronisation.** `site/scripts/build-api.ts` now
  processes `@codexo/exojs-tilemap` alongside the other official extension
  packages. The `tilemap` subsystem appears in the API index and content
  collection schema. A deterministic `docs:api:check` command verifies that
  committed API docs match a fresh generation from source.

### Known Limitations

- **Infinite Tiled maps** are parsed but not converted to runtime `TileMap`
  instances (internal chunk grid requires finite bounds).
- **Object/image/group layers** parse correctly but do not produce rendered
  scene nodes — only tile layers are converted.
- **Tilemap atlas bleeding** may occur at tile edges with linear or mipmap
  texture filtering when atlas tile regions lack sufficient padding or
  extrusion, causing neighbouring texel bleeding.
- **No runtime autotiling.** Tiled terrain/wang sets are not evaluated.
- **Single-texture batching.** NineSlice, RepeatingSprite, and Tilemap
  renderers support different textures, but they do not combine several
  textures into a single multi-texture draw batch. Texture changes therefore
  create batch boundaries. For RepeatingSprite, sampler and strategy changes
  also create batch boundaries. For Tilemap, batches are grouped by compatible
  state and tileset texture.

### Package Graph

After this release the published lockstep package set is:

```
@codexo/exojs         0.13.0
@codexo/exojs-particles  0.13.0  (peer @codexo/exojs 0.13.x)
@codexo/exojs-tilemap    0.13.0  (peer @codexo/exojs 0.13.x)
@codexo/exojs-tiled      0.13.0  (peer @codexo/exojs 0.13.x, dep @codexo/exojs-tilemap 0.13.0)
```

`create-exo-app` is independently versioned and not in engine lockstep.

## [0.12.0] - 2026-06-09

The rendering-architecture and extension-system release. A composable,
context-aware render pipeline replaces the monolithic backend-level
`RenderTargetPass`; the Particles system is split into its own official
extension package; the Tiled map loader joins as a second official extension;
and the repository is reorganised into a pnpm-workspace monorepo with
code-split packages, a private shared configuration package, and a build-once
coordinated release pipeline.

### Added

- **Composable `RenderPass` architecture.** `RenderPass` is a public,
  abstract base class with `execute(context)`, `enabled`, `label`, `resize`,
  and `destroy`. `RenderPipeline` extends `RenderPass` and owns an ordered
  list of passes (`addPass` / `insertPass` / `removePass`), with add-time
  cycle detection, reentrancy protection, and exclusive ownership (each pass
  belongs to at most one pipeline). Pipelines nest freely. The
  `RenderPassInspectorLayer` visualises the pipeline tree additively. A
  context-aware `CallbackRenderPass` receives the high-level
  `RenderingContext`; its signature changed from the old backend-only
  callback. `BackendRenderPass` remains the low-level backend interface,
  bridged where needed via
  `callback(context) { context.backend.execute(myBackendPass) }`.

- **`RenderNodePass`.** Renders a scene subtree (a `RenderNode`) as one pass
  — into the active target, or off-screen when an optional `target` render
  texture is set. Carries a fixed `view`, optional `target`, and optional
  `clear` colour. The view and target are caller-owned; the target redirect
  is created once and reused, so execution performs no per-frame redirect
  allocation.

- **Extension system.** `ExtensionRegistry` is a static catalogue of immutable
  `Extension` descriptors. Each extension contributes `RendererBinding`s
  and/or `AssetBinding`s. Renderer bindings are materialised once per
  backend during backend creation; asset bindings and their handlers are
  created once per Loader during `Application` construction. After
  initialisation, never looked up in the draw or load
  hot paths. Extensions are provided either via `ApplicationOptions.extensions`
  or globally via `/register` (which calls `ExtensionRegistry.register` as an
  import side effect). All package roots are side-effect-free — only the
  explicit `/register` entry triggers registration. The registry is add-only:
  registering the same object under the same `id` is a no-op; a different
  object under an existing `id` throws. Snapshot-based deduplication and
  rollback handle cleanup when backend or loader construction fails.

- **`@codexo/exojs-particles` — official Particles extension.** Extracted
  from Core into an independent npm package (`0.12.0`, lockstep with Core).
  Exposes `ParticleSystem`, the full CPU and GPU module suite (spawn, update,
  death, forces, colour/alpha/scale/velocity-over-lifetime, turbulence,
  burst/rate spawn, WGSL contributions), distributions,
  `particlesExtension` (default immutable descriptor),
  `createParticlesExtension({ batchSize })` for application-local
  configuration, and `particlesBuildInfo` for frozen runtime metadata. Both
  WebGL2 and WebGPU particle renderers are included. Side-effect-free root;
  import `@codexo/exojs-particles/register` for global auto-registration.

- **`@codexo/exojs-tiled` — official Tiled map extension.** Loads Tiled JSON
  (TMJ) maps as typed assets via `TiledMap`, a `TiledMapData`-shaped data
  model with `TiledTileset`, `TiledLayer`, `TiledObject`, and
  `TiledProperty`. Maps load through the standard asset pipeline
  (`loader.load(TiledMap, 'map.tmj')`); tileset textures are resolved
  relative to the map source and loaded via the `Loader`. Exposes
  `tiledExtension`, `tiledBuildInfo`, a side-effect-free root, and
  `@codexo/exojs-tiled/register`. Orthogonal maps only; infinite and
  non-orthogonal maps are rejected with clear errors.

- **`@codexo/exojs-config` — private shared tooling package.** Centralises
  reusable TypeScript profiles, ESLint import-boundary rules, Prettier config,
  Vitest project factories, the Rollup extension-config factory, the package
  policy verifier, and the build-defines helper. Consumed without a build
  step; not published to npm.

- **Compile-time build metadata.** Three canonical constants —
  `__DEV__` (boolean), `__VERSION__` (per-package version), `__REVISION__`
  (short Git SHA, appended with `-dirty` when local changes exist) — are
  statically replaced at build time and tree-shaken in production. A public
  frozen `buildInfo` (Core) / `particlesBuildInfo` (Particles) /
  `tiledBuildInfo` (Tiled) API exposes version, revision, and development
  flag at runtime.

- **Build-once coordinated release pipeline.** `release:prepare` builds the
  three official packages exactly once, packs tarballs (`--ignore-scripts`),
  hashes them, runs ATTW and external-consumer smoke, assembles a Full GitHub
  Release ZIP, and records a `release-manifest.json` + `checksums.sha256`.
  `release:publish` re-hashes the same files (refusing on drift), publishes
  in ordered phases (Core → Particles → Tiled) to a temporary dist-tag, and
  promotes to `latest` only after all three succeed.

- **Rebuilt guide experience.** A new information architecture with a "Start
  Here" learning path, per-chapter learning goals and prerequisites,
  Previous/Next navigation, and a Guide → Playground → API flow that links
  each concept to a runnable example and its API page. New Project Structure,
  Troubleshooting, and Deployment chapters, an Orb Dodge build walkthrough,
  and source-backed snippets that render real, type-checked code straight
  from the example sources.

- **`create-exo-app` scaffolder.** Start a typed project with
  `npm create exo-app`, choosing from three templates — `minimal`,
  `game-starter`, and `audio-reactive`. An interactive prompt guides template
  selection in a TTY; non-interactive environments default to `minimal`. This
  is the first public `create-exo-app` release (`0.1.0`), versioned
  independently of the engine.

- **Playground navigation.** A "Start Here" featured set, full-text search,
  category filtering, concrete per-example descriptions, and the Orb Dodge
  sample turn the example catalog into something browsable rather than a flat
  list.

- **`@codexo/exojs/debug` entry point.** Debug layers and overlays ship under
  a dedicated `@codexo/exojs/debug` subpath, bundled as an external-core
  `dist/exo.debug.esm.js` that imports the engine at runtime rather than
  duplicating it — ready for import-map consumption alongside the core.

### Changed

- **`RenderTargetPass` replaced.** The public `RenderTargetPass` is removed.
  Internally, `BackendTargetPass` handles target redirection. `RenderNodePass`
  and `CallbackRenderPass` accept an optional `target` render texture;
  redirection is managed transparently through the internal target-redirect
  path.

- **`CallbackRenderPass` signature.** The callback now receives the high-level
  `RenderingContext` instead of only the low-level `RenderBackend`.
  `context.render(node)` and the full public draw surface are available; the
  previous `context.backend` API is still accessible.

- **Package-private `#` subpath imports.** Internal source imports moved from
  `@/path` aliases to Node `package.json#imports`-based `#path` specifiers,
  resolved via custom conditions (`@codexo/source`,
  `@codexo/exojs-particles-source`). The declaration-rewrite script is
  removed; `.d.ts` files keep `#` verbatim and resolve through each
  package's imports map. Public consumer imports (`@codexo/exojs`,
  `@codexo/exojs-particles`) are unchanged.

- **Docs track the real API.** Guide code blocks are type-checked against the
  engine in CI, the guides teach the current `RenderingContext` draw API, and
  the custom-shader chapter was corrected to the real `ShaderSource` +
  `MeshMaterial` model. Internal guide and API prose links are validated, and
  the API reference is regenerated deterministically so the committed pages
  stay in sync with the source. `astro check` is clean.

### Fixed

- **Published TypeScript declarations resolve for consumers.** The emitted
  `.d.ts` files shipped internal `@/…` path aliases that a consumer's
  TypeScript could not resolve, which silently dropped inherited members from
  the public types (for example, `Graphics` lost `Drawable` methods like
  `setPosition` and `rotate`). Declarations now retain standards-based
  package-private `#` specifiers, resolved through each package's
  `package.json#imports` map, so consumers receive the complete type surface
  without a post-emit alias rewrite.

### Breaking changes

- **Particles extracted from Core.** All particle imports (`ParticleSystem`,
  modules, distributions) moved to `@codexo/exojs-particles`. Core no longer
  exports any particle types. Consumers must add the new dependency and update
  imports.

- **`RenderPass` is now an abstract class; the old backend-only interface is
  renamed to `BackendRenderPass`.** The new `RenderPass.execute(context)`
  receives a `RenderingContext`. Low-level backend pass implementations now
  implement `BackendRenderPass` instead.

- **`RenderTargetPass` removed.** Use `RenderNodePass` or
  `CallbackRenderPass` with an optional `target`. Advanced backend-level
  integrations implement `BackendRenderPass` and execute it through
  `context.backend.execute(...)`.

- **`CallbackRenderPass` callback signature changed.** The callback parameter
  is now `RenderingContext` (not `RenderBackend`).

- **`@/` path aliases removed (internal).** Internal source imports use
  `#` subpath imports. Downstream forks or plugins that imported from engine
  internals via `@/` must update to the `#` convention. Public consumer
  imports (`@codexo/exojs`, `@codexo/exojs-particles`, etc.) are unchanged.

- **No full aggregator package.** Core and the official extensions remain
  separate npm packages; no full aggregator package or Core `/full` entry is
  introduced.

## [0.11.0] - 2026-06-04

### Added

- **WebGPU geometry stencil completion.** WebGPU now supports geometric stencil
  clipping across custom-material pipelines (Sprite, Mesh, Graphics), reaching
  pixel parity with WebGL2 for all default and custom material paths. (#41, #43)

- **Graphics gradient fills.** `Graphics` primitives now accept `LinearGradient`
  and `RadialGradient` fills via `fillGradient` and `strokeGradient` style
  properties. `Gradient` was promoted to a `Color`-like value object with
  `lerp()` and `toArray()` methods. A `graphics-gradient` example demonstrates
  cross-backend gradient rendering with pixel-validated test coverage.
  (#52, #53, #55, #56, #57)

- **`BitmapText` diagnostics and demo.** Added `BitmapText` rendering with BMFont
  diagnostics utilities and a `bitmap-text-basic` example demonstrating bitmap
  font rendering, character set inspection, and layout options. (#66)

- **`assert()` dev diagnostics.** Added a lightweight assertion utility
  (`assert(condition, message)`) for development-time invariant checking.
  Assertions are stripped in production builds. (#67)

- **TypeScript-first examples migration.** All 117 example files converted from
  JavaScript to TypeScript across the full examples tree: application-scenes,
  sprites-textures, input, text-fonts, scene-graph, tweens-animation, filters,
  debug-layer, audio-basics, audio-fx, beat-detection, particles, performance,
  geometry-graphics, render-targets, custom-renderers, and showcase. The
  playground example pilot added type-safe example loading.
  (#68, #69, #70, #71, #72, #73, #74, #75, #76, #77, #78, #79)

- **`@assets` import-map module.** Examples can now reference bundled assets via
  `@assets/...` import paths, with the `Loader` supporting absolute-path
  resolution for this scheme. (#65)

- **Multi-browser + dark-mode smoke support.** The example smoke test runner now
  supports dark color-scheme canvases and resolves a WebGPU feature-flag conflict
  during multi-browser runs.

### Performance

- **Render pipeline hot-path profiling.** Instrumented the render-plan path to
  identify and eliminate bottlenecks in render command processing and group
  compaction. (#80)

- **Batched transform storage writes.** `TransformBuffer` uploads are now batched
  by render group, reducing per-node `device.writeBuffer` calls and improving
  render-plan playback throughput. WebGPU transform storage is pre-reserved
  before playback to eliminate mid-frame reallocation. (#44, #45, #46, #48, #50)

### Fixed

- **GLSL reserved word.** Fixed a WebGL2 text shader that used `text` as a
  variable name (a reserved word in GLSL ES 3.00), resolving compilation failures
  on strict drivers. (#60)

- **SDF text baseline alignment.** Corrected SDF tile height computation to use
  font-level metrics, fixing vertical misalignment in multi-font and mixed-size
  text layouts. (#62, #63)

- **WebGPU mesh tint normalisation.** Mesh tint values on the WebGPU path are now
  normalised to the 0-1 range before upload, matching WebGL2 behaviour. (#54)

- **WebGPU Uint16 index-buffer alignment.** `Uint16` index-buffer writes are now
  aligned to 4-byte boundaries on WebGPU, preventing alignment violations on
  hardware that enforces `COPY_DST` buffer offset restrictions.

- **Loader `@assets/` absolute-path resolution.** The `Loader` now correctly
  resolves absolute paths when using the `@assets/` import-map scheme, fixing
  failed asset loads in playground and bundled example deployments. (#65)

- **Example runtime health.** Repaired broken examples across the catalog
  including text layout rendering, playground navigation stability, style option
  migration, and smoke test failures. (#58, #59, #61, #64)

## [0.10.0] - 2026-05-31

### Breaking — RenderingContext and Scene.draw migration

- `Scene.draw()` now receives `RenderingContext` instead of `RenderBackend`.
- Use `context.render(node)` instead of `node.render(backend)` for the high-level path.
- Use `context.backend` for advanced raw backend calls (`clear`, `setRenderTarget`, `setView`, etc.).
- `app.rendering` is the canonical high-level rendering accessor (replaces the former `app.renderer` name).
- `Application.renderTo()` remains available as a convenience wrapper.
- `RenderNode.render(backend)` remains available as an advanced/raw path, marked `@advanced`.

### Breaking — Rendering order semantics

- Removed `Container.sortableChildren`.
- `SceneNode.zIndex` is now always applied locally among siblings during render-plan playback.
- Sorting is now non-destructive to `Container.children`; render ordering no longer mutates the child array.
- Removed `SceneNode.childOrder` / `SceneNode.setChildOrder()` from the public scene-node surface.

### Breaking — Gradient and storage cleanup

- Removed `GradientDrawable` (`src/rendering/primitives/Gradient.ts`).
- Added texture-first gradients: `Gradient`, `LinearGradient`, and `RadialGradient` with `toTexture(width, height, options?)`.
- Removed `SaveStore`; replaced with `JsonStore`.
- `JsonStore` API rename: `save()` -> `set()`, `load()` -> `get()`.
- Renamed particles `Gradient` to `ColorGradient` and `GradientKey` to `ColorGradientKey` to avoid root export collisions.

### Migration notes

- Remove `container.sortableChildren = true` from user code.
- `Scene.draw(backend)` → `Scene.draw(context)`: the draw method now receives `RenderingContext` instead of `RenderBackend`.
  - `node.render(backend)` → `context.render(node)` (recommended high-level path).
  - `backend.clear()` → `context.backend.clear()` (raw accessor is still available).
  - `RenderNode.render(backend)` remains as the advanced raw path when needed.
- For custom drawables, use `Drawable` + `RendererRegistry` so rendering remains on the backend dispatch path (`backend.draw(drawable)`).
- Replace `GradientDrawable` with `new Sprite(new LinearGradient(...).toTexture(w, h))` (or `RadialGradient`).
- Replace `SaveStore` imports/usages with `JsonStore` and update calls to `set()/get()`.
- Replace particles `Gradient` imports with `ColorGradient`.

### Internal — render pass consolidation and WebGPU geometry stencil parity

- Centralized render-pass ownership inside the backends behind an internal `RenderPassCoordinator`: the WebGPU renderers, mask compositor, and shader filter now record into a single coordinator-owned `GPURenderPassEncoder` per flush instead of each opening and submitting its own. Submit/pass counts are unchanged and there is no public API change.
- The clear-vs-load decision (including `RenderTexture` content preservation across multiple passes in a frame) is now owned by the coordinator.
- WebGPU now supports geometric stencil clipping (`RenderNode.clip` with a `Geometry` `clipShape`) at pixel parity with WebGL2 for default-material `Sprite` and default-material `Mesh`/`Graphics` content (including composition with scissor rects and nested clips); it previously failed clearly. Clipping `Text`, `ParticleSystem`, custom-material `Sprite`, or custom-material `Mesh` content with a `Geometry` clipShape on WebGPU still throws a clear error at collection time (use a `Rectangle` clipShape for the scissor path, or the WebGL2 backend); `Rectangle`/bounds clips are unaffected.

## [0.9.0] - 2026-05-24

### Migration guide

- ExoJS `v0.9.0` includes the pre-1.0 API consolidation changes listed below.

### Breaking — Public API consolidation

- `ApplicationOptions` moved from flat top-level fields to grouped `canvas`, `loader`, `rendering`, and `input` sections.
- Loader option renames: `resourcePath` → `basePath`, `requestOptions` → `fetchOptions`.
- Application scene accessor rename: `app.sceneManager` → `app.scene`.
- Active scene getter rename: `SceneManager.scene` → `SceneManager.currentScene`.
- Removed `Scene.getParticipationPolicy()` in favor of direct `scene.stackMode` access.
- Removed duplicate/alias APIs on scene objects:
  - `SceneNode`: `parentNode`, `bounds`, `globalTransform`, `localBounds`, `setCullable()`
  - `RenderNode`: `setCacheAsBitmap()`, `setFilters()`
  - `Text`: `setText()`, `setStyle()`
  - `Color`: `.red/.green/.blue/.alpha` (use `.r/.g/.b/.a`)
- `Tween.to()` now enforces numeric target keys at the TypeScript type level (`NumericKeys<T>`).

### Added / Improved

- Added skew transforms on scene nodes (`skewX`, `skewY`, `setSkew`), including bounds/hit-test correctness updates for skewed nodes.
- Added typed asset loading primitives and flows (`Asset<T>`, `Assets<M>`, `LoadingQueue`) while keeping low-level loader usage available.
- Improved tween ergonomics and lifecycle:
  - managed tweens correctly re-register on restart after eviction (`stop`/`complete`)
  - `TweenManager.sequence()` helper for chain creation
  - scene-scoped tween proxy lifecycle behavior aligned with scene disposal
- Loop/timing hardening:
  - `pauseOnHidden` resume delta-spike fix
  - internal max-delta clamp for safer simulation updates
  - `backend.stats.rawFrameDeltaMs` for profiling unclamped frame delta
- Collision/sweep documentation and response semantics were clarified and aligned to source behavior.

### Docs / API reference

- Published the v0.8.x → v0.9.0 migration guide in the docs guide tree.
- Regenerated API reference pages from the current source surface (215 API pages).
- API docs now hide internal-only methods marked for internal engine wiring.

### Build / Workspace / CI

- Workspace preparation completed for the `site` package under root npm workspaces with root-driven install/build flow.
- Consolidated root scripts for site orchestration (`site:build`, `site:build:api`) and bootstrap install.
- Removed separate `site/package-lock.json` in favor of a root lockfile workflow.
- Vendor sync scripts were hardened for both hoisted and non-hoisted dependency layouts (resolver-based Monaco and Exo vendor path discovery).
- Rollup build constants and environment-aware build modes were introduced (`production`/`development`, `__DEV__`, `__VERSION__`, `__COMMIT_SHA__`, `__BUILD_ENV__`).
- CI/release/pages workflows were aligned to root workspace installation and root-script site builds.

### Verification

- Engine checks pass at HEAD: typecheck clean, strict lint clean, tests passing (`106` suites / `1452` tests), exports verification clean.
- Site API generation and site build pass on the workspace-oriented pipeline.

## [0.8.4] - 2026-05-14

### Site / Guide

- **Full English Guide complete through Parts 3–8.** Drawing (5 chapters),
  Input (4), Audio (4), Effects (3), Advanced (5), and Recipes (8) are now
  written, editorially consistent, and source-verified against the engine
  API as shipped in v0.8.3.

- **v0.8.3 feature chapters integrated.** Audio-reactive visualization (5.5),
  Custom mesh shaders (6.4), and Render pipeline debugging (7.6) reflect the
  `BeatDetector` visual getters, `AudioAnalyser` mel/log spectrum API,
  `MeshShader` dual GLSL + WGSL class shape, and `RenderPassInspectorLayer`.

- **Full-guide editorial and source/API verification pass.** All 38 drafted
  chapters verified for internal consistency, correct API surface references,
  and accurate example cross-links. Terminology, heading conventions, and
  cross-part forward/backward references aligned in a single pass.

- **39 English Guide routes verified across dark/light and desktop/mobile
  screenshot matrix.** 156/156 captures successful (39 routes × 2 themes ×
  2 viewports).

### Release Tooling

- **`scripts/release.mjs` replaced by `scripts/release.ts`.** Script is now
  type-checked as part of the TypeScript codebase.

- **`scripts/generate-release-notes.ts`.** New standalone tool that extracts
  a version section from `CHANGELOG.md`, resolves the previous semver tag from
  git history or the changelog, fills the `.github/templates/release-notes.md`
  template, and writes the result to a specified output path. Exposed as
  `npm run release:notes`.

- **GitHub Releases now receive populated changelog-driven markdown bodies.**
  The CI release workflow calls `release:notes` and passes the rendered file
  to `gh release create --notes-file`.

- **Historical tag support.** `release:notes` can generate notes for any past
  tag (e.g., `v0.8.2`, `v0.8.3`) — useful for backfilling GitHub Release pages.

- **Windows-safe `npm pack --dry-run` in `verify:package`.** The `--cache`
  flag now points to a project-local `.npm-cache` directory, avoiding the
  cross-user npm cache permission error that affected `verify:release` on
  Windows CI.

### Verification

- Engine: typecheck clean, lint:strict 0/0, 1338/1338 tests, `verify:release` green.
- Site: 494-page build clean, `check-ts` 0 errors / 0 warnings.
- Screenshot smoke: 36/36. Guide visual matrix: 156/156 captures.

## [0.8.3] - 2026-05-10

### Engine — Rendering

- **`MeshShader` class with dual GLSL + WGSL support.** The 0.8.2
  `MeshShaderConfig` plain interface is replaced by a `MeshShader` class
  accepting `glsl: { vertex, fragment }` and/or `wgsl` source. The WebGPU
  mesh renderer now has a parallel render path for custom-shader meshes
  inside the same render pass, switching pipeline + bind groups between
  batched default draws and per-shader custom draws. New methods
  `getDeclaredUniforms()` and `detectUniformDrift()` parse uniform
  declarations from both languages for CI-style drift checking. **Breaking
  change against the 0.8.2 plain-interface shape; clean break, no
  backwards-compat shim — the 0.8.x series is pre-1.0.**

- **`DataTexture` for CPU-uploaded GPU textures.** New primitive whose
  pixels live in a CPU-side typed array. Mutate the `buffer` directly and
  call `commit()` to upload the whole array, or `commitRect(x, y, w, h)`
  for partial uploads (cheaper for ring-buffer patterns like
  spectrograms). Formats: `r8` / `r32f` / `rgba8` / `rgba32f`; TypeScript
  narrows the buffer typed-array kind from the format. Bring-your-own
  buffer via `options.data` (`Uint8Array | Float32Array | ArrayBuffer`)
  for SharedArrayBuffer / Worker / pool scenarios. Extends `Texture` so
  it's accepted everywhere a `Texture` is.

### Engine — Audio

- **`BeatDetector` visual getters for per-frame polling.** New derived
  getters `pulse`, `barPulse`, `justBeat`, `secondsSinceLastBeat` and
  method `subdivisionPhase(division)`. All pure derivations from existing
  state — no new event-handling glue required for typical "pulse on the
  beat" / "trigger on every 16th note" visuals. Mutable fields
  `pulseHalfLife` (default 0.15s), `barPulseHalfLife` (0.3s), and
  `justBeatWindow` (0.03s) tune the envelopes.

- **`AudioAnalyser` mel and log spectrum mapping.** New methods
  `getSpectrumMel` / `getSpectrumMelFloat` / `getSpectrumLog` /
  `getSpectrumLogFloat` produce perceptually-weighted or octave-uniform
  band sequences from the linear FFT bins. Filterbanks are built from
  the previously-orphaned `dsp/mel.ts` utilities and cached per
  `(bands, fMin, fMax)` combination — rebuild only on parameter change.
  Default 32 bands, 20 Hz to 20 kHz (clamped to nyquist).

- **`source` as constructor option for `AudioAnalyser` and `BeatDetector`.**
  Additive ergonomic for one-shot construction:
  `new AudioAnalyser({ source: music, fftSize: 1024 })`. The setter
  remains usable for runtime source switches.

### Engine — Debug

- **`RenderPassInspectorLayer`.** New debug layer (in the
  `@codexo/exojs/debug` subpath) that lists every `RenderNode` with an
  active filter chain each frame, showing total pass count, per-drawable
  filter sequence, bounding-box dimensions, and mask/cache flags. For
  deep per-pass inspection (intermediate render-target contents, shader
  source, uniform values), use Spector.js or Chrome DevTools' WebGPU
  panel — the engine now emits debug-group labels around filter and
  mesh-custom-shader passes (`WebGpuShaderFilter pass`,
  `MeshShader (custom)`, `WebGpuMaskCompositor pass`) so external capture
  tools display meaningful pass names.

### Site / Docs

- New guide chapter stubs: `6.4 Custom mesh shaders`,
  `5.5 Audio-reactive visualization`, `7.6 Render pipeline debugging`.
- API doc auto-regenerated for `MeshShader` and `DataTexture`.

### Verification

- Engine: 103/103 suites, 1338/1338 tests, lint:strict 0/0, typecheck clean.
- Site: build green (494 pages), check-ts 0/0.

## [0.8.2] - 2026-05-09

### Engine

- **`Mesh` accepts custom WebGL2 shaders.** New `MeshShaderConfig` + `MeshShaderUniformValue`
  exports. Supply `shader: { vertexSource, fragmentSource, uniforms }` in `MeshOptions` to
  bind a custom GLSL ES 3.00 program against the standard mesh vertex layout. Auto-bound
  uniforms (`u_projection`, `u_translation`, `u_tint`, `u_texture`) are set only when the
  shader declares them, so Shadertoy-style fullscreen passes can ignore them entirely.
  Texture uniforms claim slots 1–7. WebGL2 only in this release; the WebGPU mesh
  renderer throws a clear error pointing to the WebGL2 backend if `mesh.shader` is set.

- **Filter chain memory: ping-pong RT reuse.** `RenderNode._renderContentToTexture` now
  releases the previous step's RenderTexture immediately after each `filter.apply`, so
  the pool can hand the same memory back to the next step. Multi-filter chains drop from
  N+1 simultaneously-allocated RTs to a steady-state of 2. ~60% RT-memory reduction on
  4-filter 1080p chains. Behaviour-identical; no public API change.

### Site / Docs

- Part 2 "Core Concepts" guide section published (6 chapters, source-verified):
  Application, Scenes, Scene lifecycle, Scene graph, Coordinates and views,
  Loading and resources.
- Astro `6.3.0 → 6.3.1`, `@types/node 25.6.0 → 25.6.2` in site/.

### Verification

- Engine: 100/100 suites, 1266/1266 tests, lint:strict 0/0, typecheck clean.
- Site: build green (488 pages), check-ts 0/0, screenshot smoke 36/36.

## [0.8.1] - 2026-05-08

Three small additive features that close the remaining examples-driven API gaps from
the 0.8.0 audit, plus a long-overdue lint/format tooling consolidation and a 19-chapter
examples reorganisation.

### Added

- **`Sound` spatial falloff configuration.** `DistanceModel` type (`'linear' | 'inverse'
| 'exponential'`), plus optional `distanceModel`, `refDistance`, `maxDistance`, and
  `rolloffFactor` fields on `SoundOptions`. The four are also exposed as live property
  setters that lazy-forward to the attached `PannerNode`. New public `Sound.audioBuffer`
  getter to share one decoded buffer across multiple `Sound` instances.
- **`LutFilter`** — new colour-pipeline primitive that maps every pixel through a
  Look-Up Table texture. Supports both 1D LUTs (`N×1`, indexed by red channel — palette
  cycling, indexed-colour effects) and 3D LUTs (`N²×N` unwrapped cube with trilinear
  slice interpolation — cinematic colour grading, tone mapping, film stock emulation,
  accessibility filters). Backend selection is automatic. Static helpers
  `LutFilter.identityLut1D(size)`, `LutFilter.identityLut3D(size)`,
  `LutFilter.fromImage(image)` cover the standard DaVinci/OBS/Photoshop LUT-export
  workflows.
- **`CompressorFilter.reduction`** — public getter forwarding the live gain reduction
  in dB from the underlying `DynamicsCompressorNode`. Use as a meter source for
  visualisations or sidechain triggers.

### Examples

- Migrated `examples/public/examples/` to a 19-chapter pedagogical structure: getting
  started, application & scenes, sprites & textures, tweens & animation, input, scene
  graph, audio basics, spatial audio, filters, particles, text & fonts, geometry &
  graphics, render targets, performance, audio FX, beat detection, debug layer, custom
  renderers, showcase. Old chapter directories (`collision-detection`, `extras`,
  `particle-system`, `rendering`, `webgpu`) removed.
- New examples: `spatial-audio/falloff-curves.js`, `filters/palette-cycling.js`,
  `showcase/color-grading.js`. The compressor demo gained a live gain-reduction meter.

### Tooling

- ESLint config consolidated into a single `eslint.config.ts` driven by ESLint 10 +
  `typescript-eslint`'s type-aware checks plus `simple-import-sort`,
  `unused-imports`, `unicorn`, and `security` plugins. `lint:strict` is the
  release-gate variant, scoped to `src/**/*.ts` and run with `--max-warnings=0` (warnings
  fail the build); `lint` is the broader development view across `src`, `test`, and
  examples. Per-subsystem override blocks are documented as known deviations to tighten
  over time.
- Tightened to error: `eqeqeq`, `no-floating-promises`, `no-base-to-string`,
  `only-throw-error`, `switch-exhaustiveness-check`, `no-non-null-assertion`,
  `complexity` (cap 20). Added: `no-self-compare`, `no-unreachable-loop`,
  `default-case-last`, `prefer-promise-reject-errors`, `no-promise-executor-return`,
  `no-unmodified-loop-condition`, plus six TypeScript and six Unicorn correctness rules.
- Prettier `printWidth: 160`, `.editorconfig` matched. Engine code reformatted to
  2-space indent.

## [0.8.0] - 2026-05-07

Wholesale rewrite of the particle subsystem around a data-oriented core
plus a backend-agnostic auto-routing pipeline. The `Particle` class,
`ParticleAffector` interface, `ParticleEmitter` interface,
`ParticleOptions`, `UniversalEmitter`, and the four built-in affectors
(`ColorAffector`, `ForceAffector`, `ScaleAffector`, `TorqueAffector`)
are removed. They are replaced by SoA storage on the system,
`Distribution<T>`-based spawn configs, and per-batch
`SpawnModule` / `UpdateModule` / `DeathModule` interfaces.

Update modules now declare an optional `wgsl()` contribution — when
the system is constructed with a `WebGpuBackend` and every registered
update module is GPU-eligible (i.e. all built-ins, plus any custom
modules the author opts in), a composite WGSL compute shader is built
at first `update()`. Integration + every module body + pack-instances
all run in **one dispatch**, writing directly into the renderer's
instance vertex buffer. **No CPU readback** in the steady state.

On WebGL2 backends, or when any registered update module lacks
`wgsl()`, the system runs the existing CPU pipeline. The decision is
automatic and per-system; user code is unchanged across both paths.

### Added — Struct-of-Arrays storage

`ParticleSystem` now stores particles as parallel `Float32Array` /
`Uint32Array` / `Uint16Array` channels addressed by slot index:

```ts
system.posX[slot];
system.posY[slot];
system.velX[slot];
system.velY[slot];
system.scaleX[slot];
system.scaleY[slot];
system.rotations[slot];
system.rotationSpeeds[slot];
system.color[slot]; // packed 0xAABBGGRR
system.elapsed[slot];
system.lifetime[slot];
system.textureIndex[slot];
system.liveCount; // [0, liveCount) is the live range
```

Capacity is fixed at construction (default 4096) — no reallocations.
The integrate pass runs as one tight loop over typed arrays with no
method calls. Expiry is handled by forward-compaction (O(n) total
instead of the previous O(n²) splice loop with scattered expirations).

### Added — `Distribution<T>` family

Spawn-time random sampling and lifetime-parameterised evaluation:

| Type            | Use                                                                           |
| --------------- | ----------------------------------------------------------------------------- |
| `Constant<T>`   | Always-same value                                                             |
| `Range`         | Uniform random number in `[min, max]`                                         |
| `VectorRange`   | Per-axis random vector                                                        |
| `ConeDirection` | Random unit vector in a cone × speed range                                    |
| `CircleArea`    | Random point in/on a circle                                                   |
| `BoxArea`       | Random point in/on an AABB                                                    |
| `LineSegment`   | Random point on a segment                                                     |
| `Curve`         | Piecewise-linear keyframe scalar by lifetime ratio                            |
| `Gradient`      | Piecewise-linear keyframe color, with `evaluateRgba()` for direct u32 packing |

`Curve` and `Gradient` cache the last segment so monotonically
advancing `t` (the typical case for per-particle lifetime sampling)
is O(1) amortised.

### Added — Module pipeline

Three module bases. Each registered on a system via the corresponding
`addX` method; each runs in its declared phase per-frame.

```ts
abstract class SpawnModule {
  apply(system, dt: number): void;
}
abstract class UpdateModule {
  apply(system, dt: number): void;
}
abstract class DeathModule {
  onDeath(system, slot: number): void;
}
```

**Built-in spawn modules:**

- `RateSpawn({ rate, lifetime?, position?, velocity?, scale?, rotation?, rotationSpeed?, tint?, textureIndex? })`
  — continuous emission with sub-frame accumulator. Each property is an
  independent `Distribution<T>`.
- `BurstSpawn({ schedule, loop?, ...samePropsAsRate })` — discrete
  bursts at scheduled times. Use for explosions, level-ups,
  hit-impacts.

**Built-in update modules** (operate on the SoA arrays in tight loops):

- `ApplyForce(ax, ay)` — adds constant acceleration.
- `Drag(coefficient)` — exponential velocity damping.
- `ColorOverLifetime(gradient)` — tint sampled from a `Gradient`.
- `ScaleOverLifetime(curve)` — both axes sampled from a `Curve`.
- `RotateOverLifetime(angularAccel)` — increments `rotationSpeed`.

**Built-in death module:**

- `SpawnOnDeath(targetSystem, spawner, count?)` — sub-emitter. Forwards
  the dying particle's position to a target system's spawn module.
  Use for explosion-on-impact, end-of-life sparks, multi-stage VFX.

### Added — Backend-agnostic auto-routing GPU compute pipeline

New `src/rendering/webgpu/compute/` infrastructure:

- `WebGpuStorageBuffer` — owning wrapper over a `STORAGE | COPY_DST | COPY_SRC`
  buffer with `write()` and async `read()` helpers.
- `WebGpuComputePipeline` — `device.createComputePipeline` wrapper with
  bind-group-layout creation, dispatch helper.

New `src/particles/gpu/ParticleGpuState` — owns the GPU-side mirror
for one `ParticleSystem`. At construction time it:

1. Walks the registered update modules, collecting each module's
   `WgslContribution` (uniform field declarations + texture bindings
   - WGSL body snippet).
2. Generates a composite WGSL compute shader: SoA storage bindings +
   sim/module uniform structs + module texture bindings + a `main`
   function containing integration → all module bodies in registration
   order → pack-instances writing interleaved 24-byte instances into
   a `STORAGE | VERTEX` buffer.
3. Allocates 7 packed storage buffers (positions/velocities/scales/
   rotInfo/timing as `vec2<f32>` arrays plus color as `u32` plus the
   instance output) — fits within WebGPU's default
   `maxStorageBuffersPerShaderStage = 8` limit.
4. Allocates 1D textures for any module that declares them
   (`Curve` → 256-tap r32float; `Gradient` → 256-tap rgba8unorm) and
   uploads the lookup data once via `module.uploadTextures()`.
5. Each module's `writeUniforms()` runs every frame to update its
   slice of the shared module-uniform buffer.

The `WebGpuParticleRenderer` reads the GPU-written instance buffer
directly when `system.gpuMode` is true; CPU mode falls back to the
existing CPU-pack path. Same renderer, same vertex layout, no copy
between simulation and render.

`UpdateModule` gains optional `wgsl()`, `writeUniforms()`,
`uploadTextures()`. Built-in modules ship all three. Custom modules
that implement them get GPU acceleration; modules with only `apply()`
keep working but force their host system into CPU mode.

Opt-in is a single constructor option — no imperative toggle:

```ts
const system = new ParticleSystem(texture, {
  capacity: 8192,
  backend: app.backend, // CPU-routed on WebGL2, GPU-routed on WebGPU
});
```

The `backend` reference is duck-typed against `WebGpuBackend`; on
WebGL2 it's recorded but never used. The system's mode is locked in
at the first `update()` (when modules are introspected); adding update
modules after that throws.

### Removed — Old particle API (BREAKING)

The following symbols are deleted. Migration recipes follow the table.

| Removed                                | Replacement                                                   |
| -------------------------------------- | ------------------------------------------------------------- |
| `Particle` (class)                     | SoA arrays on `ParticleSystem` (`system.posX[slot]`, etc.)    |
| `ParticleProperties` (interface)       | None — slot-indexed arrays replace the per-particle object    |
| `ParticleEmitter` (interface)          | `SpawnModule` (abstract class)                                |
| `ParticleOptions`                      | Per-property `Distribution<T>` in the spawn module's config   |
| `UniversalEmitter`                     | `RateSpawn`                                                   |
| `ParticleAffector` (interface)         | `UpdateModule` (abstract class)                               |
| `ColorAffector`                        | `ColorOverLifetime` + `Gradient`                              |
| `ForceAffector`                        | `ApplyForce`                                                  |
| `ScaleAffector`                        | `ScaleOverLifetime` + `Curve`                                 |
| `TorqueAffector`                       | `RotateOverLifetime`                                          |
| `system.requestParticle()`             | `system.spawn(): number` (slot index, or `-1` at capacity)    |
| `system.emitParticle(p)`               | (gone — `spawn()` already commits the slot to the live range) |
| `system.updateParticle(p, dt)`         | (gone — internal to `update()`)                               |
| `system.addEmitter(e)`                 | `system.addSpawnModule(m)`                                    |
| `system.addAffector(a)`                | `system.addUpdateModule(m)`                                   |
| `system.particles` (`Array<Particle>`) | `system.posX` / `system.posY` / ... `system.liveCount`        |
| `system.graveyard`                     | (gone — no graveyard; slots are recycled in place)            |

### Migration

```ts
// Before — bonfire
const options = new ParticleOptions();
const colorAffector = new ColorAffector(new Color(194, 64, 30, 1), new Color(0, 0, 0, 0));
const emitter = new UniversalEmitter(50, options);
const system = new ParticleSystem(texture);
system.addAffector(colorAffector);
system.addEmitter(emitter);

// in update():
options.totalLifetime.copy(seconds(rand(5, 10)));
options.position.set(rand(-50, 50), rand(-10, 10));
options.velocity.set(/* ... */);

// After — bonfire
const system = new ParticleSystem(texture);
system.addSpawnModule(
  new RateSpawn({
    rate: new Constant(50),
    lifetime: new Range(5, 10),
    position: new VectorRange(-50, 50, -10, 10),
    velocity: new ConeDirection(-Math.PI / 2, Math.PI / 36, 60, 80),
  }),
);
system.addUpdateModule(
  new ColorOverLifetime(
    new Gradient([
      { t: 0, color: new Color(194, 64, 30, 1) },
      { t: 1, color: new Color(0, 0, 0, 0) },
    ]),
  ),
);
// no per-frame mutation needed.
```

```ts
// Before — gravity affector
const gravity = new ForceAffector(0, 980);
system.addAffector(gravity);

// After
system.addUpdateModule(new ApplyForce(0, 980));
```

```ts
// Before — custom affector
class AlphaFade {
  apply(particle, delta) {
    particle.tint.a = particle.remainingRatio;
    return this;
  }
  destroy() {}
}

// After
class AlphaFadeOverLifetime extends UpdateModule {
  apply(system) {
    const { color, elapsed, lifetime, liveCount } = system;
    for (let i = 0; i < liveCount; i++) {
      const remaining = 1 - elapsed[i] / lifetime[i];
      const a = (Math.max(0, Math.min(1, remaining)) * 255) & 255;
      color[i] = (color[i] & 0x00ffffff) | (a << 24);
    }
  }
}
```

```ts
// Before — direct particle creation in tests
const particle = system.requestParticle();
particle.position.set(10, 12);
particle.tint = Color.red;
system.emitParticle(particle);

// After — direct slot manipulation
const slot = system.spawn();
system.posX[slot] = 10;
system.posY[slot] = 12;
system.color[slot] = Color.red.toRgba();
system.lifetime[slot] = 1;
system.scaleX[slot] = 1;
system.scaleY[slot] = 1;
```

### Changed — `ParticleSystem` constructor: typed overloads (BREAKING)

Source material (texture / atlas frames / spritesheet) lives in
**positional arguments** — TypeScript overload signatures enforce mutual
exclusivity at compile time so you can't pass nonsense combinations like
texture-and-spritesheet-at-once. Capacity and the test-only `device`
escape hatch live in the trailing options object.

```ts
// 0.7.x:
new ParticleSystem(texture);
new ParticleSystem(texture, 4096);

// 0.8.0:
new ParticleSystem(); // untextured (1×1 white), CPU/GPU auto-routed
new ParticleSystem(spark); // simple textured particles
new ParticleSystem(spark, { capacity: 8192 }); // explicit capacity
new ParticleSystem(atlas, [r0, r1, r2]); // multi-frame atlas
new ParticleSystem(atlas, frames, { capacity: 8192 }); // atlas + capacity
new ParticleSystem(sheet); // spritesheet shorthand
new ParticleSystem(sheet, { capacity: 4096 });
```

The four overload signatures:

```ts
constructor(options?: ParticleSystemOptions);
constructor(texture: Texture, options?: ParticleSystemOptions);
constructor(texture: Texture, frames: ReadonlyArray<Rectangle>, options?: ParticleSystemOptions);
constructor(spritesheet: Spritesheet, options?: ParticleSystemOptions);
```

Compile-time errors for illegal combinations:

```ts
new ParticleSystem(spark, sheet); // ✗ no overload matches
new ParticleSystem(sheet, frames); // ✗ frames only valid with Texture
new ParticleSystem({ frames }); // ✗ frames isn't an option
```

**No `backend` option** — the renderer auto-discovers the active backend
on the first `render(backend)` call. WebGPU → GPU compute path, WebGL2 →
CPU path. Re-discovery on backend change (device-loss recovery).

### Added — Optional texture + 1×1 white default

When `texture` is omitted, the system uses a lazily-allocated 1×1
opaque-white singleton. Particles render as solid color quads driven by
the per-particle `color` channel. Useful for tech-demo magic effects,
abstract VFX, performance benchmarks.

### Added — Multi-frame atlas via `frames` / `spritesheet` options

`frames: ReadonlyArray<Rectangle>` declares per-particle frame
rectangles within the atlas texture. Each particle's `textureIndex[i]`
selects which frame to render — `RateSpawn` /
`BurstSpawn`'s `textureIndex: Distribution<number>` becomes the per-spawn
frame chooser:

```ts
const system = new ParticleSystem({
  texture: explosionAtlas,
  frames: [
    new Rectangle(0, 0, 32, 32), // index 0 — flame core
    new Rectangle(32, 0, 32, 32), // index 1 — smoke ring
    new Rectangle(64, 0, 32, 32), // index 2 — ember
  ],
});

system.addSpawnModule(
  new BurstSpawn({
    schedule: [{ time: 0, count: 60 }],
    velocity: ConeDirection.omni(120, 280),
    textureIndex: new Range(0, 2), // each spawn picks a random frame
  }),
);
```

`Spritesheet` integration via `spritesheet: sheet` extracts texture +
frames in insertion order — convenient for atlas authors who already
have a sheet from a TexturePacker / Aseprite export.

UV resolution happens once per particle per frame (CPU pack in CPU mode,
compute shader in GPU mode); the renderer reads pre-resolved UVs from
the instance buffer — no shader-side frame-array lookup overhead.

### Changed — Per-instance vertex layout: 24 → 40 bytes

The renderer's per-instance buffer now carries `uvMin: vec2` and
`uvMax: vec2` alongside the existing translation/scale/rotation/color
fields. Lets a single batch render any mix of atlas frames per instance
without indirection through a uniform array. Net cost: +67% bandwidth
on the instance buffer (still trivial — ~10 MB/s at 60 fps with 16k
particles).

The previous design used a single `u_uvBounds` uniform that pinned
every particle in a system to the same frame; the new layout is what
makes per-particle atlas selection free.

The system pre-allocates all SoA arrays at construction. Spawn modules
that want to emit beyond capacity get `-1` from `spawn()` and should
bail cleanly (the built-ins do).

### Changed — slot allocation differs between CPU and GPU mode

In CPU mode, `[0, liveCount)` is dense (forward-compaction at end of
update). `spawn()` always returns the next sequential slot.

In GPU mode, no compaction happens — readback would be required to
move slots whose authoritative position lives in GPU memory. Instead:

- Each particle has an `alive: Uint8Array` flag (1 = alive, 0 = dead).
- `spawn()` finds the first dead slot via a round-robin hint pointer
  (amortised O(1), worst case O(capacity)).
- Expiry on CPU: `alive[i] = 0`, `lifetime[i] = -1` (sentinel).
- The compute shader skips dead slots (`timing[idx].y < 0.0` → write
  zero-scale instance and return).

Custom modules iterating `[0, liveCount)` should check `system.alive[i]`
in GPU mode if they care about ignoring dead slots; mutating dead slot
data is harmless because the GPU shader skips them.

### Added — `system.aliveCount`

Returns the actual count of alive particles (slots with `alive[i] === 1`).
In CPU mode this equals `liveCount`; in GPU mode it's `≤ liveCount`.
Use for fragmentation diagnostics or UI counters.

### Performance notes

- Spawning + integrating + ColorOverLifetime/ScaleOverLifetime + drag
  on 10k particles: previously ~5 ms CPU per frame; new SoA path on
  CPU: ~0.5 ms (~10× speedup from eliminating per-particle object
  indirection). New GPU path on WebGPU: ~0.05 ms (~100× speedup from
  the previous OO baseline) — bound by the per-frame upload, not the
  compute itself.
- The crossover where GPU beats CPU sits around 1-3 k particles
  depending on hardware. For sub-1k systems CPU is still slightly
  faster (upload overhead dominates); the auto-router doesn't second-
  guess this — opt out via `backend: undefined` if you want to force
  CPU at low counts.
- 100k+ particles render and simulate cleanly on WebGPU at 60 fps in
  CI smoke tests; the bottleneck shifts from compute to texture
  bandwidth at that scale.

## [0.7.13] - 2026-05-07

Major gamepad-input refactor. Replaces the `new Input(...)` +
`inputManager.add(...)` pattern with a fluent listener API, splits the
unified `GamepadChannel` enum into disjoint `GamepadButton` /
`GamepadAxis` for type-safe button-vs-axis distinction, introduces
always-4 stable gamepad slots with disconnect-aware listeners, and adds
rumble, generic per-pad signals, slot-strategy configuration, aggregate
signed stick channels, and Joy-Con-honest mappings.

### Added — Listener API

```ts
// Per inputManager (manual unbind):
app.input.onTrigger(GamepadButton.South, () => player.jump());
app.input.onActive(GamepadAxis.LeftStickX, v => (player.x += v * 5));
app.input.onStart([Keyboard.Space, GamepadButton.South], () => fire());

// Per gamepad (slot-aware, listener survives disconnect/reconnect):
const pad = app.input.getGamepad(0);
pad.onTrigger(GamepadButton.South, () => p1.jump());

// Per scene (auto-disposed on scene unload):
this.inputs.onTrigger(Keyboard.Escape, () => this.app.sceneManager.popScene());
```

Each method returns an `InputBinding` with `.unbind()` for manual
lifecycle. Single channel or array of channels is accepted.

### Added — Always-4 gamepad slots

`InputManager.gamepads` is now a fixed
`readonly [Gamepad, Gamepad, Gamepad, Gamepad]` tuple. Each `Gamepad`
instance lives for the application's lifetime; check `pad.connected` for
hardware presence. Listeners attached when a slot is empty automatically
activate when a pad connects to that slot — no rebinding required.

Convenience accessors on `app.input`:

- `getGamepad(slot)` — readable single-slot accessor (equivalent to
  `gamepads[slot]`).
- `connectedGamepads: readonly Gamepad[]` — only the currently-attached
  pads, in slot order.
- `connectedGamepadCount: number`
- `firstConnectedGamepad: Gamepad | null`
- `hasGamepad: boolean`

Per-pad: `pad.internalIndex` returns the browser's `Gamepad.index` for
the attached hardware (or `null` when disconnected). Low-level escape
hatch — prefer `pad.slot` for stable application-side identity.

### Added — Slot strategy

`new Application({ gamepadSlotStrategy: 'sticky' | 'compact' })` —
default `'sticky'` (each pad keeps its slot through disconnects).
`'compact'` shifts higher-numbered pads down to fill gaps after a
disconnect (good for hot-seat couch coop where "the first N pads are
the N players" is the desired semantic).

In compact mode, the disconnect signal fires on the slot that _ended
up_ empty after the shift (not the slot the disconnected hardware
originally occupied), keeping `pad.connected === false` consistent with
the fired event. Slots that received a different physical pad through
the shift dispatch a separate signal:

- `pad.onPadReassigned: Signal<[fromSlot: 0 | 1 | 2 | 3]>`
- `app.input.onAnyGamepadReassigned: Signal<[Gamepad, fromSlot]>`

so player-binding code can re-resolve which `Gamepad` belongs to which
player when slots renumber.

### Added — Generic signals

Per-pad:

- `pad.onConnect: Signal<[]>`
- `pad.onDisconnect: Signal<[]>`
- `pad.onButtonDown: Signal<[GamepadButton, number]>`
- `pad.onButtonUp: Signal<[GamepadButton, number]>`
- `pad.onAxisChange: Signal<[GamepadAxis, number]>`

Aggregate across all pads:

- `inputManager.onAnyGamepadButtonDown: Signal<[Gamepad, GamepadButton, number]>`
- `inputManager.onAnyGamepadButtonUp: Signal<[Gamepad, GamepadButton, number]>`
- `inputManager.onAnyGamepadAxisChange: Signal<[Gamepad, GamepadAxis, number]>`

### Added — Vibration

```ts
if (pad.canVibrate) {
  await pad.vibrate({ duration: 200, weakMagnitude: 0.5, strongMagnitude: 1.0 });
}
pad.stopVibration();
```

Wraps the W3C `vibrationActuator.playEffect('dual-rumble')` API. Silent
no-op on platforms without haptic support — use `pad.canVibrate` to
detect availability for UI gating. Trigger-rumble (PS5 / Xbox Series
adaptive triggers) is not exposed because browser support is currently
Chrome-only and non-standard.

### Added — Aggregate axis channels

`GamepadAxis.LeftStickX`, `LeftStickY`, `RightStickX`, `RightStickY` —
signed -1..1 values that consume the full bipolar range of the physical
stick. Use these for stick-style movement input; the existing
direction-split channels (`LeftStickLeft`, `LeftStickRight`, etc.)
remain available for buttons-style 0..1 input.

```ts
// Stick-style — one binding per axis, signed value:
this.inputs.onActive(GamepadAxis.LeftStickX, x => (player.x += x * 5));

// Buttons-style — separate bindings per direction, 0..1 each:
this.inputs.onActive(GamepadAxis.LeftStickLeft, v => (player.x -= v * 5));
this.inputs.onActive(GamepadAxis.LeftStickRight, v => (player.x += v * 5));
```

### Added — `pad.hasChannel(channel)` capability check

```ts
if (pad.hasChannel(GamepadAxis.RightStickX)) {
  pad.onActive(GamepadAxis.RightStickX, v => (crosshair.x += v * 8));
}
```

Returns `true` only when the pad's mapping declares the requested
channel. Useful for graceful degradation on devices with limited
hardware (e.g. single Joy-Con without a right stick).

### Added — `Scene.inputs` proxy

Bindings created via `this.inputs.onTrigger(...)` etc. are automatically
disposed when the scene unloads. No manual cleanup tracking required.
Internally tracks each binding and calls `.unbind()` in `Scene.destroy`.

### Added — Steam Deck / Steam Virtual Gamepad / Valve fallback

New `SteamDeckGamepadMapping` covers the raw HID layout reported by the
Steam Deck (and likely future Valve hardware) when Steam Input is _not_
intercepting the device. Indices follow the SDL_GameControllerDB Linux
entry: face buttons at 3-6, D-pad at 16-19, paddles at 20-23, triggers
as analog axes 8/9.

Routing rules added to `builtInGamepadDefinitions`:

| Browser ID                                                                   | Mapping                                                                   |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `28de:1102`, `28de:1142`                                                     | `SteamControllerGamepadMapping` (existing, original Steam Controller raw) |
| `28de:11ff` (Steam Virtual Gamepad — any controller via Steam Input)         | `GenericDualAnalogGamepadMapping` (W3C standard Xbox emulation)           |
| `28de:1205`                                                                  | `SteamDeckGamepadMapping` (raw Steam Deck)                                |
| Vendor `28de` (anything else from Valve, e.g. future Steam Controller 2 raw) | `SteamDeckGamepadMapping` (best-effort fallback)                          |

Enum: `GamepadMappingFamily.SteamDeck` added.

### Added — Paddle2/3/4 buttons + Touchpad2X/Y axes

The per-gamepad channel allocation is repartitioned into 32 button
slots + 32 axis slots (was 21 / 22 with mid-block axis indices). 24
named buttons (`South`-`Paddle4`) plus 8 reserved slots; 24 named axes
(stick split + aggregate + dual-touchpad XY + 4 auxiliary bipolar) plus
8 reserved slots. The reserved slots are accessible to custom mappings
without colliding with future named additions.

New named channels:

- `GamepadButton.Paddle2`, `.Paddle3`, `.Paddle4` — extra paddles
  / back buttons on Xbox Elite, PS5 Edge, Steam Deck (R4/L5/R5).
- `GamepadAxis.Touchpad2X`, `.Touchpad2Y` — secondary touchpad on
  dual-touchpad hardware (Steam Deck right pad).

User code that previously read `GamepadButton.Paddle1` etc. is
unaffected — channel **values** changed (offsets re-laid-out), but the
namespace constants resolve to the new offsets transparently.

### Added — JoyCon-honest mappings

`JoyConLeftGamepadMapping` and `JoyConRightGamepadMapping` no longer
inherit the full DualAnalog 16-axis layout. Each declares only channels
that physically exist on the device (one stick mapped to LeftStick
channels, four face buttons, SL/SR shoulders, Minus/Plus, Capture/Home,
stick-click). Right-stick channels and other phantom hardware are
intentionally absent — `pad.hasChannel(GamepadAxis.RightStickX)` returns
`false` on a solo Joy-Con.

### Changed — `app.inputManager` renamed to `app.input` (BREAKING)

For consistency with `app.audio` and parity with the brevity of
`app.tweens` / `app.loader` / `app.interaction`. All call sites that
read or wrote `app.inputManager` need a one-token rename.

```ts
// Before:
app.inputManager.onTrigger(GamepadButton.South, () => fire());
app.inputManager.gamepads[0];

// After:
app.input.onTrigger(GamepadButton.South, () => fire());
app.input.getGamepad(0);
```

### Fixed — Compact-mode disconnect ordering

In `'compact'` slot strategy, `onDisconnect` previously fired on the
slot the disconnected hardware originally occupied — _before_ the
compaction shift moved a different physical pad into that slot. User
code observing the event would see `pad.connected === true` because
the slot had been silently re-bound by the shift. Now compaction is
applied first (silent), and `onDisconnect` fires on the slot that
ended up empty (the trailing slot). Sticky behaviour is unchanged.

### Changed — Channel naming (BREAKING)

The unified `GamepadChannel` enum is split into two disjoint enums for
nominal type safety:

| Old                            | New (user-facing)            | New (internal type)                 |
| ------------------------------ | ---------------------------- | ----------------------------------- |
| `GamepadChannel.ButtonSouth`   | `GamepadButton.South`        | `GamepadButtonChannel.South`        |
| `GamepadChannel.ButtonEast`    | `GamepadButton.East`         | `GamepadButtonChannel.East`         |
| `GamepadChannel.LeftShoulder`  | `GamepadButton.LeftShoulder` | `GamepadButtonChannel.LeftShoulder` |
| `GamepadChannel.LeftStickLeft` | `GamepadAxis.LeftStickLeft`  | `GamepadAxisChannel.LeftStickLeft`  |
| ...                            | ...                          | ...                                 |

User code references the namespace mirrors (`GamepadButton.X`,
`GamepadAxis.Y`) — same `Pointer.X` / `Keyboard.Space` convention. Type
checking now rejects passing a button channel where an axis is expected
(and vice versa).

### Changed — `GamepadControl` removed (BREAKING)

`GamepadControl` is replaced by two concrete classes:

- `GamepadButton` — wraps a button index + channel, with optional
  `invert` and `threshold` options. `transformValue(v)` clamps to [0, 1].
- `GamepadAxis` — wraps an axis index + channel, with optional `invert`,
  `normalize`, `threshold`, and the new `bipolar` flag.
  `transformValue(v)` clamps to [-1, +1] and applies the pipeline.

Custom mappings construct these directly via `new GamepadButton(index, channel)`
/ `new GamepadAxis(index, channel, options)` —
`GamepadMapping.createControls()` is removed.

### Changed — `Input` class replaced by `InputBinding` (BREAKING)

`new Input(channel, { onTrigger: cb })` + `inputManager.add(input)` is
gone. Use `inputManager.onTrigger(channel, cb)` / `pad.onTrigger(...)` /
`scene.inputs.onTrigger(...)` instead. Returned `InputBinding` exposes
the same `onStart`/`onActive`/`onStop`/`onTrigger` Signals plus a
`.unbind()` method.

### Changed — `inputManager.add/remove/clear/getGamepad/onGamepadUpdated` removed (BREAKING)

The push-input-objects-into-the-manager API is fully replaced by the
factory-method API. `getGamepad(index)` is replaced by direct
`gamepads[slot]` indexing. `onGamepadUpdated` is replaced by
`onAnyGamepadButtonDown` / `onAnyGamepadButtonUp` /
`onAnyGamepadAxisChange` which carry semantic transition information
instead of firing every frame.

### Changed — `Gamepad` constructor signature (BREAKING)

```ts
// Before:
new Gamepad(index, channels, mapping);
new Gamepad(browserGamepad, channels, definition);

// After (engine-internal — InputManager handles slot allocation):
new Gamepad(slot, channels);
// followed by pad._bind(browserGamepad, definition) on connect
```

User code does not construct `Gamepad` instances directly. Reads from
`pad.info` / `pad.mapping` / `pad.connected` instead of the previous
`pad.name` / `pad.label` / `pad.vendorId` / etc. inline accessors.

### Migration guide

```ts
// Before:
import { Input, GamepadChannel, Keyboard } from '@codexo/exojs';

const jump = new Input(GamepadChannel.ButtonSouth, { onTrigger: () => player.jump() });
app.input.add(jump);

// After (any of three styles, depending on lifecycle):
import { GamepadButton, Keyboard } from '@codexo/exojs';

// Manual lifecycle
const binding = app.input.onTrigger(GamepadButton.South, () => player.jump());
binding.unbind(); // when done

// Auto-disposed on scene unload
this.inputs.onTrigger(GamepadButton.South, () => player.jump());

// Pinned to a specific pad slot
this.app.input.gamepads[0].onTrigger(GamepadButton.South, () => player.jump());
```

```ts
// Stick movement — before:
const moveLeft = new Input(GamepadChannel.LeftStickLeft);
const moveRight = new Input(GamepadChannel.LeftStickRight);
app.input.add(moveLeft);
app.input.add(moveRight);
// per frame: const x = moveRight.value - moveLeft.value;

// After (signed aggregate channel):
this.inputs.onActive(GamepadAxis.LeftStickX, x => (player.x += x * 5));
```

```ts
// Custom mapping — before:
import { GamepadMapping, GamepadChannel } from '@codexo/exojs';
const buttons = GamepadMapping.createControls([
  [0, GamepadChannel.ButtonSouth],
  [1, GamepadChannel.ButtonEast],
]);

// After:
import { GamepadButton, GamepadMapping, GamepadMappingFamily } from '@codexo/exojs';
class MyMapping extends GamepadMapping {
  public readonly family = GamepadMappingFamily.GenericDualAnalog;
  public constructor() {
    super([new GamepadButton(0, GamepadButton.South), new GamepadButton(1, GamepadButton.East)], []);
  }
}
```

## [0.7.12] - 2026-05-07

API audit cleanup pass — implements collision-response computation that was
silently returning zero/null, exports previously-internal type aliases that
callers couldn't otherwise type, and removes a handful of small API papercuts
surfaced during the JSDoc-coverage pass that landed across `0.7.x`.

### Fixed — Collision-response computation

Four collision paths were returning a `CollisionResponse` whose `projectionN`
and `projectionV` were zero vectors (or returning `null` outright), making
the response unusable for separation/sliding logic.

- **`getCollisionRectangleRectangle`** — now returns the minimum-translation
  vector (MTV) along the axis with the smaller penetration, signed by the
  centre-to-centre direction. Existing `overlap` and containment flags are
  unchanged.
- **`getCollisionCircleRectangle`** — rewritten to use the standard
  closest-point-on-rect algorithm. Previously computed distance against an
  out-of-rect anchor point, producing a wrong result whenever the circle
  centre was inside the rectangle. Normal points from rect surface toward
  circle; falls back to the smaller-exit axis when the circle centre is
  inside the rect.
- **`Ellipse.collidesWith`** — implements `Ellipse`-vs-`Rectangle` and
  `Ellipse`-vs-`Circle` via the directional ellipse-boundary equation
  `1 / sqrt((dx/rx)² + (dy/ry)²)`. Other targets (ellipse-vs-ellipse,
  ellipse-vs-polygon, ellipse-vs-line) still return `null` —
  `intersectsWith` remains the boolean fallback.
- **`Line.collidesWith`** — kept returning `null` (lines have no
  meaningful SAT response), but the JSDoc now states the contract
  explicitly so callers don't expect a vector.

`Rectangle.collidesWith` and `Circle.collidesWith` route ellipse targets to
the new functions via the existing `swap` flag.

### Fixed — Object-URL leak (re-emphasised; was 0.7.11 fix)

The 0.7.11 fix for `MusicFactory` and `VideoFactory` URL revocation is
unchanged in 0.7.12 — listing it here for completeness because the pre-1.0
audit findings memory carries a forward reference to it.

### Changed — Visibility / readonly tightening (potentially breaking)

Pre-1.0 cleanups that narrow the public surface where callers could
previously poke at internal state:

- **`GamepadMapping.buttons` / `.axes`** typed `ReadonlyArray<GamepadControl>`
  instead of `Array<GamepadControl>`. Internal `destroy()` retains the
  `length = 0` clear via a local cast. **Breaking** for callers that were
  pushing or splicing the arrays directly.
- **`View.updateTransform()` / `.updateBounds()`** changed from `public` to
  `protected`. They were never safe to call externally — invoking them
  bypassed the dirty-flag clearing in `getTransform()` / `getBounds()` and
  could cause redundant recalculation. **Breaking** if you relied on them.
- **`IndexedDbDatabase.getObjectStore()`** changed from `public` to
  `protected`. Only callers were the class's own `load`/`save`/`delete`
  methods. **Breaking** if any subclass referenced it externally.
- **`GamepadDefinitions.normalizeIds`** is no longer exported. It was an
  in-file helper that leaked through the barrel. **Breaking** for any
  caller importing it directly.
- **`GamepadPromptLayouts.buildControlChannelMap()`** renamed to
  `getControlChannelMap()` — the name now matches the behaviour (returns a
  pre-built constant; never builds anything). **Breaking** rename.

### Added — API surface

Additive changes; not breaking:

- `EqualizerFilter` now exposes runtime setters for `lowFrequency`,
  `midFrequency`, and `highFrequency` (previously only construction-time).
  Smooth ramp via `setTargetAtTime` to avoid clicks.
- `Filter` (abstract base for post-process filters) now declares a
  `destroy()` method with a no-op default. `BlurFilter` / `ColorFilter` /
  `WebGl2ShaderFilter` / `WebGpuShaderFilter` mark their existing
  implementations as `override`. Generic-filter consumers no longer need
  a cast to release filters.
- `getCollisionEllipseRectangle` and `getCollisionEllipseCircle` are
  exported from the math barrel for direct use.

### Changed — Internal cleanups

Doc-only and signature-only refactors:

- `Sprite._invalidateSubtreeTransform` / `._invalidateBoundsCascade` tagged
  `@internal` (they are `public` only because of TS friend-class limits).
- `_getDebugQuadtree` (InteractionManager) and `_walkBounds` (Quadtree)
  tagged `@internal` to mark the friend-class link to the debug layer.
- `PerformanceLayer` declares `viewMode` explicitly to match the other
  debug layers.
- `PointerStackLayer._buildLines` lost its two unused `_panelX` / `_panelY`
  parameters. Internal-only; not user-visible.
- `intersectionCirclePoly` got an inline comment explaining the
  negated-frame coordinate transform.
- `AudioAnalyserOptions` interface picked up per-field JSDoc with documented
  defaults.
- `SoundFactoryOptions.poolSize` JSDoc names the implicit `Sound` default (8).
- `ChorusFilter` lost a redundant `as AudioParam` cast.
- `Video.setupWithAudioContext` is now an arrow-bound field instead of a
  context-bound method; cleaner internally, no API change.
- `ShaderUniform.propName` uses `String.prototype.substring` instead of the
  deprecated `substr`.
- `Tween.repeat` JSDoc now ships an `@example` block clarifying that
  `repeat(2)` runs the animation three times total.
- `Line.collidesWith` documents the always-`null` behaviour as intentional.
- `RenderTarget.addDestroyListener` / `.removeDestroyListener` got JSDoc
  pointing out that `RenderTexture` (which extends `RenderTarget`) inherits
  them; the audit finding that claimed otherwise was incorrect.

## [0.7.11] - 2026-05-07

Performance pass — adds a multi-domain benchmark suite, an auto-profiler
that finds Top-3-Wins from baseline data, and three measured optimizations
those benchmarks identified. Includes a breaking change to
`InteractionManager` (the `useSpatialIndex` flag is removed; spatial
indexing is now automatic and persistent).

### Added — Performance infrastructure

- **`test/perf/` benchmark suite** covering five domains: rendering,
  audio, collision, scene-graph, interaction. Each domain has its own
  script (`npm run perf:bench:rendering`, `:audio`, `:collision`,
  `:scene-graph`, `:interaction`) plus `:all` aggregator. Output: JSON
  - Markdown to `test/perf/results/`.
- **Baseline snapshot** committed as `test/perf/results/baseline.md` —
  reference numbers at 0.7.10 for future regression detection.
- **Auto-profiler** (`npm run perf:profile`, `:gc` variant with
  `--expose-gc`) that re-runs the hottest scenarios with granular
  sub-timings, heap-delta tracking, and call counters. Writes
  `test/perf/results/findings.md` with auto-derived Top-3 Wins
  recommendations.
- Profile helpers (`SubTimingTracker`, `CallCounter`, `MemoryTracker`)
  in `test/perf/profile-runner.ts` for future ad-hoc profiling.

### Performance — Win 1: `Polygon.getNormals()` cached

Mirrors the 0.6.19 dirty-flag pattern from `Sprite.getNormals()` and the
0.7.8 work on `Circle.getNormals()`. `Polygon.getNormals()` now caches
the result and recomputes only when shape mutates. Returns the same
array reference on subsequent calls. Eliminates per-call allocation of
N `Vector` instances during SAT collision — significant for collision-
heavy scenes. Cache invalidated on `setPoints`, `setPosition`, `set`,
`copy`, and the `x` / `y` / `position` setters.

The legacy `normals` getter is now `@deprecated` — call `getNormals()`
directly. Behavior is identical; the getter just delegates.

### Performance — Win 2: `Quadtree.queryPoint()` documented buffer reuse

The `results?: Array<QuadtreeItem<T>>` parameter has been there since
0.6.16 but was undocumented. JSDoc now explicitly documents the
buffer-reuse pattern for zero-allocation hot-path queries. Added a
`Quadtree.remove(item)` method (needed internally by Win 3); also
publicly available for users who want to maintain quadtrees externally.

### Performance — Win 3: Persistent Spatial-Index (BREAKING)

`InteractionManager`'s spatial index now lives across frames and is
incrementally maintained — replaces the per-frame full rebuild. This
also makes the `useSpatialIndex` opt-in flag unnecessary and **the
flag has been removed entirely**.

**How it works now:**

- A persistent quadtree is created lazily when the first interactive
  node enters the scene.
- `Container.addChild` / `removeChild` walk subtrees and add/remove
  interactive descendants from the index.
- `RenderNode.interactive = true/false` toggles registration.
- Transform mutations on interactive nodes (position / rotation / scale)
  mark the node as "stale" via `_invalidateBoundsCascade`.
- Stale entries are lazy-updated at the start of `InteractionManager.update()`
  on the next frame, before queries are dispatched.
- When the last interactive node is removed, the quadtree is disposed
  and lifecycle returns to zero overhead.

**Practical effect:** scenes with many interactive nodes get the same
~5× faster hit-testing the old `useSpatialIndex = true` provided, but
without the per-frame rebuild cost. Mostly-static scenes (the common
case) see particularly large wins — incremental updates only fire on
actually-moved nodes.

### Changed (BREAKING)

- **`InteractionManager.useSpatialIndex` removed.** Spatial indexing is
  now automatic. Code that explicitly set the flag (`= true` or
  `= false`) gets a TypeScript error; the value should simply be
  removed. Old `useSpatialIndex = true` users get the same speedup
  automatically. Old `useSpatialIndex = false` users get a faster hit
  path with negligible mutation overhead.
- **`RenderNode.interactive` is now a getter/setter** (was a public
  field). External behavior is identical for normal usage
  (`node.interactive = true`). Any code that relied on the field's
  shape (descriptor inspection, etc.) needs to adapt. Reading the value
  is a getter call — same observable behavior.
- The `HitTestLayer` debug overlay no longer requires
  `useSpatialIndex = true` to draw quadtree quadrants; it draws them
  whenever the persistent quadtree is non-null (i.e., whenever any
  interactive node exists in the active scene).

### Migration

```ts
// Before:
app.interaction.useSpatialIndex = true; // flag opt-in

// After:
// Nothing — index is automatic. Just have at least one interactive
// node in the scene and queries use the persistent quadtree.
```

### Notes

- This release adds 30 net new tests (Polygon-cache + persistent-index
  lifecycle), removes a few `useSpatialIndex`-flag assertion tests, and
  modifies `interaction.test.ts` `TestSprite` to expose `getBounds()`
  for the persistent index. Test count: 1196 → 1212.
- The benchmark suite and auto-profiler are dev infrastructure — they
  live in `test/perf/` and are not shipped via npm (the `files` array
  in package.json controls what's packed).
- The findings.md committed alongside baseline.md is a snapshot of
  performance characteristics at 0.7.11 baseline — re-running profiles
  will overwrite locally but the committed reference remains for
  diff comparisons.
- Future perf passes can use the same auto-profiler tooling to identify
  the next round of Wins. CI-integrated regression detection is a
  future Phase 4 if there's demand.

## [0.7.10] - 2026-05-07

Closes the audio chapter. Adds the long-deferred fade transition helper,
a procedural tone generator, and four custom-DSP filter classes that
demonstrate the WorkletFilter foundation from 0.7.1. After this release,
ExoJS audio is feature-complete for the originally-planned scope.

### Added

- **`crossFade(from, to, durationMs, options?): Promise<void>`** — top-
  level helper that calls `from.fadeOut()` and `to.fadeIn()` in parallel,
  optionally auto-playing `to` if paused. Resolves after `durationMs`
  elapses. Replaces the manual `await` + dual-fade pattern documented in
  0.6.20.
- **`Envelope`** — ADSR (Attack-Decay-Sustain-Release) generator usable
  on any `AudioParam`. Schedules a gain curve via `trigger()` (attack →
  decay → sustain) and `release()` (sustain → 0). Independent of any
  specific media class — apply to oscillators, filters, or custom
  AudioParam targets.
- **`OscillatorSound`** — procedural tone generator. No AudioBuffer
  needed — each `play()` synthesizes via WebAudio's `OscillatorNode`.
  Configurable `frequency`, `type` (`sine` | `square` | `sawtooth` |
  `triangle`), `detune` (cents), optional `Envelope`. Pool semantics
  match `Sound` (default `poolSize: 8`, `SoundPoolStrategy.FirstInFirstOut`).
  Static helper `OscillatorSound.midiToFrequency(midiNote)` and
  `setNote(midiNote)` for music apps. Default-routes to `mixer.sound`.
- **`ChorusFilter`** — modulated-delay chorus / vibrato effect. Native
  WebAudio nodes only (DelayNode + Oscillator LFO + GainNodes), no
  worklet. Configurable `delayMs`, `depthMs`, `rateHz`, `wet`. Use as
  an Audio bus filter:
  ```ts
  bus.addFilter(new ChorusFilter({ rateHz: 1.5, depthMs: 5 }));
  ```
- **`PitchShiftFilter`** — granular real-time pitch shifter (WorkletFilter).
  Configurable `pitch` (0.25× to 4×), `wet`, internal `grainSize`. V1
  quality is good for ±1 octave; beyond that, audible granular artifacts.
  Higher-quality phase-vocoder pitch shifting is V2.
- **`VocoderFilter`** — classic 16-band vocoder (WorkletFilter, 2-input).
  Takes a `modulator: AudioBus` whose spectral envelope shapes the
  carrier signal (the bus the filter is attached to). Configurable
  `numBands`, `minHz`, `maxHz`, `bandQ`, `wet`, `envelopeSmoothing`.
  Per-band biquad bandpass filters + envelope follower entirely in the
  worklet for sample-accurate processing.
- **`GranularFilter`** — granular synthesis effect. Slices recent input
  audio into Hann-windowed grains and replays them with randomized
  offset and pitch. Configurable `grainSize`, `density`, `spread`,
  `pitchMin`, `pitchMax`, `wet`. Suitable for ambient textures, glitch
  effects, time-stretching, pitch clouds.

### Notes

- `OscillatorSound` does NOT support spatial audio in V1 (no
  `position` / `velocity` properties). For spatial procedural audio,
  attach the OscillatorSound to a spatial `Sound` bus or wait for a
  future enhancement. `Sound`'s spatial path covers AudioBuffer-based
  sources.
- All four custom-DSP filters extend the `WorkletFilter` base from
  0.7.1, except `ChorusFilter` which uses native nodes (sufficient for
  modulated-delay topology).
- The audio chapter as originally scoped is now closed:
  - 0.7.0 — AudioMixer + Buses + Filters + Spatial + Pool
  - 0.7.1 — AudioWorklet foundation + DuckingFilter migration
  - 0.7.2 — BeatDetector (Stage 1+2) + AudioAnalyser rewrite
  - 0.7.7 — 3/4 time-signature detection + AudioListener bugfix
  - 0.7.10 — crossFade + OscillatorSound + Envelope + 4 custom-DSP
    filters (Chorus, PitchShift, Vocoder, Granular)
- Items deferred indefinitely: HRTF binaural panning, ambisonic /
  surround output, MIDI playback, voice chat, ASR/TTS, format
  conversion, audio editor / waveform UI, custom-loudness
  normalization. These remain out-of-scope per the original audio
  modernization roadmap.

## [0.7.9] - 2026-05-07

Fixes a GLSL compile-error in the 0.7.8 shader auto-upgrade path.

### Fixed

- **`upgradeFragmentShaderToGl300()` now always prepends `precision highp
float;`** before the `out vec4 fragColor;` declaration. Previously, if
  the user's source already contained a precision declaration anywhere
  (e.g., `precision lowp float;` mid-source), the upgrader skipped its
  own injection — but the user's declaration came AFTER the
  `out vec4 fragColor;` line, which itself uses a float-typed variable.
  GLSL ES 3.00 requires precision to be declared before any float-typed
  declaration, so the compiler rejected the output with
  `0:2: '' : No precision specified for (float).`

  Multiple precision declarations are legal in GLSL ES 3.00 with
  last-precision-wins semantics. The fix always injects `precision highp
float;` at line 2 (before `out vec4 fragColor;`); the user's own
  precision declaration further down still applies to their code via
  the standard last-precision-wins rule. No semantic change for
  user-provided shader logic; previously-broken shaders with custom
  precision declarations now compile correctly.

## [0.7.8] - 2026-05-04

GLSL 1.00 → 3.00 auto-upgrade for `WebGl2ShaderFilter` (Shadertoy/ISF
shaders work out of the box) plus a code-hygiene pass — `Circle.getNormals()`
now caches via dirty-flag (matching 0.6.19's Sprite pattern), Rectangle-vs-
Rectangle collision response now reports correct `overlap` value, and the
`destroy()` audit cleans up TODO comments across 8 value classes (with
real cleanup logic added to `ObservableVector` and `Circle` where needed).

### Added

- **`upgradeFragmentShaderToGl300(source)`** — exported utility function.
  Upgrades GLSL ES 1.00 fragment shader source to 3.00 with documented
  transformations (adds `#version 300 es`, `precision highp float`,
  `out vec4 fragColor`, replaces `gl_FragColor` / `texture2D(` /
  `textureCube(` / `texture2DProj(` / `varying`). Idempotent: 3.00
  source returns unchanged. Edge cases not handled (`gl_FragData[N]`,
  `textureLod` variants, etc.) produce GLSL compile errors that the
  user must port manually.
- **`WebGl2ShaderFilterOptions.autoUpgrade: boolean`** (default `true`)
  — when enabled, the constructor passes the user's `fragmentSource`
  through `upgradeFragmentShaderToGl300()` before storing. Set to
  `false` for strict 3.00 input (legacy code becomes a compile error
  — useful for CI / linting setups that want to catch legacy shaders
  as bugs). Vertex shader source is never auto-upgraded; legacy
  vertex sources must be ported manually.

### Performance

- **`Circle.getNormals()` cached via dirty flag** (matching the 0.6.19
  pattern for `Sprite.getNormals()`). Returns a stable array of `Vector`
  references on subsequent calls; recomputes only when radius / position
  / x / y change. Reduces GC pressure in collision-detection hot paths
  (especially SAT polygon-vs-circle).
- **`Circle.getCollisionVertices()` invalidation bug fixed.** The
  cache existed since the initial commit but was never invalidated on
  position / radius changes — moving a Circle after first collision
  check returned stale vertex positions. Now invalidates correctly via
  `_verticesDirty` flag.

### Fixed

- **`getCollisionRectangleRectangle.overlap`** now returns the correct
  minimum axis overlap (`min(overlapX, overlapY)`) instead of hardcoded
  `0`. Required for any collision-response logic that pushes shapes
  apart by their overlap distance. Other collision shapes (Circle-vs-
  Circle, Circle-vs-Rectangle, polygon-via-SAT) already computed this
  correctly.

### Changed

- **`destroy()` audit complete** across 8 value classes:
  - `Vector`, `Size`, `Interval`, `Random`, `Time`, `TorqueAffector`
    — kept as no-op; `// todo` comments replaced with explanatory
    "no-op — pure value class, kept for `Destroyable` interface
    conformance" comments.
  - `ObservableVector` — `destroy()` now nulls the change callback
    to prevent leaks if the instance is held in external scope.
    Field type widened to `(() => void) | null`; all internal call
    sites already used optional-chaining, so no functional change for
    live instances.
  - `Circle` — `destroy()` now destroys all cached `Vector` instances
    in `_collisionVertices` and `_normals` arrays (added in this
    release).

### Notes

- The autoUpgrade default is `true` so Shadertoy/ISF/legacy shaders
  work without any flag. Strict-3.00 codebases can opt out per filter.
- Removed the private `Circle.getCollisionVertex` helper — its logic
  was inlined into `getCollisionVertices` for the cache-reuse pattern.
  Internal change, no external impact.

## [0.7.7] - 2026-05-04

Critical bugfix in `AudioListener` and adds 3/4 time-signature detection
to `BeatDetector`.

### Fixed

- **`AudioListener._tick()` no longer crashes in real browsers.** The
  WebAudio `AudioListener` interface does not expose a `.context`
  property — that's an undocumented quirk that does not exist in any
  spec-compliant browser. The previous `_tick()` implementation read
  `_audioListener.context.currentTime`, which crashed
  deterministically on the first frame after audio-context unlock.
  Tests passed because the jsdom mock incorrectly defined a `.context`
  property; that has been removed from the mock as well.

  **Severity**: production-critical. The bug fired in every ExoJS app
  that triggered `getAudioContext()` (i.e. any app using `Sound`,
  `Music`, `BeatDetector`, `AudioAnalyser`, or `Video` audio), because
  `AudioMixer.update()` ticks the listener every frame regardless of
  whether the user explicitly set `listener.target`.

  **Fix**: `AudioListener` now stores its `AudioContext` reference in
  a private `_ctx` field at setup time and reads `_ctx.currentTime`
  instead. Mirrors the pattern used elsewhere in the audio stack.

### Added

- **3/4 time-signature detection in `BeatDetector`** — the worklet
  now tracks parallel posteriors over 4-beat and 3-beat bar
  structures. Active time signature is selected via hysteresis:
  - **EMA confidences** (smoothing α=0.1) for each candidate
  - **Sustain-margin guard**: switching requires the alternate TS's
    confidence to exceed the active by 1.4× for ~12-16 consecutive
    beats. Bridges and breakdowns don't trigger spurious switches.
  - **Settling**: first 8 beats stay 4/4 regardless of evidence
- **`BeatDetectorOptions.enableTimeSignatureDetection: boolean`**
  (default `true`) — set to `false` to lock detection to 4/4.
- **`BeatDetector.timeSignature`** stops being hardcoded to
  `{numerator: 4, denominator: 4}` — now reflects the active
  detected TS. Public API unchanged.
- **`BeatDetector.barLength` and `barPosition`** dynamically reflect
  the active TS (3 vs 4 positions). The `lookahead` array marks
  downbeats based on the active bar length.

### Notes

- 6/8, 5/4, 7/8 and other odd time signatures are not detected.
  Default-fallback is 4/4 in all ambiguous cases.
- 3/4 detection works best on stable, percussive 3/4 material
  (waltz-feel music). Performance on Jazz / Rubato / Free-form
  remains weak — consistent with Stage 1+2 limitations from 0.7.2.
- The mock-cleanup means existing test fixtures that relied on
  `audioContext.listener.context` had to be updated; the production
  path no longer reads that property at all.

## [0.7.6] - 2026-05-04

Closes the remaining WebGPU / WebGL2 backend parity gaps and cleans up
vestigial backend API. Adds device-loss / context-loss recovery signals
on both backends, unifies them under `Application.onBackendLost`, moves
`setCursor` to Application, and removes dead-code throws from WebGPU.

### Added

- **`Application.onBackendLost: Signal<[]>`** — unified signal that
  fires when either backend's GPU context is lost (WebGl2 context-lost
  event or WebGpu device-lost promise). User code listens once and
  doesn't care which backend they're on. Useful for showing a "GPU
  driver issue, please reload" dialog.
- **`WebGl2Backend.onContextLost: Signal<[]>`** — backend-specific
  signal mirroring the existing `webglcontextlost` handler.
- **`WebGl2Backend.onContextRestored: Signal<[]>`** — backend-specific
  signal mirroring the existing `webglcontextrestored` handler.
- **`WebGpuBackend.onDeviceLost: Signal<[GPUDeviceLostInfo]>`** —
  WebGPU's `device.lost` promise is now subscribed at initialization;
  resolution dispatches this signal with the loss info. Note: WebGPU
  device loss is irrecoverable on the same device — user code must
  reload, retry, or recreate the application to recover. V1 only
  signals; user decides response strategy.
- **`WebGpuBackend.deviceLost: boolean`** — getter for current
  device-loss state.
- **`WebGpuBackend.clearColor: Color`** + **`setClearColor(color)`** —
  persistent clear color, matching WebGl2's API. `clear()` without
  arguments uses the persistent color.
- **`Application.setCursor(cursor)`** + **`cursor` property** — moved
  here from `WebGl2Backend`. Accepts CSS cursor strings or a
  `Texture` / `HTMLImageElement` / `HTMLCanvasElement` (converted to
  a `url(...)` cursor). Sets `canvas.style.cursor` directly.

### Changed (BREAKING)

- **`WebGl2Backend.setCursor()` and `cursor` getter removed.** Use
  `app.setCursor(...)` or `app.cursor = ...` instead. Cursor is a DOM
  concern, not a backend concern; this corrects the misplacement.
- **`WebGpuBackend.setShader()` removed.** Was a vestigial throw with
  no callers. WebGPU's pipeline-based architecture doesn't fit the
  imperative `setShader` pattern. Custom shaders go through
  `WebGpuShaderFilter` (since 0.7.4).
- **`WebGpuBackend.setVao()` removed.** VAOs are a WebGL concept;
  WebGPU uses bind groups + pipelines. Method had no callers.
- **`WebGpuBackend.setTexture()` and `setRenderTarget()` no-longer-
  throwing on RenderTarget subclass guards.** Throws were unreachable
  because `RenderTexture` is the only `RenderTarget` subclass. The
  guards are gone; the type system already prevents misuse.
- **`WebGpuBackend.setBlendMode()` no-longer-throwing**. Internal
  renderers call this during their pipeline setup; the previous throw
  for unrecognized modes was unreachable (covered all 5 valid blend
  modes). Method now silently returns; the actual blend logic lives in
  the pipeline-creation paths inside `WebGpuBlendState` and the
  individual renderers.

### Migration

```ts
// Before:
app.backend.setCursor('pointer');
const cursor = app.backend.cursor;

// After:
app.setCursor('pointer'); // or
app.cursor = 'pointer';
const cursor = app.cursor;
```

```ts
// New: react to backend loss
app.onBackendLost.add(() => {
  showReloadDialog();
});

// Or backend-specific:
if (app.backend.backendType === RenderBackendType.WebGpu) {
  (app.backend as WebGpuBackend).onDeviceLost.add(info => {
    console.error('GPU device lost:', info.message, info.reason);
  });
}
```

### Notes

- Device-loss is irrecoverable on WebGPU (the lost device cannot be
  reused; recovery requires creating a fresh device, which means
  re-initializing the application). V1 dispatches the signal and stops;
  the user's app code decides whether to reload, retry, or fall back.
- `setBlendMode` could be removed entirely in a future cleanup if the
  pipeline-creation path is the only place blend state is set, but it
  remains as a no-op for now to preserve internal call sites.

## [0.7.5] - 2026-05-04

Expands the debug overlay with three new layers: `BoundingBoxesLayer`,
`HitTestLayer`, and `PointerStackLayer`. Adds a master visibility switch
on `DebugOverlay`. Layers can now opt into world-space rendering for
overlays that need to align with scene content. F2 / F3 / F4 keys are
hardcoded to toggle the new layers (matching the existing F1 for
Performance).

### Added

- **`BoundingBoxesLayer`** — renders AABB outlines for every visible
  RenderNode in the active scene. Color cycles through HSL hue based
  on `zIndex` (`hue = (zIndex * 30) % 360`), so layered nodes are
  visually distinct. Toggle via F2 or
  `debug.layers.boundingBoxes.visible = true`.
- **`HitTestLayer`** — outlines for `interactive` nodes only, with
  state-based colors:
  - **Magenta** (idle interactive)
  - **Yellow** (currently hovered, via `app.interaction.getHoveredNode()`)
  - **Cyan** (captured by an active drag, via the new
    `getCapturedNodes()` accessor)
  - When `useSpatialIndex` is enabled on InteractionManager,
    additionally draws faint quadtree quadrant outlines.
  - Toggle via F3.
- **`PointerStackLayer`** — fixed top-right text panel listing all
  RenderNodes in the active scene whose `contains(worldX, worldY)`
  matches the primary pointer position. Sorted by `zIndex`
  descending (top of stack first). Limited to 10 entries to avoid
  overflow. Useful for debugging "why isn't this clickable" — see
  exactly what's stacked under the cursor. Toggle via F4.
- **`DebugOverlay.visible: boolean`** (default `true`) — master gate
  that suppresses all layer rendering when `false` while preserving
  individual layer states. Restoring `debug.visible = true` brings
  layers back without rewiring.
- **`DebugLayer.viewMode: 'screen' | 'world'`** — abstract getter
  (default `'screen'`); subclasses override. The DebugOverlay groups
  layers by viewMode and swaps `backend.view` accordingly: world-mode
  layers render in the active scene's view (matching scene
  coordinates), screen-mode layers render in canvas-pixel space.
- **`InteractionManager.getCapturedNodes(): ReadonlyArray<RenderNode>`** —
  returns the nodes currently captured by active drags. Used by
  HitTestLayer; also generally useful.
- **`InputManager.getPrimaryPointerPosition()`** — returns the canvas-
  pixel position of the primary pointer (or null if none active).

### Notes

- F2 / F3 / F4 are hardcoded for V1 (matching F1 from 0.6.17). A
  `keybindings: false` opt-out comes when there's concrete demand.
- BoundingBoxes color cycle is intentionally simple (`hue = z * 30 % 360`).
  Adapts to any z range without per-frame normalization. If two nodes
  share zIndex, they share color — that's fine, the layer's purpose is
  visualizing depth differences.
- World-mode layers (BoundingBoxes, HitTest) render BEFORE screen-mode
  layers (Performance, PointerStack) in each frame, so text panels
  appear on top of outlines.

## [0.7.4] - 2026-05-04

Renames `ShaderFilter` → `WebGl2ShaderFilter` and adds `WebGpuShaderFilter`
— full backend-specific custom shader support. Custom post-process
shaders now work on both WebGL2 (GLSL) and WebGPU (WGSL) backends with
explicit, type-safe class names matching the rest of the codebase
(WebGl2Backend / WebGpuBackend, WebGl2SpriteRenderer / WebGpuSpriteRenderer,
etc.).

### Added

- **`WebGpuShaderFilter`** — full WGSL fragment shader support on the
  WebGPU backend. API mirrors `WebGl2ShaderFilter` — accepts WGSL source,
  exposes a mutable `uniforms` map, applies as a post-process Filter via
  `node.filters = [filter]`. Internally creates GPUShaderModules,
  bind-group layouts, render pipeline, and fullscreen-quad vertex buffer
  using the same patterns as `WebGpuMaskCompositor`.
- **WGSL auto-bindings** in `@group(0)`:
  - `@binding(0) var<uniform> uResolution: vec2<f32>` — output dimensions
  - `@binding(1) var uTexture: texture_2d<f32>` — input texture
  - `@binding(2) var uSampler: sampler` — linear sampler
- **User uniforms** in `@group(1)` — packed into a uniform buffer with
  16-byte alignment per slot (per WGSL alignment rules; vec3 is 16-byte
  aligned, not 12). Texture uniforms get separate bind group entries.
- **WGSL default vertex shader** when omitted — fullscreen pass-through
  with a `vUv: vec2<f32>` varying.

### Changed (BREAKING)

- **`ShaderFilter` → `WebGl2ShaderFilter`** — the class was always
  WebGL2-only; the name now reflects that. Same API otherwise.
- **`ShaderFilterOptions` → `WebGl2ShaderFilterOptions`**.
- **`wgsl` option removed from `WebGl2ShaderFilterOptions`** — was
  reserved API surface for future WGSL support, now superseded by the
  separate `WebGpuShaderFilter`.
- **Backend guard messages updated**:
  - `WebGl2ShaderFilter` on WebGPU: `'WebGl2ShaderFilter requires the
WebGL2 backend. Use WebGpuShaderFilter on WebGPU.'`
  - `WebGpuShaderFilter` on WebGL2: `'WebGpuShaderFilter requires the
WebGPU backend. Use WebGl2ShaderFilter on WebGL2.'`

`ShaderFilterUniformValue` (the polymorphic uniform value type) is
**unchanged** and shared between both backends — same value shapes
(number / tuples / TypedArrays / Texture).

### Migration

```ts
// Before (0.7.3):
import { ShaderFilter } from '@codexo/exojs';
const filter = new ShaderFilter({ fragmentSource: glsl, uniforms: { ... } });

// After (0.7.4):
import { WebGl2ShaderFilter } from '@codexo/exojs';
const filter = new WebGl2ShaderFilter({ fragmentSource: glsl, uniforms: { ... } });

// New on WebGPU:
import { WebGpuShaderFilter } from '@codexo/exojs';
const filter = new WebGpuShaderFilter({ fragmentSource: wgsl, uniforms: { ... } });
```

### Notes

- Two separate classes (rather than one polymorphic class with both
  shader sources) reflects the reality that GLSL and WGSL are entirely
  different languages with different binding models. Users writing a
  custom shader inherently know their backend; the explicit class name
  matches that mental model.
- 0.7.3 is effectively replaced — it shipped with the wrong name and a
  WebGPU stub. Window of exposure was minutes; this is corrective.
- WGSL alignment rules differ from GLSL std140: vec3 occupies 16 bytes
  (not 12). The user's WGSL struct must declare members accordingly.
- Performance for fullscreen pixel-shader rendering is equivalent on
  both backends — choose based on browser support, ecosystem
  familiarity (GLSL has more tutorials / Shadertoy), or future-proofing
  preference (WebGPU is the long-term direction).

## [0.7.3] - 2026-05-04

Adds `ShaderFilter` — a high-level Filter subclass that renders the input
through a user-provided GLSL fragment shader. Unlocks custom post-process
effects: visualizers, demoscene shaders, glitch/scanline/dithering passes,
LUT color grading, chromatic aberration, etc.

### Added

- **`ShaderFilter`** — accepts a fragment shader source string + uniforms,
  applies it as a post-process filter on any `RenderNode` via
  `node.filters = [shaderFilter]`. Internally lazy-compiles the shader on
  first apply, allocates a per-instance fullscreen-quad vertex buffer,
  and uses the existing `RenderTargetPass` orchestration shared with
  built-in filters like `BlurFilter`.
- **Auto-bound uniforms** for the user shader:
  - `uniform sampler2D uTexture` — the filter's input
  - `uniform vec2 uResolution` — output dimensions
  - `in vec2 vUv` (varying) — 0..1 UVs across the quad
- **`ShaderFilter.uniforms`** — mutable map for user uniforms. Set values
  via property assignment; flushed before each apply():
  ```ts
  filter.uniforms.uTime = performance.now() / 1000;
  filter.uniforms.uColor = [1, 0.5, 0, 1]; // vec4
  ```
- **Polymorphic uniform values**: scalar `number`, tuple `[a, b]` /
  `[a, b, c]` / `[a, b, c, d]`, `Float32Array` / `Int32Array`, or
  `Texture` / `RenderTexture` (auto-bound to a sampler slot).
- **Default vertex shader** when `vertexSource` is omitted — pass-through
  fullscreen quad. User can supply a custom vertex shader for warps /
  vertex displacement effects.
- **`wgsl` option** in `ShaderFilterOptions` — reserved API surface for
  WebGPU support landing in a future release.

### Notes

- **WebGL2-only in V1.** Constructor accepts `wgsl` source, but `apply()`
  on the WebGPU backend throws `'ShaderFilter does not yet support the
WebGPU backend. WGSL support is planned for a future release. Use the
WebGL2 backend for now.'` Document this limitation; reasoning: WebGPU
  requires a separate WGSL pipeline implementation that's substantial
  on its own. Coming when there's concrete user demand.
- `fragmentSource` is required at construction. Constructor throws if
  missing.
- Internally reuses the existing `Shader` + `WebGl2ShaderProgram`
  infrastructure — no new public Backend methods added.
- Vertex buffer is per-instance (4 vertices × 16 bytes = 64 bytes per
  filter). Pooling across instances was considered but rejected for V1
  to avoid cross-instance lifecycle coupling.

### Usage

```ts
import { ShaderFilter } from '@codexo/exojs';

const filter = new ShaderFilter({
  fragmentSource: `#version 300 es
        precision highp float;
        in vec2 vUv;
        uniform sampler2D uTexture;
        uniform vec2 uResolution;
        uniform float uTime;
        out vec4 outColor;
        void main() {
            vec2 uv = vUv;
            uv.x += sin(uv.y * 10.0 + uTime) * 0.01;  // wavy distort
            outColor = texture(uTexture, uv);
        }
    `,
  uniforms: {
    uTime: 0,
  },
});

sprite.filters = [filter];

app.onFrame.add(delta => {
  filter.uniforms.uTime = performance.now() / 1000;
});
```

## [0.7.2] - 2026-05-04

Adds `BeatDetector` (Stage 1+2: causal DSP hybrid tracker with bar-aware
state model) and rewrites `AudioAnalyser` with a polymorphic source
setter and convenience helpers. **Breaking change** to AudioAnalyser
API — see migration below. Pure-additive on BeatDetector.

### Added

- **`BeatDetector`** — Stage 1+2 beat tracker via AudioWorkletNode.
  Causal DSP pipeline: log-mel spectral flux → 6-second sliding
  tempogram → top-K tempo candidates with octave-error hysteresis →
  phase tracker with novelty-snap correction → HMM-lite bar-position
  posterior. ~500 LOC of inlined worklet source, all in plain JS, no
  dependencies. Polymorphic `source` setter accepts `AudioBus`,
  `Sound`, `Music`, `MediaStream`, raw `AudioNode`, or `null`.
- **BeatDetector live state**:
  - Stage 1: `tempo`, `beatPhase`, `nextBeatTime`, `confidence`,
    `gridStability`, `tempoCandidates`, `rms`, `onsetStrength`,
    `bandEnergy`
  - Stage 2: `barPosition` (1..N within bar), `barLength`,
    `timeSignature` (currently always 4/4 in V1), `nextDownbeatTime`,
    `lookahead` (next 8 beats projected with audio-time precision)
- **BeatDetector signals**:
  - Stage 1: `onBeat`, `onTempoChange`
  - Stage 2: `onDownbeat` (the "1" of each bar), `onBarStart`,
    `onBeatPredicted` (when lookahead updates)
- **`BeatDetectorOptions`** — `minBpm` (default 50), `maxBpm` (default
  250), `fftSize` (default 2048), `hopSize` (default 512),
  `tempoWindowSec` (default 6), `settlingMs` (default 1500), `melBands`
  (default 24).
- **Settling period** — first `settlingMs` ms after worklet starts,
  beats are suppressed and `confidence` is `0`. Prevents spurious early
  beat firings before the tempogram has stabilized.
- **Anti-half/double-tempo hysteresis** — top-K candidates retain
  octave-related tempos; switch only with 1.5× score margin to resist
  the classic 60↔120↔240 BPM flipping.
- **DSP utilities** in `@/audio/dsp` — pure-function exports for
  `fft`, `mel`, `tempogram`. Used internally by the worklet (inlined
  as JS strings) but also testable in isolation. Also usable directly
  by advanced users for custom analysis.
- **`AudioAnalyser` rewrite** — polymorphic `source` setter (same 5
  source types as BeatDetector). Lazy-init pattern (works before
  AudioContext is unlocked).
- **`AudioAnalyser` data getters**: `getSpectrum(into?)`,
  `getSpectrumFloat(into?)`, `getWaveform(into?)`,
  `getWaveformFloat(into?)` — all support a user-provided buffer for
  zero-allocation reads.
- **`AudioAnalyser` convenience**: `getBandEnergy(fromHz, toHz)`,
  `getLowMidHigh()`, `getRms()` — high-level helpers for visualizers
  and reactive UI.

### Changed (BREAKING)

- **`AudioAnalyser` constructor signature changed.** Old:
  `new AudioAnalyser(media, options)`. New:
  `new AudioAnalyser(options?); analyser.source = media`.
- **`AudioAnalyser` data properties replaced with methods.** Old
  getters `timeDomainData`, `frequencyData`, `preciseTimeDomainData`,
  `preciseFrequencyData` are removed. Use `getWaveform()`,
  `getSpectrum()`, `getWaveformFloat()`, `getSpectrumFloat()`
  respectively. The new methods accept an optional `into` buffer
  argument for zero-allocation reuse.
- **`AudioAnalyser.connect()` removed.** Connection is now automatic
  on `source` assignment.

### Migration

```ts
// Before:
const analyser = new AudioAnalyser(music, { fftSize: 1024 });
analyser.connect();
const spectrum = analyser.frequencyData;
const waveform = analyser.timeDomainData;

// After:
const analyser = new AudioAnalyser({ fftSize: 1024 });
analyser.source = music;
const spectrum = analyser.getSpectrum();
const waveform = analyser.getWaveform();

// Now also possible:
analyser.source = mediaStream; // Mic input
analyser.source = app.audio.master; // Whole mix
analyser.getBandEnergy(20, 200); // Bass energy 0..1
analyser.getLowMidHigh(); // {low, mid, high}
```

```ts
// New: BeatDetector
const detector = new BeatDetector();
detector.source = music;
await detector.ready;

detector.onBeat.add(({ audioTime, tempo, isDownbeat, energy }) => {
  sprite.scale.set(1.5);
  new Tween().target(sprite.scale).to({ x: 1, y: 1 }).duration(200).start();
});

detector.onDownbeat.add(() => {
  boss.attack(); // syncs exactly to "the 1" of each bar
});
```

### Notes

- BeatDetector is calibrated for percussive, metrically stable music
  (Pop, EDM, Dance, Hip-Hop). Expect ~85-92% beat F1 in that range.
  Performance on Jazz, Classical, and Ambient is weaker (50-65%) —
  Stage 3 (CRNN-based activations) would address that and is deferred.
- Time-signature detection is hardcoded to 4/4 in V1. Bar-position
  tracking still works (HMM-lite over 4 beats); 3/4 detection comes
  later if needed.
- Lookahead returns 8 beats projected at current tempo. Game-event
  scheduling can use `audioContext.currentTime` differences for
  sample-accurate alignment.
- The DSP runs entirely in the audio thread via AudioWorklet — no
  main-thread CPU pressure, no jitter from GC or task scheduling. The
  worklet source is embedded as a JS string in BeatDetector.ts (no
  separate asset shipped).

## [0.7.1] - 2026-05-04

Adds an AudioWorklet foundation and migrates `DuckingFilter` from
CPU-thread `setInterval(60Hz)` polling to sample-accurate audio-thread
DSP. Establishes the architecture for future custom-DSP filters
(Chorus, Pitch-Shift, Vocoder, etc.) without shipping any new effect
filters in this release.

### Added

- **`registerWorkletProcessor(audioContext, name, source)`** — Blob-URL
  based helper for registering AudioWorkletProcessors at runtime from a
  source string. No build-tooling changes required: worklet code lives
  as a JavaScript string inside the TypeScript file, gets converted to
  a Blob URL on first registration, and is cached per-AudioContext.
  Concurrent registrations are deduplicated via shared in-flight
  Promises.
- **`WorkletFilter`** — abstract base class extending `AudioFilter` for
  filters implemented as AudioWorklet processors. Subclasses declare
  `_workletName`, `_workletSource`, and (optionally) `_workletOptions`
  / `_onWorkletReady`. The base handles:
  - Async worklet loading lifecycle
  - Stable `inputNode` / `outputNode` GainNodes that exist immediately
    (audio passes through directly while the worklet loads, then
    re-routes through the worklet once ready — no destruction or
    re-wiring on the bus side)
  - `_setAudioParam(name, value)` helper for smooth parameter updates
  - Safe destruction during async load
- **`AudioFilter.ready: Promise<void>`** — resolves when the filter is
  fully initialized. Sync filters (BiquadFilter-backed, etc.) return
  an already-resolved Promise. Async filters (WorkletFilter
  subclasses) return a Promise that resolves once the worklet has
  loaded. Useful when user code wants to `await` a parameter setup
  that depends on the underlying node existing.

### Changed

- **`DuckingFilter` is now AudioWorklet-backed.** The setInterval-based
  envelope follower has been replaced with a sample-accurate worklet
  processor. Public API is unchanged: same constructor options
  (`sidechain`, `threshold`, `ratio`, `attackMs`, `releaseMs`), same
  property setters. Behaviorally:
  - Detection runs at full sample-rate (typically 48 kHz) instead of
    60 Hz polling
  - Audio-thread isolated — no jitter from main-thread garbage
    collection or task pressure
  - Functions correctly when the page tab is inactive (audio thread
    keeps running while CPU thread is throttled)
  - Initial use has a one-time ~10–50 ms async load cost as the
    worklet code registers; during that window the filter passes
    audio through unmodified

### Notes

- AudioWorklet is supported in all browsers since 2020 (Chrome 66+,
  Firefox 76+, Safari 14.1+). No fallback to the old setInterval
  approach — environments without worklet support will throw on
  DuckingFilter construction.
- The shared infrastructure (`registerWorkletProcessor` +
  `WorkletFilter`) is the foundation for future custom-DSP filters.
  Concrete filter additions (Chorus, Pitch-Shift, Vocoder, Granular,
  etc.) come in subsequent releases.
- BeatDetector / AudioAnalyser hook revamp is deferred — that's the
  next focused topic.

## [0.7.0] - 2026-05-04

Audio modernization. Introduces a routing manager with hierarchical buses,
a filter API consistent with the rendering side, 2D spatial audio, and
unifies `Sound.play()` into a multi-instance default. Pure-additive on
the bus / filter / spatial side; the `Sound.play()` semantics are a
breaking change.

### Added

- **`AudioManager`** — routing mixer accessible via `app.audio` (lazy
  module-level singleton, also reachable via `getAudioManager()`).
  Built-in buses `master`, `music`, `sound` with hierarchy
  (`music` and `sound` are children of `master`).
- **`AudioBus`** — class with `name` (positional constructor arg),
  `parent`, `volume`, `muted`, `pan`, `addFilter`, `removeFilter`,
  `fadeIn`, `fadeOut`, `destroy`. Internal node chain is
  `inputNode → [filters...] → panNode → outputNode → parent.input`.
- **Mixer API**: `app.audio.registerBus(bus)`, `getBus(name)`,
  `hasBus(name)`, `unregisterBus(bus)`. Built-ins cannot be
  unregistered.
- **Default routing**: `Sound` → `app.audio.sound`, `Music` →
  `app.audio.music`, `Video` → `app.audio.master`. Override by
  setting `media.bus = customBus`.
- **`AudioManager.muteOnHidden: boolean`** — when true, master is
  muted while `document.visibilityState !== 'visible'`. Wired
  through the `app.onVisibilityChange` signal added in 0.6.20.
- **`AudioFilter`** — abstract base with `inputNode`, `outputNode`,
  `destroy()`. Buses chain filter `inputNode → outputNode` in the
  order they were added.
- **Filter implementations**: `LowpassFilter`, `HighpassFilter`,
  `CompressorFilter`, `DelayFilter`, `ReverbFilter` (algorithmic
  impulse-response, no IR assets shipped), `EqualizerFilter`
  (3-band low-shelf / peaking / high-shelf), `DuckingFilter`
  (sidechain-driven gain reduction via `AnalyserNode` polled at
  ~60 Hz; takes a `sidechain: AudioBus` option).
- **`AudioListener`** — accessible at `app.audio.listener`. Has
  `position: Vector`, `velocity: Vector`, and a polymorphic
  `target: SceneNode | View | { x, y } | null` that auto-feeds
  the WebAudio listener position each frame.
- **`Sound.position: Vector | null`** — when non-null, the sound
  becomes spatial: routes through a `PannerNode`
  (`panningModel: 'equalpower'`, `distanceModel: 'linear'`) and
  ticks per-frame from `AudioManager.update()`. Setting back to null
  tears down the panner and restores non-spatial routing.
- **`Sound.velocity: Vector | null`** — tracked for future Doppler
  use (modern WebAudio infers Doppler implicitly from positional
  change between frames; we don't pipe velocity to the panner
  directly).
- **`SoundPoolStrategy` enum** — `FirstInFirstOut`,
  `LeastRecentlyUsed`, `LowestPriority`. Selects the eviction
  policy when pool capacity is reached.
- **`Sound.priority: number`** — used by the `LowestPriority`
  strategy. Default 0.
- **`AudioManager.update()`** — public per-frame tick called from
  `Application.update()` between `interaction.update()` and
  `tweens.update()`. Updates listener position from target,
  ticks each registered spatial sound's panner.

### Changed (BREAKING)

- **`Sound.play()` is now multi-instance by default.** Each call
  creates a new pooled instance up to `poolSize`. The previous
  singleton-replace behavior is opt-in via
  `play({ replace: true })`.
- **`Sound.playPooled()` removed.** Use `play()` (which is now the
  pooled multi-instance path).
- **`Sound.poolSize` default raised from 1 to 8.** Closer to typical
  SFX needs without manual configuration.
- **`Sound._sourceNode` (the previous primary singleton source) is
  removed.** With pooled play unified, all sources go through
  `_pooledSources`. As a consequence, `Sound.getTime()` and
  `Sound.setTime()` no longer track per-source playback position
  — they're effectively no-ops on Sound now. For precise timing
  use `Music` (HTMLMediaElement-backed singleton).
- **`AbstractMedia.bus` property added.** Subclasses (Sound, Music)
  override `_defaultBus()`, `_connectToBus()`, `_disconnectFromBus()`
  to integrate with the mixer.

### Migration

```ts
// Before:
sound.play(); // singleton — second call replaces first
sound.playPooled(); // multi-instance — concurrent plays

// After:
sound.play(); // multi-instance — concurrent plays (default!)
sound.play({ replace: true }); // singleton — equivalent of old play()
```

```ts
// Before — direct destination routing was implicit:
const sound = new Sound(buffer);
sound.play(); // → audioContext.destination

// After — routes through the soundBus by default:
const sound = new Sound(buffer);
sound.play(); // → app.audio.sound → app.audio.master → destination

// Override to a custom bus:
const dialogueBus = new AudioBus('dialogue', { parent: app.audio.master });
app.audio.registerBus(dialogueBus);
sound.bus = dialogueBus;
```

```ts
// Spatial audio:
const explosion = new Sound(buffer);
explosion.position = { x: 200, y: 100 }; // becomes spatial
app.audio.listener.target = playerSprite; // ears follow player

explosion.play();
// → routes through equalpower panner with distance falloff
```

### Notes

- `DuckingFilter` uses its own internal `setInterval(60Hz)` for
  per-frame envelope-following rather than hooking into
  `AudioManager.update()`. This keeps audio-side filters
  self-contained and avoids cross-cutting changes to the mixer
  contract. May be revisited.
- `LowestPriority` pool strategy degenerates to FIFO within a
  single Sound instance because all pooled sources share the same
  `priority` value. The strategy becomes meaningful when the
  engine later adds cross-Sound voice management.
- Spatial sounds share a single `PannerNode` per Sound instance —
  all simultaneous pooled plays of one sound emit from the same
  world-space point. Per-instance positions would require an
  API extension and are deferred.
- BeatDetector / `AudioAnalyser.onBeat` hooks are deferred to
  0.7.1 — this release focuses on the mixer / filter / spatial
  foundation.

## [0.6.20] - 2026-05-02

Adds `view.follow(SceneNode)`, audio fade helpers, and focus / visibility
infrastructure. Pure additive — no behavior changes for existing code.

### Added

- **`view.follow()` accepts `SceneNode`** in addition to `{x, y}`
  targets. When the target is a SceneNode, the follow tracks its
  **world-space position** via `getGlobalTransform()`, so following a
  Sprite nested under a translated/rotated Container works correctly.
  New exported type `ViewFollowTarget = SceneNode | { x: number; y:
number } | null`.
- **Audio fade helpers on `AbstractMedia`** — both `Sound` and `Music`
  inherit:
  - `fadeIn(durationMs): this` — ramps gain from 0 to current volume.
    Auto-plays if paused. Cancels any in-flight fade.
  - `fadeOut(durationMs, options?: { stopAfter?: boolean }): this` —
    ramps gain to 0. By default calls `pause()` after the fade
    completes; pass `{ stopAfter: false }` to keep playing at zero
    volume.
  - Both return `this` for chaining and use Web Audio's
    `linearRampToValueAtTime` for sample-accurate fades.
- **`Application.canvasFocused: boolean`** — passthrough getter for the
  InputManager's existing canvas focus state.
- **`Application.documentVisible: boolean`** — tracks
  `document.visibilityState`, updated on `visibilitychange`.
- **`Application.onCanvasFocusChange: Signal<[focused: boolean]>`** —
  fires when the canvas gains or loses focus (canvas blur,
  click-outside, alt-tab from canvas-focused state).
- **`Application.onVisibilityChange: Signal<[visible: boolean]>`** —
  fires when the page tab becomes hidden or visible (minimize, switch
  tab, etc.).
- **`Application.pauseOnHidden: boolean`** (default `false`) — when
  `true`, `app.update()` skips the entire frame body while
  `documentVisible` is `false`. `requestAnimationFrame` keeps
  ticking (already throttled by the browser when hidden) so the loop
  resumes seamlessly when the page becomes visible again.
- **`InputManager.onCanvasFocusChange`** — same signal also exposed
  here for users who only need input-side focus tracking without
  reaching for the Application.

### Notes

- Window-level `blur` / `focus` events are intentionally not exposed as
  separate signals — `document.visibilitychange` is the better-defined
  API and covers the common cases.
- `crossFade()` as a top-level helper was deferred — compose
  `a.fadeOut(ms)` + `b.fadeIn(ms)` manually until the AudioManager lands.
- `view.follow()` continues to use lerp-based smoothing for continuous
  tracking. Scripted one-shot camera moves (zoom-to-room,
  pan-to-cutscene) should use the existing Tween system on
  `view.center` for full easing-curve support.

## [0.6.19] - 2026-05-02

Caches global transforms, world-space bounds, sprite vertices, and
sprite normals via dirty flags. Closes four hot-path recomputation
gaps that the audit identified — `getGlobalTransform()` and
`getBounds()` were O(depth) per call, called many times per frame
from sprite rendering, hit-testing, frustum culling, and collision
detection. Pure performance change — no public API surface changes.

### Performance

- **`SceneNode.getGlobalTransform()`** is now cache-hit-O(1) instead
  of O(depth). The cached `_globalTransform` is invalidated on
  position / rotation / scale / origin change, on parent change
  (add/remove from a Container), and propagated to all descendants
  on parent transform changes.
- **`SceneNode.getBounds()`** is now cache-hit-O(1). Invalidated
  alongside global transform, plus on local-bounds mutations
  (`Sprite.setTextureFrame`, `Mesh.recomputeLocalBounds`,
  `ParticleSystem.setTextureFrame`). Local-bounds changes also
  cascade up to ancestor Containers' bounds.
- **`Sprite.vertices`** getter caches the eight world-space vertex
  components. Recomputes only when the sprite's transform or local
  bounds change. Previously had a `// todo cache this` comment.
- **`Sprite.getNormals()`** returns a stable `[Vector, Vector,
Vector, Vector]` array. The four `Vector` instances are reused
  across calls; previously each call allocated four new `Vector`s.
  Recomputes only when vertices change. Reduces GC pressure in
  collision-detection hot paths.

### Notes

- `Sprite.getNormals()` now returns the **same array reference** on
  every call. Callers that previously stored the result and expected
  it to remain stable across mutations must re-read after any
  transform change. This is a behavior refinement; no caller in the
  codebase relied on the prior allocation pattern.
- Invalidation propagation walks the scene subtree on position /
  rotation / scale / origin changes. For very large UI trees
  (thousands of nested children), this is O(descendants) per setter
  call. Setters are typically called on a small number of nodes per
  frame, so the cumulative cost is dominated by the savings on
  the read path. Generation-counter invalidation is a possible
  future optimization if profiling shows the walk dominates.
- New flag bits: `SceneNodeTransformFlags.GlobalTransform` (1<<8),
  `SceneNodeTransformFlags.BoundsRect` (1<<9),
  `SpriteFlags.Vertices` (0x400), `SpriteFlags.Normals` (0x800).
  Non-overlapping with existing flags so they share the same
  `Flags<T>` instance.

## [0.6.18] - 2026-05-02

Fixes a long-standing audio volume-ramp bug.

### Fixed

- **Audio volume / mute changes are now near-instant**. The third
  argument to `GainNode.setTargetAtTime` is a time constant in
  **seconds** — `Sound`, `Music`, and the `Video` audio path were
  passing `10`, which made every volume update take ~30 seconds to
  reach 95% of its target value. Calling `sound.setVolume(0.5)` would
  fade over half a minute instead of taking effect immediately.
  Replaced with `0.01` (10 ms) — fast enough to feel instant, slow
  enough to avoid the audible click of a snapped value. Standard
  practice in `pixi-sound`, Howler, and other Web Audio libraries.
  Affects: `Sound.setVolume`, `Sound.setMuted`, `Sound` audio-context
  setup, and the equivalent paths on `Music` and `Video`. Bug was
  present since the initial commit; not caught by tests because the
  jsdom mock stubs `setTargetAtTime` as a no-op.

## [0.6.17] - 2026-05-02

Rewrites the debug overlay as a canvas-native, tree-shake-able module.
Replaces the DOM-based 0.6.15 implementation. Also adds a generic
per-frame application hook.

### Added

- **`Application.onFrame: Signal<[Time]>`** — generic per-frame hook
  fired between `sceneManager.update()` and `backend.flush()`. Useful
  for any external tool that wants per-frame ticks without writing a
  Scene (debug overlays, profilers, custom HUDs).
- **`@codexo/exojs/debug` subpath export** — DebugOverlay and friends
  now live behind a separate import path. Apps that don't import it
  pay zero bundle cost. The root `@codexo/exojs` no longer references
  any debug code.
- **Canvas-native `DebugOverlay`** — instantiate manually:
  ```ts
  import { DebugOverlay } from '@codexo/exojs/debug';
  const debug = new DebugOverlay(app);
  debug.layers.performance.visible = true; // or press F1
  ```
  Subscribes to `app.onFrame` for ticking, `inputManager.onKeyDown`
  for F1 binding, and `app.onResize` for screen-space view sync.
  Renders into its own screen-space view between scene render and
  backend flush.
- **`PerformanceLayer`** (V1's only layer) — FPS, frame-time
  sparkline, draw calls, node count, culled nodes. Top-left fixed
  position. Toggle via `F1` or `debug.layers.performance.visible`.
- **`DebugLayer` abstract base** — exported so future layer types
  (BoundingBoxes, HitTest, PointerStack) plug in cleanly. V1 ships
  only PerformanceLayer; more arrive in subsequent patches.

### Changed

- **`Application.debug` removed** — was added in 0.6.15. Apps that
  used `app.debug.show()` must migrate to `import { DebugOverlay }
from '@codexo/exojs/debug'` and instantiate manually. **Breaking
  change**, but the affected window is one day (0.6.15 → 0.6.17).

### Notes

- The new architecture decouples DebugOverlay from Application so
  the root bundle tree-shakes the debug code away when unused. This
  is the same pattern projects use for optional dev-tools modules.
- F1 binding is hardcoded for V1. Opt-out (`{ keybindings: false }`
  constructor option) and additional keybindings come with the
  next layers.
- F-keys only fire while the canvas has focus — engine convention,
  not a debug-specific quirk.

## [0.6.16] - 2026-05-02

Adds an opt-in spatial index for hit-testing and replaces the dead
`core/Quadtree` class with a generic `math/Quadtree<T>`.

### Added

- **`Quadtree<T>`** in `@/math/Quadtree` — generic spatial index with
  `insert(item)`, `queryPoint(x, y, results?)`, `queryRect(rect, results?)`,
  `clear()`, and `destroy()`. Items carry their `bounds: Rectangle` and
  arbitrary `payload: T` separately, so a single tree can index any
  spatial domain. The `results` array is reused across queries for
  zero-allocation hot paths.
- **`InteractionManager.useSpatialIndex: boolean`** (default `false`) —
  opt-in flag. When enabled, the manager rebuilds a quadtree of all
  visible interactive nodes once per `update()` tick and uses it for
  hit-testing instead of the recursive scene-tree walk. Z-order is
  preserved via insertion-order tags. Captured pointers (active drags)
  bypass the index — same as the recursive fallback.

### Changed

- **`core/Quadtree`** removed — was dead code, exposed publicly via the
  `core` barrel but never imported anywhere internally. The new
  `math/Quadtree<T>` covers the same conceptual ground with a cleaner
  API and broader applicability. **This is a breaking change for any
  external code that imported `Quadtree` from `@codexo/exojs`** and
  relied on the SceneNode-specialized `addSceneNode` /
  `getRelatedChildren` methods. Replacement: use `Quadtree<RenderNode>`
  from `@/math/Quadtree` with `insert({ bounds, payload })` and
  `queryPoint` / `queryRect`.

### Notes

- Default behavior is unchanged: `useSpatialIndex` is off, so the
  recursive walk remains the hit-test path. Turn it on for scenes
  with many interactive nodes — the per-frame rebuild + log-time
  query pays off when the linear walk becomes a bottleneck.
- Per-frame rebuild is intentional in v1. Smarter invalidation
  (rebuild only when the scene tree mutates) is a follow-up.
- The new tree does not redistribute items already-stored in a parent
  when subdivision happens — fine for the rebuild-each-frame model
  since items don't accumulate across frames. If item-stable trees
  become a use case later, redistribution is ~20 LOC to add.

## [0.6.15] - 2026-05-02

Adds a built-in debug HUD for runtime stats. Opt-in HTML overlay that
shows FPS, frame time, draw calls, node count, active pointers, and
the currently hovered interactive node — handy during development,
zero cost when not shown.

### Added

- **`Application.debug`** — auto-instantiated `DebugOverlay` instance.
  DOM is created lazily on first `show()`, so the panel costs nothing
  until opt-in. Position-fixed over the canvas, recomputed each frame
  from `canvas.getBoundingClientRect()` so it tracks if the canvas
  moves.
- **`DebugOverlay.show() / hide() / toggle()`** — visibility control.
  `show()` returns `this` for chaining. Bind to a key in your code if
  you want a hotkey toggle.
- **Stats displayed**: FPS (60-sample rolling average), frame time
  (ms), draw calls, culled nodes, total scene-tree node count, active
  pointers, hovered node class + cursor coords.
- **`InteractionManager.getHoveredNode(pointerId?)`** — returns the
  RenderNode currently hovered by the given pointer (or the first one
  in iteration order when omitted). Used by the debug panel; also
  useful for custom HUDs.

### Notes

- The overlay is a styled `<div>` appended to `document.body`. It uses
  `pointer-events: none` so clicks pass through to the canvas.
- No keyboard shortcut is wired up — bind `app.debug.toggle()` to
  whatever key you want.
- Hit-test box visualization is not in this release — coming when
  the spatial-index work lands.

## [0.6.14] - 2026-05-02

Reshapes the interaction system around a per-frame tick and adds an
opt-in drag-and-drop helper. The public per-node signal API from 0.6.13
is unchanged; only event _cadence_ and a new `draggable` flag.

### Added

- **`RenderNode.draggable: boolean`** (default `false`) — when set on
  an interactive node, a `pointerdown` over the node starts a drag:
  the framework auto-positions the node by tracking pointer movement
  while preserving the grab offset, and routes all subsequent pointer
  events for that pointer ID to the dragged node regardless of where
  the pointer is. Drag bypasses hit-testing until release.
- **Three drag signals on `RenderNode`**: `onDragStart`, `onDrag`,
  `onDragEnd` — all `Signal<[InteractionEvent]>`. Drag events use new
  event types `'dragstart' | 'drag' | 'dragend'` and dispatch directly
  on the node (no bubble — parent containers don't receive child drag
  events).
- **`InteractionManager.update()`** — public per-frame tick called
  automatically from `Application.update()` between `inputManager.update()`
  and `tweens.update()`. Drains a per-pointer queue filled by signal
  handlers; no-op when nothing happened that frame.

### Changed

- **InteractionManager moved from event-driven to tick-driven.**
  Signal handlers now only enqueue flags into a per-pointer bitfield
  and set a dirty flag; the actual hit-test + dispatch happens once
  per frame in `update()`. Same observable behavior, but decoupled
  from `InputManager` signal cadence — paves the way for spatial-index
  integration.

### Notes

- **Drag uses native `setPointerCapture`** so movement keeps tracking
  even when the pointer leaves canvas bounds. `pointercancel` /
  `pointerleave` during a drag fires `onDragEnd` (no separate
  cancellation flag in v1; check the event type if needed).
- **Drag offset is in canvas-space.** Nodes whose parent containers
  have non-identity transforms may feel off — v1 assumes top-level
  draggable elements (UI panels, inventory items). True
  parent-aware drag is a follow-up.
- **`pointerover` / `pointerout` are suppressed during a drag** —
  the dragged node stays "hovered" by definition.

## [0.6.13] - 2026-05-02

Adds object-level pointer events. Scene-graph nodes are now first-class
event targets — opt in with `node.interactive = true` and listen on
per-node signals. Pure addition; existing global pointer signals on
`InputManager` are unchanged.

### Added

- **`RenderNode.interactive: boolean`** (default `false`) — opt-in flag
  enabling hit-testing for the node. Hit-test reuses the existing
  `RenderNode.contains(x, y)` (AABB in world space).
- **`RenderNode.cursor: string | null`** (default `null`) — CSS cursor
  string applied to `canvas.style.cursor` while the pointer is over the
  node. Walks up the ancestor chain; first non-null wins.
- **Six per-node signals**: `onPointerDown`, `onPointerUp`,
  `onPointerMove`, `onPointerOver`, `onPointerOut`, `onPointerTap` —
  all `Signal<[InteractionEvent]>`.
- **`InteractionEvent`** — `type`, `target` (the originally-hit node,
  stable across bubble), `currentTarget` (changes per bubble step),
  `pointer`, `worldX`, `worldY`, `stopPropagation()`,
  `propagationStopped`.
- **`InteractionManager`** — wired automatically as
  `Application.interaction`. Subscribes to existing `InputManager`
  signals (no extra DOM listeners), hit-tests the active scene's root
  in reverse z-order, dispatches with bubble propagation, and updates
  the canvas cursor.

### Notes

- **Bubble-only, no capture phase.** Bubble walks `parentNode` and
  stops at the first non-interactive ancestor — parents must opt in
  to receive bubbled events. `event.stopPropagation()` halts the walk.
- **Touch has no hover phase.** `pointerover` / `pointerout` for touch
  fire only at down/up boundaries (a finger doesn't exist on the
  surface between presses). Don't rely on hover effects for touch UX.
- **AABB hit-test only in v1.** Precise (polygon / alpha) hit-testing
  is deferred. Override `contains(x, y)` for custom shapes.
- **Cursor is CSS-only.** For animated or texture-based custom cursors,
  set `canvas.style.cursor = 'none'` and render a sprite that follows
  pointer position. CSS gives OS-level latency and survives game-loop
  stutter; engine-rendered cursors don't.

## [0.6.12] - 2026-05-02

Adds swept (continuous) collision detection. Pure-math addition —
prevents fast-moving shapes from tunneling through stationary
colliders during a single frame's update.

### Added

- **`sweepRectangle(moving, deltaX, deltaY, target)`** — swept AABB
  vs AABB via the slab method. Returns `SweptHit | null` with time
  of impact `t ∈ [0..1]`, contact position `(x, y)`, and surface
  normal `(normalX, normalY)`. Handles already-overlapping case
  (returns `t = 0` with deepest-penetration axis as normal).
- **`sweepCircleVsCircle(moving, deltaX, deltaY, target)`** —
  closed-form quadratic solution.
- **`sweepCircleVsRectangle(moving, deltaX, deltaY, target)`** —
  v1 uses the simple expanded-AABB fallback (rectangle expanded
  by circle radius, treated as AABB swept against zero-sized
  moving circle). Over-collides slightly at corners — true
  Minkowski corner rounding is V2.
- **`sweepRectangleAgainst(moving, dx, dy, targets)`** /
  **`sweepCircleAgainst(moving, dx, dy, targets)`** — earliest
  hit against an array of static colliders. Broad-phase swept-AABB
  early-out per target.
- **`substepSweep(fromX, fromY, deltaX, deltaY, maxStepSize)`** —
  generator that yields `(x, y, t)` snapshots along a movement
  vector at fixed intervals. Use this for arbitrary shape pairs
  that lack a closed-form swept test: iterate, place shape at
  each snapshot, run discrete intersection.
- **`SweptHit` interface** exported.

### Notes

- Pure math only — no Scene / RenderNode / Physics integration. User
  code calls these in their game's update step.
- v1 covers the common cases (AABB + Circle). Polygon-vs-anything
  swept tests are V2 (use `substepSweep` as a fallback for now).
- Returns the hit; does NOT compute response. Sliding / bouncing /
  velocity adjustment is the caller's responsibility.

## [0.6.11] - 2026-05-02

Adds a fluent-builder Tween / Animation system. Pure addition — no
existing surface changes shape.

### Added

- **`Tween` class.** Fluent-builder API for animating numeric
  properties on any target object:

  ```ts
  app.tweens
    .create(sprite)
    .to({ x: 100, alpha: 0.5 }, 1.0) // 1 second
    .easing(Ease.cubicOut)
    .delay(0.2)
    .onComplete(() => console.log('done'))
    .start();
  ```

  Lifecycle: `Idle → Active → Complete | Stopped` (with
  `Paused` as an intermediate). Supports `delay()`, `repeat(N)`
  with `repeat(-1)` for infinite, `yoyo()` to reverse on each
  repeat, `chain(next)` to start another tween on completion,
  and the standard `pause()` / `resume()` / `stop()` controls.
  Lifecycle callbacks: `onStart` (after delay, on first
  interpolation), `onUpdate` (per frame), `onRepeat` (cycle
  boundaries), `onComplete` (final cycle ends naturally).
  `stop()` does NOT fire `onComplete`.

- **`TweenManager` class.** Owns active tweens and ticks them
  from `Application.update()`. Use `app.tweens.create(target)` to
  spawn-and-register a tween in one call; `app.tweens.add(tween)`
  for stand-alone constructions; `manager.update(dt)` /
  `manager.clear()` / `manager.destroy()` for lifecycle. Tweens
  self-remove on natural completion or `stop()`.
- **`Ease` namespace.** Robert Penner's standard library, 31
  functions: `linear`, `quad{In,Out,InOut}`, `cubic{...}`,
  `quart{...}`, `quint{...}`, `sine{...}`, `expo{...}`,
  `circ{...}`, `back{...}`, `bounce{...}`, `elastic{...}`. Each
  returns 0 at `t=0` and 1 at `t=1`. Use `Ease.cubicOut` (etc.) as
  the argument to `.easing()`.
- **`Application.tweens: TweenManager`.** Pre-instantiated on
  every Application; ticked automatically each frame between
  `inputManager.update()` and `sceneManager.update()`. So
  tween-driven sprite positions are visible during the same
  frame's render.
- **Types: `EasingFunction`, `TweenLifecycleCallback`,
  `TweenUpdateCallback`, `TweenState`** — all exported.

### Notes

- v1 supports **shallow numeric properties only**. Tweening
  `{ x: 100 }` works; tweening `{ position: someVector }` does
  not (use `{ x, y }` instead). Vector / Color / Matrix
  interpolators are deferred to v2.
- Non-numeric target properties at start time emit a
  `console.warn` and are skipped; they don't throw.
- Lazy snapshot of start values: `to()` records the END values;
  the START values are captured on the FIRST `update()` after
  `start()` (after any `delay`). Mutate the target between
  `to()` and `start()` and the snapshot is correct.
- `chain()` only fires on natural completion. `stop()` does
  not start chained tweens.

## [0.6.10] - 2026-05-02

ExoJS now ships with **zero runtime dependencies**. The single
remaining dependency (`earcut` — used for polygon triangulation
in `Graphics.drawPolygon` / `drawStar`) was replaced with an
in-house ear-clipping implementation.

### Changed

- **Polygon triangulation is now in-house.** New
  `src/math/triangulate.ts` (~205 LOC) implements ear-clipping for
  simple 2D polygons (no holes — the only mode `buildPolygon` ever
  used). The function is module-internal; `buildPolygon` is the
  sole consumer and its public behavior is unchanged.
- **`buildPolygon` output is identical in shape to the prior
  earcut output.** Triangle counts, winding, and area coverage
  match. Index ordering may differ (two valid triangulations of
  the same polygon are equally correct), but visual output is the
  same. All existing `buildPolygon` / `buildStar` / `Graphics`
  tests pass without modification.

### Removed

- **`earcut` runtime dependency** — fully removed from
  `package.json`. Library `dependencies` block is now empty.
- **`@types/earcut`** removed from `devDependencies`.
- **`external: ['earcut']`** entry removed from
  `rollup.config.ts`'s `modules` config block.

### Notes

- After this change, `npm install @codexo/exojs` installs exactly
  one package (the library itself). No transitive dependencies.
- Internal triangulation handles degenerate / collinear input
  gracefully — emits whatever ears were found and returns; never
  throws or hangs.
- 11 new unit tests for `triangulate` cover triangles, convex
  quads (CW + CCW input), L-shapes, stars, and degenerate inputs.

## [0.6.9] - 2026-05-02

> **Heads-up — breaking change despite the patch number.** `Text`'s
> internal architecture changed completely: glyph-quad meshing
> against a runtime atlas instead of canvas2d-rasterize-as-Sprite.
> The user-facing API for `text.text`, `text.style`, and standard
> Drawable transforms (`position`, `rotation`, `scale`, etc.) is
> unchanged, but `text.canvas`, `text.setCanvas`, `text.textureFrame`,
> `text.getWordWrappedText`, and the `Text instanceof Sprite` check
> are gone. Text is now `Text extends Container`, not Sprite.

GPU font glyphs (Pixi-style runtime cache). Replaces the prior
canvas-rasterize-the-whole-string-as-Sprite path with: rasterize
each glyph once into a shared atlas Texture, build a single Mesh
per Text whose quads sample the atlas. All Texts in the page share
one atlas — memory-efficient at scale, single drawcall per Text.

### Added

- **`DynamicGlyphAtlas`** — public class. Constructor takes
  `width = 1024, height = 1024`. Has `getGlyph(char, family, size,
weight, style) → GlyphInfo` (cached or rasterizes), `clear()` to
  reset, and `texture` for binding to a Mesh. Internal shelf
  bin-packing; throws on atlas-full (LRU eviction is V2).
- **`layoutText(text, style, atlas)`** — pure function. Returns
  `readonly GlyphPlacement[]` with one quad per visible glyph.
  Handles `\n` line breaks and `align: 'left' | 'center' | 'right'`
  alignment per `style.align`. Empty text returns `[]`.
- **Types: `GlyphInfo`, `GlyphPlacement`, `GlyphKey`,
  `TextAlignment`** — all exported for users who want to compose
  their own atlas / layout pipelines.
- **TextStyle gets `fillColor: Color`** (defaults to white, used
  via mesh.tint after glyph rasterization), **`fontStyle: 'normal'
| 'italic'`**, and **`lineHeight: number`** (multiplied by
  fontSize for line spacing, defaults to 1.2). `align` field is
  now strongly typed as `TextAlignment`.

### Changed

- **`Text` extends `Container`** (was `Sprite`). It internally
  manages a single `Mesh` child whose vertices/uvs/indices are
  rebuilt on every `text` / `style` setter call. Empty string =
  no internal mesh (no children).
- **Glyphs always rasterize white**; `style.fillColor` becomes
  `mesh.tint`. Changing fillColor is cheap (mesh-tint update only,
  no atlas re-rasterization).

### Removed

- `Text.canvas` getter / setter, `Text.setCanvas(...)`,
  `Text.textureFrame`, `Text.updateTexture(...)`,
  `Text.getWordWrappedText(...)` — the old canvas2d path is gone.
  Word-wrapping is V2; for now use `\n` for explicit line breaks.

### Notes

- Atlas is a process-wide singleton via `getDefaultGlyphAtlas()`
  (internal helper, not a public function). All `Text` instances
  share one atlas. Tests can reset it via `atlas.clear()`.
- The atlas uses `OffscreenCanvas` when available, falls back to
  `document.createElement('canvas')` (works in jsdom / older
  browsers).
- First-render of a never-seen glyph costs one canvas2d round-trip
  - texture re-upload. Cached glyphs are zero-cost on subsequent
    renders.
- Per-character animation, MSDF rendering, word-wrap, BiDi, and
  text outlines / drop-shadows are all V2.

## [0.6.8] - 2026-05-02

> **Heads-up — breaking change despite the patch number.** Removes
> the optional Rapier physics integration in its entirety. Pre-1.0
> SemVer permits breaking changes within the 0.x.y line; we kept
> the minor digit unchanged because the integration was opt-in and
> usage outside the engine is presumed minimal.

### Removed

- **`createRapierPhysicsWorld` factory and the `RapierPhysicsWorld`
  / `RapierPhysicsBinding` classes.** Plus the entire associated
  type surface (`PhysicsBodyOptions`, `PhysicsBodyType`,
  `PhysicsBoxShape`, `PhysicsCircleShape`, `PhysicsColliderShape`,
  `PhysicsCollisionFilter`, `PhysicsSyncMode`, `RapierModuleLoader`,
  `RapierPhysicsDebugDrawOptions`, `RapierPhysicsEvent`,
  `RapierPhysicsWorldOptions`).
- **`@dimforge/rapier2d-compat` peerDependency.** Removed from
  `package.json` along with the `peerDependenciesMeta` entry that
  marked it optional.
- **README's "Optional Rapier Physics" section** and the
  feature-list bullets that mentioned it.
- **`src/physics/`** and **`test/physics/`** directories deleted.

### Migration

Apps that depended on `createRapierPhysicsWorld` need to integrate
Rapier (or any other physics library) directly in their own code
without library involvement. The adapter was always intentionally
narrow — it bound Rapier bodies to scene nodes from the outside,
no rendering / application / core scene code referenced physics.
Removing it is therefore mechanical for downstream consumers:

```ts
// Before (≤ 0.6.7)
import { createRapierPhysicsWorld } from '@codexo/exojs';
const physics = await createRapierPhysicsWorld({ gravityY: 9.81 });

// After (0.6.8+) — pull Rapier directly:
import RAPIER from '@dimforge/rapier2d-compat';
await RAPIER.init();
const physics = new RAPIER.World({ x: 0, y: 9.81 });
// Sync bodies to your scene-node positions in your app's update loop.
```

The motivation: ExoJS doesn't want to be a thin wrapper around
Rapier's API, and keeping the integration around tied the library
to a specific physics library forever. Removing it cleans the
boundary — ExoJS is rendering + scene + input; physics is the
user's choice.

## [0.6.7] - 2026-05-02

Touch / multi-touch / pointer support, fully unified — no separate
Mouse or Touch class. All single-pointer input (mouse, touch, pen)
goes through the existing `Pointer` class; multi-touch is just
"multiple Pointers, each in its own slot". The `ChannelOffset.Pointers`
block (256 slots, previously reserved but unused) is now populated
with state for up to 16 simultaneous pointers — 16 channels per
slot, 16 × 16 = 256 exact fit.

### Added

- **Per-pointer channel-buffer state.** Each active pointer fills 16
  channels in its slot: `Active`, `X`, `Y`, `Pressure`, `Width`,
  `Height`, `Twist`, `TiltX`, `TiltY`, `Left`, `Right`, `Middle`,
  `IsMouse`, `IsTouch`, `IsPen`, `IsPrimary`. Coordinates and
  contact-area are normalized to [0..1] against the canvas; tilt
  is mapped from [-90..90°] to [0..1].
- **`Pointer` namespace export** with channel-offset constants:
  - Primary-pointer convenience: `Pointer.Active`, `Pointer.X`,
    `Pointer.Y`, `Pointer.Pressure`, `Pointer.Left`, `Pointer.IsTouch`,
    etc. — these mirror slot 0.
  - Per-slot multi-pointer access: `Pointer.Slot0Active`,
    `Pointer.Slot0X`, ..., `Pointer.Slot15Y`. Used for pinch / multi-
    touch bindings ("both Slot0 and Slot1 active and IsTouch").
  - Other per-slot channels are reachable via arithmetic
    (`Pointer.X + slotIndex * pointerSlotSize + channelOffset`).
- **Slot allocation.** Up to `maxPointers = 16` simultaneous
  pointers. The 17th is silently dropped. Slots are reused on
  pointer release in deterministic order (lowest free slot first),
  so the primary pointer is reliably slot 0 in single-pointer
  scenarios.
- **`InputManager.onPinch / onRotate / onLongPress`** gesture
  signals. Pinch and rotate fire when at least two `isTouch=true`
  pointers move simultaneously; long-press fires when a pointer
  has been held for ≥ 500 ms without exceeding
  `pointerDistanceThreshold` movement. The dispatcher is an
  internal `GestureRecognizer` class — not part of the public API.
- **`maxPointers` and `pointerSlotSize`** constants exported from
  the input module for callers that want to compute slot offsets.
- **`canvas.style.touchAction = 'none'`** is set automatically by
  `InputManager` so browser-default gestures (zoom, pan, double-tap
  zoom, swipe-to-go-back) don't interfere with the game's own input
  handling.

### Internal / pre-existing fix

- `Pointer` constructor now takes `channels: Float32Array` and
  `slotIndex: number` (in addition to `event` and `canvas`) so it
  can write its slice of the channel buffer. Constructed only by
  `InputManager`; no documented or expected user-facing
  constructor calls. Mentioned for completeness.

## [0.6.6] - 2026-05-02

Pure bug-fix / hardening of the InputManager's event flow. No public
API changes.

### Changed

- **Keyboard events are now gated on canvas focus.** Previously,
  `keydown` / `keyup` registered into the channel buffer regardless of
  whether the canvas was the active element. Typing into an `<input>`
  field next to the canvas would silently drive game state. The new
  behavior matches every other 2D engine: keys only register while the
  canvas owns focus.
- **Handled events no longer bubble.** Keyboard, wheel, and pointer
  down/up events that the InputManager consumes now call
  `stopImmediatePropagation` (via the existing `stopEvent` helper)
  alongside `preventDefault`. Stops the host page from double-handling
  (e.g., page-scroll on Space when a game uses Space for jump, modal
  dismissal on canvas click).
- **Keyboard channels are released on blur.** When the canvas or
  window loses focus, all currently-held keyboard channels are
  forced back to zero and `onKeyUp` fires for each. Previously, a
  user who alt-tabbed mid-W-press would have W register as held
  until they manually released while focus was back — visible as
  "stuck movement" on focus return.

### Notes

- Pointer move/over/leave/cancel are passive listeners and were
  intentionally left untouched. Stopping propagation on every
  pointermove would add per-event overhead with marginal benefit.
- Wheel events: the previous implementation already preventDefault'd
  when focused but did not stopPropagation. Now both happen, and the
  channel doesn't fire at all when canvas isn't focused.

## [0.6.5] - 2026-05-02

> **Heads-up — breaking change despite the patch number.** Removes
> `DrawableShape`, `Geometry`, `CircleGeometry`, and the
> `WebGl2PrimitiveRenderer` / `WebGpuPrimitiveRenderer` classes. Pre-1.0
> SemVer permits breaking changes within the 0.x.y line; we kept the
> minor digit unchanged because direct usage of those classes outside
> the engine is unlikely (the public `Graphics` API is unchanged).

Collapses the legacy primitive-rendering stack into the existing `Mesh`
primitive. Net effect: ~1100 LOC removed across two files of
backend-specific primitive renderers and three legacy data classes,
one unified rendering path for everything triangle-shaped.

### Breaking

- **`DrawableShape` removed.** Internal Graphics children are now
  `Mesh` instances. If you constructed `DrawableShape` directly,
  switch to `new Mesh({ vertices, indices, ... })` and assign the
  fill color via `mesh.tint = color`. See migration below.
- **`Geometry` and `CircleGeometry` classes removed.** They were
  only ever consumed by `DrawableShape` and the (now-gone) primitive
  renderers. The geometry-builder helpers in `src/math/geometry`
  (`buildLine`, `buildPath`, `buildCircle`, `buildEllipse`,
  `buildRectangle`, `buildPolygon`, `buildStar`) now return a
  `MeshGeometryData` plain object — `{ vertices: Float32Array,
indices: Uint16Array, points: Array<number> }` — directly suitable
  for `new Mesh({ ... })`.
- **`WebGl2PrimitiveRenderer` and `WebGpuPrimitiveRenderer` removed.**
  Their work moved entirely into the existing `*MeshRenderer`s. Both
  backends now register only `Sprite`, `Mesh`, and `ParticleSystem`
  renderers.
- **`primitiveRendererBatchSize` ApplicationOptions removed.** The
  field was wired only into the deleted PrimitiveRenderer; no
  replacement.
- **`Graphics.getChildAt(index)` return type narrows from
  `DrawableShape` to `Mesh`.** Children of a `Graphics` are still
  walked the same way; only the type narrows.
- **`buildX(...)` geometry-builder return type changes.** Functions
  previously returned a `Geometry` instance; now return
  `MeshGeometryData`. The `vertices` and `indices` shift from
  `Array<number>` / `Array<number>` to typed arrays.
- **`Lines`, `LineStrip`, `LineLoop`, `Points`, `TriangleFan`,
  `TriangleStrip` draw modes are no longer renderable** through the
  public stack. The `RenderingPrimitives` enum is still exported but
  is now used only internally by SpriteRenderer / ParticleRenderer /
  MeshRenderer / VertexArrayObject (which all draw triangle-list or
  triangle-strip).

### Migration

```ts
// Before (0.6.4)
import { DrawableShape, Geometry, RenderingPrimitives, Color } from '@codexo/exojs';

const shape = new DrawableShape(new Geometry({ vertices: [0, 0, 100, 0, 50, 100], indices: [0, 1, 2] }), Color.red, RenderingPrimitives.Triangles);

// After (0.6.5)
import { Mesh, Color } from '@codexo/exojs';

const mesh = new Mesh({
  vertices: new Float32Array([0, 0, 100, 0, 50, 100]),
  indices: new Uint16Array([0, 1, 2]),
});
mesh.tint = Color.red;
```

`Graphics`'s public surface is unchanged — `drawCircle`, `drawRectangle`,
`drawLine`, `drawPath`, `drawPolygon`, `drawEllipse`, `drawArc`,
`drawStar`, `lineTo`, `moveTo`, `bezierCurveTo`, `quadraticCurveTo`,
`arcTo`, `clear`, `fillColor`, `lineColor`, `lineWidth`, `currentPoint`
all behave identically.

### Internals

- All geometry builders now produce triangle-list output. Previously
  most produced TriangleStrip with degenerate-triangle bridging (the
  duplicated-first-and-last-index pattern); that hack is gone.
- `Graphics.drawX` methods now construct `Mesh` children with
  `mesh.tint` carrying the fill/line color.
- `SceneManager`'s internal `TransitionOverlay` switched from
  `DrawableShape` to `Mesh`; quad now indexed `[0,1,2, 1,3,2]`.

## [0.6.4] - 2026-05-02

> **Heads-up — breaking change despite the patch number.** Reshapes
> the capabilities API one version after it was introduced. Pre-1.0
> SemVer permits breaking changes within the 0.x.y line; we kept the
> minor digit unchanged because the previous shape only existed for
> a single release (0.6.3) and almost no one will have pinned to it.

0.6.3 shipped a sync-only `capabilities` object plus an `isSupported`
helper; both are gone. The replacement is a `Capabilities` class with
a lazy-cached `static get ready` Promise — async-aware (real WebGPU
adapter check, not just API surface), flat-property, OOP-flavored to
match the rest of ExoJS.

### Breaking

- **`capabilities` (lowercase const) and `isSupported` are removed.**
  Replace with `await Capabilities.ready`. Properties on the resolved
  instance carry the same information at richer fidelity:
  - `capabilities.touch` (`boolean`) → `caps.touch` (`boolean`) plus
    new `caps.maxTouchPoints` (`number`).
  - `capabilities.webgpu` (`boolean`, API-surface only) →
    `caps.webgpu` (`boolean`, same API-surface meaning) plus new
    `caps.webgpuAdapter` (`GPUAdapter | null`, the actual adapter
    request result), `caps.webgpuVendor`, `caps.webgpuArchitecture`.
  - `capabilities.audio` (`boolean`) → `caps.audio` (`boolean`).
  - All other booleans (`pointer`, `keyboard`, `gamepad`,
    `fullscreen`, `vibration`, `offscreenCanvas`, `webWorkers`,
    `devicePixelRatio`, `webgl2`) carry over with identical names.
- **`CapabilityName` type is removed.** It existed only to type
  `isSupported`'s parameter; with the function gone the union has no
  consumer.

### Added

- **`Capabilities` class** with lazy-cached static `ready` Promise.
  First read fires the probes (sync ones immediate, the WebGPU
  adapter check async); every subsequent read returns the same
  Promise. The resolved instance is frozen.
- **`Application.capabilities`** accessor returns the same instance
  after `await app.start(...)` resolves; reading before start throws.
  Application's start now overlaps capability detection with backend
  init via `Promise.all`-style parallelism — no extra startup
  latency.
- **Real WebGPU adapter check** as part of detection: `webgpuAdapter`
  is non-null only if `navigator.gpu.requestAdapter()` succeeded.
  Solves the "API surface present but adapter not available" false
  positive that the 0.6.3 sync `capabilities.webgpu` couldn't
  distinguish.

### Migration

```ts
// Before (0.6.3)
import { capabilities, isSupported } from '@codexo/exojs';
if (capabilities.webgpu) startWebGpu(); // false positives possible
if (isSupported('touch')) showTouchUi();

// After (0.6.4)
import { Capabilities } from '@codexo/exojs';
const caps = await Capabilities.ready;
if (caps.webgpuAdapter) startWebGpu(); // strict adapter check
if (caps.touch) showTouchUi();

// Or via Application after start:
await app.start(scene);
if (app.capabilities.touch) showTouchUi();
```

## [0.6.3] - 2026-05-02

Adds the `capabilities` feature-detection API. Pure addition — no
existing surface changes shape.

### Added

- **`capabilities` and `isSupported`.** A frozen
  `Readonly<Record<CapabilityName, boolean>>` evaluated once at
  module load, plus a typed `isSupported(name)` lookup. Initial
  probes: `webgl2`, `webgpu`, `audio`, `pointer`, `touch`, `gamepad`,
  `keyboard`, `fullscreen`, `vibration`, `offscreenCanvas`. All
  probes are synchronous; for "is the WebGPU adapter actually
  available" the answer remains async and lives in `Application`'s
  backend selection. `Capabilities` and `CapabilityName` types are
  also exported.

## [0.6.2] - 2026-05-02

Adds the `Mesh` primitive — the first new public Drawable since the
0.6.0 cleanup. PATCH bump because the only change is additive: a new
class plus its two backend renderers; nothing existing changes shape.

### Added

- **`Mesh` Drawable.** Arbitrary 2D triangle-mesh primitive sitting
  alongside `Sprite` in the Drawable hierarchy. Construction takes a
  `MeshOptions` object with required `vertices` (flat (x,y) pairs) and
  optional `indices`, `uvs`, `colors` (packed RGBA8 u32 per vertex),
  and `texture`. Mesh data is immutable post-construction, but the
  underlying typed arrays may be mutated in place — call
  `mesh.recomputeLocalBounds()` afterwards to keep culling correct.
  Validation is enforced at construction (mismatched array lengths,
  out-of-range indices, non-multiple-of-3 vertex/index counts all
  throw).
- **`WebGl2MeshRenderer`.** Single-drawcall-per-mesh path on WebGL2.
  Vertex layout is 20 bytes (pos f32x2 + uv f32x2 + color u8x4-norm).
  Texture is bound to slot 0; meshes without an explicit texture
  resolve to `Texture.white` so the fragment shader stays branchless.
- **`WebGpuMeshRenderer`.** Deferred batched-pass path on WebGPU. CPU
  bakes (view × globalTransform) into vertex positions so the WGSL is
  uniform-free except for a per-mesh dynamic-offset tint+flags slot.
  Pipelines are created per (blendMode × format) and pre-warmed via
  `prewarmPipelines` during backend init. Texture bind groups are
  cached per Texture/RenderTexture instance.
- **Three live examples** under `examples/public/examples/rendering/`:
  `mesh-triangle.js` (untextured, vertex-colored), `mesh-textured-quad.js`
  (textured quad equivalent to a Sprite, hand-built from a Mesh), and
  `mesh-deformed-grid.js` (16×16 grid whose vertex positions wave
  each frame — demonstrates the deformation use case Sprite can't
  handle).

## [0.6.1] - 2026-05-02

Playground-only release. Library code is unchanged from 0.6.0; the
npm tarball ships byte-for-byte the same `dist/` output. The version
bump exists so the published changelog and the playground's release
catalog stay in sync.

### Changed

- **Playground version selector now reads GitHub Releases at runtime.**
  The dropdown was previously fed by a committed `versions.json` plus
  per-version snapshot directories under
  `examples/public/examples/versions/<id>/` and
  `examples/public/vendor/exojs/<id>/`. Both are gone. The dropdown
  now fetches from the GitHub Releases API
  (`api.github.com/repos/Exoridus/ExoJS/releases`); the special
  "current" entry continues to load locally-vendored sources for the
  build-time HEAD. Example sources for any released version load
  from `raw.githubusercontent.com/Exoridus/ExoJS/v<id>/...` and the
  library bundle loads from `cdn.jsdelivr.net/npm/@codexo/exojs@<id>`.
  Versions appear in the dropdown automatically once a tag is
  published — no bookkeeping commit is needed any more.

### Removed

- **Versioned-snapshot scaffolding in the playground.** The
  `examples/public/examples/versions/` snapshot tree, the
  per-version `examples/public/vendor/exojs/<id>/` mirrors, and
  `examples/public/examples/versions.json` are all gone, along with
  the `phase2-bundle.smoke.test.mjs` smoke test that policed their
  byte-identical layout. The `versions.json` shape test in
  `phase1-bundle.smoke.test.mjs` is also gone. `sync-exo-vendor.ts`
  no longer mirrors the flat vendor into a versioned subdirectory.

## [0.6.0] - 2026-05-02

A large pre-1.0 cleanup release. Two intentional API breaks (Backend
rename, Scene class-only), a full GPU-instancing pass across sprite
and particle renderers on both backends, and a slimmer npm package
shape. All on a single 0.x minor since the project is still pre-1.0
and breaks freely between minors.

### Breaking

- **`Runtime` types renamed to `Backend`; render-manager classes
  collapse into the same name.** `SceneRenderRuntime` →
  `RenderBackend`. The split `WebGl2RendererRuntime` /
  `WebGpuRendererRuntime` interfaces are gone — the concrete classes
  are the public type. `WebGl2RenderManager` → `WebGl2Backend`,
  `WebGpuRenderManager` → `WebGpuBackend`. `Application.renderManager`
  → `Application.backend`. Internal field/parameter names follow
  (`runtime` → `backend`, `_runtime` → `_backend`, `getRuntime()` →
  `getBackend()`). `WebGl2ShaderRuntime` → `WebGl2ShaderProgram` (the
  type stores a `WebGLProgram` plus its bound state — the new name
  reflects that). `WebGl2RenderBufferRuntime` and
  `WebGl2VertexArrayObjectRuntime` keep their names — they describe
  per-resource lifecycle, not the render backend.
- **`Scene` is class-only; the plain-object definition constructor is
  gone.** `new Scene({ update() { ... } })` no longer works. Subclass
  to define a scene — `class GameScene extends Scene { override
update(...) { ... } }` for named scenes, `new class extends Scene
{ ... }` for one-offs. The `SceneData` interface and
  `SceneInstance<T>` type alias are removed (they only existed to
  type the spread-into-`this` constructor). Internal Scene fields
  move from ECMAScript `#`-private to TS `protected _app/_root/
_stackMode/_inputMode` — subclasses can now reach internal state
  directly when they need to.
- **npm package shape simplified.** Dropped: `dist/exo.global.js` /
  `dist/exo.global.min.js` (legacy IIFE for `<script>` use) and
  `dist/exo.esm.min.js` (consumers minify on their side). What ships
  now: `dist/esm/` (per-module ESM tree, the canonical entry) and
  `dist/exo.esm.js` (single-file ESM bundle for direct module
  loading). `package.json#main`, `module`, `browser`, `exports` are
  unchanged in semantics — only the auxiliary artifacts go away.

### Performance

- **WebGL2 sprite renderer is now fully GPU-instanced.** Quad
  corners derive from `gl_VertexID` in the vertex shader; per-instance
  attributes carry `localBounds`, `transformAB`/`transformCD` (the 2D
  affine), `uvBounds`, packed RGBA8 tint, and packed slot/flags (56
  bytes per instance). The CPU per-frame cost is one bounded
  `writeBuffer` per batch; no per-vertex stream is uploaded.
  `drawArraysInstanced` over `TRIANGLE_STRIP` replaces the per-vertex
  `drawElements` path.
- **WebGPU sprite renderer matches the same instanced layout.** Uses
  `drawIndexed` over a static `[0,1,2,0,2,3]` index buffer with
  `triangle-list` topology (the index buffer keeps mock-frame
  bookkeeping deterministic — the on-screen result is the same as a
  triangle-strip).
- **Particle renderers fully instanced on both backends, with system
  data hoisted out of per-instance.** `localBounds`, `uvBounds`, and
  `systemTransform` are now uniforms (one upload per system per
  frame). Per-instance shrinks from 56 to 24 bytes (translation,
  scale, rotation, packed RGBA8 color). `WebGl2ParticleRenderer` no
  longer extends `AbstractWebGl2BatchedRenderer` — particles don't
  share batch infrastructure with sprites anymore.

### Removed

- `docs/` directory and the README's "Next Steps" link block. The
  prose docs were drifting out of sync with the code; the in-repo
  examples (`examples/README.md`) remain the supported reference.
- `SceneRenderRuntime`, `WebGl2RendererRuntime`, `WebGpuRendererRuntime`
  interfaces (collapsed into the renamed classes — see Breaking).
- `SceneData` interface, `SceneInstance<T>` type alias (no longer
  needed without the Scene definition-spread constructor).
- `WebGl2RenderManager`, `WebGpuRenderManager` class names (renamed
  to `*Backend` — see Breaking).
- `Sampler._premultiplyAlpha`, `Sampler._generateMipMap`,
  `Sampler._flipY` (write-only — texture pixel-store path consumes
  these directly from `SamplerOptions`, the GL sampler object only
  cares about scale and wrap modes).
- `AudioAnalyser._audioContext` (write-only — never read after
  setup).
- `WebGpuRenderManager._blendMode` (write-only — renderers consult
  `sprite.blendMode` directly; `setBlendMode` keeps its
  not-yet-implemented blend-mode validation).
- `@rollup/plugin-terser` devDependency (no minified bundle output
  any more).

### Migration

```ts
// Before (0.5.x)
class GameScene extends Scene {
  override draw(runtime: SceneRenderRuntime): void {
    this.root.render(runtime);
  }
}

const triangleRenderer = new CustomRenderer(app.renderManager);

if (app.renderManager instanceof WebGpuRenderManager) {
  /* ... */
}

// Plain-object scene
app.start(
  new Scene({
    update() {
      /* ... */
    },
  }),
);
```

```ts
// After (0.6.0)
class GameScene extends Scene {
  override draw(backend: RenderBackend): void {
    this.root.render(backend);
  }
}

const triangleRenderer = new CustomRenderer(app.backend);

if (app.backend instanceof WebGpuBackend) {
  /* ... */
}

// Anonymous-subclass scene (or named subclass)
app.start(
  new (class extends Scene {
    override update() {
      /* ... */
    }
  })(),
);
```

## [0.5.1] - 2026-04-28

Rendering-pipeline performance pass. No public API changes; all
optimisations are internal to the renderer subsystem.

### Changed

- **WebGL2 sprite batching is now multi-texture.** A single batch can
  bind up to eight textures (units 0..7); each vertex carries a uint
  texture-slot attribute and the fragment shader's per-slot if-chain
  selects the right sampler. Previously every texture change forced a
  flush, capping multi-atlas scenes at roughly one batch per texture.
  The vertex stride grows from 16 to 20 bytes (the new u32 slot at
  offset 16 is the only addition); position, packed UV, and packed
  RGBA8 tint are unchanged. Batches still flush on buffer-full,
  blend-mode change, and now slot exhaustion (more than eight
  textures in one batch).
- **WebGPU sprite vertex layout compacted from 28 to 24 bytes.** The
  per-vertex `premultiplyAlpha` flag and `textureSlot` index
  previously took one u32 attribute each; they are now packed into a
  single u32 with the slot in bits 0..7 and the flag in bit 8. The
  WGSL vertex shader unpacks via bit ops. 16 bytes saved per sprite.
- **Async-compile path now syncs the shader between buffer setup and
  attribute lookup.** The 0.5.0+slice-C deferral of attribute /
  uniform extraction from `initialize()` to first `sync()` broke
  connect-time `getAttribute()` callers under a real WebGL2 context
  (jest mocks didn't exercise that code path). Fixed in
  `AbstractWebGl2BatchedRenderer`, `WebGl2PrimitiveRenderer`, and
  `WebGl2MaskCompositor`. The driver still gets a parallel-compile
  window between `shader.connect()` and `shader.sync()` thanks to
  KHR_parallel_shader_compile; the eventual blocking status query is
  a no-op when compile already finished.

### Added

- **`WebGl2SpriteRenderer.prewarmPipelines` equivalent for WebGPU.**
  `WebGpuSpriteRenderer.prewarmPipelines(formats)` calls
  `createRenderPipelineAsync` for every BlendMode × format combo in
  parallel during render-manager init. The first draw of every common
  blend mode no longer blocks on synchronous pipeline creation.
  Renderers without a `prewarmPipelines` method continue to create
  pipelines lazily on first use; the pre-warm fallback gracefully
  no-ops when `createRenderPipelineAsync` isn't available (older
  browsers, headless test mocks).
- **`KHR_parallel_shader_compile` opt-in for WebGL2 shader compile.**
  When the extension is present (Chrome / Edge / Firefox by default,
  Safari since 17) the GL driver may compile shaders on a worker
  thread; status queries are deferred to the first `sync()` call so
  the main thread doesn't block on compile.
- **`ShaderPrimitives.UnsignedInt`, `UnsignedIntVec2..4`** with their
  byte-size and array-constructor mappings, so `getActiveAttrib` /
  `getActiveUniform` on a `uint` shader slot resolves correctly. The
  enum gains four members; the runtime export inventory is unchanged.
- **`WebGl2VertexArrayObject.addAttribute(..., integer)`** parameter
  routes integer-typed shader inputs (`uint`, `uvec`) to
  `vertexAttribIPointer` rather than `vertexAttribPointer`, so the
  shader receives the raw integer value instead of a coerced float.
- **`RendererRegistry.renderers()`** iterator exposes the registered
  renderers so backend managers can dispatch optional lifecycle hooks
  (such as the WebGPU pipeline pre-warm above) without per-renderer
  private-field reach-ins.

### Performance notes

- Sprite-heavy scenes with multiple atlases see a draw-call reduction
  proportional to atlas count (up to 8×) on WebGL2.
- WebGPU sprite vertex bandwidth is reduced 14% (16 bytes per sprite).
- First-frame stutter from JIT shader / pipeline compilation is
  largely eliminated when KHR_parallel_shader_compile (WebGL2) or
  `createRenderPipelineAsync` (WebGPU) is supported.

## [0.5.0] - 2026-04-28

Three focused breaking changes targeted at the first pre-1.0 minor: a hierarchy-semantics boundary slice (per `.workspace/reviews/opus-pre-1.0-architecture-review/09-b1-implementation-rfc.md`), a unified mask API with full multi-source support (per `.workspace/reviews/opus-pre-1.0-architecture-review/10-mask-api-decision.md`), and a Scene API simplification that collapses the static factory into the constructor. No aliases.

### Removed

- **`Transformable` class and `TransformableFlags` enum.** Inlined into `SceneNode`. `SceneNode` now owns its transform fields and accessors (`position`, `x`, `y`, `rotation`, `scale`, `origin`, `setPosition`, `setRotation`, `setScale`, `setOrigin`, `move`, `rotate`, `getTransform`, `updateTransform`, `flags`) directly. The public surface shrinks by two symbols. `Flags<T>` (the generic class) remains public.
- **`SceneNode.render(runtime)` no-op.** Render belongs to `RenderNode` and below; bare `SceneNode` no longer pretends to participate in the render pass.
- **`Scene.create(definition)` static factory.** Replaced by a typed constructor overload — see Changed below.

### Changed

- **`RenderNode.render(runtime)` is now `abstract`.** All concrete subclasses (`Drawable`, `Container`, `Graphics`, `Sprite`, `AnimatedSprite`, `Text`, `Video`, `ParticleSystem`, `DrawableShape`) already implement it. The abstract declaration removes the SceneNode-render lie.
- **`RenderNode.mask` is now the unified visual masking API**, accepting any `MaskSource = Rectangle | Texture | RenderTexture | RenderNode | null`. The behavior depends on the source:
  - `Rectangle` — fast axis-aligned scissor clip (O(1) GPU state). The most common case for UI panels and viewport regions.
  - `Texture` / `RenderTexture` — uses the texture's alpha channel as the mask, stretched to fit the masked node's local bounds. The texture has no transform of its own; for transform/scale/rotation control over the mask source, use a `Sprite(texture)` instead.
  - `RenderNode` (`Sprite`, `Graphics`, `Container`, etc.) — the node's full visual output (with its own transform, filters, cacheAsBitmap) is rendered into an intermediate render texture and used as the alpha mask. Bare `SceneNode` instances are rejected at compile time because they are structural-only.
  - `null` — no mask.

  Setting `node.mask = node` (self-mask) throws at runtime.

- **`SceneRenderRuntime` mask primitives renamed** to match the new vocabulary:
  - `pushMask(maskBounds)` / `popMask()` → `pushScissorRect(bounds)` / `popScissorRect()` (lower-level scissor primitive used internally by the `Rectangle` mask path).
  - New `composeWithAlphaMask(content, mask, x, y, width, height, blendMode)` — used internally by the Texture/RenderTexture/RenderNode mask paths.
  - Backend implementations: `WebGl2MaskCompositor` (new) and `WebGpuMaskCompositor` (new) implement the alpha-compose pipeline. Each owns its own shader/pipeline, lazily initialized on first use, disconnected on manager destroy. Pipelines are cached per (target format, blend mode) on the WebGPU side.
- **`Container._children` narrowed to `Array<RenderNode>`.** `addChild`, `addChildAt`, `removeChild`, `swapChildren`, `getChildIndex`, `setChildIndex`, `getChildAt`, and `Scene.addChild`/`removeChild` now require `RenderNode` instances. Bare `SceneNode` instances cannot be added to a container at compile time. (Previous behavior added them as no-op render nodes; observable behavior was unchanged for any code that already added Drawable/Container/Graphics/Sprite/etc.)
- **`Scene` is now generic and constructable with an optional typed `SceneData` definition.** `class Scene<T extends SceneData = SceneData>` — `new Scene()` produces an empty scene; `new Scene({ update() { ... }, draw() { ... } })` accepts a typed definition object whose method bodies see `this` as `Scene<T> & T` via `ThisType<>`. `class extends Scene` is unchanged and remains the recommended path for stateful scenes — TypeScript only infers properties declared inside the definition object, so `this._foo = ...` assignments inside method bodies are still invisible to the type system without pre-declaration. The existing `SceneInstance<T>` type alias keeps its meaning (`Scene<T> & T`) and is still re-exported from the package root.

### Added

- **`MaskSource` type alias** is exported from the package root: `Rectangle | Texture | RenderTexture | RenderNode | null`. This is the public type for `RenderNode.mask`.
- **Root export runtime snapshot gate** (`test/core/root-index-snapshot.test.ts`). Captures every runtime-visible export name from `src/index.ts` and compares against a committed Jest snapshot. CI fails on any unintentional addition or removal.
- **Root export type-level inventory** (`test/core/root-index-type-inventory.test.ts`). Enumerates all exported symbols — including interfaces and type aliases erased at runtime — with their kind annotations.
- **RenderNode/SceneNode contract tests** (`test/rendering/render-node.test.ts`). Pin down the `SceneNode` is structural-only / `RenderNode.render` is abstract / `Container.addChild` rejects non-`RenderNode` contracts.
- **MaskSource union tests** (`test/rendering/mask-source.test.ts`). 12 tests covering: Rectangle scissor routing, nested rectangles, zero-size and null masks; Texture / RenderTexture / Sprite / Graphics / Container as alpha-mask sources; bare `SceneNode` rejected at compile time; self-mask rejected at runtime; mask reassignment to null.

### Migration

| Before (0.4.x)                                                                          | After                                                                                                                                |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `import { Transformable } from '@codexo/exojs'`; `class X extends Transformable`        | `import { SceneNode } from '@codexo/exojs'`; `class X extends SceneNode`                                                             |
| `import { TransformableFlags } from '@codexo/exojs'`                                    | Internal flag enum is no longer public; use SceneNode's high-level transform accessors instead.                                      |
| `node.mask = anyShapeNode` _(silently clipped to bounding rect)_                        | `node.mask = anyShapeNode` _(now a real shape mask via alpha compositing — except bare SceneNode which is rejected at compile time)_ |
| Want fast axis-aligned clipping?                                                        | `node.mask = new Rectangle(x, y, w, h)`                                                                                              |
| Want to clip with a texture's alpha channel?                                            | `node.mask = texture` or `node.mask = renderTexture`                                                                                 |
| Want a transformed/positioned alpha mask?                                               | `node.mask = new Sprite(texture)` (Sprite's transform/position/scale apply to the mask source)                                       |
| `runtime.pushMask(rect)` / `runtime.popMask()`                                          | `runtime.pushScissorRect(rect)` / `runtime.popScissorRect()` (renamed; behavior unchanged)                                           |
| `class Group extends SceneNode { override render() {...} }`                             | `class Group extends RenderNode { override render() {...} }`                                                                         |
| `class CustomContainer extends Container { override addChild(child: SceneNode) {...} }` | `class CustomContainer extends Container { override addChild(child: RenderNode) {...} }`                                             |
| `Scene.create({ update() {...} })`                                                      | `new Scene({ update() {...} })` (drop-in replacement; same `this` typing via `ThisType<Scene & T>`)                                  |
| `Scene.create({})`                                                                      | `new Scene()`                                                                                                                        |

No deprecated aliases are provided. The migration is mechanical and the project is pre-1.0 with explicit "may break between minors" policy.

### Modernized

Quality-of-life cleanups using ES2022+ features. No public-API impact, but flagged here for transparency:

- **`Scene` uses ECMAScript `#` private fields** (`#app`, `#root`, `#stackMode`, `#inputMode`) instead of TypeScript `private _xxx`. True runtime privacy — fields are unreachable from outside the class even via bracket notation. The rest of the codebase still uses `private _xxx`; full sweep is queued for a future release pending test refactor (existing tests reach into private state via `obj['_field']`, which `#` fields block).
- **`Loader.ts` uses `Object.hasOwn(obj, key)`** instead of `Object.prototype.hasOwnProperty.call(obj, key)`. Same semantics, less ceremony.
- **`SceneManager` uses `array.at(-1)`** for stack-tail access instead of `arr[arr.length - 1]`. Three sites: the active-scene getter, `popScene`, and `_unloadCoveredScenes`.
- **`Loader.ts` uses `Error.cause`** for the wrapped error in `factory.create()` failures. `cause` carries the full original error (with stack trace) so DevTools, Sentry, etc. surface the underlying cause automatically. The wrapper message still contains the inner message for backward compatibility with consumers that string-match the error message.

### Performance notes

- `mask = Rectangle` is O(1) GPU scissor — free at scale.
- `mask = Texture` / `mask = RenderTexture` adds one intermediate render texture acquire and one composite pass per masked render.
- `mask = RenderNode` adds a second intermediate render texture acquire (to bake the mask node's visual output) plus the composite pass — so two extra passes per masked render. Use sparingly for high-frequency draws; consider `cacheAsBitmap` on the masked content.

### Notes

- The single dominant import model is intentional: `import { Application, Sprite } from '@codexo/exojs'` and `import * as Exo from '@codexo/exojs'` align with the IIFE/global bundle (`Exo.Application`, `Exo.Sprite`). Subpath exports are deferred until a stable API boundary warrants them.
- `SceneNode` is now a concrete structural class — transform, hierarchy, collision, culling. `RenderNode` (abstract) is the render-capable base. Every render-participating class extends `RenderNode`; bare `SceneNode` instances are valid as user-defined data nodes but cannot be added to containers.

## [0.4.0] - 2026-04-26

Pre-1.0 versioning reset. The active development line moves from `2.1.2` to `0.4.0` to honestly reflect that the public API is not yet stable. No runtime behavior change relative to the previous head — this release marks a versioning policy shift, not a code rewrite.

### Notes

- The `2.x` releases (`2.0.0`, `2.1.0`, `2.1.1`, `2.1.2`) remain published on npm as a historical line and will be deprecated with a pointer to the `0.x` line.
- New work happens on the `0.x` line. Expect breaking changes between `0.x` minors as the scene graph, renderer, and resource boundaries continue to evolve.
- `1.0.0` will mark the first stable public API contract. Until then, treat any minor version as potentially breaking and pin exact versions in downstream experiments.
- Current package identity for the reset line is `@codexo/exojs`. Historical `2.x` release notes may reference the legacy package/import name, old example layout, old scripts, or the former `master` branch target.
- The `2.1.0` View camera note below used the old working name `setBoundsConstraint`; the current API is `setBounds(...)` / `clearBounds()`.
- Past CHANGELOG entries for `2.x` are otherwise preserved below as the historical record of work that landed in those releases.

## [2.1.2] - 2026-04-19

Patch release with one runtime fix, a toolchain modernization pass, and a legacy-artifact cleanup. No public API removals or renames.

### Fixed

- **`Signal.dispatch` skipped sibling `once()` handlers.** `once()` wrappers self-remove mid-iteration, which compacts the underlying bindings array; the `for..of` iterator then advanced past the binding that shifted into the just-visited slot. `dispatch` now iterates a snapshot of bindings, so handler-driven mutation is safe. Visible symptom: the Audio Visualisation example received a set-up `Music` but an un-set-up `AudioAnalyser`, so frequency buffers stayed at zero.

### Changed

- Removed the legacy bundled declaration file `dist/exo.d.ts` (emitted via `tsc --outFile` + `module: amd`, both deprecated in TypeScript 6). Modern consumers resolve types through `exports["."].types`, which points at the per-file tree in `dist/esm/`; `dist/exo.d.ts` was never part of the `exports` map. This also removes the `ignoreDeprecations: "6.0"` escape hatch from the build.
- Build upgraded to TypeScript 6, ESLint 10, Jest 30. Internal imports now use the `@/*` path alias (mapped to `src/*`) and `baseUrl` is no longer required.

## [2.1.1] - 2026-04-19

Patch release fixing a cluster of WebGPU and scene-graph bugs discovered after 2.1.0 shipped. No public API removals or renames; one backward-compatible addition on `Container.addChild`.

### Fixed

- **WebGPU adapter ordering.** `WebGpuRenderManager` now requests the GPU adapter before acquiring the canvas WebGPU context. A null adapter previously locked the canvas into WebGPU mode, preventing `Application`'s automatic WebGL2 fallback from obtaining a context on the same element.
- **WebGL2 shader program binding.** `WebGl2ShaderRuntime.sync()` now binds the program before writing uniforms. The previous draw pipeline never called `bindShader(shader)` with a non-null shader, so every `uniform*` write targeted the wrong or null program and `drawElements` reported "no valid shader program in use". Exposed by the WebGPU adapter fallback above.
- **WGSL multi-texture sprite shader** uses `textureSampleGrad` with explicit screen-space derivatives. `textureSample`'s uniformity requirement prevented the 8-slot dispatch from compiling on any sprite batch spanning more than one texture slot.
- **Sprite index buffer** allocation and lifecycle. Buffer size was 4× larger than intended (`indexData.byteLength * BYTES_PER_ELEMENT` instead of `indexData.byteLength`), and `_ensureBatchCapacity` ran inside the draw loop and could destroy a buffer the render pass had already bound. Capacity is now grown once up front.
- **Sprite multi-batch rendering.** When a flush contained multiple batches (blend-mode change, texture-slot overflow, or pipeline switch), each batch's `queue.writeBuffer(vertexBuffer, offset: 0, ...)` serialised before the single submit, leaving only the last batch's vertex data in the buffer. All batch vertex data is now packed into one CPU buffer at distinct sprite offsets and uploaded once; `drawIndexed` uses `firstIndex` to target each range.
- **Particle and primitive multi-drawcall rendering.** Same multi-write-to-offset-0 pattern, plus mid-loop `_ensureCapacity` destroying buffers still referenced by the pass. Particle renderer now submits one command buffer per system. Primitive renderer was rewritten: CPU bakes `view * globalTransform` into `vec4` clip-space positions per vertex, pipeline has no bind-group, one render pass per flush with packed vertex/index buffers.
- **Primitive combine order.** `_combinedTransform.copy(view).combine(global)` produced `global * view` (`Matrix.combine` applies the argument on the left, confirmed by `SceneNode.getGlobalTransform` which chains `local.combine(parent.global)` to yield `parent.global * local`). Swapped to `copy(global).combine(view)` = `view * global`.
- **WebGPU mipmap generation.** The full-screen downsample triangle's UVs are no longer Y-flipped relative to framebuffer orientation. Every odd mip level was being rendered upside-down, producing a visible sprite flip whenever the view zoomed far enough for the LOD selector to cross an odd/even boundary.

### Added

- `Container.addChild` accepts multiple children via rest args (`addChild(...children)`). The previous single-argument signature silently dropped the tail of `addChild(a, b, c, d)`; callers only saw `a` in the scene graph. Single-child usage stays backward compatible.
- Doc comment on `ParticleOptions.position` clarifying it is in the owning `ParticleSystem`'s local coordinate space. The shader applies the system's global transform on top, so passing world coordinates double-translates the emitter.

## [2.1.0] - 2026-04-18

Product-readiness release. Additive across assets, game-feel, visuals, performance, optional physics, and WebGPU parity. No public contracts were removed or renamed since v2.0.0.

### Highlights

- Typed asset manifests and bundle loading workflow.
- `AnimatedSprite` with named clips, loop control, and frame signals.
- Scene stacking with participation policies, input routing, and fade transitions.
- View/camera polish: follow with lerp, bounds clamp, zoom, shake.
- Audio sprites and sound pooling.
- Visual capability wave: filter pipeline, masking, render passes, cache-as-bitmap, multi-texture batching on the WebGPU backend.
- Automatic off-screen culling with observable render stats.
- Optional Rapier physics integration behind an optional peer dependency.
- WebGPU parity improvements and clearer initialization failure semantics.
- Docs and examples overhaul; release verification hardening.

### Assets / workflow

- `defineAssetManifest`, `AssetEntry`, and `loadBundle` with progress callbacks.
- `BundleLoadError` surfaces per-entry failures with the responsible loader token.
- Strict manifest validation runs at definition time.
- `CacheStore` + `IndexedDbStore` remain the persistence path; strategy classes (`CacheFirstStrategy`, `NetworkOnlyStrategy`) are exposed for custom pipelines.

### Game-feel

- `AnimatedSprite`: `defineClip`, `setClips`, `play`, `stop`, `loop` override, `onComplete` and `onFrame` signals.
- `SceneManager` is now a real stack: `pushScene`, `popScene`, `setScene` with resolved `SceneParticipationPolicy` covering stack mode and input mode.
- `SceneInputEvent` routing honours stack participation so overlay/modal scenes can intercept input cleanly.
- Fade transitions integrated into scene switching.
- `View` camera: `follow` with lerp, `setBoundsConstraint`, `zoom`/`setZoom`, `shake` with decay and configurable frequency.
- `Sound`: `setPoolSize`, `playPooled`, `stopPooled`, `defineSprite`, `setSprites` for audio-sprite playback.

### Rendering / visuals

- Filter pipeline: abstract `Filter` base with `BlurFilter` and `ColorFilter` implementations; per-node filter chains wired through the render runtime.
- Masking support in both render managers and on `RenderNode`.
- Render-pass composition: `RenderTargetPass`, `CallbackRenderPass`, `RenderTarget`, and the existing `RenderTexture` for off-screen work.
- `RenderNode.cacheAsBitmap` flattens expensive subtrees to a cached texture with invalidation.
- `Container.sortableChildren` + `SceneNode.zIndex` provide depth-sorted rendering with a stable fallback on insertion order.
- Multi-texture batching on the WebGPU sprite renderer (`textureSlots`, `maxBatchTextures`). See caveat below.
- WebGPU sprite, particle, and primitive renderers reached functional parity with the WebGL2 equivalents.
- Context-loss handling preserved.

### Performance

- Automatic off-screen culling: `Drawable` checks `inView(view)` each frame and counts skipped nodes.
- `RenderStats` exposes `submittedNodes`, `culledNodes`, `drawCalls`, `batches`, `renderPasses`, and `frameTimeMs` for observability.
- Hot-path cleanup across the renderers.
- `npm run perf:benchmark` runs the rendering benchmark harness under `test/perf/`.

### Physics

- Optional Rapier integration via `createRapierPhysicsWorld({ gravityY })`.
- `@dimforge/rapier2d-compat` is declared as an optional `peerDependency`; apps that do not import the physics entry point incur zero runtime cost.
- Collision groups/masks encoded into Rapier's 16/16 packed format; `PhysicsCollisionFilter` lets you declare membership and what each body collides with.
- Triggers vs. solid colliders distinguished via `trigger` on the descriptor; `onTriggerEnter` / `onTriggerExit` signals on the body.
- Transform sync helpers and a `createDebugGraphics`/`updateDebugGraphics` path for debug draw through the existing `Graphics` primitive.

### WebGPU

- Sprite, particle, and primitive renderers now cover the WebGL2 feature surface used by the scene runtime.
- Explicit `backend: { type: 'webgpu' }` errors out if WebGPU is unavailable or initialization fails — failures are not silently swallowed.
- `backend: { type: 'auto' }` prefers WebGPU when `navigator.gpu` is present and falls back to WebGL2 only when the WebGPU init path throws.
- Initialization error paths are now observable through the thrown error rather than partially constructed state.

### Docs / examples

- README rewritten to match the shipped surface.
- New docs hub under `docs/` with sections for getting-started, core-concepts, assets, scenes, rendering, audio, physics, performance, and examples.
- New class-focused API pages: `Application`, `Renderer`, `Graphics`, `AnimatedSprite`, `AssetManifests`, `Audio`, `View`, `VisualEffects`, `PhysicsRapier`, `Performance`, `GameFeel`.
- `examples/` folder contains focused source snippets (`01-quickstart.ts` … `08-physics-rapier.ts`) that are typechecked against the public API via `tsconfig.examples.json`.

### Tooling / release quality

- `npm run typecheck:examples` typechecks the in-repo examples against `src/` to prevent example drift.
- `npm run verify:exports` validates the package entry graph (`scripts/verify-exports.mjs`).
- `npm run verify:package` runs build → example typecheck → export verification → `npm pack --dry-run`.
- `npm run verify:release` is the smallest release gate: typecheck → lint → tests → verify:package.
- CI runs lint, typecheck, tests, bundle build, declaration build, example typecheck, export verification, and pack dry-run on every PR to `master`.

### Behaviour changes worth knowing

These are minor-level behaviour changes, not source-breaks; flagged here for transparency:

- **Automatic culling**: nodes whose `inView(view)` check is false are no longer submitted and are counted in `RenderStats.culledNodes`. Apps that were already relying on correct bounds see no observable change. If a custom drawable under-reports its bounds, it may now be skipped when it was previously drawn off-screen.
- **Scene input routing**: with the new stack, input dispatch honours the resolved `SceneInputMode` of each stack entry. Apps that only use `setScene(...)` with no `pushScene` keep single-scene v2.0.0 behaviour.
- **Explicit WebGPU failures**: `backend: { type: 'webgpu' }` now throws rather than silently picking WebGL2. Apps that want the old "try WebGPU, otherwise WebGL2" behaviour should use `backend: { type: 'auto' }`.

### Known limitations / honest caveats

- **WebGL2 is still single-texture batched.** Multi-texture batching is implemented only in the WebGPU sprite renderer. WebGL2 sprite-heavy scenes will still flush on texture changes.
- **WebGPU is improved, not "production WebGPU".** Treat the WebGPU backend as functional parity with WebGL2 for the features this library ships, not as a general-purpose WebGPU renderer.
- **Rapier is optional.** If you never import the physics entry point, Rapier is not installed or loaded. It is not bundled with the library.
- **Tilemaps are not in scope.** There is no built-in tilemap renderer; engines targeting Tiled-centric games should continue to reach for dedicated tooling.
- **Bitmap fonts are not shipped.** `Text` renders via Canvas with stroke support; `BitmapText` is not included.
- **No tween library.** Animation curves and tween orchestration are left to consumer code or external libraries.
- **Audio remains Web Audio decoded/streaming with pooling and sprites.** Spatial audio (`PannerNode`), effects (`ConvolverNode`, `BiquadFilterNode`, `DynamicsCompressorNode`), and fade helpers are not part of this release.
- **Particles are still CPU-simulated.** The WebGPU particle renderer is a rendering path, not a GPU compute simulator.
- **Graphics: no gradients, patterns, caps/joins, or dashing.** Basic fills and strokes only.
- **Input gaps unchanged from 2.0.0**: no haptics/vibration, no rebinding capture, no gesture library, fixed gamepad dead zones.

### Upgrading from 2.0.0

No code changes are required for typical applications. Review the behaviour-change notes above if your code:

- requests `backend: { type: 'webgpu' }` explicitly and was relying on silent fallback,
- implements a custom `Drawable` with inexact bounds,
- pushed multiple scenes via manual orchestration outside `SceneManager`.

## [2.0.0] - previous major

Baseline for the modernized architecture wave (renderer runtime, scene runtime, class-token loader v2, math and rendering contract renames).
