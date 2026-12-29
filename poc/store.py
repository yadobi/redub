"""Atomic file helpers for the Redub library (Python side)."""
import hashlib
import json
import os
import shutil
from pathlib import Path


def write_json_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f'{path.name}.tmp-{os.getpid()}')
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink()


def subs_hash(cues):
    text = json.dumps(cues, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def swap_dir(tmp, final):
    tmp, final = Path(tmp), Path(final)
    old = final.with_name(f'{final.name}.old-{os.getpid()}')
    had_final = final.exists()
    if had_final:
        shutil.rmtree(old, ignore_errors=True)
        os.replace(final, old)
    try:
        os.replace(tmp, final)
    except BaseException:
        if had_final:
            os.replace(old, final)
        raise
    if had_final:
        shutil.rmtree(old, ignore_errors=True)
