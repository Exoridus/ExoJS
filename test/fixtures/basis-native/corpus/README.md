# Native Basis qualification corpus

All source pixels are original deterministic procedural data dedicated to the public domain under CC0-1.0. `scripts/lib/basis-corpus.ts` defines smooth gradients, detailed interference patterns, pixel art, a transparent sprite atlas, a linear normal map and smooth transparent edges. Files ending in `.rgba` contain tightly packed, top-down RGBA8 source pixels. The manifest records source and container hashes, the encoder revision and the downloaded encoder hashes.

Regenerate the committed corpus with `pnpm exec tsx scripts/generate-native-basis-corpus.ts`. Encoding uses the official Basis Universal encoder solely as development tooling; it is not a production dependency. The source oracle is independent of every decoder. The official shipped transcoder supplies a second, differential oracle after the source has undergone lossy encoding. Authored mip generation is enabled.

Generate performance inputs without committing them with `pnpm exec tsx scripts/generate-native-basis-corpus.ts --sizes 256,512,1024,2048,4096 --patterns gradient,detail,atlas --output .workspace/basis-performance`. Generate additional odd dimensions with `--odd` and a separate output directory. Generated source and compressed files can be large; the requested maximum is 4096 pixels per side.
