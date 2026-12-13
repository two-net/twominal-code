#!/bin/sh
# Tries one extension, in a container without a network. Its VSIX file and
# those it needs come as a tar archive through the standard input.
set -e
mkdir -p ~/vsix ~/extensions
tar -x -C ~/vsix
for file in ~/vsix/*.vsix; do
  folder=~/extensions/$(basename "$file" .vsix)
  # A warning about the archive (1) is no reason to stop.
  unzip -q "$file" 'extension/*' -d "$folder" || [ $? -eq 1 ]
done
cd /app
exec npx vitest run --config scripts/compat/vitest.config.ts scripts/compat/trial.node.test.ts 2>&1
