#!/usr/bin/env bash
set -euo pipefail

if [ "$1" = approval ]; then
    approval=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/approvals" \
      --jq '[.[] | select(.state == "approved") | .environments[] | select(.name == "release")] | length')
    test "$approval" -gt 0
    exit
fi

tag="$TARGET_TAG"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
manifest=.release/artifacts/release-manifest.json
hash=$(sha256sum "$manifest" | cut -d ' ' -f 1)
claim="ExoJS $tag, release-manifest sha256 $hash"

archive=".release/exojs-$tag-full.zip"
files=("$archive" "$archive.sha256" .release/exojs-full.zip .release/artifacts/checksums.sha256 "$manifest")
allowed_names=$(printf '%s\n' "${files[@]##*/}" | jq -Rsc 'split("\n")[:-1]')
find_release() {
    gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq ".[] | select(.tag_name == \"$tag\") | .id"
}
check_assets() {
    local endpoint="$1" complete="$2" receipts="${3:-[]}"
    # Read every page; compare full JSON filenames (not line-delimited text).
    # Immediately before publication also match the complete verified digest inventory.
    if ! gh api --paginate "$endpoint" | jq -es --argjson allowed "$allowed_names" --argjson complete "$complete" --argjson receipts "$receipts" '
        length > 0 and all(.[]; type == "array") and
        ([.[][] | .name] as $actual |
            ($actual | length) == ($actual | unique | length) and
            ($actual - $allowed | length) == 0 and
            (($complete | not) or
                ([.[][] | {name, digest, state}] | sort_by(.name)) == ($receipts | sort_by(.name))))
    ' >/dev/null; then
        echo 'Unexpected or missing public release assets; refusing draft publication.' >&2
        return 1
    fi
}

case "$1" in
    preflight-assets)
        # Read-only: fail before creating a tag or publishing packages if an old
        # public-release draft already carries raw or otherwise unapproved files.
        release_id=$(find_release)
        if [ -n "$release_id" ]; then
            [[ "$release_id" =~ ^[0-9]+$ ]]
            check_assets "repos/$GITHUB_REPOSITORY/releases/$release_id/assets" false
        fi
        ;;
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
        cp "$archive" .release/exojs-full.zip
        # Raw evidence is staged in a separate unpublished draft that the train does not publish.
        # Create this release draft only for the already-pinned public tag.
        release_id=$(find_release)
        if [ -z "$release_id" ]; then
            gh release create "$tag" --verify-tag --draft --title "ExoJS $tag" --notes-file .release/release-notes.md
            release_id=$(find_release)
        fi
        [[ "$release_id" =~ ^[0-9]+$ ]]
        endpoint="repos/$GITHUB_REPOSITORY/releases/$release_id/assets"
        check_assets "$endpoint" false
        expected_receipts=()
        for file in "${files[@]}"; do
            expected="sha256:$(sha256sum "$file" | cut -d ' ' -f 1)"
            name=${file##*/}
            expected_receipts+=("$name"$'\t'"$expected")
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
        receipts=$(printf '%s\n' "${expected_receipts[@]}" | jq -Rsc 'split("\n")[:-1] | map(split("\t") | {name: .[0], digest: .[1], state: "uploaded"})')
        draft_state=$(gh release view "$tag" --json isDraft -q .isDraft)
        [[ "$draft_state" = true || "$draft_state" = false ]]
        test "$(find_release)" = "$release_id"
        check_assets "$endpoint" true "$receipts"
        if [ "$draft_state" = true ]; then
            gh release edit "$tag" --draft=false --title "ExoJS $tag" --notes-file .release/release-notes.md
        fi
        test "$(gh release view "$tag" --json isDraft -q .isDraft)" = false
        ;;
    *) exit 2 ;;
esac
