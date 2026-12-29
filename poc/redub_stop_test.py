"""Stdlib-only tests for redub_stop.py. Run: python3 redub_stop_test.py"""
import os
import tempfile
import time
from pathlib import Path

import redub_stop


def test_file_sets_event():
    redub_stop.EVENT.clear()
    with tempfile.TemporaryDirectory() as tmp:
        stop_file = Path(tmp) / 'stop'
        old = os.environ.get('REDUB_STOP_FILE')
        os.environ['REDUB_STOP_FILE'] = str(stop_file)
        try:
            assert not redub_stop.requested()
            redub_stop.watch(0.05)
            time.sleep(0.08)
            assert not redub_stop.EVENT.is_set()
            stop_file.write_text('stop')
            assert redub_stop.EVENT.wait(2) is True
            assert redub_stop.requested() is True
        finally:
            redub_stop.EVENT.clear()
            if old is None:
                os.environ.pop('REDUB_STOP_FILE', None)
            else:
                os.environ['REDUB_STOP_FILE'] = old


def test_requested_checks_file_and_sets_event():
    redub_stop.EVENT.clear()
    with tempfile.TemporaryDirectory() as tmp:
        stop_file = Path(tmp) / 'stop'
        old = os.environ.get('REDUB_STOP_FILE')
        os.environ['REDUB_STOP_FILE'] = str(stop_file)
        try:
            assert not redub_stop.requested()
            stop_file.write_text('1')
            assert redub_stop.requested() is True
            assert redub_stop.EVENT.is_set() is True
        finally:
            redub_stop.EVENT.clear()
            if old is None:
                os.environ.pop('REDUB_STOP_FILE', None)
            else:
                os.environ['REDUB_STOP_FILE'] = old


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name, flush=True)
    print('PASS redub_stop')
