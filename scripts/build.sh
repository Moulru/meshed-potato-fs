#!/bin/bash
# Builds the page and the sharing program for every kind of computer into bin/.
# Name one, such as win-x64, to build only that. "npm run dist" in desktop/ then packs the ones for Windows and Mac into the app.
set -euo pipefail
cd "$(dirname "$0")/.."
(cd web && npm ci --silent && npm run build)
rm -rf bin
only=${1:-}
tags=$(tr -d '\r\n' < scripts/tags) # see internal/front/tsfront
golicense=$(go env GOROOT)/LICENSE
[ -f "$golicense" ] || golicense=$(dirname "$(go env GOROOT)")/LICENSE # Homebrew keeps it there
build() { # folder, GOOS, GOARCH, file name
  if [ -n "$only" ] && [ "$only" != "$1" ]; then return; fi
  mkdir -p "bin/$1"
  CGO_ENABLED=0 GOOS=$2 GOARCH=$3 go build -tags "$tags" -trimpath -ldflags="-s -w" -o "bin/$1/$4" .
  cp "$golicense" "bin/$1/LICENSE.go.txt"
  CGO_ENABLED=0 GOOS=$2 GOARCH=$3 go list -deps -tags "$tags" -f '{{with .Module}}{{if not .Main}}{{.Path}}|{{.Dir}}{{end}}{{end}}' . |
    sort -u | licenses > "bin/$1/LICENSES.libraries.txt"
}
licenses() { # the notices that the libraries want to be passed on with the program
  while IFS='|' read -r module dir; do
    [ -n "$module" ] || continue
    files=$(find "$dir" -maxdepth 1 -type f \( -iname 'license*' -o -iname 'licence*' -o -iname 'copying*' -o -iname 'notice*' \) | sort)
    if [ -z "$files" ]; then echo "no license found for $module" >&2; return 1; fi
    printf '==== %s ====\n\n' "$module"
    while read -r f; do cat "$f"; echo; done <<< "$files"
  done
}
build win-x64 windows amd64 files-manager.exe
build mac-arm64 darwin arm64 files-manager
build mac-x64 darwin amd64 files-manager
build linux-x64 linux amd64 files-manager
build linux-arm64 linux arm64 files-manager
