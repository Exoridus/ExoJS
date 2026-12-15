# Native ExoPack example fixture

Open **Native ExoPack Content** in the Playground's scenes and assets group.
Amber loads explicitly after mounting. Select Azure and press **Load region**
to observe two scopes sharing one relay resource. Turn **Mounted** off: the
held maps remain valid. Release each region to watch the shared claim count
fall from two to one to zero. **Read next block** independently reads a small
terrain range through the same borrowed pack source, including after unmount.

`examples/assets/packs/content.<sha256>.exopack` is the actual payload used by the native Playground
example. It contains two deterministic 64 × 32 region maps, a shared relay
document, a 64 KiB terrain stream, and an unused binary resource. All inputs are
original ExoJS work under the repository's MIT licence. No keys or executable
scripts are stored in the container.

Rebuild from the complete source recipe, then regenerate the demo asset catalog:

```bash
node --import tsx scripts/generate-exopack-example.ts
pnpm --filter @codexo/exojs-demo-assets generate
```

Check reproducibility without changing files:

```bash
node --import tsx scripts/generate-exopack-example.ts --check
```

The recipe uses compact, uncompressed 4 KiB blocks and 16-byte alignment. The
filename contains the SHA-256 of the entire container. Its deployment URL is
therefore explicitly immutable; range reads do not depend on strong development
server ETags. The example uses the existing `demoAssets.exopackContent`
descriptor so that Playground and exported applications resolve the same file.

The maps and relay use the ordinary Loader and its scopes. The independent
terrain range reads return 1 KiB from one required 4 KiB block. The example's
counters report real reader observations, not simulated network activity.
Small assets can share physical blocks: loading Amber and its shared relay also
warms bytes needed by Azure, although Azure has no decoded resource until it is
requested. The first terrain action selects page one, beyond the initial shared
block. Repeated reads can therefore demonstrate both new acquisitions and cache
hits without changing logical asset identities.

## Browser qualification

The focused qualification uses the actual preview document, compiled example,
built engine, built demo assets and native canvas buttons:

```bash
pnpm build
pnpm --filter @codexo/exojs-demo-assets build
node --import tsx scripts/generate-examples.ts
node --import tsx scripts/qualification/exopack-playground.ts
```

Use `--browser-executable /path/to/chromium` when the browser is provisioned
outside Playwright. The script records package and example hashes, HTTP ranges,
resource claims, reader counters and three screenshots. Its software WebGL2
results qualify functional behavior and visual presentation; they are not
physical GPU measurements or frame pacing benchmarks.
