# /// script
# requires-python = "==3.11.*"
# dependencies = ["torch==2.5.1", "torchaudio==2.5.1", "demucs==4.1.0", "soundfile"]
#
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
#
# [tool.uv.sources]
# torch = { index = "pytorch-cpu" }
# torchaudio = { index = "pytorch-cpu" }
# ///
"""Download a YouTube video's audio and remove the vocals with Demucs.

Usage: separate.py VIDEO_ID OUT_FILE   (OUT_FILE is written as Opus in a webm container)
Prints one progress line at a time: Download, Separate <pct>, Encode.
       separate.py --warm   downloads the Demucs weights into <cache>/torch (unless TORCH_HOME is set)
REDUB_SEPARATE_FAKE=<seconds> skips the real work (no torch/demucs imports).
"""
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import redub_env


def say(line):
    print(line, flush=True)


def encode(src, out, fake=False):
    say('Encode')
    cmd = ['ffmpeg', '-y', '-loglevel', 'error']
    if fake:
        cmd += ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3']
    else:
        cmd += ['-i', str(src)]
    cmd += ['-c:a', 'libopus', '-b:a', '96k', '-ac', '2', '-f', 'webm', str(out)]
    subprocess.run(cmd, check=True)


def fake(out, seconds):
    say('Download')
    if os.environ.get('REDUB_SEPARATE_FAKE_FAIL') == 'feature':
        redub_env.fail('feature-missing', feature='demucs')
    if os.environ.get('REDUB_SEPARATE_FAKE_FAIL'):
        print('fake failure: yt-dlp exploded', file=sys.stderr, flush=True)
        raise SystemExit(1)
    say('Separate 0')
    for pct in (25, 50, 75):
        time.sleep(seconds / 4)
        say(f'Separate {pct}')
    time.sleep(seconds / 4)
    encode(None, out, fake=True)


_children = []


def _stop_children():
    # a SIGTERM during cleanup must not cut it short
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    for child in _children:
        if child.poll() is None:
            child.terminate()
    for child in _children:
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def _on_term(signum, frame):
    # Ignore further SIGTERMs during cleanup; SystemExit stops children, then removes the scratch directory.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise SystemExit(128 + signum)


def real(video_id, out):
    signal.signal(signal.SIGTERM, _on_term)
    _real(video_id, out)


def _real(video_id, out):
    # demucs/torch are imported by the subprocess only, never here
    with tempfile.TemporaryDirectory(prefix='redub-separate-') as tmp:
        try:
            tmp = Path(tmp)
            say('Download')
            dl = subprocess.Popen(['uvx', 'yt-dlp', '--force-ipv4', '--js-runtimes', 'node', '-f', 'bestaudio', '--no-warnings',
                                   '-o', str(tmp / 'in.%(ext)s'), f'https://www.youtube.com/watch?v={video_id}'],
                                  stdout=subprocess.DEVNULL)
            _children.append(dl)
            if dl.wait() != 0:
                raise SystemExit('yt-dlp failed')
            src = next(tmp.glob('in.*'))
            say('Separate 0')
            proc = subprocess.Popen([sys.executable, '-m', 'demucs', '-n', 'htdemucs', '--two-stems=vocals',
                                     '-o', str(tmp / 'sep'), str(src)],
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace', bufsize=1)
            _children.append(proc)
            last = -1
            tail = []
            for chunk in _lines(proc.stdout):
                tail = (tail + [chunk[:300]])[-10:]
                m = re.search(r'(\d+)%', chunk)
                if m and int(m.group(1)) != last:
                    last = int(m.group(1))
                    say(f'Separate {last}')
            if proc.wait() != 0:
                print('\n'.join(tail), file=sys.stderr, flush=True)
                raise SystemExit('demucs failed')
            stem = next((tmp / 'sep' / 'htdemucs').glob('*/no_vocals.wav'))
            encode(stem, out)
        finally:
            _stop_children()


def _lines(stream):
    # demucs draws its progress bar with carriage returns
    buf = ''
    while (c := stream.read(1)):
        if c in '\r\n':
            if buf:
                yield buf
            buf = ''
        else:
            buf += c
    if buf:
        yield buf


def warm():
    from demucs.pretrained import get_model
    get_model('htdemucs')
    say('Warm ok')


def main():
    # torch reads TORCH_HOME for its downloads; the demucs subprocess inherits it
    if not os.environ.get('TORCH_HOME'):
        os.environ['TORCH_HOME'] = str(redub_env.torch_home())
    if sys.argv[1:] == ['--warm']:
        return warm()
    if len(sys.argv) != 3 or not re.fullmatch(r'[\w-]{11}', sys.argv[1]):
        raise SystemExit('usage: separate.py VIDEO_ID OUT_FILE')
    video_id, out = sys.argv[1], sys.argv[2]
    seconds = os.environ.get('REDUB_SEPARATE_FAKE')
    if seconds:
        fake(out, float(seconds))
    else:
        real(video_id, out)


if __name__ == '__main__':
    main()
