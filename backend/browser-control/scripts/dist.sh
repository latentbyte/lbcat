#!/usr/bin/env bash
# build macOS and Linux release tarballs (arm64, amd64) and a Homebrew formula for them
# runs on macOS and Linux hosts
#
# usage: scripts/dist.sh [url-base]
#   url-base: where the tarballs will be downloaded from, eg a GitHub release download URL
#             defaults to a file:// URL of the output dir, for local install tests
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$root/../.." && pwd)"
out="$root/bin/dist"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repo/package.json")"
if [ -z "$version" ]; then
    echo "cannot read version from package.json" >&2
    exit 1
fi

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$out"
url_base="${1:-file://$out}"

# sha256 of a file, with whichever tool the host has
sha256() {
    if command -v sha256sum >/dev/null; then
        sha256sum "$1" | awk '{print $1}'
    else
        shasum -a 256 "$1" | awk '{print $1}'
    fi
}

usage_pkg="github.com/latentbyte/lbcat/backend/browser-control/internal/usage"
cd "$root"
render=(-e "s|@VERSION@|$version|")
for os in darwin linux; do
    for arch in arm64 amd64; do
        name="lbcat-$version-$os-$arch"
        mkdir -p "$stage/$name"
        for bin in browser-control browser-control-daemon lbcat-shim; do
            # release builds drop debug: true from usage counts; every other build keeps it
            CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags="-s -w -X $usage_pkg.release=1" -o "$stage/$name/$bin" "./cmd/$bin"
        done
        cp -R skills LICENSE NOTICE "$stage/$name/"
        # no xattrs or AppleDouble files: GNU tar warns about macOS provenance headers on unpack
        COPYFILE_DISABLE=1 tar --no-xattrs -C "$stage" -czf "$out/$name.tar.gz" "$name"
        sha="$(sha256 "$out/$name.tar.gz")"
        # the template names every target as @URL_<OS>_<ARCH>@ and @SHA256_<OS>_<ARCH>@
        key="$(echo "${os}_$arch" | tr '[:lower:]' '[:upper:]')"
        render+=(-e "s|@URL_${key}@|${url_base%/}/$name.tar.gz|" -e "s|@SHA256_${key}@|$sha|")
        echo "tarball: $out/$name.tar.gz"
        echo "sha256:  $sha"
    done
done
formula="$out/lbcat.rb"
# one sed pass to a new file: portable across GNU and BSD sed, no in-place edit
sed "${render[@]}" packaging/homebrew/lbcat.rb.tmpl >"$formula"
if grep -n '@[A-Z0-9_]*@' "$formula" >&2; then
    echo "formula still has unrendered placeholders" >&2
    exit 1
fi
echo "formula: $formula"
