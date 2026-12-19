#!/usr/bin/env bash
set -euo pipefail

phase() { printf '%s\n' "$*" | tee "$RUNNER_TEMP/release-phase.txt"; }

[[ "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$ASSET_PREFIX" == "charging-pile-simulator-$RELEASE_TAG" ]]
source="$(git rev-parse HEAD)"
phase 'Verify the remote tag still points to the built source'
tag_ref="refs/desktop-release/source-tag"
git fetch --no-tags origin "refs/tags/$RELEASE_TAG:$tag_ref"
test "$(git rev-parse "$tag_ref^{commit}")" = "$source"
test "$(git cat-file -t "$tag_ref")" = tag
title="充电桩模拟器 $RELEASE_TAG"
notes="$RUNNER_TEMP/release-notes.md"
git for-each-ref --format='%(contents:body)' "$tag_ref" > "$notes"
test -n "$(tr -d '[:space:]' < "$notes")"

phase 'Verify build outputs and generate SHA-256 checksums'
cd release-assets
assets=(
  "$ASSET_PREFIX-windows-x64-setup.exe"
  "$ASSET_PREFIX-windows-x64-portable.exe"
  "$ASSET_PREFIX-macos-arm64.dmg"
  "$ASSET_PREFIX-macos-x64.dmg"
  "latest.yml"
)
for name in "${assets[@]}"; do test -s "$name"; done
sums="$ASSET_PREFIX-SHA256SUMS.txt"
sha256sum "${assets[@]}" > "$sums"
assets+=("$sums")

phase 'Open the release draft for this tag'
repo_api="repos/$GITHUB_REPOSITORY"
release="$(gh api --paginate "$repo_api/releases?per_page=100" | jq -sc --arg tag "$RELEASE_TAG" '
  [.[][] | select(.tag_name == $tag)] |
  if length > 1 then error("duplicate release for " + $tag) else .[0] end')"
if [[ "$release" == null ]]; then
  release="$(gh api --method POST "$repo_api/releases" -f tag_name="$RELEASE_TAG" \
    -f target_commitish="$source" -f name="$title" -F draft=true -F body=@"$notes")"
fi
# The remote tag proves provenance; GitHub need not preserve target_commitish for an existing tag.
# Resume only a draft created by this automation.
jq -e --arg title "$title" --rawfile notes "$notes" '
  .draft and .author.login == "github-actions[bot]" and .name == $title and
  ((.body | gsub("\r\n"; "\n") | sub("\n+$"; "")) == ($notes | sub("\n+$"; "")))' <<< "$release" >/dev/null
release_id="$(jq -er '.id' <<< "$release")"
release_api="$repo_api/releases/$release_id"
upload_url="$(jq -er '.upload_url | split("{")[0]' <<< "$release")"
test "$upload_url" = "https://uploads.github.com/repos/$GITHUB_REPOSITORY/releases/$release_id/assets"
list_assets() { gh api --paginate "$release_api/assets?per_page=100" | jq -sc 'add // []'; }
current="$(list_assets)"
for name in "${assets[@]}"; do
  if jq -e --arg name "$name" 'any(.[]; .name == $name)' <<< "$current" >/dev/null; then continue; fi
  phase "Upload $name"
  curl --silent --show-error --fail-with-body --connect-timeout 20 --max-time 240 \
    --request POST --header "Authorization: Bearer $GH_TOKEN" \
    --header 'Accept: application/vnd.github+json' --header 'X-GitHub-Api-Version: 2022-11-28' \
    --header 'Content-Type: application/octet-stream' --data-binary "@$name" "$upload_url?name=$name" \
    > "$RUNNER_TEMP/upload-response.json"
  jq -e --arg name "$name" 'select(.state == "uploaded" and .name == $name) | {name,size,digest}' "$RUNNER_TEMP/upload-response.json"
done

phase 'Verify all release assets before publishing'
current="$(list_assets)"
verified="$RUNNER_TEMP/verified-assets.jsonl"
: > "$verified"
for name in "${assets[@]}"; do
  digest="sha256:$(sha256sum "$name" | cut -d ' ' -f 1)"
  size="$(stat -c %s "$name")"
  asset="$(jq -ce --arg name "$name" --argjson size "$size" '
    [.[] | select(.name == $name and .size == $size and .state == "uploaded")] |
    if length == 1 then .[0] else error("invalid release asset: " + $name) end' <<< "$current")"
  remote_digest="$(jq -r '.digest // empty' <<< "$asset")"
  if [[ -z "$remote_digest" ]]; then
    asset_id="$(jq -er '.id' <<< "$asset")"
    gh api "$repo_api/releases/assets/$asset_id" -H 'Accept: application/octet-stream' > "$RUNNER_TEMP/verify-download"
    remote_digest="sha256:$(sha256sum "$RUNNER_TEMP/verify-download" | cut -d ' ' -f 1)"
  fi
  test "$remote_digest" = "$digest"
  jq -c --arg digest "$digest" '{name,size,digest:$digest}' <<< "$asset" >> "$verified"
done

phase 'Publish and confirm the release'
for_name="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/tag/$RELEASE_TAG"
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
gh api --method PATCH "$release_api" -F draft=false -f make_latest=true >/dev/null
gh api "$release_api" | jq -e --arg tag "$RELEASE_TAG" --arg source "$source" --arg url "$for_name" \
  --arg run "$run" --slurpfile verified "$verified" '
  select(.tag_name == $tag and .html_url == $url and (.draft | not) and (.prerelease | not)) |
  .assets as $assets |
  select(all($verified[]; . as $file | any($assets[]; .name == $file.name and .size == $file.size and .state == "uploaded"))) |
  {status:"verified", run:$run, source_commit:$source, id, tag_name, html_url, draft, prerelease,
    assets: [$verified[] | . as $file | . + {browser_download_url: ($assets[] | select(.name == $file.name).browser_download_url)}]}' \
  > "$RUNNER_TEMP/release-result.json"
