#!/usr/bin/env bash
# Upload dist/model.onnx as asset of a GitHub release (default tag: model-v1).
# The adapter's default modelUrl points to releases/latest/download/model.onnx,
# so the release must be the latest one and contain an asset named model.onnx.
set -euo pipefail

TAG="${1:-model-v1}"
MODEL="${2:-dist/model.onnx}"
REPO="hoak2/ioBroker.huehnerkamera"

if [[ ! -f "$MODEL" ]]; then
  echo "Model file not found: $MODEL" >&2
  exit 1
fi

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release upload "$TAG" "$MODEL" --repo "$REPO" --clobber
  gh release edit "$TAG" --repo "$REPO" --latest
else
  gh release create "$TAG" "$MODEL" --repo "$REPO" --title "Zählmodell $TAG" \
    --notes "Lokales YOLO-Zählmodell für ioBroker.huehnerkamera (model.onnx)." --latest
fi

echo "Published $MODEL as $TAG (latest release) -> https://github.com/$REPO/releases/latest/download/model.onnx"
