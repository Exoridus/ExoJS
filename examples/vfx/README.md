# Native field showcases

Open [Portal Siege](https://exoridus.github.io/ExoJS/playground/examples/vfx/arcane-portal/) to try the interaction. See [running examples locally](../README.md#change-an-example), [VFX composition](../../packages/exojs-vfx/README.md) and the [field ownership contract](../../packages/exojs-vfx/docs/fields.md) before changing a pass.

[Portal Siege](arcane-portal.ts) combines a Tiny Dungeon ward with a localized impact and a portal. Tap the ward or press Space to cast. In [Ink Current](fluid-playground.ts), tap to change pigment, hold to pour and drag to stir a native fluid field. R resets either encounter.

The direct examples and the performance runner retain the [shared measurement scene](../shared/vfx-scene.ts). The following table describes its scenarios, including the two original measurement variants.

## Scenes and composition

| Example                | Native composition                                                                                                                                                                                                                                                      | Interaction and evidence                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Black Hole             | One shared lens/swirl field refracts a captured star chart. `OpticalGlow` adds a dark center, an accretion surface and HDR emission after refraction.                                                                                                                   | Radius and intensity change the field. The star chart and beacon visibly bend; the foreground frame and text remain fixed. `Backdrop` isolates the reference scene.            |
| Inferno                | Five animated sources inject heat, density and upward momentum into one `FluidField`. Temperature gradients feed a shared refraction field before `FluidRenderer` presents fire and cooling smoke.                                                                      | Heat, wind and simulation resolution are live controls. Small procedural embers provide depth cues; they are authored scene objects, not a new particle simulation.            |
| Living Fog             | A single shared fluid domain surrounds three static circle obstacles and a moving character obstacle. A localized force source follows the character.                                                                                                                   | Move the pointer to stir, change wind and source density, or pulse a radial disturbance. The physical obstacle silhouettes remain distinct from density diagnostics.           |
| Arcane Portal          | A moving analytic emissive surface follows a shared lens and swirl field over a visible chamber and dais.                                                                                                                                                               | Radius and intensity change both the local surface and background displacement. The aperture follows a reproducible path; native pause and step controls inspect its movement. |
| Shockwave / Impact Lab | A bounded wave pool contributes to one distortion field and one background capture.                                                                                                                                                                                     | Click to add overlapping waves. Automatic alternating impacts demonstrate simultaneous sources; foreground telemetry stays outside the boundary.                               |
| Energy Shield          | A refracting field and procedural shield surface share position and radius. Eight bounded hit records animate local rings.                                                                                                                                              | Click inside the shield for local reactions; automatic hits demonstrate overlap. Expired reactions never reappear after long elapsed time.                                     |
| Fluid Playground       | Three colored sources, a controllable obstacle and the same GPU solver used by the polished scenes.                                                                                                                                                                     | Drag to inject dye and momentum. The native source panel controls temperature, vorticity, continuous emission, and a bar or moving circle obstacle.                            |
| Combined Explosion     | An explosion asset cues a lightmap point-light flash, device particle debris and a fluid fire impulse. `DensityMedium` reads the same fluid, so smoke dims the flash, a line light and a sun light.                                                                     | Smoke extinction and flash intensity are live. Set extinction to zero to compare the lights without the medium. Crates cast ordinary occluder shadows.                         |
| Projectile Impact      | A device particle trail with curl deposits a per-frame snapshot that bends the wall through one distortion map, and smoke into a MacCormack fluid. An impact asset's cues start the shockwave.                                                                          | Particle haze strength and the smoke deposit are live. The impact rings are asset layers; the shockwave, sparks and smoke react to the asset's `shockwave` and `smoke` cues.   |
| Character Transport    | A sprite dissolves into device particles sampled from its own pixels through a shape field, streams with GPU trails to a pad, bends the scene through a particle-fed distortion map, stirs a fluid wisp and moves a point light, then a shape-paired morph rebuilds it. | Time scale, scene bend, light and wisp toggle; Replay and pause. WebGPU only: device particles and fields have no WebGL2 path.                                                 |
| Swarm Arena            | Every drone wall hit plays an impact asset whose `gpu-particles` layer is pooled into one world-space population. Sparks collide with a GPU occupancy raster of the walls and keep detached ribbons.                                                                    | The drone count scales the number of concurrent effect instances. Wall collision and the sigil, which emits dust through shape sampling of a rotating field, are toggles.      |

Black-hole lensing and the accretion surface are physically inspired. Smoke and fire are two-dimensional field rendering with approximate directional lighting. None of these examples claim general-relativistic optics, combustion chemistry, a three-dimensional volume or authoritative gameplay physics.

## Measurement controls

The bottom bar is native ExoJS UI. `Space` toggles playback, `R` resets history, `Right` advances one fixed 1/60-second scene step, and `V` cycles the displayed view. The `Pulse` button injects a disturbance; `R` resets history. The pointer interacts with the native scene rather than a DOM overlay.

The main intensity slider controls optical strength, fire heat, or fluid source density according to the scene. The second slider controls optical radius or wind. Changing a fluid source's density affects new injection; existing fog dissipates according to the solver's configured rate. Use `Reset` after changing density to compare initial fog states.

| Preset   | Fluid simulation | Shared distortion field | Pressure iterations |
| -------- | ---------------- | ----------------------- | ------------------- |
| Low      | 96 x 48          | 192 x 96                | 32                  |
| Balanced | 160 x 69         | 320 x 160               | 32                  |
| High     | 256 x 111        | 512 x 256               | 32                  |

The domain stays 1200 x 520 world units. Presentation resolution is independent of these simulation presets. Increasing simulation resolution changes transport detail and bandwidth; it does not claim a particular frame rate. The native status line shows the active backend, simulation dimensions, iterations, latest solver passes and logical field storage.

Living Fog uses vorticity confinement strength 3 to preserve a smooth large-area field and the traveler's wake at these coarse simulation resolutions. High confinement can amplify grid-scale ripples, especially along density edges. Inspect the separate Density and Velocity views when increasing it; lower confinement or a finer simulation grid may be necessary for the intended appearance. This is a visual quality limit of the bounded field simulation, not a change to the pressure solver or its numerical qualification.

`Showcase` uses the authored appearance. Fluid diagnostics separately show density, temperature or qualitative velocity. Velocity colors use signed red and green components around neutral gray; the underlying solver uses staggered face values, so this is not a vector-arrow or divergence visualization. Optical scenes instead expose `Backdrop` and `Flow field` views. Debug colors are never fed back into simulation or refraction.

## Ownership and ordering

The scene owns its fields, presentation passes, filters and authored geometry through the native scene lifetime. A `FluidRenderer` borrows its `FluidField`; destroying a presenter leaves the shared simulation alive. Source parameters and obstacles are mutable native objects. All feedback uses the field module's persistent ping-pong resources.

Optical surfaces can carry additive RGB at zero alpha. Composite them over the scene before output tone mapping. An isolated transparent, tone-mapped export cannot preserve that additive light through ordinary alpha compositing; this does not change the refraction pass's transparent-target contract.

Inferno explicitly performs these operations in order: advance the fluid, render the temperature-derived distortion field, capture and refract the background once, draw the colored fluid, then draw the brazier, embers and foreground frame. Living Fog and Fluid Playground draw their backgrounds directly because they have no refraction contributors. Cameras observe the same domain and do not advance it a second time.

Reset, simulation resize and backend recovery clear history. Ordinary rendering pauses while a context or device is unavailable. These examples intentionally use closed simulation boundaries; they are bounded visual domains, not infinite atmospheric flow.

## Reproduction and qualification

Build the repository and generate the example companions before opening these entries in the native Playground. For measurements, use the [local qualification guide](../../packages/exojs-vfx/docs/qualification.md) and its tracked performance runner. It verifies the actual adapter, records complete native scene costs and preserves raw samples. Software-renderer captures demonstrate behavior and appearance; they do not qualify physical GPU performance.

The shared scene exposes `window.__EXO_VFX_EXAMPLE__` for automation. Its `app`, `scene` and `mode` references point to the running native objects. `scene.step()`, `reset()`, `playing`, `panel.set(...)` and `getQualificationMetrics()` support reproducible review. `setQualificationSourceCount(0 | 8 | 32)` on Shockwave Lab holds that many controlled visible contributors while preserving the complete scene and shared composition path; passing `null` restores interactive wave behavior. The general accepted range is 0 through 32.

Exact frame claims require fixed scene steps. A capture that prewarms only the simulation must say so, and a time-sampled video must record its simulation cadence. Such captures are visual evidence, not measurements of real-time frame pacing. Report full effect timing separately through the normal application frame loop.

See the [VFX module guide](../../packages/exojs-vfx/README.md) for reusable API contracts, precision limits, field sampling and future particle integration.
