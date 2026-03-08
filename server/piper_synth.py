#!/usr/bin/env python3
import argparse
import sys
import wave
from piper import PiperVoice
from piper.config import SynthesisConfig


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', required=True)
    parser.add_argument('--output_file', required=True)
    parser.add_argument('--length_scale', type=float, default=1.0)
    args = parser.parse_args()

    text = sys.stdin.read().strip()
    if not text:
      return 2

    voice = PiperVoice.load(args.model, config_path=args.model + '.json')
    syn_config = SynthesisConfig(length_scale=args.length_scale)

    with wave.open(args.output_file, 'wb') as wav_file:
        voice.synthesize_wav(text, wav_file, syn_config=syn_config)

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
