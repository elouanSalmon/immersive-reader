#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODELS_DIR="$ROOT_DIR/local-tts/models"
VENV_DIR="$ROOT_DIR/local-tts/venv"
QWEN_MODEL_ID="${QWEN_MODEL:-Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice}"
QWEN_MODEL_DIR="$MODELS_DIR/qwen-customvoice"
PIPER_MODEL_ID="${PIPER_MODEL_ID:-fr_FR-siwis-medium}"
PIPER_BASE="https://huggingface.co/rhasspy/piper-voices/resolve/main/fr/fr_FR/siwis/medium"
HF_SSL_BYPASS="${HF_HUB_DISABLE_SSL_VERIFICATION:-1}"

mkdir -p "$MODELS_DIR"

echo "Setting up local TTS runtime (Qwen + Piper)..."
python3 -m venv "$VENV_DIR"
"$VENV_DIR/bin/pip" install --upgrade pip >/dev/null
"$VENV_DIR/bin/pip" install qwen-tts piper-tts huggingface_hub >/dev/null

if ! command -v sox >/dev/null 2>&1; then
  echo "Warning: 'sox' binary not found. Install it for best audio processing compatibility."
  echo "macOS: brew install sox"
fi

echo "Downloading Qwen model snapshot (${QWEN_MODEL_ID}) to ${QWEN_MODEL_DIR} ..."
HF_HUB_DISABLE_SSL_VERIFICATION="$HF_SSL_BYPASS" "$VENV_DIR/bin/python" - <<PY
import os
import requests
from huggingface_hub import configure_http_backend, snapshot_download
if os.getenv("HF_HUB_DISABLE_SSL_VERIFICATION", "0") == "1":
    def backend_factory() -> requests.Session:
        session = requests.Session()
        session.verify = False
        return session
    configure_http_backend(backend_factory=backend_factory)
snapshot_download(
    repo_id="${QWEN_MODEL_ID}",
    local_dir="${QWEN_MODEL_DIR}",
    local_dir_use_symlinks=False,
)
print("Qwen model downloaded.")
PY

echo "Downloading Piper model (${PIPER_MODEL_ID}) ..."
curl -L "$PIPER_BASE/${PIPER_MODEL_ID}.onnx" -o "$MODELS_DIR/${PIPER_MODEL_ID}.onnx"
curl -L "$PIPER_BASE/${PIPER_MODEL_ID}.onnx.json" -o "$MODELS_DIR/${PIPER_MODEL_ID}.onnx.json"

echo "Local TTS ready."
echo "Python:      $VENV_DIR/bin/python"
echo "Qwen model:  $QWEN_MODEL_DIR"
echo "Piper model: $MODELS_DIR/${PIPER_MODEL_ID}.onnx"
