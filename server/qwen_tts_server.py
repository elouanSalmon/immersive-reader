#!/usr/bin/env python3
import io
import json
import os
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List

import librosa
import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

PORT = int(os.getenv("LOCAL_TTS_PORT", "8787"))
MODEL_ID = os.getenv("QWEN_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice")
LOCAL_MODEL_DIR = Path(os.getenv("QWEN_MODEL_PATH", "local-tts/models/qwen-customvoice"))
DEFAULT_SPEAKER = os.getenv("QWEN_DEFAULT_SPEAKER", "Chelsie")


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
                # Defensive check: some HF/accelerate load paths can leave meta tensors behind.
                if any(param.is_meta for param in self.model.model.parameters()):
                    raise RuntimeError("Model contains meta tensors after load")
                get_speakers = getattr(self.model.model, "get_supported_speakers", None)
                if callable(get_speakers):
                    supported = get_speakers()
                    if supported:
                        self.voices = [str(item) for item in supported]
                if not self.voices:
                    self.voices = [DEFAULT_SPEAKER]
            except Exception as exc:  # pragma: no cover
                self.load_error = f"Qwen model loading failed: {exc}"
                traceback.print_exc()

    def _reset_model(self) -> None:
        with self._load_lock:
            self.model = None
            self.load_error = None
            self.voices = []

    def health(self) -> Dict[str, Any]:
        self.ensure_loaded()
        return {
            "ok": self.model is not None,
            "engine": "qwen",
            "model": self.model_ref,
            "device": self.device,
            "error": self.load_error,
            "voices": [{"id": voice, "label": voice} for voice in self.voices],
        }

    def list_voices(self) -> List[Dict[str, str]]:
        self.ensure_loaded()
        return [{"id": voice, "label": voice} for voice in self.voices]

    def synthesize(self, text: str, voice_id: str, rate: float) -> bytes:
        last_error: Exception | None = None
        for _attempt in range(2):
            self.ensure_loaded()
            if self.model is None:
                raise RuntimeError(self.load_error or "Qwen model is not available")

            speaker = voice_id or (self.voices[0] if self.voices else DEFAULT_SPEAKER)
            if self.voices:
                voices_by_lower = {voice.lower(): voice for voice in self.voices}
                speaker = voices_by_lower.get(speaker.lower(), self.voices[0])

            try:
                wavs, sr = self.model.generate_custom_voice(
                    text=text,
                    language="French",
                    speaker=speaker,
                )
                break
            except Exception as exc:  # pragma: no cover
                last_error = exc
                message = str(exc).lower()
                is_meta_error = ("device meta" in message) or ("meta tensor" in message)
                if not is_meta_error:
                    raise
                # Reload once and retry generation.
                self._reset_model()
        else:
            raise RuntimeError(str(last_error) if last_error else "Qwen synthesis failed")

        wav = np.asarray(wavs[0], dtype=np.float32)
        safe_rate = float(np.clip(rate, 0.7, 1.7))
        if abs(safe_rate - 1.0) > 1e-3:
            wav = librosa.effects.time_stretch(wav, rate=safe_rate).astype(np.float32)

        out = io.BytesIO()
        sf.write(out, wav, sr, format="WAV", subtype="PCM_16")
        return out.getvalue()


runtime = QwenTtsRuntime()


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
                self._write_json(200, {"voices": runtime.list_voices()})
                return

            self._write_json(404, {"error": "Not found"})
        except Exception as exc:  # pragma: no cover
            traceback.print_exc()
            self._write_json(500, {"error": f"Qwen voices failed: {exc}"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/api/local-tts/synthesize":
            self._write_json(404, {"error": "Not found"})
            return

        try:
            payload = self._read_json()
            text = str(payload.get("text", "")).strip()
            voice_id = str(payload.get("voiceId", "")).strip()
            rate = float(payload.get("rate", 1.0))
            if not text:
                self._write_json(400, {"error": "Text is required."})
                return

            wav = runtime.synthesize(text=text, voice_id=voice_id, rate=rate)
            self._write_audio(200, wav)
        except Exception as exc:  # pragma: no cover
            traceback.print_exc()
            self._write_json(500, {"error": f"Qwen synthesis failed: {exc}"})


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Qwen Local TTS API running on http://127.0.0.1:{PORT}")
    server.serve_forever()
