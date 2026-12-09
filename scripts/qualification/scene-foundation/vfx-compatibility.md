# Bounded unified VFX integration qualification

## Scope and immutable input

The independent unified VFX candidate was inspected and extracted at commit `1c31f4e1b5f3c74669ef9c23e829880b8da028df` (PR #1285). All 115 files under `packages/exojs-vfx` were copied with `git archive` into a private qualification directory. Every copied file was compared byte for byte with `git show` at that commit. No VFX branch, source file, test assertion, package manifest or independent particle implementation was modified or merged into the foundation branch.

The copied package tree has SHA-256 `fb9c1306faeeaf81bc8a6f10459763939c819a1da513c21dbb035a94937fd529`. This digest hashes sorted records of `repository-path`, a NUL separator, the file SHA-256 and a newline. Individual input identities for the bounded checks are:

| Original VFX path                   | SHA-256                                                            |
| ----------------------------------- | ------------------------------------------------------------------ |
| `src/GpuField.ts`                   | `0cf9cf627679b32be3b75bc633ec4aa7199395a1a4fb8513765907334fef05a9` |
| `src/DistortionPass.ts`             | `5241e5cad90e8c0ddbc20b90edb6a57a3752ea08fa10ae7e64966d6db0d77722` |
| `src/RefractionFilter.ts`           | `de57c9edc30f55e20fb76eb04a3c53c0d165058c52f42c043025b3f8fef71fd6` |
| `test/gpu-field.test.ts`            | `052068af2acafed1016c44106594a0ff1295e9e31c9f5cdba03a7c7f84e65176` |
| `test/distortion-contracts.test.ts` | `a818f18b94c8e9e3a67a7e7be8ae107639c0d599b745bd2c875ebcd50d3a81ba` |
| `test/composition.test.ts`          | `3584b9aab7113c40723984ecf383642afd8824d6b1aea75badcc568e2eb5d32f` |

### Latest PR observation

A later read-only PR observation identified head `6af34e6fde54955cdfd370f024f77bbcdcd933fe`, still based on `3f12358929f48409275fb8e584d92b2a05939bb9`, while its description still named the older implementation identity. The latest package was preserved separately: its 115-file copied-tree SHA-256 is `32c440784fa7d92cd79f9763ac7e9311edeb8962478f28bb75ccbba2e3c0f787`. The previous extraction and results remain intact.

The three bounded implementation entries, three original test entries and all their package-local transitive dependencies form a 26-file closure. Every file in that closure is byte-identical between the two heads, including type-only dependencies and shader sources. No duplicate test run was performed solely for a head change that left those inputs unchanged. `EnergyBeam` is also byte-identical, so the identified member migration remains applicable.

The latest VFX runtime changes are limited to motion/stage-aware particle field deposition, staggered velocity injection in its shader, and the optional GPU composition layer's emission cap and `exportMotion` validation. `GpuField`, distortion/refraction, camera/view/material/pass interfaces and the bounded CPU composition inputs did not change. The independent particle population implementation also changed outside this package, and the independent PR revised aggregate budget documentation. Those changes are not adopted or qualified by this foundation branch. The full-package compiler diagnostic counts below belong to the original `1c31f4e1b5f3c74669ef9c23e829880b8da028df` extraction; they are not relabeled as a full latest-head integration check.

## Executed checks

| Check                                                                                                                              | Result                                                       | Meaning                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original `GpuField`, `DistortionPass`, `RefractionFilter` and their transitive imports against candidate public source entrypoints | Pass                                                         | Canonical strict extension compiler settings, including exact optional properties and unchecked-index handling, accept the field/camera/render-pass seam. |
| The same original implementation entries against rebuilt public Core and renderer-SDK declarations                                 | Pass                                                         | Resolution audit observes 474 built declaration files and no Core implementation source fallback.                                                         |
| Original `gpu-field`, `distortion-contracts`, `composition` unit suites against candidate Core                                     | 71 tests passed in 3 files                                   | Existing resource ownership/publication/recovery, distortion mapping/composition and effect lifecycle assertions execute unchanged.                       |
| Entire extracted VFX source against clean `next` at `3f12358929f48409275fb8e584d92b2a05939bb9`                                     | 9 diagnostics                                                | Independent VFX particle additions are not present in the baseline.                                                                                       |
| Entire extracted VFX source against foundation candidate source                                                                    | The same 9 diagnostics plus 2 `EnergyBeam.width` diagnostics | The generalized drawable hierarchy creates one concrete additional public member migration.                                                               |

The unit run uses the repository's canonical Vitest configuration, real shader/worker transforms, public Core and particle source aliases, and standard jsdom setup. The only configuration changes are the extracted test paths, one additional VFX package source condition, and a single worker. These tests use their original fake backends and filter interception; they do not establish native distortion pixels, GPU throughput, physical-hardware behavior, or compatibility of the entire independent VFX candidate. Runtime execution of the CPU composition fixtures is not represented as a successful typecheck of every composition or GPU-particle implementation.

A subsequent source-side run after the foundation's lifecycle corrections froze reran the three original suites from the latest `6af34e6fde54955cdfd370f024f77bbcdcd933fe` extraction. All 71 tests passed again. The candidate runtime source-tree SHA-256 was `1eab6b709d30c0c2a003821d4679646f9e7676edbdc4f00a836067d5e0404677` before and after the run, covering 1,489 tracked or untracked source files under `src/` and `packages/*/src/`. The preserved manifest also fingerprints the canonical Vitest configuration, isolated redirect configuration and complete log. This rerun was required by the changed Core lifecycle behavior, rather than by the byte-identical VFX inputs.

This evidence is a source-stage integration check of the shared, uncommitted foundation candidate. Git HEAD was still `3f12358929f48409275fb8e584d92b2a05939bb9` during the monitored rerun. Final frozen-head and built-declaration identities must accompany its final qualification record.

A subsequent public-declaration check compiled the unchanged bounded entries from VFX head `6af34e6fde54955cdfd370f024f77bbcdcd933fe` against rebuilt Core at published foundation commit `a3f0c3280fd7b4fecd3f85b58f655e549c14d699` plus two approved Sprite `@internal` annotation corrections. The embedded build identity was `a3f0c32-dirty`; this is not relabeled as a clean-head artifact. Compilation passed with canonical strict extension settings. The `--listFiles` audit resolved 474 engine files under `dist/`, no engine implementation files under `src/`, and no workspace-package implementation fallback. The sole admitted engine source-side file was the explicitly listed ambient `src/typings.d.ts`.

The complete 1,063-file `dist/esm/**/*.d.ts` tree had SHA-256 `01c4afd40e1f260eb2b05aef76a9413cfcfeca24db38299f3afe8750853cd1ce` before and after compilation, using the sorted path/content hashing convention above. The bounded declaration configuration SHA-256 was `7306774e08be783f23e4f01024496353b559293e5052e60cf477c31a787509ae`. A final clean publication/build may repeat this bounded check with its own exact artifact identity; neither this pass nor the original unit tests qualifies the independent particle additions or resolves the `EnergyBeam.width` migration.

## Required integration work

### Newly inherited dimensions and EnergyBeam

[`EnergyBeam`](https://github.com/Exoridus/ExoJS/blob/1c31f4e1b5f3c74669ef9c23e829880b8da028df/packages/exojs-vfx/src/EnergyBeam.ts) extends `Mesh` and declares `public width: number` for beam thickness. Generalized parenting makes `Mesh` inherit the existing `Container.width` accessor. TypeScript therefore reports TS2610 (instance field overriding an accessor) and TS4114 (missing explicit override) at `EnergyBeam.ts:38`. Neither diagnostic occurs with the clean baseline source. This is a concrete compatibility consequence of the new public hierarchy, not an unrelated particle dependency failure.

The VFX owner should make the member contract deliberate. One option keeps `EnergyBeamOptions.width` as a construction input and names the mutable thickness `beamWidth`; ordinary `width` then retains the inherited geometry-size meaning. An explicitly overridden accessor backed by private thickness storage can preserve the existing property spelling, but must document its specialized semantics. Adding only an `override` keyword to the existing field does not resolve TS2610. This foundation branch does not choose or implement that migration on the independent VFX branch.

### Independent particle contracts

Both baseline and candidate lack the VFX branch's particle population fields and methods `gpuPopulation`, `populationOwnership`, `getParticleTransform` and `emitGpu`, and exports `GpuParticleProgram`, `GpuParticleProgramOptions`, `GpuParticleRange` and `AttachedSpawn`. Those account for eight missing-member/export diagnostics; the ninth is a consequent implicit-any callback parameter in `GpuParticleEffectLayerType`. They require the independent VFX/particle work to land under its own review. The foundation integration check neither ports these additions nor suppresses their diagnostics.

### Camera, field publication and scheduling

`DistortionPass` continues to use positional `View` construction, center/size mutation and `RenderingContext.renderTo`. `RefractionFilter` continues to read projection/inverse matrices and `RenderTexture.getViewport(view)`. These signatures remain available, and the bounded strict compile and original tests now provide executable evidence for the seam.

`GpuField` retains ownership of its numeric ping-pong textures, backend identity, orientation, publication revision and recovery generation. The field producer must execute once before all camera consumers. A demand-driven preview that samples a newly published field must call `requestRender()`; a field swap is not an ordinary node-content mutation. Camera motion does not reset a world-domain field, and presentation does not advance its simulation. Independent pipelines continue to need independent mutable pass instances.

## Reproduction

Run these commands from an independently installed foundation checkout containing the latest inspected immutable VFX commit. The scratch directory is an extraction destination; it is not a workspace package or merged dependency. Preserve an earlier run directory before repeating the campaign. To reproduce the historical full-package diagnostic counts, select `1c31f4e1b5f3c74669ef9c23e829880b8da028df` instead.

```bash
mkdir -p .workspace/foundation/vfx-compatibility
git archive 6af34e6fde54955cdfd370f024f77bbcdcd933fe packages/exojs-vfx |
  tar -x -C .workspace/foundation/vfx-compatibility
```

Create `tsconfig.focus-source.json` in that extraction directory:

```json
{
  "extends": ["../../../packages/exojs-config/typescript/extension.json", "../../../packages/exojs-config/typescript/workspace-paths.json"],
  "compilerOptions": {
    "customConditions": ["@codexo/exojs-source", "@codexo/exojs-particles-source", "@codexo/exojs-vfx-source"]
  },
  "files": [
    "packages/exojs-vfx/src/GpuField.ts",
    "packages/exojs-vfx/src/DistortionPass.ts",
    "packages/exojs-vfx/src/RefractionFilter.ts",
    "../../../src/typings.d.ts"
  ],
  "include": [],
  "exclude": []
}
```

Create `vitest.config.ts` beside it:

```ts
import { createJsdomTestProject } from '@codexo/exojs-config/vitest';
import { defineConfig } from 'vitest/config';
import canonical from '../../../vitest.config.ts';

const condition = '@codexo/exojs-vfx-source';
export default defineConfig({
  ...canonical,
  resolve: {
    ...canonical.resolve,
    conditions: [...(canonical.resolve?.conditions ?? []), condition],
  },
  ssr: {
    ...canonical.ssr,
    resolve: {
      ...canonical.ssr?.resolve,
      conditions: [...(canonical.ssr?.resolve?.conditions ?? []), condition],
    },
  },
  test: {
    ...canonical.test,
    maxWorkers: 1,
    projects: [
      createJsdomTestProject({
        name: 'vfx-foundation-compat',
        include: ['.workspace/foundation/vfx-compatibility/packages/exojs-vfx/test/{gpu-field,distortion-contracts,composition}.test.ts'],
      }),
    ],
  },
});
```

Then run the unchanged original inputs:

```bash
pnpm exec exo-tsc --noEmit -p .workspace/foundation/vfx-compatibility/tsconfig.focus-source.json
pnpm exec vitest run --config .workspace/foundation/vfx-compatibility/vitest.config.ts --project vfx-foundation-compat
```

After the candidate's canonical build, create `tsconfig.focus-declarations.json` beside the source configuration to check the published declaration surface without the Core source conditions:

```json
{
  "extends": "./tsconfig.focus-source.json",
  "compilerOptions": {
    "customConditions": ["@codexo/exojs-vfx-source"],
    "paths": {
      "@codexo/exojs": ["../../../dist/esm/index.d.ts"],
      "@codexo/exojs/renderer-sdk": ["../../../dist/esm/renderer-sdk.d.ts"],
      "@codexo/exojs/particles": ["../../../dist/esm/particles/index.d.ts"]
    }
  }
}
```

```bash
pnpm exec exo-tsc --noEmit --listFiles -p .workspace/foundation/vfx-compatibility/tsconfig.focus-declarations.json
```

Preserve the complete compiler output and inspect its file list: Core and renderer-SDK dependencies must resolve to built `.d.ts` files, with no silent fallback to engine implementation sources. Preserve the declaration-tree fingerprint before and after the check alongside the build revision.

The full-source diagnostic replaces the three implementation roots with an `include` of `packages/exojs-vfx/src/**/*.ts`, retaining the engine global declarations. Run it against each checkout's canonical public source mappings without changing the extracted VFX files. Keep the nonzero exit statuses and complete compiler output; do not remove the incompatible files or weaken compiler flags to produce a nominal pass.
