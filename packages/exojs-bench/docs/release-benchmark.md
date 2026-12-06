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
# Optional: stop waiting after eight hours per attempt; allow 60 minutes per subprocess.
pnpm bench:release --idle-timeout=8h --run-timeout=60m
```

Run the last command only on the benchmark host. On hosts where the platform version is not detectable, pass the actual OS major version with `--platform=<major>[-beta]`. Relative output paths are relative to `packages/exojs-bench`; use the default ignored `.workspace/output/release-*`, another ignored path or an absolute path outside the checkout. The output directory must be new.

`--smoke` measures three small functional stages (software WebGL2 and CPU); `--diagnostic` runs the full plan without idle or hardware admission. Both exercise the production ESM route and write unverified results. Neither can create a release profile. Normal `bench:reference`, `bench:competitive`, and package-local `bench:compare` remain available for narrower or historical investigations. Their source-served timing is a different executable path from the release benchmark.

The release harness resolves Core and its built-in modules to `dist/esm`, the same production modules a package consumer can load. It checks the existing build source stamp and emitted build version and revision, hashes executable files by relative path and bytes, and rechecks source and executable identities after each acquisition. The browser driver, library versions, backends, GPU observations, exact Git commit/tree, driver, OS, power scheme where readable, and measurement timestamps are recorded. A fingerprint identifies the files measured on this host; it is not an attestation about an independently rebuilt CI tarball. Keep production consumer and project-specific evidence alongside the release assessment, as a separate experiment with its own build and workloads.

## Machine ownership and load policy

The release, reference, competitive and matrix gate commands contend for the same lock across working trees: `%ProgramData%\exojs-benchmark.lock` on Windows and `/tmp/exojs-benchmark.lock` on POSIX hosts. Release mode waits indefinitely for a live owner and holds the lock while waiting for idle and across its acquisitions. Other workloads can continue. Run the command in a terminal or job that stays alive; no agent session is required. Ctrl+C cancels lock or idle waiting and uses the command supervisor to stop an active owned process tree. After an abnormal exit, inspect the recorded PID and confirm all its workers and browsers have exited before running `pnpm bench:release --unlock`. A live, unreadable or foreign lock is never reclaimed by age.

Qualification currently requires Chromium WebGL2 and WebGPU, with one NVIDIA GPU reported by `nvidia-smi`. WebGL2 must identify the monitored model; Chromium may expose only vendor and architecture for WebGPU, so a non-software NVIDIA device is admitted only when exactly one NVIDIA GPU is monitored. Windows power-plan and driver inventory are best-effort. The monitor itself is portable to hosts with NVIDIA tooling. Other hosts can use functional/diagnostic runs, but a missing or unreliable signal cannot establish idle qualification.

The supervisor uses host CPU counters and a persistent `nvidia-smi` stream at 1 Hz, outside the browser's frame loop. Each attempt needs a continuous stable interval at or below the preflight limits (default: 15 seconds, 15% total CPU and 10% GPU). The first stable interval triggers revision, executable, workload, package, host, driver and power revalidation; a fresh stable interval after that check admits the measurement. A long delay after revalidation forces a new check. Busy waits are unlimited by default; `--idle-timeout=30m` or `--idle-timeout=8h` bounds one attempt's wait, including revalidation, separately from the lock wait. Each subprocess has its own configurable `--run-timeout` (45 minutes by default, two minutes for smoke).

The idle waiter keeps only its current stable window in memory, logs the wait separately in `waits.jsonl`, and backs off progress output to one update every five minutes. Sleep, a wall-clock jump, or a sampling gap over 2.5 seconds resets the stable window. Missing CPU or GPU telemetry for 30 continuous seconds stops waiting with a monitoring error. It is distinct from a busy machine.

During a measurement, a sampling gap, sleep, or unavailable telemetry excludes the attempt. Total CPU/GPU values are evidence only at this stage because they include the benchmark's own work. In particular, a fully utilized GPU is not grounds for rejection. On the Windows RTX 5070 Ti host, NVIDIA's WDDM per-process utilization omitted most graphics processes. Windows performance counters exposed PID-tagged GPU-engine instances and localized CPU counters. Those samples do not establish which changing Chromium descendants own the work, nor how engine utilization maps to load on the measured adapter. The release runner therefore does not claim to exclude concurrent external work during measurement and does not require these counters.

Each contaminated segment is repeated once by default (maximum twice), after fresh preflight, without rerunning earlier accepted segments. Waiting consumes no measurement attempts. An ordinary command failure or lost monitoring capability terminates the run. Full reference and competitive reports must contain every expected cell; a supported cell that explicitly exceeded a budget or fell below the physics clock floor is different from a missing cell. Accepted and rejected attempts keep raw checkpoint/result files, stdout/stderr log references, and streamed `load.jsonl` with the final preflight window and measurement coverage. `attempts.jsonl` records each decision and its reason. A `started` attempt without a terminal event, or a run without `finished.json`, is incomplete. No profile is produced for an incomplete run. CPU/physics sample arrays are kept in the JSON; p99 is reported when there are at least 100 samples. Physics samples may be batch averages.

## Review and promote

The qualified run generates a signed profile in `profile/` and a Markdown comparison. Review the evidence, exclusions, workload equivalence and run spread before promotion. The competitive reports are diagnostics, not an automatic engine ranking or a release performance gate.

```sh
pnpm bench:release --promote=/absolute/path/to/profile/<profile>.json
pnpm verify:bench-results
```

Promotion checks the local release tag against the recorded commit and tree. It writes a new file under `results/` with a machine, version and revision-specific slug; it refuses to replace any file. Keep the whole raw acquisition separately for review. The older committed profiles still render with their measured version and historical status. New profiles display the exact release and revision plus the measured runtime fingerprint in full provenance.

Submit the profile as a reviewed data-only change, after the tag exists. Pages picks up profiles through its existing site builds and deployment, so a released profile can follow the tag without changing it. Shared CI does not acquire or promote results and no publish or merge occurs on promotion. A later release needs its own tagged acquisition.
