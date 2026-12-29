#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
if [ -z "${CHROME:-}" ]; then
  for browser in google-chrome chromium chromium-browser; do
    if command -v "$browser" >/dev/null; then
      CHROME=$(command -v "$browser")
      export CHROME
      break
    fi
  done
fi
if [ ! -d node_modules/playwright-core ]; then npm ci --ignore-scripts; fi
echo "Optional models: ./redub add piper|nllb|demucs|whisper (see ./redub status)"
exec node service.cjs
