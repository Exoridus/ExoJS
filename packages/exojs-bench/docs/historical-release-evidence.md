# Preserved v0.21.0 release evidence

The canonical report and qualification commands can read an explicit `exojs-historical-release` envelope. This is a read-only import of the original nine release segments. It does not run a browser, upgrade the old sampling budgets, modify a tag, replace the original profile, or qualify a v0.22 executable.

```sh
pnpm bench --qualify=/absolute/path/historical-release.json
pnpm bench --report=/absolute/path/historical-release.json --out=/absolute/path/derived-report
```

The successful status is `qualified-historical`, under the `v0.21.0-original-nine-segment` policy. A missing file produces an explicit missing-original-artifact blocker. Supply the preserved file; accepted measurements do not need another campaign. `--complete` and `--resume` deliberately reject this envelope because current acquisition settings cannot fill an old protocol by implication.

## The identities stay separate

The published runtime is the unchanged `v0.21.0` tag, peeled commit `adf3b4fbd7e5735094a61661b8d4720cae8772c7`, tree `00cdd358a5819a5e5ee980623f6aed06eb45f1cd`. The actual npm tarball must match its immutable registry SHA-512 integrity, contain exactly 1,066 executable modules, and produce the recorded production fingerprint `13aa944d3792905efee0ea28a80afbd6df1e711039b925159ea2c65bcb957ea1`. Every path, byte count and SHA-256 entry in the supplied executable inventory is checked against those tarball bytes. Package code and lifecycle scripts are never executed by this check.

The harness retains its original source stamp, including `dirty: true`, base commit/tree, tracked-diff hash and workspace-lock hash. The complete original Git patch must match that recorded hash. Applying it in a disposable directory must yield the reviewed Phaser disposal correction and optionally its two exact reviewed lifecycle-test files, with no other paths or mode changes. Reconstructing the entire 108-file benchmark source scope must produce workload fingerprint `99c92bcb73a61cd79ea9b1ce48aded5cc0a65f51171c94f72552020cb1342e67`. An additional runner edit, another source base, or an unrecorded file is an additional-review blocker. The generic dirty-tree safeguard is unchanged.

The original runtime stamp did not contain runtime revision/tree fields. Those identities are derived in the new receipt from the pinned tag and shipped executable; they are not inserted into old results. Existing profile schemas 6 through 8 keep their original validator behavior.

## Required original evidence

Preserve the complete acquisition archive, including failed attempts and optional investigations. The import index references these original bytes:

| Input                                      | Meaning                                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `release.json`                             | Original execution stamp, release version, GPU, toolchain, repetitions and load policy                         |
| `environment.json`                         | Original OS, CPU, Node, machine description, driver, power and background declarations                         |
| `attempts.jsonl`                           | Original ordered start/completion journal, accepted load hashes and any contamination retries                  |
| `finished.json`                            | Original finalizer status, failure, finish time and contamination count                                        |
| Nine result files                          | Rendering, physics and standard competitive results for each of three independent repetitions                  |
| Nine `load.jsonl` files                    | Original preflight, start, measurement and finish samples                                                      |
| Nine `command.json` files                  | Original successful process-completion receipts; no current-format receipt is invented                         |
| Recorded Git patch                         | Exact bytes whose SHA-256 appears in the original tracked source stamp                                         |
| Published npm tarball                      | The immutable `@codexo/exojs@0.21.0` package used for executable identity verification                         |
| Executable inventory                       | An array of `{ path, bytes, sha256 }` records, or an original verification object containing `moduleInventory` |
| Original/reconstructed profile, if present | Compared canonically with a profile regenerated from the verified raw segments                                 |
| Original closeout record, if present       | Its `evidence` array is compared with all nine ordered `{ resultSha256, loadSha256 }` pairs                    |

No profile is required if the original finalizer stopped before writing it. The importer accepts the exact known source-identity finalizer rejection only after all nine segments independently pass the original qualification rules. It then derives a new profile view and records that no original profile existed. A supplied profile must have the same canonical integrity digest as the aggregate rebuilt from raw results; recomputing a self-hash on unrelated numbers cannot satisfy this comparison.

The frozen rendering and physics matrices retain 259 and 35 specifications per repetition. Their original protocol hashes are `5112531c8e20a215` and `0f7ca067c5778ce9`. Standard competitive evidence retains 154 specifications and protocol hash `3f0508d0d8e72c01825c4ae30629874fa9a088b29502e205363650c265d35f38`. Original reference budgets of 30 through 120 timed frames are not relabeled as the current 300-frame policy. Each successful cell must contain its originally requested samples; documented budget exits remain unfavorable evidence. Partial deep investigations remain diagnostic and do not replace any mandatory segment.

## Prepare one index without changing the archive

First place the original archive contents, original patch, published tarball and inventory in one ordinary directory. Preserve their bytes and names. Do not edit the recorded source stamp, finalizer failure or acquisition status. Resolve missing evidence from the original qualification machine or preserved archive.

Save the following one-off indexing snippet as `prepare-historical-index.mjs` outside the evidence directory. It only computes file hashes and writes a new index with exclusive creation. It is not a new repository command or acquisition runner. Run it with the bundle directory and the three actual relative filenames:

```sh
node prepare-historical-index.mjs /absolute/path/bundle original-harness.patch codexo-exojs-0.21.0.tgz original-module-inventory.json
```

An optional fifth argument names an existing original/reconstructed profile; an optional sixth names an existing closeout JSON record. Omit absent records. The same script works from a saved file in PowerShell; quote paths containing spaces.

```js
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

const [directory, patch, runtimeTarball, runtimeInventory, profile, closeout] = process.argv.slice(2);
if (!directory || !patch || !runtimeTarball || !runtimeInventory)
  throw new Error('Supply bundle, original patch, tarball and inventory paths.');
const root = resolve(directory);
const reference = path => {
  if (!path || isAbsolute(path) || path.includes('\\') || path.split('/').includes('..'))
    throw new Error(`Use a relative portable file path: ${path}`);
  const bytes = readFileSync(resolve(root, path));
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
};
const journal = readFileSync(resolve(root, 'attempts.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map(line => JSON.parse(line));
const segments = [];
for (let repetition = 0; repetition < 3; repetition++) {
  for (const domain of ['rendering', 'physics', 'competitive']) {
    const accepted = journal.filter(entry => entry.status === 'accepted' && entry.path.startsWith(`${domain}-${repetition + 1}-attempt-`));
    if (accepted.length !== 1) throw new Error(`Expected one preserved accepted ${domain}/${repetition} segment.`);
    const attempt = accepted[0].path;
    const result =
      domain === 'competitive' ? `${attempt}/run-${String(repetition + 1).padStart(3, '0')}/acquisition.json` : `${attempt}/results.json`;
    const load = reference(`${attempt}/load.jsonl`);
    if (load.sha256 !== accepted[0].loadSha256) throw new Error(`Original accepted load hash differs: ${attempt}`);
    segments.push({ domain, repetition, attempt, result: reference(result), load, command: reference(`${attempt}/command.json`) });
  }
}
const index = {
  schemaVersion: 1,
  kind: 'exojs-historical-release',
  release: reference('release.json'),
  environment: reference('environment.json'),
  journal: reference('attempts.jsonl'),
  finished: reference('finished.json'),
  patch: reference(patch),
  runtimeTarball: reference(runtimeTarball),
  runtimeInventory: reference(runtimeInventory),
  ...(profile ? { profile: reference(profile) } : {}),
  ...(closeout ? { closeout: reference(closeout) } : {}),
  segments,
};
writeFileSync(resolve(root, 'historical-release.json'), `${JSON.stringify(index, null, 2)}\n`, { flag: 'wx' });
```

The snippet uses the original release runner's directory convention. If a preserved archive has a different layout, set only the index's relative paths to the actual existing files and compute their hashes; do not reconstruct missing metadata or measurements. The validator checks all references, original journal coordinates, independent nonoverlapping measurement intervals, exact library versions and host declarations. It replays numerical idle thresholds, ordered monitoring phases, wall/monotonic continuity and exact GPU/driver identity. It does not infer that every external workload was absent.

## Derived output and limitations

`--report` writes `historical-receipt.json`, `historical-report.md` and `historical-report.html`. The receipt contains independent runtime/harness identities, the unchanged original execution stamp, original host/toolchain declarations, all nine result/load/command digests, unfavorable outcomes, original finalizer status and the regenerated aggregate. Existing differing output files are never overwritten; choose a fresh `--out` directory. Identical report regeneration leaves the same bytes intact.

The supported consumers are the canonical `--qualify` and `--report` paths and their standalone derived reports. The benchmark website continues using its unchanged schema 6-8 profile validator; it does not ingest a receipt summary or automatically promote the derived dirty-harness profile. Website publication would require a separately reviewed reader that can verify the complete original evidence, not merely trust a stored `qualified-historical` label. The derived receipt never authorizes npm publication.

Qualification hashes prove consistency with supplied evidence and pinned executable/harness identities. They are not a claim that the importer observed the physical machine. Review and publication boundaries remain with the maintainer. Identity-only checks with a constructed source stamp and deterministic synthetic segment fixtures are explicitly test evidence; they do not substitute for the unavailable original acquisition bundle.
