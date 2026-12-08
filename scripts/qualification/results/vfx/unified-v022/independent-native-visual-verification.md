# Independent native visual verification after example repairs

**The repaired native examples satisfy the specific visual and playback checks recorded below.** The verification covers 14 successful profile records and 615 native motion frames by metadata/file integrity, with 34 explicitly listed PNGs inspected visually. It includes all seven transition styles, a slow-loading hold, particle/fluid coupling, moving and paired density, and three edited asset workflows. This is bounded engineering evidence, not maintainer visual acceptance, a physical hardware qualification or a claim that the complete v0.22 assignment is finished.

This separate record preserves the original review and its genuine defects. The reviewer did not run a browser, build, source test or benchmark during this verification, and changed no source, main report or archive map. The reviewer previously contributed composition code and the narrow circular-occluder and transition-control example repairs, so independence here means a separate inspection of captured evidence and its assertions, not an unaffiliated review of all implementation.

## 1. Revision identity and capture provenance

Every accepted profile records clean local commit `0ae170c6400db6aacf82a9dc1d04e25d6af3c28c`, tree `9629d3f20b4649f2e3cb2b2832b0bbff33cd365f`, runtime source hash `8d30d85a63aab5ce81ec6b45aeb804bb13c0d541`, and the requested actual backend. The local Git object independently confirms the tree. The retained GitHub GET response identifies prepared public commit object `029159bfcdea5711a586a1326ac2b90dfa4fcf93` with exactly the same tree, parent `a65999a45773c1fc4ae13b640e2a6c69158fdf8a`. That parent object has tree `1f80497dc45837ae6f4a3511cfe6b803667ba497` and parent `ffe2526f1715711ec88ca074bafca84259672e65`.

These GET responses prove prepared object identities and content-tree equivalence. They do not prove a branch ref was advanced, a PR merged or a version released. At the recorded handoff, root reported the published branch ref still at `ffe2526f` pending final documentation upload.

The capture harness runs the compiled native examples and appends read-only observer exports for state inspection. It uses Chromium `158.0.8127.0`, SwiftShader, controlled native RAF, explicit GPU completion, four simulation steps per motion PNG, and a 15 FPS presentation cadence. It does not interpolate frames. These timings are capture scheduling, not measured interactive frame pacing or physical GPU performance. The top-level transition PNG is taken early; intermediate motion frames, rather than that first still alone, establish the transition appearance.

All 14 accepted native records have empty application, console and observed recent-error arrays. File audit independently checked matching source/tree/runtime stamps, actual backend, contiguous PNG names, exact requested frame counts, 1200x720 PNG dimensions and 66.666... ms simulation timestamp spacing between motion frames. All 615 motion files passed those checks. Metadata checks do not imply every frame was viewed; the 34 inspected images are enumerated below.

## 2. Transition outcomes and covered loading

All seven ordinary transition profiles finish with current scene `Midnight`, their selected style unchanged after the incoming scene constructs its native panel, phase duration `0.8`, and slow loading disabled. The original reset-to-default defect is not present in these final records. Each ordinary sequence first records the committed incoming scene at motion frame 11.

| Profile                                 | Backend | Recorded style after incoming initialization | Frames | Inspected intermediate appearance                                                   |
| --------------------------------------- | ------- | -------------------------------------------- | -----: | ----------------------------------------------------------------------------------- |
| `final-transition-particle-pair`        | WebGL2  | Dissolve + Reconstruct                       |     60 | Incoming night-colored cells reconstruct; final inspected frame is intact Midnight. |
| `final-transition-particle-dissolve`    | WebGPU  | Particle Dissolve                            |     45 | Source-colored cells disperse over black; final inspected frame is intact Midnight. |
| `final-transition-particle-reconstruct` | WebGPU  | Particle Reconstruct                         |     45 | Night-colored cells and title fragments assemble into the incoming scene.           |
| `final-transition-burn-away`            | WebGL2  | Burn Away                                    |     45 | Irregular black holes have hot orange procedural edges.                             |
| `final-transition-pixel-dissolve`       | WebGPU  | Pixel Dissolve                               |     45 | Coarse discrete cells remove the outgoing capture.                                  |
| `final-transition-star-iris`            | WebGL2  | Star Iris                                    |     45 | The transition has a recognizable star-shaped aperture.                             |
| `final-transition-portal`               | WebGPU  | Portal                                       |     45 | A blue luminous circular aperture distorts the capture.                             |

The slow-loading profile records `Daylight` at `native-transitions-webgpu-loading-hold.png`. Independent RGB inspection of scene rectangle x=0..1199, y=0..529 gives exactly zero for every channel; native controls remain visible below. After the recorded 1,900 ms wall-clock wait, the current scene is `Midnight` and `native-transitions-webgpu-incoming-committed.png` shows the incoming capture particles. Final frame 29 shows intact Midnight. Nondefault phase duration `0.2` and slow loading `true` survive incoming initialization.

This establishes a covered hold followed by presentation of the actually committed incoming scene in this case. It does not qualify unobserved failed loading, cancellation, resize, restoration or device-loss sequences. Particle count stayed at the default 32,768, so a nondefault particle-count UI round trip is not claimed. Particle transport/correspondence between outgoing and incoming representations is not demonstrated, and visual equivalence to the retained PixelFX atlases has not been measured here.

## 3. Shared fields and the circular obstacle repair

### Particle/fluid coupling

The final coupling still and motion frames 30/59 show a bounded warm density/temperature presentation, separately visible particle streaks and a fading trail. The original broad white mass is absent. The native four-control panel is legible and within its declared control limit. Recorded controls are wind `32`, influence `1.4`, density contribution `0.3`, temperature contribution `0.35`.

During the 60-frame sequence, scalar publication revision advances `370 -> 842` and simulation time `3.10 -> 7.03 s`. The final field is 144x72 with 12 render textures, 999,936 recorded texture bytes, 422 simulation steps and zero dropped time. Population diagnostics are `null`; no exact live particle count is inferred from the 2,048-slot capacity label. Source and separate correctness tests establish direct GPU sharing and the two interaction directions. The images and revision progression establish visible evolution, not by themselves that internal algorithm or causal equivalence.

### Moving density and the obstacle

The final WebGPU density still and frame 29 have a circular shadow boundary attached to the circular moving obstacle. The former rectangular patch is absent. The example now uses an explicit bounded 32-vertex polygon for the ordinary native occluder, matching the circle used by the fluid obstacle and visual marker; no lighting engine or shader was changed for this repair.

The recorded field is 160x72, and its revision progresses `97 -> 213` over the motion frames as simulation time progresses `1.6167 -> 3.55 s`. The obstacle and lamp positions change. The final field reports 12 textures, 1,110,528 texture bytes and zero dropped time. This verifies the sampled moving presentation and the narrow occluder-shape repair.

### Paused paired extinction comparison

The WebGL2 pair `density-lighting-webgl2-with-medium.png` / `density-lighting-webgl2-zero-extinction.png` isolates the extinction control. Both records are paused at publication revision `93`, simulation time `1.5499999999999994 s`, obstacle `(726.1943929060535, 333.6899442761129)`, radius `42`, and lamp `(135, 275.97728602772844)`. Wind `25`, density `3`, and moving-obstacle/light policy are unchanged. Extinction is the sole recorded state difference: `0.018 -> 0`.

Visually, the medium darkens illumination behind the dense plume; setting extinction to zero restores that illumination while preserving the circular obstacle shadow. Read-only image analysis of the 636,000 scene pixels above the UI finds 323,442 differing pixels, mean RGB channel change -18.49435 in 8-bit encoded values, minimum change -154 and maximum change 0 for "with medium minus zero extinction." There are 932,204 darker channels and no brighter channels in this rectangle. This is image evidence of attenuation under identical recorded field/transform conditions, not a conversion of display values to radiometric units. It does not establish multiple scattering or Forward/Radiance participation; the implemented native contract is bounded Lightmap extinction.

## 4. Edited assets, loading, replay and ownership

All three final asset profiles exercise the native Save + reload control and retain the exact browser-downloaded JSON. The download byte length, SHA-256 and embedded document independently match the retained file. The edited parameter defaults match the recorded instance values. The authored source at the exact captured commit was compared by stable timeline ID: every explicit layer, module, binding, curve, duration and render-order value is retained, allowing deterministic normalization, stable time ordering, expected parameter-default edits and loader-resolved resource URLs.

| Edited asset | Stable ID            | Edited defaults                    | Native save/reload/replay result                                                                       | Final state                                                  |
| ------------ | -------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Explosion    | `reusable-explosion` | intensity `2`, color `#55ceffff`   | Playing after Save + reload and Replay; flash/fire/shockwave/sparks/smoke timing retained.             | `completed`, 2 active map effects remain.                    |
| Shockwave    | `analytic-shockwave` | intensity `1.5`, color `#ce7dffff` | Playing after Save + reload; replay assertion after 10 steps sees outer width `9` and inner width `3`. | `completed`, 2 active map effects remain.                    |
| Campfire     | `map-campfire`       | intensity `2`, color `#55ceffff`   | Edited Azure fire, moving attachment, pause/resume, Save + reload and replay recorded.                 | `playing`, 3 active effects including the editable campfire. |

The radial effects are now positioned at attachment `(870, 335)` and scaled for the editable stage. Inspected Explosion frames 5/10 and Shockwave replay/frame 10 show their visible output inside the stage; the prior cropped radial presentation is absent. Shockwave binds intensity directly to outer width at scale 6 and inner width at scale 2. No competing outer width track remains. The inner entry starts at `0.12 s`; its width is therefore asserted only after it exists. The inspected final Shockwave frame shows the empty editable effect area and the two independent map campfires still active.

Campfire's edited and final images show Azure fire and smoke left along the moving attachment path. Its paused record reports `paused`; host attachment motion and the two independent map effects continue, so pause is not represented as a freeze of the whole example. After reload and replay, the edited instance is playing and the preserved map instances remain independent. This final profile does not repeat graceful drain. The earlier `asset-campfire-drain` evidence and its original review retain that separate claim; it is not silently promoted to a new final-source drain run.

Exact downloaded Explosion and Campfire resources contain the capture server's absolute `http://127.0.0.1:<port>/...` texture URLs, as expected after native loader resolution. They are valid evidence of that session's save/reload, but are not claimed to be portable files. The no-texture Shockwave has an empty resources dictionary. Validated derived portable copies, if produced later by root, must be labeled separately and must not overwrite these originals; none is claimed in this verification.

## 5. Retained failures and bounded conclusion

The original review file remains byte-for-byte unchanged. Its failed coupling visual, radial-stage clipping and circular-occluder mismatch remain valid historical observations. The transition-selection reset found later remains documented in its initial failed capture and source-repair evidence.

The final batch manifest itself reports `passed: false`: 13 of its 14 jobs passed. The initial final Shockwave job asserted `innerWidth` after only three replay steps (about 0.05 s), before the authored 0.12 s inner-layer start, and records `innerWidth = undefined`. The separate `final-asset-shockwave-after-start` retry waits 10 steps and passes the same width expectations, completes its 45-frame capture, and ends naturally. No source change or weakened width assertion was used for that retry. The accepted verification dataset combines those 13 successful batch records with that successful retry; it does not rewrite the batch as green or discard the failed attempt.

No material defect remains visible in the specific repaired presentations sampled here. This conclusion is limited to these captures and assertions. It is not an exhaustive visual acceptance of every API, all cameras, all hardware or all transition lifecycle permutations. Earlier energy/fireworks reviews are separate evidence on their recorded revision; this record does not invent fresh final-source captures for unchanged scenarios. Browser/software qualification, bundle budgets, performance results, CI status, release readiness and maintainer acceptance remain separately scoped in the engineering report.

## 6. Exact evidence inventory

Capture-relative paths below use root `captures/`. Qualification/provenance paths use `evidence/vfx-unified-v022/`. All hashes are SHA-256. The current review records original paths; a publication copy may rebase paths into the archive while preserving original bytes and these hashes.

### Native metadata and motion integrity

The ordered frame digest is SHA-256 of the UTF-8 concatenation, in filename order, of each `filename`, a NUL byte, that PNG's hexadecimal SHA-256, and a newline. The paired profile has no motion frames; its empty-input hash is intentional.

| Profile / native metadata path                                         | Frames | Metadata SHA-256                                                   | Ordered frame digest                                               |
| ---------------------------------------------------------------------- | -----: | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `final-transition-particle-pair/native-transitions-webgl2.json`        |     60 | `97e33d9b55889b4315323d5874522f9a6986abc97a07e21e457e4cd950d56c18` | `88b9b729dd44146b31022acc956bbf6f2e4544817879da6eeded4cb2f04d0c26` |
| `final-transition-particle-dissolve/native-transitions-webgpu.json`    |     45 | `bfd22e983b2a0ca63fd10f2d35f580036aec5e2016e9118fd49e18d029f894cd` | `64ef6e15b1355d3f2bf227388cb3a5627b767dc70f8fce8c8efe1a6a9b08113a` |
| `final-transition-particle-reconstruct/native-transitions-webgpu.json` |     45 | `c5ae8cfae79d76192856ce7e4bfaab7a838dfe89fe32940fc6f2946a14167624` | `1b07435b35572bfd3554890432822969ca1cc862b0c7745efaeef67c9a3a9711` |
| `final-transition-burn-away/native-transitions-webgl2.json`            |     45 | `fa93ddbb76f093c4828b781a078b23556cd88a842a048067b070f10d5c663675` | `f670c237557e891d475078746070f5a7a10d09caa8c247e032bae5d3efde50c5` |
| `final-transition-pixel-dissolve/native-transitions-webgpu.json`       |     45 | `391e0b75e1069c8aee720660afacd6e9c5260ea22b4a9432ff9e5de20cddb31d` | `f0b76db1c0f036b7493435d46fa633208239a9ddf305744f0056956694df341a` |
| `final-transition-star-iris/native-transitions-webgl2.json`            |     45 | `b403453c959ebf03d96362430a0f2cf842057dc53021f0d957b4cf969accd5d8` | `557dadea053fa8926af26dc9322f2c8c512770fff71e476a00dbe4e60d6ad092` |
| `final-transition-portal/native-transitions-webgpu.json`               |     45 | `f47736f94c1738f9ee78d7dbc258d4bc18ee9e49d10c54ab7081ebc9a8f57367` | `b90443b6b7b0751c23162552b1f34429da83c273d25f542ed526c12762a7dea4` |
| `final-transition-slow-load/native-transitions-webgpu.json`            |     30 | `5d59ef8a9d3ecab6e974ba7b9226879ef8e0b74a68ca14cadfc4571db0039b2e` | `7834e44c68442df99abb350889dd91a45408f60bcdb02a1a70979c6dbbfb462f` |
| `final-coupling-qualified/particle-fluid-coupling-webgpu.json`         |     60 | `ebc8b730dbfd0f9804595b95fcb99ec39e2af339d0ca6a22f075b163804b9f36` | `bfb154658cecce1e8b6b5350a5f3fdda24d0701a338defbd7930196b79d3972c` |
| `final-density-qualified/density-lighting-webgpu.json`                 |     30 | `e8c6b55237acd959ee16db48b0693f038cbc2970149c5e20664b17b50a275354` | `b947c63b1e32c4f7083be87382287b99c81bcf4c758c9cf970f222538c50a5ee` |
| `final-density-paired/density-lighting-webgl2.json`                    |      0 | `9318b3d9d5b1d9e36a3df8f12f9a34706b49038028b2011c6fe82b0e0230d002` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `final-asset-explosion-qualified/native-effect-assets-webgl2.json`     |     60 | `900ac39ad5866aa80f6b848f8bb4051149497c7ba7dcf1aed6a0d24ab705c981` | `f76d9287d237fbd65046983becc8304e32c41237eef19da8aacab2b7b2853aa5` |
| `final-asset-shockwave-after-start/native-effect-assets-webgpu.json`   |     45 | `b93d06c06d0be4d9aa624265569c7b945cf62663ef1a775896b07d9f158b2075` | `fed927ca73164662347c8474a5843568f3b935a04061cb7237affc5762872ca3` |
| `final-asset-campfire-qualified/native-effect-assets-webgl2.json`      |     60 | `c8c5221dff4b9d960a124d3d705410563a9ce9770805e872d477fb40a3f9c8fd` | `7e7cfc2dd54873118d0df04466c47a1fa7d6502f98f6a40ebe64adbad9233f1a` |

### Images inspected visually

The 34 entries below are the complete set of final-source stills/frame samples actually inspected through the image viewer. Integrity checks of other motion files do not add them to this list.

| Capture-relative PNG path                                                         | SHA-256                                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `final-transition-particle-pair/native-transitions-webgl2.png`                    | `03a18d6079aeafa5fa06ef0be4f5d4292a4a6c9ecbbd9494624e91deb5e42115` |
| `final-transition-particle-pair/native-transitions-webgl2-frames/0016.png`        | `99c49d3729048106063c9507fa0101c57e5f5613e52022efe151185e553788b3` |
| `final-transition-particle-pair/native-transitions-webgl2-frames/0059.png`        | `0f51d4ffe2a32ca46bad3ccd162cfb7267137a6b212c299ff66de0c56a2c3f11` |
| `final-transition-particle-dissolve/native-transitions-webgpu.png`                | `d99e77198bff01e658de00ca6bb415662e18290e14e30a47a80fd19e7014ffb1` |
| `final-transition-particle-dissolve/native-transitions-webgpu-frames/0006.png`    | `31f7861d3667aef87a5ff4fa381940af3bc63c28e587aae8a0c679a194d7ce36` |
| `final-transition-particle-dissolve/native-transitions-webgpu-frames/0044.png`    | `f28efc70c0dd7dbcee371cb022597ed4ba35b2117687edb90af1f9b10ffad351` |
| `final-transition-particle-reconstruct/native-transitions-webgpu.png`             | `531c24d6d1006f6cdff7c78cb084a32abb2ae5003d21f6ae276cc6cd603a7c56` |
| `final-transition-particle-reconstruct/native-transitions-webgpu-frames/0015.png` | `684b89b27fa82bd396a22b805b8988730ed3115b7b871f8e313f2b7704e940dd` |
| `final-transition-burn-away/native-transitions-webgl2.png`                        | `0e326498368d3e2e83aae077f8a122ca3270af6d5eedd7126a2a4d3f6128eb50` |
| `final-transition-burn-away/native-transitions-webgl2-frames/0006.png`            | `30337193ab1c1fc912ecfcea9cf9a240c0fd3539bd995bb18ddd3821e7bca036` |
| `final-transition-pixel-dissolve/native-transitions-webgpu.png`                   | `9b120e881db0173b8377eb7f38dfaabde27f907692fd18914585a17599276123` |
| `final-transition-pixel-dissolve/native-transitions-webgpu-frames/0006.png`       | `ca347c3459ba4523617369efd737b336b447d3f9da38391c163249bc1ea5fc02` |
| `final-transition-star-iris/native-transitions-webgl2.png`                        | `6e95c181661dbd2f06c52095e1e666bfedae45b5c9d64416808730215de5e6cc` |
| `final-transition-star-iris/native-transitions-webgl2-frames/0006.png`            | `ccfe367aef5bd62c6e43414dc304884a184121d1073fff22d9a79048c8b1ba1b` |
| `final-transition-portal/native-transitions-webgpu.png`                           | `3a4331e0a9d9c3b70131883bc24f0e75afdeff78b87abce9ad54d291d52e5f3a` |
| `final-transition-portal/native-transitions-webgpu-frames/0006.png`               | `9ebeffcdc648175ecdec92339e9febe1867e0d492750a722871af4ee50583421` |
| `final-transition-slow-load/native-transitions-webgpu-loading-hold.png`           | `16d6c37a7ff6c770336367eeb7cfd062f3df1f700a66cd2acfbb6ff7b57d610e` |
| `final-transition-slow-load/native-transitions-webgpu-incoming-committed.png`     | `9f96124e9605b28bbc65ad3bfb21d7bca9d75ce765881e01b5ac86060c866cc4` |
| `final-transition-slow-load/native-transitions-webgpu-frames/0029.png`            | `72638037d879035b642147b95e770db4253d52664db76db25563bb424b00c549` |
| `final-coupling-qualified/particle-fluid-coupling-webgpu.png`                     | `6198ec156f996c3ad89c327f8537ac600caae843537762a486f0811de250d61e` |
| `final-coupling-qualified/particle-fluid-coupling-webgpu-frames/0030.png`         | `e7418cba7c7a7b70ffb91db25ca4698ef28203c9a96b272320c44a83fdc35b0d` |
| `final-coupling-qualified/particle-fluid-coupling-webgpu-frames/0059.png`         | `ef9afe0ef6d3178163e62049dcd8a8d9becc01a435565ac46d4c8b7e4a6fda35` |
| `final-density-qualified/density-lighting-webgpu.png`                             | `11676569bf6795d7a64c86b54ab4e5be1c52851c4fbd439a6e25096a0af1ac95` |
| `final-density-qualified/density-lighting-webgpu-frames/0029.png`                 | `58b11bb7511d947643e296d38a985aac844f7deada0fb3ac6cbaa64266ff5b79` |
| `final-density-paired/density-lighting-webgl2-with-medium.png`                    | `c6456ee49baf19576fb5fc2259e7c0db30a710a376ab4bf457032f81e1ae52b7` |
| `final-density-paired/density-lighting-webgl2-zero-extinction.png`                | `6620385128a11164a8eb2fc2e62ee06314af247d9500e0e5d95a0af3fcc73360` |
| `final-asset-explosion-qualified/native-effect-assets-webgl2-frames/0005.png`     | `e05edd84afcc01c35fbc6f060ddd453c81a76e3c4ea4e1dac0e6e647aa705040` |
| `final-asset-explosion-qualified/native-effect-assets-webgl2-frames/0010.png`     | `07a46a1dac9f9de715bdb4eab416d23603450792827e4421b1da6728b50db22d` |
| `final-asset-shockwave-after-start/native-effect-assets-webgpu-replayed.png`      | `007b8bfdf541bcb41dd37693c80bd67c0f3973260376cefbcaf5346092071436` |
| `final-asset-shockwave-after-start/native-effect-assets-webgpu-frames/0010.png`   | `bcba21d2513af1382caa84d29ae545d5ac1ef065877fac06bbfba5bf2cc59c59` |
| `final-asset-shockwave-after-start/native-effect-assets-webgpu-frames/0044.png`   | `c70b6135b56d054b9f47cfb8c588103cff0a2a3eeb3fa9d1548653e9f941a835` |
| `final-asset-campfire-qualified/native-effect-assets-webgl2-edited.png`           | `abbfd1d8d6460923630a3e1c3dff2e7736d3c09e121cfb8d2b090b741139359f` |
| `final-asset-campfire-qualified/native-effect-assets-webgl2-paused.png`           | `fe07bd784833486548c740e5c69581ade51153d469cfc22df2b36fcba2bd5ba7` |
| `final-asset-campfire-qualified/native-effect-assets-webgl2-frames/0059.png`      | `4f73240a52f81b173651a6245c243862ece71ebd1873bfdd2074f08e0d7bbe03` |

### Downloaded edited assets

| Capture-relative original download                                              | Bytes | SHA-256                                                            |
| ------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------ |
| `final-asset-explosion-qualified/native-effect-assets-webgl2-edited.vfx.json`   |  6446 | `ecbcc34b050969b57c6294aa1341acb0b53b85beb198bab4067ab04b6f6526ac` |
| `final-asset-shockwave-after-start/native-effect-assets-webgpu-edited.vfx.json` |  2552 | `8bb0f1939903fdca96a99c8321b7ca3cd0c9eb83ca514020a72a6035fe325a8f` |
| `final-asset-campfire-qualified/native-effect-assets-webgl2-edited.vfx.json`    |  4962 | `4c6382802120928ff85657ed1a955efabbfa35648469ada5d0cce30d06aa6d1c` |

### Original review, provenance and retained failed attempt

| Qualification-relative path unless marked capture-relative                  |  Bytes | SHA-256                                                            |
| --------------------------------------------------------------------------- | -----: | ------------------------------------------------------------------ |
| `independent-native-visual-review.md`                                       |  16798 | `0b7cdf51591aca4fdc4f96154470c2c1ffad6c52d8dfac50353d67f0278c8c26` |
| `prepared-transition-git-object.json`                                       |   1329 | `fd28282408bf5f1138edcc6822617b850b8ddc287f1bfcfd3c8d7aa944e45d70` |
| `prepared-visual-git-object.json`                                           |   1327 | `5794fc5d0efe6a01360a553ff6b44be52e62eca5be2e92a8df86227068018f57` |
| `native-capture-final-0ae170/manifest.json`                                 |   5362 | `2797b9c512be68211de76dfbedc9ccf71c4990974af33443fd48f3a8b60f703c` |
| `capture.mjs`                                                               |  12328 | `72ee46c4699a46706dee761c7b0bc84a8944bfb1a017429728e3fc811b1a4167` |
| Capture: `final-asset-shockwave-qualified/native-effect-assets-webgpu.json` | 313924 | `592722df18abe3c02682d695187fe1182f781ce3040f061714fc4f87d06dba91` |

The reviewer independently read the retained GitHub object responses, verified file hashes and source-tree values, compared authored/downloaded asset data, recomputed frame inventory/cadence and the paused density image difference, and inspected the listed images. Capture execution, assertions within the native harness, encoding and final publication remain attributed to root. No final-source physical RTX 5070 Ti run is asserted.

Publication note: paths above identify entries in the downloadable review archive. Original reviewer files are retained there byte for byte; this repository copy normalizes archive prefixes and typography only.
