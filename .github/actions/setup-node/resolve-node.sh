#!/bin/sh
set -eu

version=$(jq -e -r '.devEngines.runtime.version' package.json)
cache_path="$RUNNER_TOOL_CACHE/node/$version"
cache_key="node-toolcache-$RUNNER_OS-$RUNNER_ARCH-$version"

printf 'version=%s\ncache-path=%s\ncache-key=%s\n' "$version" "$cache_path" "$cache_key" >> "$GITHUB_OUTPUT"

arch=$(node -p 'process.arch')
# Jobs that later switch `node` to another version still run Vitest on this one.
printf 'PINNED_NODE=%s\n' "$cache_path/$arch/bin/node" >> "$GITHUB_ENV"
if [ -f "$cache_path/$arch.complete" ] && [ -x "$cache_path/$arch/bin/node" ]; then
  echo 'installed=true' >> "$GITHUB_OUTPUT"
fi
