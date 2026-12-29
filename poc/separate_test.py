"""Tests for separate.py signal handling and scratch-directory cleanup. Run: python3 separate_test.py"""
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

POC = Path(__file__).resolve().parent


def _alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def test_sigterm_stops_children_before_removing_scratch():
    with tempfile.TemporaryDirectory(prefix='redub-sep-test-') as root:
        root = Path(root)
        tmp_dir = root / 'tmp'
        bin_dir = root / 'bin'
        tmp_dir.mkdir()
        bin_dir.mkdir()
        ready = root / 'ready'
        result = root / 'result'

        # Stand-in for uvx/yt-dlp: ignores SIGTERM for 1 s, checks scratch dir still exists, then exits.
        uvx = bin_dir / 'uvx'
        uvx.write_text(f"""#!{sys.executable}
import os, signal, sys, time
from pathlib import Path

scratch = Path(sys.argv[sys.argv.index('-o') + 1]).parent
got_term = False

def on_term(signum, frame):
    global got_term
    got_term = True

signal.signal(signal.SIGTERM, on_term)
Path({str(ready)!r}).write_text(str(os.getpid()))

deadline = time.monotonic() + 10
while not got_term and time.monotonic() < deadline:
    time.sleep(0.02)

time.sleep(1.0)
existed = scratch.exists()
if existed:
    (scratch / 'late.tmp').write_text('still here')
Path({str(result)!r}).write_text('yes' if existed else 'no')
""")
        uvx.chmod(0o755)

        env = os.environ.copy()
        env['PATH'] = str(bin_dir) + os.pathsep + env.get('PATH', '')
        env['TMPDIR'] = str(tmp_dir)
        env['REDUB_CACHE'] = str(root / 'cache')
        env['REDUB_DATA'] = str(root / 'data')
        env.pop('REDUB_SEPARATE_FAKE', None)

        proc = subprocess.Popen(
            [sys.executable, str(POC / 'separate.py'), 'dQw4w9WgXcQ', str(root / 'out.webm')],
            env=env,
            cwd=str(POC),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        child_pid = None
        try:
            deadline = time.monotonic() + 5
            while not ready.exists() and time.monotonic() < deadline:
                assert proc.poll() is None, f'separate.py exited early: {proc.stderr.read()}'
                time.sleep(0.02)
            assert ready.exists(), 'stand-in child never started'
            child_pid = int(ready.read_text().strip())

            # First SIGTERM starts cleanup; second arrives while child is still ignoring SIGTERM.
            proc.terminate()
            time.sleep(0.2)
            proc.terminate()

            code = proc.wait(timeout=10)
            stderr = proc.stderr.read()
            assert code == 128 + signal.SIGTERM, f'expected {128 + signal.SIGTERM}, got {code}; stderr={stderr!r}'
            assert not _alive(child_pid), f'stand-in child {child_pid} still running after separate.py exited'
            assert result.exists() and result.read_text() == 'yes', (
                f'scratch directory was removed before child stopped (result={result.read_text() if result.exists() else None!r})'
            )
            leftover = list(tmp_dir.glob('redub-separate-*'))
            assert leftover == [], f'scratch directories left behind: {leftover}'
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if child_pid is not None and _alive(child_pid):
                try:
                    os.kill(child_pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


if __name__ == '__main__':
    test_sigterm_stops_children_before_removing_scratch()
    print('ok test_sigterm_stops_children_before_removing_scratch', flush=True)
    print('PASS separate')
