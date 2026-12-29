"""Cooperative stop flag driven by an optional stop file (REDUB_STOP_FILE).
No signal handlers: stopping is signalled by creating the file or setting EVENT."""
import json
import os
import threading

EVENT = threading.Event()


class Stopped(Exception):
    """Raised when a stop was requested before sending a request."""


def requested():
    """True when EVENT is set or the REDUB_STOP_FILE exists (which also sets EVENT)."""
    if EVENT.is_set():
        return True
    path = os.environ.get('REDUB_STOP_FILE')
    if path and os.path.exists(path):
        EVENT.set()
        return True
    return False


def watch(interval=0.5):
    """Start a daemon thread that polls REDUB_STOP_FILE and sets EVENT when it appears."""
    def _loop():
        while not EVENT.is_set():
            if requested():
                return
            EVENT.wait(interval)

    t = threading.Thread(target=_loop, daemon=True)
    t.start()
    return t


def log_fake(kind, text):
    """Append one JSON line {"kind", "text"} to REDUB_FAKE_REQUEST_LOG when set (fake paths only)."""
    path = os.environ.get('REDUB_FAKE_REQUEST_LOG')
    if not path:
        return
    with open(path, 'a', encoding='utf-8') as f:
        f.write(json.dumps({'kind': kind, 'text': text}, ensure_ascii=False) + '\n')
