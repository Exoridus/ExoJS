# Installed ExoPack consumer fixtures

The three text fixtures are copied into a temporary consumer outside the monorepo and built against installed npm archives. They cover passive imports, strict path types, CLI/cooking workflows, multiple packs, ownership, protection, reconstruction and browser streaming. The browser capture also verifies visible colored pixels in both the ordinary packed-texture and cooked-texture canvases; successful resource construction alone cannot pass that rendering check.

`player-uastc.ktx2` is the 720-byte `uastc-mips` output from the official KTX Software 4.4.2 qualification. Its source is the repository-authored 16×16 four-quadrant image at `test/fixtures/color-external/source.png`. It uses the existing `Ktx2AssetProcessor` color/UASTC recipe, including mipmaps. No converter implementation or binary is embedded here.

SHA-256: `91308c7bfaae7f7268b1feeeafb0a2ae75b6b8aff70959046c29efa50c41e02f`.

Reproduce the validated output with the [KTX qualification harness](../../exopack-ktx.ts), using the pinned Linux x64 KTX 4.4.2 tool described in the [pipeline report](../../../../docs/architecture/exopack-pipeline-qualification.md):

```sh
node --import tsx scripts/qualification/exopack-ktx.ts \
  --ktx /path/to/ktx \
  --out .workspace/exopack/ktx-qualification.json
```

The resulting `.workspace/exopack/ktx-cooked/uastc-mips.ktx2` is independently validated and compared across two encodes by that harness. Cross-platform encoder byte identity is not promised. The checked-in fixture lets browser CI exercise the exact cooked representation without downloading an encoder during every renderer run.

The `Native ExoPack installed workflows` GitHub Actions job builds the actual PR head, installs all four npm archives and runs this consumer in the repository's existing Chromium profiles under Xvfb. It retains successful and failed results with package hashes and pixel counts. It provides software-browser evidence and does not qualify physical GPU hardware.
