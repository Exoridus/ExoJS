# Final physical hardware qualification campaign

## Scope and evidence boundary

No physical RTX 5070 Ti was available in the development environment. Native WebGL2 and WebGPU correctness diagnostics ran on an explicitly identified software adapter. Those observations establish neither physical GPU execution time nor hardware qualification.

Use the existing [canonical benchmark runner](../../../packages/exojs-bench/README.md), [measurement contract](../../../packages/exojs-bench/docs/harness.md) and [release qualifier](../../../packages/exojs-bench/docs/release-benchmark.md). Do not acquire another benchmark format. Keep the final candidate fixed throughout one campaign; a source correction requires a new executable identity and affected measurements.

The focused plan below was accepted by the canonical planner: **156 cells per runtime**, 52 workload/backend/configuration combinations, three independent repetitions, and 60,840 total rendering frames including warmup. At a hypothetical stable 60 Hz its sampling alone takes 16.9 minutes per runtime, or 33.8 minutes for the matched pair. Startup, load/idle admission, slow frames and teardown add time. This is a bounded sampling plan, not a measured duration guarantee.

## Prepare two isolated, clean checkouts

Run the following from the maintainer's ordinary clone in a shell with Git, Node 24, the repository's pinned pnpm and NVIDIA telemetry available. Resolve the final Draft PR head once; do not keep following a moving branch during acquisition.

```sh
git fetch origin next feat/v022-scene-foundation
foundation_candidate=$(git rev-parse origin/feat/v022-scene-foundation)
foundation_baseline=3f12358929f48409275fb8e584d92b2a05939bb9
git worktree add --detach ../exojs-v022-baseline "$foundation_baseline"
git worktree add --detach ../exojs-v022-candidate "$foundation_candidate"
```

In **each** worktree, separately install and build. Never share writable node_modules or dist directories. The build source stamp and actual emitted modules must agree with the selected runtime.

```sh
pnpm install --frozen-lockfile
pnpm build:all
pnpm exec playwright install chromium
pnpm dist:check
git status --porcelain
git rev-parse HEAD
nvidia-smi --query-gpu=name,uuid,driver_version --format=csv
```

The tracked working tree must be clean. Keep generated build products untracked according to repository policy. Preserve the command output with the campaign. The canonical runner records runtime and harness commit/tree identity separately, served executable fingerprints, browser identity, dependency versions, actual adapter evidence, monitor receipts and continuous load samples. Verify these recorded identities; a requested GPU name is insufficient.

## Acquire the matched focused campaign

Run the command once in each prepared worktree with a **different, new absolute output directory**. Close other GPU workloads and browsers first. Do not run builds, unit tests, captures, profilers or a second benchmark concurrently. The runner's machine-wide lease and idle checks remain enabled.

First inspect the exact plan:

```sh
pnpm bench --domain=rendering --engine=exojs --backend=webgl2,webgpu \
  --scenario=static-heavy,dynamic-heavy,dirty-1,dirty-10,deep-hierarchy,split-screen,mixed-material,mixed-sprite-mesh-static,filter-chain-2,mask-clip-animated,composite,ui-layout-update,lifecycle-churn \
  --config=current,retained --load=primary --runs=3 \
  --instrumentation=timing --monitor --dry-run
```

Then acquire the same plan. Replace only the absolute output directory between baseline and candidate:

```sh
pnpm bench --domain=rendering --engine=exojs --backend=webgl2,webgpu \
  --scenario=static-heavy,dynamic-heavy,dirty-1,dirty-10,deep-hierarchy,split-screen,mixed-material,mixed-sprite-mesh-static,filter-chain-2,mask-clip-animated,composite,ui-layout-update,lifecycle-churn \
  --config=current,retained --load=primary --runs=3 \
  --instrumentation=timing --monitor \
  --out=/absolute/path/exojs-v022-baseline-timing
```

This covers static/dynamic work, sparse mutation, deep transforms, four compatible presentations, materials, mixed geometry, filters, moving masks, repeated-target bloom composition, native UI and lifecycle churn. The existing split-screen archetype deliberately presents the same world rectangle through four views; it is not evidence for every heterogeneous-camera cache case. The separate foundation multiview fixtures qualify independent camera selection and bounded capture behavior. Do not rename those distinct workloads into one speedup claim.

Acquire GPU timers and deeper structural diagnostics in **separate** runs only where ordinary timing or resource counters leave a concrete question. `--instrumentation=gpu,deep` creates separate acquisition passes. Keep their results separate from timing samples; instrumentation changes the workload. WebGL2 elapsed GPU queries and WebGPU render-pass timestamps have different measurement boundaries, and queue-completion latency is not GPU execution time.

## Analyze, retain failures and decide release coverage

Use the emitted `benchmark.json` files:

```sh
pnpm bench --report=/absolute/path/exojs-v022-candidate-timing/benchmark.json \
  --baseline=/absolute/path/exojs-v022-baseline-timing/benchmark.json
pnpm bench --qualify=/absolute/path/exojs-v022-candidate-timing/benchmark.json
pnpm bench --complete=/absolute/path/exojs-v022-candidate-timing/benchmark.json --dry-run
```

Reporting and qualification are read-only. The focused plan is deliberately smaller than full release policy, which also requires its workload/configuration/load union, independent repetitions, both physical backends and existing physics budgets. Inspect the missing-work plan before the final release campaign. When that complete campaign is wanted, acquire only the missing cells through the ordinary runner:

```sh
pnpm bench --complete=/absolute/path/exojs-v022-candidate-timing/benchmark.json
```

Do not delete unfavorable cells or replace a failing attempt with an unexplained retry. A failed/interrupted run remains part of the evidence. Use the canonical resume/completion facilities, preserving original acquisition identities, raw samples, source/executable hashes, worker and supervisor receipts, load continuity, browser/adapter/driver identity and all failure records. A successful report command alone is not release acceptance.

Review per-workload median and tail distributions, CPU update/submission, supported GPU timing, draw/pipeline counts, buffer/texture bytes and resource lifetimes. Explain adverse cells before accepting the candidate. Keep visual acceptance, exact-head CI verdict, independent code review and maintainer merge authorization as separate gates. The PR remains Draft until those requirements are satisfied.
