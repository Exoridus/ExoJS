# Release benchmark

`pnpm bench:release` uses the reference rendering and physics catalogs and the competitive standard rendering catalog. Each of three rounds runs those domains serially in fresh processes. Reference workloads keep their existing per-load warmup, frame and step budgets; competitive workloads use the timing profile, 90 warmup frames and 300 timed frames. The same cell settings apply to every supported arm. Phaser's missing WebGPU arm and other catalog coverage gaps do not get zero measurements. Correctness failures and runtime errors stop qualification. Budget exits and physics samples below the clock floor are recorded with their reasons and omitted from comparisons.

## Run it

Use a separate, clean checkout of the final release tag (created locally by `release:cut`), after the selected engine candidates have been integrated. Make sure `HEAD`, the tag and Core's package version agree. The default command requires this even if another checkout has already measured the same version number.

```sh
pnpm bootstrap
pnpm exec playwright install chromium
pnpm build
pnpm bench:release --dry-run
pnpm bench:release --smoke
pnpm bench:release
```

Run the last command only on the benchmark host. On hosts where the platform version is not detectable, pass the actual OS major version with `--platform=<major>[-beta]`. Relative output paths are relative to `packages/exojs-bench`; use the default ignored `.workspace/output/release-*`, another ignored path or an absolute path outside the checkout. The output directory must be new.

`--smoke` measures three small functional stages (software WebGL2 and CPU); `--diagnostic` runs the full plan without idle or hardware admission. Both exercise the production ESM route and write unverified results. Neither can create a release profile. Normal `bench:reference`, `bench:competitive`, and package-local `bench:compare` remain available for narrower or historical investigations. Their source-served timing is a different executable path from the release benchmark.

The release harness resolves Core and its built-in modules to `dist/esm`, the same production modules a package consumer can load. It checks the existing build source stamp and emitted build version and revision, hashes executable files by relative path and bytes, and rechecks source and executable identities after each acquisition. The browser driver, library versions, backends, GPU observations, exact Git commit/tree, driver, OS, power scheme where readable, and measurement timestamps are recorded. A fingerprint identifies the files measured on this host; it is not an attestation about an independently rebuilt CI tarball. Keep production consumer and project-specific evidence alongside the release assessment, as a separate experiment with its own build and workloads.

## Machine ownership and load policy

The release, reference, competitive and matrix gate commands contend for the same lock across working trees: `%ProgramData%\exojs-benchmark.lock` on Windows and `/tmp/exojs-benchmark.lock` on POSIX hosts. The shared directory must be accessible to the benchmark user; acquisition errors fail closed. Wait for a live owner. After interruption or an OS/process failure, inspect the recorded PID and confirm all its workers and browsers have exited before running `pnpm bench:release --unlock`. A live, unreadable or foreign lock is never reclaimed by age.

Qualification currently requires Chromium WebGL2 and WebGPU, with one NVIDIA GPU reported by `nvidia-smi`. WebGL2 must identify the monitored model; Chromium may expose only vendor and architecture for WebGPU, so a non-software NVIDIA device is admitted only when exactly one NVIDIA GPU is monitored. Windows power-plan and driver inventory are best-effort. The monitor itself is portable to hosts with NVIDIA tooling. Other hosts can use functional/diagnostic runs, but a missing or unreliable signal cannot establish idle qualification.

The supervisor samples host CPU counters and a persistent `nvidia-smi` stream at 1 Hz, outside the browser's frame loop. Before every attempt it requires 15 continuous seconds below 15% total CPU and 10% GPU (configurable); it waits at most three times the requested stability interval. During acquisition, three consecutive samples over 80% CPU or 97% GPU, or a missing sample gap over 2.5 seconds, exclude that entire attempt. These are **total-load screens**: benchmark work can itself cross a ceiling, and a brief or low-intensity competing workload can escape detection. The sample logs record what was observed, without claiming that every work item on the machine was attributed.

Use `--help` for limits. Each contaminated segment is repeated once by default (maximum twice), from a fresh process after a new preflight. Failed commands and preflight failures terminate the run. Each attempt keeps its original checkpoint and results, the load log, and the command log reference; `attempts.jsonl` records the decision and reason. A `started` attempt without a terminal event, or a run without `finished.json`, is incomplete. Keep its evidence and use a new directory. CPU/physics sample arrays are kept in the JSON; p99 is reported when there are at least 100 samples. Physics samples may be batch averages. Competitive reports and the reference comparison remain distinct.

## Review and promote

The qualified run generates a signed profile in `profile/` and a Markdown comparison. Review the evidence, exclusions, workload equivalence and run spread before promotion. The competitive reports are diagnostics, not an automatic engine ranking or a release performance gate.

```sh
pnpm bench:release --promote=/absolute/path/to/profile/<profile>.json
pnpm verify:bench-results
```

Promotion checks the local release tag against the recorded commit and tree. It writes a new file under `results/` with a machine, version and revision-specific slug; it refuses to replace any file. Keep the whole raw acquisition separately for review. The older committed profiles still render with their measured version and historical status. New profiles display the exact release and revision plus the measured runtime fingerprint in full provenance.

Submit the profile as a reviewed data-only change, after the tag exists. Pages picks up profiles through its existing site builds and deployment, so a released profile can follow the tag without changing it. Shared CI does not acquire or promote results and no publish or merge occurs on promotion. A later release needs its own tagged acquisition.
