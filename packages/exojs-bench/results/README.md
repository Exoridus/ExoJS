# Benchmark evidence

Existing profile JSON files are immutable historical evidence. Their schemas, signatures, source identities and provenance remain unchanged. The website continues to validate and display them using the historical reader.

New acquisitions use `pnpm bench`; see [the harness README](../README.md). Keep each complete result bundle, including worker results, supervisor receipts, failed attempts and monitored load logs. `pnpm bench --report=<benchmark.json>` regenerates analytical views without measurements. `pnpm bench --qualify=<benchmark.json>` validates release evidence without starting a browser.

Reviewed unified documents can be staged under `unified/`. The website validates their schema and recomputes policy findings, but a flat JSON on the site cannot itself verify a separately retained evidence bundle. Its label makes that limitation explicit. Staging and publication require the normal review; benchmark acquisition never publishes automatically.

Archived competitive sessions remain readable with `pnpm bench --report=<competitive.json>`. The internal `src/runComparison.ts` utility remains a read-only reader for historical multi-file reference inputs; it is not an acquisition command and cannot promote a new release.
