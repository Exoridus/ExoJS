# RTX 5070 Ti qualification procedure

**Procedure only: these physical-hardware commands have not been executed for this delivery.** The retained measurements use SwiftShader. Run this campaign in an agreed exclusive GPU window, independently of the maintainer's v0.21 release qualification. Use separate clones, leave release worktrees untouched, and run build/test/browser/benchmark processes serially. Record OS, NVIDIA driver, GPU UUID, power policy, temperatures and competing workloads before and after.

## 1. Freeze and build both inputs

The following Bash commands assume Node 24, the repository-declared pnpm version, Git and a working graphical session with the NVIDIA driver. Start in a new parent directory. The candidate is the final implementation-and-example source commit; its runtime is identical to reviewed `7bae9a6a7e1e0da74e989e6f5029718ca3749921`.

```sh
set -e
git clone --no-checkout https://github.com/Exoridus/ExoJS.git exo-vfx-baseline
git -C exo-vfx-baseline checkout --detach 243ccb49dc10f2906e0ef3b1bd0b03bb50a3331b
git clone --no-checkout https://github.com/Exoridus/ExoJS.git exo-vfx-candidate
git -C exo-vfx-candidate checkout --detach 029159bfcdea5711a586a1326ac2b90dfa4fcf93
for vfx_tree in exo-vfx-baseline exo-vfx-candidate
do
  (
    cd "$vfx_tree"
    mkdir -p .workspace/rtx-v022-build
    node --version > .workspace/rtx-v022-build/node.txt
    pnpm --version > .workspace/rtx-v022-build/pnpm.txt
    pnpm install --frozen-lockfile > .workspace/rtx-v022-build/install.log 2>&1
    pnpm build > .workspace/rtx-v022-build/build.log 2>&1
    node --import tsx scripts/check-dist-fresh.ts > .workspace/rtx-v022-build/freshness.log 2>&1
    git rev-parse HEAD HEAD^{tree} > .workspace/rtx-v022-build/revisions.txt
    git status --porcelain > .workspace/rtx-v022-build/status.txt
    test ! -s .workspace/rtx-v022-build/status.txt
    cp dist/source-stamp.json .workspace/rtx-v022-build/source-stamp.json
    sha256sum pnpm-lock.yaml > .workspace/rtx-v022-build/lock.sha256
  )
done
cd exo-vfx-candidate
pnpm exec playwright install chromium > .workspace/rtx-v022-build/browser-install.log 2>&1
vfx_browser=$(node --input-type=module -e "import { chromium } from 'playwright'; process.stdout.write(chromium.executablePath());")
sha256sum "$vfx_browser" > .workspace/rtx-v022-build/browser.sha256
mkdir .workspace/rtx-v022-populations
```

Expected runtime source stamps are baseline `40a8f069031828cdcb7e902fbcea6bc2959c541f` and candidate `8d30d85a63aab5ce81ec6b45aeb804bb13c0d541`. The runner fingerprints every production ESM JavaScript file; retain those manifests, not just commit labels. The recorded software campaign's ESM digests were baseline `7463ea7578c36cc44ecb45ba6d763b334f7c1534def984921e8d00ffb0000080` and candidate `f4f5c5fd43331eac82dfea071d2966745af3771dc8bb22a8ef8965b6b915ad2f`. Explain any reproducible-build difference before comparing results.

## 2. Three independent production population processes

```sh
for vfx_run in 1 2 3
do
  test ! -e ".workspace/rtx-v022-populations/run${vfx_run}.json"
  node --import tsx scripts/perf/gpu-particle-population-benchmark.ts \
    --baseline ../exo-vfx-baseline/dist --candidate ./dist \
    --browser "$vfx_browser" --modes webgpu \
    --counts 128,4096,32768,131072 --repetitions 5 \
    --require-hardware --expected-adapter "5070 Ti" \
    --output ".workspace/rtx-v022-populations/run${vfx_run}.json" \
    > ".workspace/rtx-v022-populations/run${vfx_run}.log" 2>&1
done
```

Each invocation starts and closes its own browser and alternates baseline/candidate order. Do not add SwiftShader, software Vulkan or fallback flags. Both hardware recognition and the model substring must pass on the active adapter; masked, unknown or fallback adapters do not qualify. Each complete report must contain 24 cells and five samples per cell, clean input trees, expected live counts (dense: capacity; sparse: min(128, capacity); expiry: zero), and no GPU errors. Preserve failures and partial reports under their original names; use a new directory for a retry.

## 3. Density quality sweep after population processes exit

```sh
node --import tsx scripts/qualification/density-transmission.ts \
  --backend webgl2,webgpu --size 1024 --lights 16 \
  --frames 120 --warmup 60 --repeats 3 --samples 0,4,16,64 \
  --expect-adapter "RTX 5070 Ti" --executable-path "$vfx_browser" \
  --output .workspace/rtx-v022-density \
  > .workspace/rtx-v022-build/density-command.log 2>&1
```

This runner requires a **new directory under `.workspace`**, enforces a clean tree and uses a headed browser by default. It rejects an unverified active renderer. Omit `--software`, `--software-vulkan` and `--allow-dirty`; do not weaken adapter checks to obtain results. Expect six successful backend/repeat jobs, 24 profiles and 2,880 measured frames, with identical source hashes before/after. This is a source-module Lightmap comparison against its zero-medium arm, not production-bundle or old-release density timing.

## 4. Retain and interpret the evidence

Archive both build logs/stamps/lock hashes, browser binary hash, driver/environment record, all runner JSON/configs/logs and exit outcomes. Hash the archive contents. Independently recompute every uint64 timestamp difference and live-count expectation. Report medians of the three run medians plus their range and all raw samples, including slower workloads. Keep CPU submission, GPU compute timestamps, explicit completion waits, startup and bytes separate. Compute timestamps exclude uploads/copies/rendering/query resolution; unavailable timestamps remain null. Density GPU observations are asynchronous and may repeat rather than match the current CPU frame. Neither runner establishes unconstrained frame rate, complete visual acceptance or the remaining VFX workloads. No release or merge follows automatically from a passing campaign.
