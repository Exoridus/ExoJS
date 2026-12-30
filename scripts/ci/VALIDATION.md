# Validation

The pre-push hook checks changed-file formatting and selected static integrity rules. Use the smallest relevant test during development, for example `pnpm exec vitest run test/ci/build-artifact.test.ts`, affected package typechecks or one gate group from `pnpm gates typecheck|lint|sync|site`. Production browser, package and site contracts run in hosted CI.

Inspect lane selection with `pnpm lanes --base origin/next`. CI uses dependency-aware selection on ordinary pull requests and falls back conservatively for global, deleted or unknown inputs. Use the `ci:full` label or dispatch **CI** with full qualification for a broad change. The required `verdict` checks that all selected lanes ran successfully. When main receives the equivalent qualified next tree, CI records the reused run and checks release benchmark data.

Production reuse and test selection have different scopes. An integration push can restore `dist` from successful repository CI when the production input diff is empty. Source, versions, build recipes, toolchain, dependencies, assets and unknown inputs invalidate reuse. Verify the archive digest, clean checkout, original producer, toolchain and exact output inventory. Requalification retains the original BuildInfo. Reuse both build JUnit reports only for unchanged inputs, detached docs or the canonical benchmark result. Missing reports run both checks again. Changes to tests, site or workflows still get their planned lanes. Main can reuse the Next verdict only for the same tree or the benchmark result delta. For a Next push changing only the canonical result, require the preceding equivalent Next run's unit, package-unit, performance, static, skip and coverage jobs. Validate the new result, run its data and site tests, enforce JUnit and build and smoke the actual Next site. Missing proof or a full qualification request restores the regular plan. See [Releasing ExoJS](../release/RELEASING.md).

Use **Re-run failed jobs** on the same run for an isolated failure. Browser downloads, dependency setup and other bounded infrastructure operations retry within their own job. Assertions still fail the lane. Check the job summary, JUnit output and failure artifacts. Keep generated logs and visual evidence outside tracked content.

## Browser coverage and captures

Linux CI covers Chromium WebGL2 and WebGPU, as well as Firefox WebGL2. Firefox WebGPU depends on a working adapter and is informational on unsupported hosts. Safari parity is opt-in. Media, device/context recovery, and temporal assertions retain dedicated tests. Software results establish correctness and compatibility. Native lighting checks sample frames around camera cuts and light flashes. Set `EXOJS_LIGHTING_FULL_MOTION=1` for a continuous review clip.

For a fixed frame on a production site build, run:

```sh
pnpm examples:capture sprites-textures/sprite-basics --renderer webgl2 --resolution 640x360 --warmup 6 --frame 12 --out .workspace/visual-review/current/sprite
pnpm examples:capture sprites-textures/sprite-basics --fps 30 --frames 45 --video --out .workspace/visual-review/current/sprite-preview
```

The example runs in the deployed Playground preview document and its import map. Time is sampled on the chosen FPS grid. JSON interactions specify `frame` with a Playwright `key` or normalized `click` pair. Video uses FFmpeg and defaults to VP9 in `preview.webm`. Use `--video --codec av1` for AV1 WebM or `--video --codec h264` for AVC `preview.mp4` when the FFmpeg build includes the encoder. Each video has no audio and the PNG poster comes directly from the first captured frame. Examples with external clocks, real media or worker animation can still depend on their host. Use focused evidence for those behaviors.

### Gallery qualification and production

CI runs the site smoke suites against the downloaded, hash-checked candidate. Pull requests capture the real WebGPU example, a motion clip and edited public examples. The category sample also includes edited examples and the colour canaries. Changes to shared example code, assets or the catalog select the full smoke inventory. Scheduled runs and merge groups run full qualification. The Animation workflow exercises the skeletal examples and both Spine backends. Its four-batch editor capture is an explicit manual diagnostic.

Only Next deployment pushes and Stable release preparation populate the production cache. A cache restore supplies possible hits. Each entry must match the verified site inputs, channel, capture recipe, toolchain and adapter, and its stored file digests. A missing or corrupt entry is recaptured. A failed production can checkpoint completed entries, but only a verified complete catalog may ship. Reuse preserves the producer in `playground-media/verification.json` and binds the product manifest to the new site commit.

For a focused check after building the current site, run `node --import tsx site/scripts/capture-gallery.ts --built-site site/dist --recipe smoke --cache .workspace/gallery-cache`. This replaces the local gallery with the smoke selection. Use `--only` with `--out` for individual diagnostics that leave the site untouched.
