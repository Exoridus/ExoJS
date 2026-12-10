# Source commit recovery

The published GitHub snapshots have exactly the source trees used by the local development lineage. GitHub's Git Database API assigned different commit metadata, so its commit hashes differ. [source-provenance.json](source-provenance.json) retains the original commit bytes, their hashes, the corresponding published snapshots and both parent chains. It contains no duplicate repository bundle or source blob payloads.

## Reachable snapshots

Fetch both branches from the ExoJS repository in a full clone. The historical branch preserves the four original-base trees; the feature branch preserves the six rebased trees. The recorded snapshot heads are `dc328472b170fe30ef786e39d3a3c87d232c9700` and `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63`. Later report-only descendants do not change these objects.

```sh
git fetch origin \
  refs/heads/archive/vfx-v022-measured-93048e1:refs/remotes/origin/archive/vfx-v022-measured-93048e1 \
  refs/heads/feat/vfx-fields-v022:refs/remotes/origin/feat/vfx-fields-v022
```

The original lineage starts at `4b3e6e0c2dae4d4666e885605e4ff333b03bccfb`. The rebased lineage starts at published `next`, `bcd9e1b8a395a8dec6c26502048dbffbc8eb749b`. A shallow clone must fetch complete ancestry before recovery.

| Original local commit                      | Published snapshot                         | Lineage  |
| ------------------------------------------ | ------------------------------------------ | -------- |
| `098d51e6b4b752bae3ce4a7feb4d9ff11e0d5443` | `b4e070c1bc0db77e80adee160e5112c9ff804580` | original |
| `ed44a2223558625b44abf9ac2488c63783244cd9` | `83c5d854cb7bbbf93d4e169f5ebd800a0dfd43c1` | original |
| `93048e1d19c40de1fc084387984fa6af5da2e561` | `d72081b558651f77bf11cf8e57a71739bb392300` | original |
| `25d8f908d0fef4200d9f4edbff014c46cd2f3aff` | `dc328472b170fe30ef786e39d3a3c87d232c9700` | original |
| `2c63612ec69489d0b666cff9d55ac7320a2d5a93` | `ded80294a5ac1b40fb9748e6791e705811ce6b76` | rebased  |
| `af8c4ab5db7eee3d92c29151edd7c374b2886a65` | `29a181987548a411b372ba1511d3e20bfa8ca197` | rebased  |
| `f792a9c0062a4312dcb3ae3365c0edae46616201` | `f912892b0e3c92c439c12804d779373be32d45cd` | rebased  |
| `78c24ce50f432d91d5c902d1dc9b6cd67bedca9b` | `28aac07f4ad3eb97b55b6f45c62fe54fd2de15c4` | rebased  |
| `f3537b62ba9a1960f3dadb8bf0918eef163cc286` | `156dbb021156f5c36eaab4fa72f952d704c84fa7` | rebased  |
| `b80e127a3005b7a82b59754407eb12aee5b619d2` | `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63` | rebased  |

## Restore the exact original commit objects

Run this from the repository root after fetching. It checks the raw payloads, published trees and published parent links, then writes only the missing original commit objects. It does not check out files, move the current branch or alter the index. The manifest orders parents before children; the published trees and their blobs are supplied by the fetched snapshot history.

```sh
python3 - scripts/qualification/results/vfx/source-provenance.json <<'PY'
import hashlib
import json
from pathlib import Path
import subprocess
import sys

manifest = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))

def git(*args, payload=None):
    return subprocess.check_output(["git", *args], input=payload).decode().strip()

for item in manifest["snapshots"]:
    payload = item["originalRawCommit"].encode("utf-8")
    if len(payload) != item["rawCommitByteLength"]:
        raise SystemExit("Raw commit length mismatch: " + item["original"])
    if hashlib.sha256(payload).hexdigest() != item["rawCommitSha256"]:
        raise SystemExit("Raw commit digest mismatch: " + item["original"])
    if git("hash-object", "-t", "commit", "--stdin", payload=payload) != item["original"]:
        raise SystemExit("Original Git hash mismatch: " + item["original"])
    if git("rev-parse", item["published"] + "^{tree}") != item["tree"]:
        raise SystemExit("Published tree mismatch: " + item["published"])
    if git("show", "-s", "--format=%P", item["published"]).split() != item["publishedParents"]:
        raise SystemExit("Published parent mismatch: " + item["published"])
    for parent in item["originalParents"]:
        git("cat-file", "-e", parent + "^{commit}")
    recovered = git("hash-object", "-t", "commit", "-w", "--stdin", payload=payload)
    if recovered != item["original"]:
        raise SystemExit("Recovered commit mismatch: " + item["original"])
    if git("rev-parse", recovered + "^{tree}") != item["tree"]:
        raise SystemExit("Recovered tree mismatch: " + recovered)
    print(recovered)
PY
```

The resulting original commits have their exact original hashes. Retain the recovered histories with new local branch names:

```sh
git branch recovered/vfx-v022-original 25d8f908d0fef4200d9f4edbff014c46cd2f3aff
git branch recovered/vfx-v022-integrated b80e127a3005b7a82b59754407eb12aee5b619d2
```

For example, the original software timing campaign's `93048e1d19c40de1fc084387984fa6af5da2e561` source can then be checked out in an isolated worktree. Follow the qualification guide and the selected raw report for its exact build, launch recipe and measurement settings.

## Evidence interpretation

Recovery preserves source identity. It does not relabel an API snapshot as an original commit or promote historical results to a new integration head. Build-info revision strings can differ when identical source is built under different commit hashes; raw reports therefore retain source stamps and served-file hashes separately. Read each benchmark's recorded checkout and artifact provenance before comparing results. The historical and current integration evidence remain separate.
