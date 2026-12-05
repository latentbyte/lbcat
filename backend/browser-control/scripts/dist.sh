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

cd "$root"
render=(-e "s|@VERSION@|$version|")
for os in darwin linux; do
    for arch in arm64 amd64; do
        name="lbcat-$version-$os-$arch"
        mkdir -p "$stage/$name"
        for bin in browser-control browser-control-daemon lbcat-shim; do
            CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags="-s -w" -o "$stage/$name/$bin" "./cmd/$bin"
        done
        cp -R skills LICENSE NOTICE "$stage/$name/"
        tar -C "$stage" -czf "$out/$name.tar.gz" "$name"
        sha="$(sha256 "$out/$name.tar.gz")"
        # @URL_<OS>_<ARCH>@ for every target; the bare @URL_<ARCH>@ form means darwin
        key="$(echo "${os}_$arch" | tr '[:lower:]' '[:upper:]')"
        render+=(-e "s|@URL_${key}@|${url_base%/}/$name.tar.gz|" -e "s|@SHA256_${key}@|$sha|")
        if [ "$os" = darwin ]; then
            key="$(echo "$arch" | tr '[:lower:]' '[:upper:]')"
            render+=(-e "s|@URL_${key}@|${url_base%/}/$name.tar.gz|" -e "s|@SHA256_${key}@|$sha|")
        fi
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
