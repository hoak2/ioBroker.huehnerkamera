#!/usr/bin/env bash
# Creates an isolated Python venv for local model training (CPU-only torch + ultralytics + ONNX).
# Training is a development feature and should only be installed on hosts with enough RAM (>= 3 GB).
set -euo pipefail

VENV_DIR=""
PYTHON="python3"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --venv)
      VENV_DIR="${2:-}"
      shift 2
      ;;
    --python)
      PYTHON="${2:-python3}"
      shift 2
      ;;
    *)
      echo "Unbekanntes Argument: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -z "$VENV_DIR" ]]; then
  echo "Usage: $0 --venv <dir> [--python <interpreter>]" >&2
  exit 2
fi

if ! command -v "$PYTHON" >/dev/null 2>&1; then
  echo "Python-Interpreter nicht gefunden: $PYTHON" >&2
  exit 1
fi

if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  echo "Erstelle virtuelle Umgebung: $VENV_DIR"
  if ! "$PYTHON" -m venv "$VENV_DIR"; then
    echo "venv-Erstellung fehlgeschlagen – unter Debian/Ubuntu fehlt oft python3-venv (z. B. sudo apt-get install python3-venv)" >&2
    exit 1
  fi
fi

PIP="$VENV_DIR/bin/pip"
"$PIP" install --quiet --upgrade pip
echo "Installiere PyTorch (CPU-only)..."
"$PIP" install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu
echo "Installiere Ultralytics und ONNX-Werkzeuge..."
"$PIP" install --no-cache-dir ultralytics onnx onnxslim pillow pyyaml opencv-python-headless
echo "Entferne GUI-OpenCV (benötigt libGL)..."
"$PIP" uninstall -y -q opencv-python >/dev/null 2>&1 || true
echo "Prüfe Importe..."
"$VENV_DIR/bin/python" -c "import torch, ultralytics, onnx; print('torch', torch.__version__, 'ultralytics', ultralytics.__version__)"
echo "Trainingsumgebung bereit: $VENV_DIR"
