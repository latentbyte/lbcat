#!/usr/bin/env bash
# draft a GitHub release for the CLI and render the Homebrew formula for the tap
#
# usage: scripts/cli-release.sh [--dry-run]
#   --dry-run (or DRY_RUN=1): build and verify everything, print the gh commands instead of running them
#
# the release is created as a draft at HEAD; publishing it and copying bin/dist/lbcat.rb into
# latentbyte/homebrew-tap stay manual
set -euo pipefail

repo_slug="latentbyte/lbcat"
dry_run="${DRY_RUN:-}"
for arg in "$@"; do
    case "$arg" in
    --dry-run) dry_run=1 ;;
    *)
        echo "usage: $0 [--dry-run]" >&2
        exit 2
        ;;
    esac
done
[ "$dry_run" = 0 ] && dry_run=""

root="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$root/../.." && pwd)"
out="$root/bin/dist"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repo/package.json")"
if [ -z "$version" ]; then
    echo "cannot read version from package.json" >&2
    exit 1
fi
tag="v$version"
sha="$(git -C "$repo" rev-parse HEAD)"

# print a command, or run it when not a dry run
gh_run() {
    if [ -n "$dry_run" ]; then
        printf 'would run:'
        printf ' %q' "$@"
        printf '\n'
    else
        "$@"
    fi
}

if git -C "$repo" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    echo "tag $tag already exists locally; bump the version first" >&2
    exit 1
fi
if [ -z "$dry_run" ]; then
    if [ -n "$(git -C "$repo" status --porcelain --untracked-files=no)" ]; then
        echo "working tree has uncommitted changes; release from a clean checkout of the pushed commit" >&2
        exit 1
    fi
    # capture first so a gh failure aborts instead of reading as "not found"; release list includes drafts
    releases="$(gh release list --repo "$repo_slug" --limit 1000 --json tagName --jq '.[].tagName')"
    tags="$(gh api --paginate "repos/$repo_slug/tags" --jq '.[].name')"
    if grep -Fxq "$tag" <<<"$releases"$'\n'"$tags"; then
        echo "$tag already has a release or tag on $repo_slug; bump the version first" >&2
        exit 1
    fi
    if ! gh api "repos/$repo_slug/commits/$sha" --jq .sha >/dev/null; then
        echo "HEAD $sha is not on $repo_slug; push it first" >&2
        exit 1
    fi
else
    echo "would check that $tag has no release or tag and that HEAD is pushed:"
    gh_run gh release list --repo "$repo_slug" --limit 1000 --json tagName --jq '.[].tagName'
    gh_run gh api --paginate "repos/$repo_slug/tags" --jq '.[].name'
    gh_run gh api "repos/$repo_slug/commits/$sha" --jq .sha
fi

# drop tarballs from an earlier run of this version so only what dist.sh builds now ships
rm -f "$out/lbcat-$version-"*.tar.gz
"$root/scripts/dist.sh" "https://github.com/$repo_slug/releases/download/$tag"

formula="$out/lbcat.rb"
tarballs=("$out/lbcat-$version-"*.tar.gz)
if [ ! -e "${tarballs[0]}" ]; then
    echo "dist.sh produced no tarballs for $version" >&2
    exit 1
fi
if grep -q '@[A-Z0-9_]*@' "$formula"; then
    echo "formula still has unrendered placeholders:" >&2
    grep -n '@[A-Z0-9_]*@' "$formula" >&2
    exit 1
fi
for tarball in "${tarballs[@]}"; do
    name="$(basename "$tarball")"
    url="https://github.com/$repo_slug/releases/download/$tag/$name"
    if ! grep -Fq "url \"$url\"" "$formula"; then
        # the formula must install on macOS; other targets may ship as release assets only
        case "$name" in
        *-darwin-*)
            echo "formula has no url for $name" >&2
            exit 1
            ;;
        esac
        echo "release asset only, not in the formula: $name"
        continue
    fi
    if command -v sha256sum >/dev/null; then
        tar_sha="$(sha256sum "$tarball" | awk '{print $1}')"
    else
        tar_sha="$(shasum -a 256 "$tarball" | awk '{print $1}')"
    fi
    # the template puts each sha256 on the line right after its url
    pair="$(grep -F -A1 "url \"$url\"" "$formula" || true)"
    if [[ "$pair" != *"sha256 \"$tar_sha\""* ]]; then
        echo "formula does not pair $name with sha256 $tar_sha" >&2
        exit 1
    fi
    echo "verified: $name $tar_sha"
done

gh_run gh release create "$tag" "${tarballs[@]}" \
    --repo "$repo_slug" --draft --target "$sha" \
    --title "LBcat CLI $version" \
    --notes "Browser Control CLI (bctl), daemon and Native Messaging shim $version. Install: brew install latentbyte/tap/lbcat"

echo
echo "next, by hand:"
echo "  1. review and publish the draft release $tag on $repo_slug"
echo "  2. copy $formula to Formula/lbcat.rb in latentbyte/homebrew-tap (the URLs only resolve once the release is published)"
