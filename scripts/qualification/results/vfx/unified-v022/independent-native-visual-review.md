# Independent native visual and asset-record review

## Scope and attribution

This is a second, read-only review of captures executed by the parent agent. The reviewer did not run the browser or manufacture the images. The reviewer previously contributed composition code, so this is independent of capture execution, not a claim of complete authorship independence from every subsystem. The visual-ui-review skill was used to separate visible findings, recorded runtime behavior and source-derived explanations.

Reviewed profiles: `asset-explosion`, `asset-shockwave`, `asset-campfire-drain`, `energy-gpu`, `fireworks-gpu`, and `density-gpu`. Thirteen actual PNGs were opened with the image-viewing tool; all six metadata records, both downloaded edited assets, and the complete 375-frame metadata/file inventories were inspected. Selected still frames were reviewed; no claim is made that the reviewer watched an encoded continuous video or visually examined every frame.

Every selected record names clean revision `ffe2526f1715711ec88ca074bafca84259672e65`, tree `53a3c8d1d778afe063c60105198d87dcc4c05ca6`, and runtime source stamp `8d30d85a63aab5ce81ec6b45aeb804bb13c0d541`. The browser reports `158.0.8127.0`; WebGPU adapter metadata reports Google/SwiftShader, and WebGL2 reports ANGLE/SwiftShader. The viewport is 1200x720, except Fireworks at 1280x720, with DPR 1 in the reviewed harness. Captures use controlled native RAF callbacks at 60 simulation steps/second, four steps between motion frames, and explicit device completion. The intended presentation cadence is 15 frames/second. These are visual observations, not physical hardware or frame-pacing measurements.

The nine-job batch manifest records successful process exits for all jobs. That is **not nine visual acceptances**: the original coupling capture has a reported overexposed white-field issue and is expressly excluded from acceptance in this review. Its original record must remain available as an unsuccessful visual attempt. This review does not substitute for maintainer acceptance.

## Findings on the recorded revision

### V1 -- Expanding rings overlap the explanatory text and control bar

**Medium priority; high confidence.** Explosion motion frame `0005` and Shockwave frame `0010` show the expanding rings crossing the bottom of the editable stage, overlapping its filename caption, then passing behind the native control panel near screen y=537. The static replay stills are earlier and do not reveal the full problem. The visible effect is partly obscured while still opaque enough to inspect.

The original example uses the same attachment position `(870, 410)` for all three effects. Shockwave's outer radius reaches 240, and Explosion's authored ring reaches 175. This finding is explained by example placement and viewport composition; it is not evidence that particle simulation or GPU bounds incorrectly culled an effect. Reserve a central, sufficiently large stage for radial effects, or reduce their demonstration scale, while retaining the campfire's ground placement. Keep the explanatory text outside the effect extent. The owner is preparing an example-only correction; these original captures do not qualify that correction.

### V2 -- Shockwave's Intensity control saves a value without controlling a layer

**Medium priority; high confidence.** The downloaded Shockwave asset correctly preserves intensity `1.5` and Violet color, but its original two ring layers bind only `color`. Neither layer refers to `intensity`. Changing the shared Intensity slider therefore changes valid serialized data without changing this effect's presentation. The Violet outer ring is visibly correct; the numerical slider is the misleading part.

Give the asset an explicit useful intensity binding, or hide/disable the unused control for that selection. Preserve the existing precedence rule: a timeline track overrides a binding to the same property, so adding a binding underneath an existing width/radius/opacity track alone would remain ineffective. The owner is preparing an authored-asset correction, pending qualification on its own revision.

### V3 -- Circular fluid obstacle casts its rectangular bounds

**Medium priority; high confidence.** The density still and motion frame `0044` show a hard dark rectangle surrounding the circular obstacle. The original source draws a radius-42 circle and uses a circular `FluidObstacle`, but adds `new OccluderComponent()` without an outline. That native component intentionally defaults to `bounds`, producing a square Lighting occluder. This is an example shape mismatch, not a demonstrated numerical failure of DensityMedium.

After this finding, the parent explicitly assigned a narrow repair to the reviewer: only `examples/vfx/density-lighting.ts` was changed to pass 32 circle vertices in marker-local coordinates to the existing OccluderComponent, using the FluidObstacle radius for both visual and shadow shapes. The vertices are created once in `init`; the existing component follows the moving marker. No engine, shader or fluid implementation was changed. The coordinated source checks and new native captures belong to the owners' subsequent qualification. This review retains the original defect and does not claim the new shadow is visually accepted yet.

## Asset-record audit

The downloaded bytes were independently SHA-256 hashed and matched their metadata's byte counts, hashes and parsed `document`. Each asset's authored fields were compared recursively against the exact **ffe commit** using stable layer IDs. All explicitly authored timeline fields, module values, bindings, curves, timing, render order and loop semantics were preserved. The saved arrays are normalized by time with stable equal-time order; additional explicit defaults are expected normalization, not lost authoring data.

| Capture                 | Saved identity and defaults                                                                                  | Timeline and replay evidence                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explosion / WebGL2      | `exojs.vfx`, version 1, `reusable-explosion`; intensity **2**, range 0-3; color **#55ceffff**; 6,446 bytes   | Five entries: flash/fire at 0, shockwave at .02, sparks at .03, smoke at .12. Render orders remain 1/3/2/4/0. Save+reload and the subsequent Replay button both record `playing`; motion frames 0-43 are playing with three effects, 44-59 completed with two.  |
| Shockwave / WebGPU      | `exojs.vfx`, version 1, `analytic-shockwave`; intensity **1.5**, range 0-3; color **#ce7dffff**; 2,509 bytes | Outer at 0 for 1.25 s, inner at 0.12 for 1.05 s, painter orders 1/0. Save+reload and Replay record `playing`; frames 0-16 are playing with three effects, 17-44 completed with two. Its intensity remains unused on this recorded revision (V2).                |
| Campfire drain / WebGPU | Authored `map-campfire`; intensity 1, Amber; no edited download was requested or claimed in this profile     | Drain changes playing->draining immediately and leaves three effects. Frames 0-52 are draining; 53-89 completed with two. Frame 0020 visibly retains smoke after flame disappears; 0089 has no output at the editable attachment while both map fires continue. |

The Explosion's blue fire/core and amber sparks/ring agree with its selective color binding; the effect does not promise every authored color will become Azure. Shockwave's outer ring is Violet while the inner ring retains its separately authored pale color.

Explosion retains three texture references, each rebased to the capture server, e.g. `http://127.0.0.1:41695/packages/exojs-demo-assets/media/images/particle-flame.png`; Shockwave has no resources. The same-session reload is verified. The exact downloaded Explosion JSON is **not an offline asset bundle**, and those ephemeral localhost URLs cannot prove later portable replay. Preserve the raw download unchanged. Any distributable rebased copy and bundled media must be clearly identified and separately validated; the owner plans that archive packaging.

Completion is supported by the recorded state and retained independent map instances. These captures do not directly observe every owned-resource release, completion-promise resolution or per-layer population count; the lifecycle tests qualify those contracts separately. The screenshot status is a sampled UI summary, not a synchronized per-particle trace.

## Other observed native outputs

| Profile            | Visible result and recorded state                                                                                                                                                                                                                                                                                                           | Qualification limit                                                                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Energy / WebGPU    | Main still and frame 0059 show connected, layered blue electrical branches between two visibly moved attachments and a smooth merged green implicit surface whose shape changes. Labels explicitly distinguish CPU analytic mesh geometry from GPU density/shading.                                                                         | No reverse scrub or interactive threshold change was recorded in this profile. No liquid dynamics, Lighting contribution or arbitrary reverse simulation is inferred.                                                                                                                |
| Fireworks / WebGPU | Main still and frame 0030 show rising streaks, blue radial bursts and warmer falling embers/trails. Native UI states one population/two outputs and discloses twice-per-second diagnostic readbacks. Final sampled diagnostics report 198 alive, 7,994 free, 0 retired and zero dropped events/allocations/depth/crossing/invalid counters. | The final diagnostic snapshot can lag simulation. The screenshots alone do not prove event propagation stays on GPU; the inspected program/source and independent GPU tests establish that. No large-population or performance claim follows from this scene.                        |
| Density / WebGPU   | The fog/darkened region evolves between the still and frame 0044 while the obstacle and light position change. The warm-lit left and cooler right remain legible. Metadata reports 160x72, scalar publication 273, simulation time 4.55 s, 12 textures and 1,110,528 bytes of engine-accounted fields; all error lists are empty.           | This profile did not record the zero-extinction control comparison. Image darkening alone cannot separate density attenuation, authored fog rendering and ordinary occluder shadow. The numeric slab/reference tests provide that separation. V3 remains visible in these originals. |

All six records report the requested actual backend, empty page/console/application error arrays and contiguous monotonically increasing frame records. Native controls and labels are legible at these desktop dimensions. No mobile/responsive, accessibility, reduced-motion, touch or physical-adapter acceptance is inferred.

## Exact artifact inventory

Capture paths below are relative to **`captures/`**; prefixing that root yields the exact reviewed local artifact. SHA-256 values were recomputed from existing bytes. No original artifact was edited.

### Six metadata records

| Artifact                                                |   Bytes | SHA-256                                                            |
| ------------------------------------------------------- | ------: | ------------------------------------------------------------------ |
| `asset-explosion/native-effect-assets-webgl2.json`      | 344,285 | `75e857f3f7a59aed62b204a8e775312ee8959a8444803b4b884396296a253948` |
| `asset-shockwave/native-effect-assets-webgpu.json`      | 325,384 | `c5403e07e03e35d5ca4619df2bd32a283869fbf420f128ea90dbb0c5a8954ef3` |
| `asset-campfire-drain/native-effect-assets-webgpu.json` | 302,648 | `ed7a8a40aae09b3ce7215435f8fb0297ab21a78ebeef5bc713e5616d13142f66` |
| `energy-gpu/analytic-energy-surfaces-webgpu.json`       | 275,307 | `f71d017a7fc1bd67b6126cff7bdc4345f75e6c1a85f32ed01893d3dddb1d4664` |
| `fireworks-gpu/gpu-native-fireworks-webgpu.json`        | 280,372 | `a049b96944b675765bf7f0d0f7fdc69b1757199ecd308393ee46c2c60f9c81fb` |
| `density-gpu/density-lighting-webgpu.json`              | 301,865 | `1e85112c1f40950ec2c447f2d3e3560af7810489c85f5a92ee70991eccf2ad3f` |

### Downloaded exact JSON bytes

| Artifact                                                      | Bytes | SHA-256                                                            |
| ------------------------------------------------------------- | ----: | ------------------------------------------------------------------ |
| `asset-explosion/native-effect-assets-webgl2-edited.vfx.json` | 6,446 | `1295fdfa47815a6e6d1320da1ff8b6b3415551bb9e928cf009bb762d74d28ecb` |
| `asset-shockwave/native-effect-assets-webgpu-edited.vfx.json` | 2,509 | `b8c6cda2cb72c61c885cb6340f1c5141226c77b8982d2604407fb33948d4f6c6` |

### Thirteen visually opened PNGs

| Artifact                                                           | Pixels   | SHA-256                                                            |
| ------------------------------------------------------------------ | -------- | ------------------------------------------------------------------ |
| `asset-explosion/native-effect-assets-webgl2-replayed.png`         | 1200x720 | `33b658d5986ed23487e52a02a40c13af5a22bed3b3c64b97db70101c56227840` |
| `asset-explosion/native-effect-assets-webgl2-frames/0005.png`      | 1200x720 | `575f1d28ea2f744dac945154e6007dd39380b3250dccbab74c26e75cf1ad84c0` |
| `asset-shockwave/native-effect-assets-webgpu-replayed.png`         | 1200x720 | `56509b58a7000825bc530000ece1e830df2f1828b412561412554cfe9b7837b4` |
| `asset-shockwave/native-effect-assets-webgpu-frames/0010.png`      | 1200x720 | `bec5f556360a94c23ea8e4e77075e9a57bbee01903be3b34cc14d3a8157d442b` |
| `asset-campfire-drain/native-effect-assets-webgpu-draining.png`    | 1200x720 | `21a92cc1182ee6488b13bcf6de463cedec0a5b2baa8d4ab4427ac784c738e26a` |
| `asset-campfire-drain/native-effect-assets-webgpu-frames/0020.png` | 1200x720 | `a7bed659c58a7eef26b1d0c21e16f2ab801c7b577ff615e7a0bd3134fa75470d` |
| `asset-campfire-drain/native-effect-assets-webgpu-frames/0089.png` | 1200x720 | `ed3ff5aa7e5ab0d1d7a54c6a8ae8ad9403395899eeb8b670c5e8e5ac763b9f6a` |
| `energy-gpu/analytic-energy-surfaces-webgpu.png`                   | 1200x720 | `246b649366cb377621422f9982f9121b637e13c015da755ba6c44007fdca0787` |
| `energy-gpu/analytic-energy-surfaces-webgpu-frames/0059.png`       | 1200x720 | `7a3802c6123d52b327b2d2b3ed7a06fedb3698b5d1fe0d863dc6e3f7319cee99` |
| `fireworks-gpu/gpu-native-fireworks-webgpu.png`                    | 1280x720 | `83cca6546e160f984cb95e7e5823eb7249c17d4268f410421ec529efcc78201c` |
| `fireworks-gpu/gpu-native-fireworks-webgpu-frames/0030.png`        | 1280x720 | `72998914adbcd5dd7bb2ec97d6526d32ff80ca1d509efda8da36dd77488f6901` |
| `density-gpu/density-lighting-webgpu.png`                          | 1200x720 | `aa7fc07917424e034c19f4761d89fb775ed7e9e57caf82c9be9ad1e88faa5454` |
| `density-gpu/density-lighting-webgpu-frames/0044.png`              | 1200x720 | `84f4df5eb76701b70d2833c1722231ca33edf4ba8256b7a2743180ea2ab5ebbf` |

### Complete frame-file inventory verification

The digest below hashes ordered lines `filename + NUL + PNG-SHA256 + LF`, using every PNG in the profile's `*-frames/` directory. Each directory has the same count as the corresponding metadata, with contiguous zero-based indices. This inventory check establishes retained files, not visual inspection of every frame.

| Profile                | Frames | Recorded state counts             | Ordered frame digest                                               |
| ---------------------- | -----: | --------------------------------- | ------------------------------------------------------------------ |
| `asset-explosion`      |     60 | {'playing': 44, 'completed': 16}  | `4016ae781074bad559c5b1df992eeb7922c627464834c4abfceff950833a4a29` |
| `asset-shockwave`      |     45 | {'playing': 17, 'completed': 28}  | `c41705c65e7955c6b17b476a48449bee24ea12672325be894622fafe722e559b` |
| `asset-campfire-drain` |     90 | {'draining': 53, 'completed': 37} | `49dc2ecaf481c3616142db019acc8bb4792d909b2bb1c6f4f1826fdafdc45f08` |
| `energy-gpu`           |     60 | {'continuous-example': 60}        | `21fe7711ed15dc0908c6f51c2a3404dbd4392e46780289b09518c2e4e7723cba` |
| `fireworks-gpu`        |     75 | {'continuous-example': 75}        | `311a3a1e95acdf6d06f837691d1e453ec1cdde1bde49e45dc7e8c49f759e3372` |
| `density-gpu`          |     45 | {'continuous-example': 45}        | `dd12f2ea93fe9996d15d992746d540cc8524eb54f81414d60ab6452921101a43` |

### Batch and pinned source provenance

- Batch manifest: `evidence/vfx-unified-v022/native-capture-final/manifest.json`, 3,032bytes, SHA-256 `bbb27bbbc789e4bf2f00219ce206176bdeee5bffd7d76d6ffe2d4663f73ea6d4`. All 9 process jobs exited 0; coupling visual acceptance is expressly excluded.
- Source files below were read from the exact ffe commit, not later in-progress example fixes.

| Commit-relative source                                       | SHA-256 of committed bytes                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------ |
| `examples/assets/vfx/campfire.vfx.json`                      | `08ec30a5b2561834db78ffc1af018660cb810e6b7e410262a0d6cd7423b6b3b0` |
| `examples/assets/vfx/explosion.vfx.json`                     | `3b37be8075343dd38e5acd16edb95a9ed77a16d4b0c175be41adf4bba796985c` |
| `examples/assets/vfx/shockwave.vfx.json`                     | `dbd99efe5a5e099f838afe18fcf4f1a1c676bd4539ffe1026edc6d694778e7c8` |
| `examples/vfx/native-effect-assets.ts`                       | `002659082eeed97a3aff18ffddbdd63e9665063833df198603fc573824d89d18` |
| `examples/vfx/density-lighting.ts`                           | `eaac3e87f4089be5b846f49358304a1e7fc0446644bee0c97579248d7303209e` |
| `packages/exojs-lighting/src/occluders/OccluderComponent.ts` | `d7245918fabbd90a6322b8a93dad93e18c55d0dc5fc7e77180e8f1a4685bea51` |

## Review disposition

The saved asset identities/defaults/timelines, same-session load/save/replay and observed drain/completion paths are supported by the inspected records. The electrical surface and fireworks captures demonstrate the requested native output slices. Three concrete example-level defects are retained above; their later fixes require new revision-indexed evidence. Coupling remains excluded. No full-assignment completion, physical qualification, final visual acceptance or release approval is asserted.

Publication note: paths above identify entries in the downloadable review archive. Original reviewer files are retained there byte for byte; this repository copy normalizes archive prefixes and typography only.
