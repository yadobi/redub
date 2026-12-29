# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["numpy<2","faster-whisper==1.2.1"]
# ///
"""Timed lines from an audio file with Whisper: writes [[start, end, text], ...] to <out>.
dub.py runs this for audio input, so faster-whisper is installed only for those who use it."""
import argparse
import json
from pathlib import Path

import redub_env


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('audio', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--lang', required=True)
    args = parser.parse_args()
    from faster_whisper import WhisperModel
    model = WhisperModel(str(redub_env.cache_dir() / 'small'), device='cpu', compute_type='int8', cpu_threads=6)
    parts, info = model.transcribe(str(args.audio), language=args.lang, beam_size=3,
        no_repeat_ngram_size=5, condition_on_previous_text=False, vad_filter=False, word_timestamps=True,
        hallucination_silence_threshold=2.0)
    print('Audio seconds', info.duration, flush=True)
    rows = [[p.start, p.end, p.text.strip()] for p in parts
            if p.text.strip() not in ('', 'ん', 'ん?') and p.avg_logprob > -1.15]
    args.out.write_text(json.dumps(rows, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
