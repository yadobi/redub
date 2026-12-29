"""Fetch a YouTube clip's original audio for direct.py to listen to (the same yt-dlp separate.py uses).
YouTube sometimes refuses ("confirm you're not a bot", 403); the caller then falls back.
Fake for tests: REDUB_ORIGINAL_FAKE=<audio file> copies it, REDUB_ORIGINAL_FAKE=fail refuses."""
import os
import re
import shutil
import subprocess
from pathlib import Path

TIMEOUT = 300


def fetch(video_id, folder):
    """Download into folder; returns the file. Raises RuntimeError with yt-dlp's last line on refusal."""
    if not re.fullmatch(r'[\w-]{11}', str(video_id or '')):
        raise RuntimeError('no video id')
    folder = Path(folder)
    fake = os.environ.get('REDUB_ORIGINAL_FAKE')
    if fake:
        if fake == 'fail':
            raise RuntimeError('ERROR: Sign in to confirm you are not a bot (fake)')
        out = folder / ('original' + Path(fake).suffix)
        shutil.copyfile(fake, out)
        return out
    try:
        p = subprocess.run(['uvx', 'yt-dlp', '--force-ipv4', '--js-runtimes', 'node', '-f', 'bestaudio', '--no-warnings',
                            '--no-playlist', '-q', '-o', str(folder / 'original.%(ext)s'),
                            'https://www.youtube.com/watch?v=' + video_id],
                           capture_output=True, text=True, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        raise RuntimeError('download timed out') from None
    files = [f for f in folder.glob('original.*') if not f.name.endswith('.part')]
    if p.returncode or not files:
        raise RuntimeError(((p.stderr or p.stdout).strip().splitlines() or ['download failed'])[-1][:200])
    return files[0]
