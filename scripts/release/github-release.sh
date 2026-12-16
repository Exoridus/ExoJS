#!/usr/bin/env bash
set -euo pipefail

if [ "$1" = approval ]; then
    approval=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/approvals" \
      --jq '[.[] | select(.state == "approved") | .environments[] | select(.name == "release")] | length')
    test "$approval" -gt 0
    exit
fi

tag="$TARGET_TAG"
manifest=.release/artifacts/release-manifest.json
hash=$(sha256sum "$manifest" | cut -d ' ' -f 1)
claim="ExoJS $tag, release-manifest sha256 $hash"

case "$1" in
    tag)
        # A published tag pins both source and prepared archive bytes across retries.
        git fetch --no-tags origin main
        git merge-base --is-ancestor HEAD FETCH_HEAD
        if git ls-remote --exit-code origin "refs/tags/$tag" >/dev/null; then
            git fetch --no-tags origin "refs/tags/$tag:refs/tags/$tag"
        else
            status=$?
            [ "$status" -eq 2 ] || exit "$status"
            test "$(git rev-parse HEAD)" = "$(git rev-parse FETCH_HEAD)"
            git -c user.name=ExoJS -c user.email=actions@users.noreply.github.com tag -a "$tag" -m "$claim" HEAD
            git push origin "refs/tags/$tag"
        fi
        test "$(git rev-parse "$tag^{commit}")" = "$(git rev-parse HEAD)"
        test "$(git for-each-ref --format='%(contents:subject)' "refs/tags/$tag")" = "$claim"
        ;;
    assets)
        archive=".release/exojs-$tag-full.zip"
        cp "$archive" .release/exojs-full.zip
        files=("$archive" "$archive.sha256" .release/exojs-full.zip .release/artifacts/checksums.sha256 "$manifest")
        # A draft holding the raw benchmark inputs already exists.
        release_id=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq ".[] | select(.tag_name == \"$tag\") | .id")
        test -n "$release_id"
        for file in "${files[@]}"; do
            expected="sha256:$(sha256sum "$file" | cut -d ' ' -f 1)"
            name=${file##*/}
            endpoint="repos/$GITHUB_REPOSITORY/releases/$release_id/assets"
            asset=$(gh api --paginate "$endpoint" --jq ".[] | select(.name == \"$name\") | [.id, .state, .size, (.digest // \"\")] | join(\"|\")")
            [[ "$asset" != *$'\n'* ]]
            IFS='|' read -r asset_id state size actual <<< "$asset"
            # A failed upload can leave an empty starter that reserves the filename.
            if [[ "$state" == starter && "$size" == 0 && -z "$actual" && "$asset_id" =~ ^[0-9]+$ ]]; then
                gh api --method DELETE "repos/$GITHUB_REPOSITORY/releases/assets/$asset_id"
                asset=''
            fi
            if [ -z "$asset" ]; then
                gh release upload "$tag" "$file"
                actual=$(gh api --paginate "$endpoint" --jq ".[] | select(.name == \"$name\") | .digest")
            fi
            if [ "$actual" != "$expected" ]; then
                echo "Release asset $name differs from the prepared bytes" >&2
                exit 1
            fi
        done
        if [ "$(gh release view "$tag" --json isDraft -q .isDraft)" = true ]; then
            gh release edit "$tag" --draft=false --title "ExoJS $tag" --notes-file .release/release-notes.md
        fi
        test "$(gh release view "$tag" --json isDraft -q .isDraft)" = false
        ;;
    *) exit 2 ;;
esac
