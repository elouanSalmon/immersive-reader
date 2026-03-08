#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODELS_DIR="$ROOT_DIR/local-tts/models"
VENV_DIR="$ROOT_DIR/local-tts/venv"
MODEL_ID="${QWEN_MODEL:-Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice}"
MODEL_DIR="$MODELS_DIR/qwen-customvoice"
HF_SSL_BYPASS="${HF_HUB_DISABLE_SSL_VERIFICATION:-1}"

mkdir -p "$MODELS_DIR"

echo "Setting up Qwen local TTS runtime..."
python3 -m venv "$VENV_DIR"
"$VENV_DIR/bin/pip" install --upgrade pip >/dev/null
"$VENV_DIR/bin/pip" install qwen-tts huggingface_hub >/dev/null

if ! command -v sox >/dev/null 2>&1; then
  echo "Warning: 'sox' binary not found. Install it for best audio processing compatibility."
  echo "macOS: brew install sox"
fi

echo "Downloading Qwen model snapshot (${MODEL_ID}) to ${MODEL_DIR} ..."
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
    repo_id="${MODEL_ID}",
    local_dir="${MODEL_DIR}",
    local_dir_use_symlinks=False,
)
print("Model downloaded.")
PY

echo "Qwen Local TTS ready."
echo "Python:   $VENV_DIR/bin/python"
echo "Model ID: $MODEL_ID"
echo "Model:    $MODEL_DIR"
