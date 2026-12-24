#!/usr/bin/env bash
# Keep the original entry point on the same unsigned build path as CI.
set -euo pipefail
if (( $# > 1 )); then
  echo "Usage: $0 [output-directory]" >&2
  exit 2
fi
exec python3 "$(dirname "$0")/scripts/android-repro.py" build "${1:-dist/unsigned-mainnet}"
