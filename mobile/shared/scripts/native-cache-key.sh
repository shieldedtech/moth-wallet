#!/usr/bin/env bash
# Prints the cache key inputs for a native library, for $GITHUB_OUTPUT:
#
#   rustc=<hash of the compiler version>
#   content=<hash of every source the library is built from>
#
# The crates are found by following the `path = "..."` entries in each crate's own Cargo.toml,
# from the given one, so a crate added that way is keyed without anyone editing a list. Path
# dependencies inherited from a [workspace.dependencies] table are not followed; there is no
# workspace here today. Contents are taken from git's index (blob hashes), which a checkout fills
# exactly. Extra files, such as the build script, are given repo-relative after the manifest, and
# each must be tracked by git.
#
#   mobile/shared/scripts/native-cache-key.sh mobile/shared/native/Cargo.toml mobile/ios/scripts/build-native.sh
set -euo pipefail
manifest=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
shift
cd "$(git rev-parse --show-toplevel)"

# Plain text rather than tomllib, so any python3 runs it. A `path = "..."` entry is a path
# dependency when it names a directory holding a Cargo.toml; [lib] and [[bin]] paths name files.
read -r -d '' FIND_CRATES <<'PY' || true
import os, re, sys

root = os.getcwd()
seen, stack = [], [os.path.dirname(sys.argv[1])]
while stack:
    crate = os.path.normpath(stack.pop())
    if crate in seen:
        continue
    seen.append(crate)
    with open(os.path.join(crate, 'Cargo.toml')) as f:
        text = f.read()
    for rel in re.findall(r'\bpath\s*=\s*["\']([^"\']+)["\']', text):
        dep = os.path.normpath(os.path.join(crate, rel))
        if os.path.isfile(os.path.join(dep, 'Cargo.toml')):
            stack.append(dep)
for crate in sorted(seen):
    print(os.path.relpath(crate, root))
PY
crates=$(python3 -I -c "$FIND_CRATES" "$manifest")

echo "native-cache-key: crates:" $crates >&2
[ -n "$(git ls-files -- $crates)" ] || { echo "error: no tracked files in $crates" >&2; exit 1; }
# A misspelt extra file would otherwise drop out of the key silently.
[ $# -eq 0 ] || git ls-files --error-unmatch -- "$@" >/dev/null
echo "rustc=$(rustc --version | shasum -a 256 | cut -c1-16)"
echo "content=$( { git ls-files -s -- $crates "$@"; } | shasum -a 256 | cut -c1-32)"
