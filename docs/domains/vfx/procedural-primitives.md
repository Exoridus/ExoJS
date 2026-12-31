# Analytic connections and implicit surfaces

`EnergyBeam` is an ordinary native `Mesh`. It builds a bounded three-layer ribbon between copied local points or borrowed scene nodes. `connectAttachments(start, end)` accepts ordinary nodes and native skeletal sockets; true world transforms are resolved on each `evaluate(time)`, including reparenting and retained-container boundaries. A singular local transform or destroyed endpoint hides the connection. The endpoints, texture and material remain externally owned.

The geometry is analytic: a seed, time and the current endpoints completely determine its shape. Backward evaluation and direct scrubbing are supported. This does not imply reverse numerical simulation for particles or fluids. Geometry runs on the CPU and uses the existing native Mesh renderers on WebGL2 and WebGPU. Segment and branch limits bound work and storage; joined sections use bounded miters, and rendered float32 vertices determine conservative bounds.

```ts
const arc = new EnergyBeam({ segments: 64, branches: 5, seed: 42 });
scene.root.addChild(arc);
arc.connectAttachments(weaponSocket, targetNode);
arc.evaluate(elapsedSeconds);
```

`MetaballField` evaluates up to 128 fixed source slots into a centered numeric `GpuField`. `set` copies one source and coalesces pending edits; `remove` disables its stable slot. Each source contributes a bounded inverse-square density. A unit-weight source has its isolated threshold-one surface at its authored radius. Radius is restricted to `[0.0001, 1000000]` world units to keep arithmetic meaningful on both native shader backends. Sources use one bounded upload table, not a CPU density grid. Render again after edits or recovery; repeated unchanged calls reuse the published surface.

`DensitySurface` borrows a centered scalar field and extracts its R-channel isosurface. It resolves the live texture every draw, uses native orientation and manual bilinear sampling, and antialiases the threshold using derivatives. Its own presentation resolution is independent of the field grid. It can reuse any compatible producer, including a GPU density contributor, without copying or reading back that field.

```ts
const blobs = new MetaballField({ width: 256, height: 128, bounds: { x: 0, y: 0, width: 800, height: 400 } });
const surface = new DensitySurface(blobs.field, { threshold: 1, color: [0.08, 0.7, 0.25] });
blobs.set(0, { x: 350, y: 200, radius: 45 });
blobs.set(1, { x: 420, y: 200, radius: 45 });
// At an explicit native draw boundary:
blobs.render(context.backend);
surface.execute(context);
```

The implicit surface is a visual approximation for merging blobs, slime and energy surfaces. It is not a liquid dynamics solver. Its glossy shading is an artistic material response, and emission does not illuminate other scene objects. Smoke and fog remain continuous participating media and should use `FluidRenderer` and native Lighting density consumption rather than isosurface extraction.

Destroying a surface releases only its target, filter and presentation sprite. The field remains borrowed. Destroying `MetaballField` releases its own two field surfaces, table and filter. External filters remain borrowed. Field publication always alternates separate read/write surfaces; no pass samples its own output attachment.
