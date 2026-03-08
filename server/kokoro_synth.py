#!/usr/bin/env python3
import argparse
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro


def guess_lang(voice: str) -> str:
    prefix = (voice or "").split("_", 1)[0]
    if prefix.startswith("af") or prefix.startswith("am"):
        return "en-us"
    if prefix.startswith("bf") or prefix.startswith("bm"):
        return "en-gb"
    if prefix.startswith("ff") or prefix.startswith("fm"):
        return "fr-fr"
    if prefix.startswith("ef") or prefix.startswith("em"):
        return "es"
    if prefix.startswith("if") or prefix.startswith("im"):
        return "it"
    if prefix.startswith("pf") or prefix.startswith("pm"):
        return "pt-br"
    if prefix.startswith("jf") or prefix.startswith("jm"):
        return "ja"
    if prefix.startswith("zf") or prefix.startswith("zm"):
        return "zh"
    if prefix.startswith("hf") or prefix.startswith("hm"):
        return "hi"
    return "en-us"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--voices", required=True)
    parser.add_argument("--voice", required=True)
    parser.add_argument("--output_file", required=True)
    parser.add_argument("--speed", type=float, default=1.0)
    args = parser.parse_args()

    text = sys.stdin.read().strip()
    if not text:
      return 2

    model_path = Path(args.model)
    voices_path = Path(args.voices)
    if not model_path.exists() or not voices_path.exists():
        return 3

    kokoro = Kokoro(str(model_path), str(voices_path))
    lang = guess_lang(args.voice)
    audio, sample_rate = kokoro.create(text=text, voice=args.voice, speed=max(0.7, min(1.7, args.speed)), lang=lang)
    wav = np.asarray(audio, dtype=np.float32)
    sf.write(args.output_file, wav, sample_rate, format="WAV", subtype="PCM_16")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
