#!/usr/bin/env python3
import io
import json
import os
import subprocess
import tempfile
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Tuple

import librosa
import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

PORT = int(os.getenv("LOCAL_TTS_PORT", "8787"))
MODEL_ID = os.getenv("QWEN_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice")
LOCAL_MODEL_DIR = Path(os.getenv("QWEN_MODEL_PATH", "local-tts/models/qwen-customvoice"))
DEFAULT_QWEN_SPEAKER = os.getenv("QWEN_DEFAULT_SPEAKER", "serena")

PROJECT_ROOT = Path.cwd()
MODELS_DIR = Path(os.getenv("PIPER_MODELS_DIR", str(PROJECT_ROOT / "local-tts" / "models")))
PYTHON_BIN = Path(os.getenv("LOCAL_TTS_PYTHON", str(PROJECT_ROOT / "local-tts" / "venv" / "bin" / "python3")))
PIPER_SYNTH_SCRIPT = Path(os.getenv("LOCAL_TTS_PIPER_SCRIPT", str(PROJECT_ROOT / "server" / "piper_synth.py")))
KOKORO_SYNTH_SCRIPT = Path(os.getenv("LOCAL_TTS_KOKORO_SCRIPT", str(PROJECT_ROOT / "server" / "kokoro_synth.py")))
KOKORO_DIR = Path(os.getenv("KOKORO_DIR", str(PROJECT_ROOT / "local-tts" / "kokoro")))
KOKORO_MODEL = Path(os.getenv("KOKORO_MODEL", str(KOKORO_DIR / "kokoro-v1.0.onnx")))
KOKORO_VOICES = Path(os.getenv("KOKORO_VOICES", str(KOKORO_DIR / "voices-v1.0.bin")))

KOKORO_FALLBACK_VOICES = [
    "ff_siwis",
    "fm_dario",
]


def _pick_device() -> str:
    configured = os.getenv("QWEN_DEVICE", "cpu")
    if configured != "auto":
        return configured
    if torch.cuda.is_available():
        return "cuda:0"
    return "cpu"


def _pick_dtype(device: str) -> torch.dtype:
    if device == "cpu":
        return torch.float32
    return torch.float16


def _safe_rate(rate: float) -> float:
    return float(np.clip(rate, 0.7, 1.7))


def list_piper_voices() -> List[Dict[str, str]]:
    if not MODELS_DIR.exists():
        return []
    voices: List[Dict[str, str]] = []
    for model in MODELS_DIR.glob("*.onnx"):
        if model.stat().st_size < 1024 * 1024:
            continue
        config = model.with_suffix(model.suffix + ".json")
        if not config.exists():
            continue
        vid = model.stem
        lowered = vid.lower()
        if not (lowered.startswith("fr_") or lowered.startswith("fr-")):
            continue
        voices.append(
            {
                "id": f"piper:{vid}",
                "voiceId": vid,
                "engine": "piper",
                "label": f"Piper · {vid}",
            }
        )
    voices.sort(key=lambda item: item["voiceId"])
    return voices


def list_qwen_voices() -> List[Dict[str, str]]:
    # Qwen3-TTS speaker presets are not FR-only. Keep them hidden from the FR-only selector.
    return []


def list_kokoro_voices() -> List[Dict[str, str]]:
    if not KOKORO_MODEL.exists() or not KOKORO_VOICES.exists():
        return []

    names: List[str] = []
    try:
        arr = np.load(KOKORO_VOICES, allow_pickle=True)
        if hasattr(arr, "keys"):
            names = sorted([str(k) for k in arr.keys()])
        elif isinstance(arr, dict):
            names = sorted([str(k) for k in arr.keys()])
    except Exception:
        names = KOKORO_FALLBACK_VOICES

    if not names:
        names = KOKORO_FALLBACK_VOICES

    french_names = [name for name in names if name.startswith("ff_") or name.startswith("fm_")]

    return [
        {
            "id": f"kokoro:{name}",
            "voiceId": name,
            "engine": "kokoro",
            "label": f"Kokoro · {name}",
        }
        for name in french_names
    ]


class QwenTtsRuntime:
    def __init__(self) -> None:
        self.model: Qwen3TTSModel | None = None
        self.device = _pick_device()
        self.model_ref = str(LOCAL_MODEL_DIR) if LOCAL_MODEL_DIR.exists() else MODEL_ID
        self.load_error: str | None = None
        self.voices: List[str] = []
        self._load_lock = threading.Lock()

    def ensure_loaded(self) -> None:
        if self.model is not None or self.load_error:
            return

        with self._load_lock:
            if self.model is not None or self.load_error:
                return
            try:
                load_kwargs: Dict[str, Any] = {
                    "dtype": _pick_dtype(self.device),
                    "attn_implementation": None,
                    "low_cpu_mem_usage": False,
                    "device_map": None,
                }
                if self.device.startswith("cuda"):
                    load_kwargs["device_map"] = self.device
                self.model = Qwen3TTSModel.from_pretrained(self.model_ref, **load_kwargs)
                if self.device == "mps":
                    self.model.model = self.model.model.to("mps")
                if any(param.is_meta for param in self.model.model.parameters()):
                    raise RuntimeError("Model contains meta tensors after load")

                get_speakers = getattr(self.model.model, "get_supported_speakers", None)
                if callable(get_speakers):
                    supported = get_speakers()
                    if supported:
                        self.voices = [str(item) for item in supported]
            except Exception as exc:  # pragma: no cover
                self.load_error = f"Qwen model loading failed: {exc}"
                traceback.print_exc()

    def _reset_model(self) -> None:
        with self._load_lock:
            self.model = None
            self.load_error = None
            self.voices = []

    def health(self) -> Dict[str, Any]:
        return {
            "ok": True,
            "engines": {
                "qwen": {
                    "model": self.model_ref,
                    "device": self.device,
                    "loaded": self.model is not None,
                    "error": self.load_error,
                },
                "piper": {
                    "modelsDir": str(MODELS_DIR),
                    "voices": list_piper_voices(),
                },
                "kokoro": {
                    "model": str(KOKORO_MODEL),
                    "voicesFile": str(KOKORO_VOICES),
                    "voices": list_kokoro_voices(),
                },
            },
            "voices": list_piper_voices() + list_kokoro_voices() + list_qwen_voices(),
        }

    def synthesize_qwen(self, text: str, voice_id: str, rate: float) -> bytes:
        last_error: Exception | None = None
        for _attempt in range(2):
            self.ensure_loaded()
            if self.model is None:
                raise RuntimeError(self.load_error or "Qwen model is not available")

            speaker = voice_id or (self.voices[0] if self.voices else DEFAULT_QWEN_SPEAKER)
            if self.voices:
                by_lower = {voice.lower(): voice for voice in self.voices}
                speaker = by_lower.get(speaker.lower(), self.voices[0])

            try:
                wavs, sr = self.model.generate_custom_voice(text=text, language="French", speaker=speaker)
                break
            except Exception as exc:  # pragma: no cover
                last_error = exc
                message = str(exc).lower()
                if "device meta" not in message and "meta tensor" not in message:
                    raise
                self._reset_model()
        else:
            raise RuntimeError(str(last_error) if last_error else "Qwen synthesis failed")

        wav = np.asarray(wavs[0], dtype=np.float32)
        safe_rate = _safe_rate(rate)
        if abs(safe_rate - 1.0) > 1e-3:
            wav = librosa.effects.time_stretch(wav, rate=safe_rate).astype(np.float32)

        out = io.BytesIO()
        sf.write(out, wav, sr, format="WAV", subtype="PCM_16")
        return out.getvalue()

    def synthesize_piper(self, text: str, voice_id: str, rate: float) -> bytes:
        model = MODELS_DIR / f"{voice_id}.onnx"
        config = MODELS_DIR / f"{voice_id}.onnx.json"
        if not model.exists() or not config.exists():
            raise RuntimeError(f"Piper voice not found: {voice_id}")
        if not PYTHON_BIN.exists() or not PIPER_SYNTH_SCRIPT.exists():
            raise RuntimeError("Piper runtime not available")

        with tempfile.TemporaryDirectory(prefix="immersive-piper-") as tmp:
            output = Path(tmp) / "speech.wav"
            length_scale = 1.0 / _safe_rate(rate)
            result = subprocess.run(
                [
                    str(PYTHON_BIN),
                    str(PIPER_SYNTH_SCRIPT),
                    "--model",
                    str(model),
                    "--output_file",
                    str(output),
                    "--length_scale",
                    str(length_scale),
                ],
                input=text,
                text=True,
                capture_output=True,
            )
            if result.returncode != 0:
                raise RuntimeError(result.stderr.strip() or "Piper synthesis failed")
            return output.read_bytes()

    def synthesize_kokoro(self, text: str, voice_id: str, rate: float) -> bytes:
        if not KOKORO_MODEL.exists() or not KOKORO_VOICES.exists():
            raise RuntimeError("Kokoro ONNX model not installed")
        if not PYTHON_BIN.exists() or not KOKORO_SYNTH_SCRIPT.exists():
            raise RuntimeError("Kokoro runtime not available")

        with tempfile.TemporaryDirectory(prefix="immersive-kokoro-") as tmp:
            output = Path(tmp) / "speech.wav"
            result = subprocess.run(
                [
                    str(PYTHON_BIN),
                    str(KOKORO_SYNTH_SCRIPT),
                    "--model",
                    str(KOKORO_MODEL),
                    "--voices",
                    str(KOKORO_VOICES),
                    "--voice",
                    str(voice_id),
                    "--speed",
                    str(_safe_rate(rate)),
                    "--output_file",
                    str(output),
                ],
                input=text,
                text=True,
                capture_output=True,
            )
            if result.returncode != 0:
                raise RuntimeError(result.stderr.strip() or "Kokoro synthesis failed")
            return output.read_bytes()


runtime = QwenTtsRuntime()


def normalize_engine_and_voice(payload: Dict[str, Any]) -> Tuple[str, str]:
    voice_id = str(payload.get("voiceId", "")).strip()
    engine = str(payload.get("engine", "")).strip().lower()

    for prefix, eng in (("qwen:", "qwen"), ("piper:", "piper"), ("kokoro:", "kokoro")):
        if voice_id.startswith(prefix):
            return eng, voice_id.split(":", 1)[1]

    if engine in {"qwen", "piper", "kokoro"}:
        return engine, voice_id

    piper_ids = {item["voiceId"] for item in list_piper_voices()}
    kokoro_ids = {item["voiceId"] for item in list_kokoro_voices()}
    if voice_id in piper_ids:
        return "piper", voice_id
    if voice_id in kokoro_ids:
        return "kokoro", voice_id
    if piper_ids:
        return "piper", sorted(piper_ids)[0]
    if kokoro_ids:
        return "kokoro", sorted(kokoro_ids)[0]
    return "qwen", voice_id


class Handler(BaseHTTPRequestHandler):
    def _write_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _write_audio(self, status: int, wav_bytes: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(wav_bytes)))
        self.end_headers()
        self.wfile.write(wav_bytes)

    def _read_json(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        try:
            if self.path == "/api/local-tts/health":
                self._write_json(200, runtime.health())
                return
            if self.path == "/api/local-tts/voices":
                self._write_json(200, {"voices": list_piper_voices() + list_kokoro_voices() + list_qwen_voices()})
                return
            self._write_json(404, {"error": "Not found"})
        except Exception as exc:  # pragma: no cover
            traceback.print_exc()
            self._write_json(500, {"error": f"Local TTS voices failed: {exc}"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/api/local-tts/synthesize":
            self._write_json(404, {"error": "Not found"})
            return

        try:
            payload = self._read_json()
            text = str(payload.get("text", "")).strip()
            rate = float(payload.get("rate", 1.0))
            if not text:
                self._write_json(400, {"error": "Text is required."})
                return

            engine, voice_id = normalize_engine_and_voice(payload)
            if engine == "piper":
                wav = runtime.synthesize_piper(text=text, voice_id=voice_id, rate=rate)
            elif engine == "kokoro":
                wav = runtime.synthesize_kokoro(text=text, voice_id=voice_id, rate=rate)
            else:
                wav = runtime.synthesize_qwen(text=text, voice_id=voice_id, rate=rate)

            self._write_audio(200, wav)
        except Exception as exc:  # pragma: no cover
            traceback.print_exc()
            self._write_json(500, {"error": f"Local TTS synthesis failed: {exc}"})


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Local TTS API running on http://127.0.0.1:{PORT}")
    server.serve_forever()
