# Sources of the homepage scene

The files under `site/public/home/` are checked in. None of this runs during a build.

## Letters and light: `public/home/plaza/`

`site/src/brand/letterforms.json` is the single source of the logo, the icons, the standing letters, their lamps and their collision shapes. After a change to it:

```sh
pnpm --filter @codexo/exojs-examples brand:build --outlines <work>/outlines.json
pnpm --filter @codexo/exojs-examples brand:icons
blender -b --factory-startup --python-exit-code 1 -P site/scripts/home/build-plaza.py -- site/src/brand/letterforms.json <work>/outlines.json <work> 256
python site/scripts/home/pack-maps.py <work> site/public/home/plaza
```

`build-plaza.py` needs Blender 5.2. It extrudes the letters and bakes the open sky by day and the lamps by night with Cycles; the sun stays a light of the engine. `pack-maps.py` needs numpy, OpenCV and Pillow.

The exported `plaza.glb` is then compressed with [glTF Transform](https://gltf-transform.dev) 4.5: `meshopt` at level `medium` with 16 bits for positions, 10 for normals and 16 for texture coordinates. The names of the meshes and the light map coordinates have to stay.

## Figure: `public/home/figure/`

Ixa from the Meridian example, `examples/assets/models/meridian/mantis.glb`, with its far level of detail, eleven of its clips and WebP pictures of 1024 and 512 pixels in place of KTX2. Occlusion, roughness and metal share one picture. Her license is `examples/assets/licenses/meridian.txt`.

## Stills: `public/home/posters/`

They stand in for the scene until its first frame is on the screen, and wherever it cannot run. Take them again after every change to the scene, from a running site:

```sh
pnpm --filter @codexo/exojs-examples home:stills --origin http://localhost:4321/ExoJS/
```

They need a GPU and `cwebp`.

## Examples: `public/home/examples/`

Pictures of the examples of the same names, linked from `site/src/home/HomeUses.tsx`. The rights to what they show are those of the example, see `examples/assets/licenses/`. To take one again from a built site:

```sh
pnpm examples:capture spatial/tide-runner --resolution 960x540 --warmup 150 --out <work>/tide-runner
cwebp -q 82 -m 6 <work>/tide-runner/poster.png -o site/public/home/examples/tide-runner.webp
```
