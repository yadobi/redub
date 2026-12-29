"""Format 2 per-row storage for Redub subtitles and voices (Python side)."""
from collections import deque
import hashlib
import json
import os
from pathlib import Path

import sentences
import store
import windows

_CATALOG = {
    v['id']: v
    for v in json.loads((Path(__file__).with_name('voices.json')).read_text(encoding='utf-8'))['voices']
}


def _paid(voice_id):
    return _CATALOG.get(voice_id, {}).get('provider') == 'openrouter'


def text_hash(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def upgrade_subs(subs1, rows):
    """Upgrade a format 1 subs dict to format 2 in memory."""
    by_start = {}
    for i, row in enumerate(rows):
        by_start.setdefault(round(row[0], 3), deque()).append(i)
    cues2 = []
    for start, end, text in subs1.get('cues', []):
        bucket = by_start.get(round(start, 3))
        if not bucket:
            continue
        cues2.append([start, end, text, bucket.popleft()])
    cues2.sort(key=lambda c: (c[0], c[3]))
    bounds = windows.split(rows)
    out = {
        'format': 2,
        'created': subs1.get('created'),
        'provider': subs1.get('provider'),
        'model': subs1.get('model'),
        'rows': rows,
        'cues': cues2,
        'bounds': bounds,
        'windows': [a for a, _ in bounds],
        'complete': True,
        'hash': subs1['hash'] if 'hash' in subs1 else store.subs_hash(subs1.get('cues', [])),
    }
    return out


def read_subs(path, rows):
    """Read a subs file; format 1 is upgraded in memory (not written). Returns None if missing or stale."""
    try:
        data = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    if 'rows' in data and rows is not None and data['rows'] != rows:
        return None
    fmt = data.get('format')
    if fmt == 2:
        return data
    if fmt == 1:
        return upgrade_subs(data, rows if rows is not None else data.get('rows', []))
    return None


def _window_bounds(subs, first):
    for a, b in subs.get('bounds', []):
        if a == first:
            return a, b
    raise ValueError(f'Unknown window {first}')


def add_window(subs, first, cues):
    """Return a new format 2 subs dict with window `first`'s cues replaced and status updated."""
    a, b = _window_bounds(subs, first)
    kept = [list(c) for c in subs.get('cues', []) if not (a <= c[3] <= b)]
    kept.extend(list(c) for c in cues)
    kept.sort(key=lambda c: (c[0], c[3]))
    prev_windows = subs.get('windows', [])
    already = first in prev_windows
    wins = sorted(set(prev_windows) | {first})
    win_set = set(wins)
    out = dict(subs)
    out['cues'] = kept
    out['windows'] = wins
    out['complete'] = all(w[0] in win_set for w in subs.get('bounds', []))
    if already:
        out.pop('hash', None)
    return out


def read_voice(voice_dir):
    """Read a format 2 voice.json; returns None if missing, invalid, or not format 2."""
    try:
        data = json.loads((Path(voice_dir) / 'voice.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get('format') != 2:
        return None
    return data


def clip_ready(voice, voice_dir, row, text):
    """True iff clip `row` has matching textHash in voice['clips'] and a non-empty r<row>.mp3 on disk."""
    if not isinstance(voice, dict):
        return False
    clip = (voice.get('clips') or {}).get(str(row))
    if not isinstance(clip, dict) or clip.get('textHash') != text_hash(text):
        return False
    path = Path(voice_dir) / f'r{row}.mp3'
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def put_clip(voice_dir, voice, row, info):
    """Record clip metadata in `voice` and write voice.json atomically. Clip file must already exist."""
    voice_dir = Path(voice_dir)
    clip_path = voice_dir / f'r{row}.mp3'
    if not clip_path.is_file():
        raise FileNotFoundError(clip_path)
    entry = dict(info)
    if 'textHash' not in entry and 'text' in entry:
        entry['textHash'] = text_hash(entry['text'])
    voice.setdefault('clips', {})[str(row)] = entry
    store.write_json_atomic(voice_dir / 'voice.json', voice)


def _window_expected(subs, voice, first):
    """Return [(row, last_row, text), ...] expected clips for window `first`."""
    a, b = _window_bounds(subs, first)
    win_cues = sorted((c for c in subs.get('cues', []) if a <= c[3] <= b), key=lambda c: (c[0], c[3]))
    if _paid(voice.get('voice')):
        groups = sentences.group([[c[0], c[1], c[2]] for c in win_cues], subs.get('rows', []),
                                 subs.get('lines', 1))
        return [
            (win_cues[ga][3], win_cues[gb][3], ' '.join(c[2].strip() for c in win_cues[ga:gb + 1]))
            for ga, gb in groups
        ]
    return [(c[3], c[3], c[2]) for c in win_cues]


def _window_ready(voice, subs, voice_dir, first):
    if first not in subs.get('windows', []):
        return False
    return all(clip_ready(voice, voice_dir, row, text) for row, _, text in _window_expected(subs, voice, first))


def voice_complete(subs, voice, voice_dir):
    """True iff subs are complete and every window is marked done with all expected clips ready on disk."""
    if not subs.get('complete'):
        return False
    done_set = set(voice.get('done', []))
    return all(a in done_set and _window_ready(voice, subs, voice_dir, a) for a, _ in subs.get('bounds', []))


def prune_window(voice_dir, voice, subs, first):
    """Remove clips intersecting window `first` whose (row, textHash) no longer matches, and unmark done."""
    voice_dir = Path(voice_dir)
    a, b = _window_bounds(subs, first)
    expected = {(row, text_hash(text)) for row, _, text in _window_expected(subs, voice, first)}
    end = max(w[1] for w in subs['bounds'])     # past it: rows of subs made before the lines were re-cut
    clips = voice.setdefault('clips', {})
    for key, info in list(clips.items()):
        c_first, c_last = info.get('rows') or [int(key), int(key)]
        if (c_first <= b and c_last >= a) or c_last > end:
            if (int(key), info.get('textHash')) not in expected:
                del clips[key]
                (voice_dir / f'r{key}.mp3').unlink(missing_ok=True)
    voice['done'] = [w for w in voice.get('done', []) if w != first]
    voice['complete'] = voice_complete(subs, voice, voice_dir)
    store.write_json_atomic(voice_dir / 'voice.json', voice)


def mark_done(voice, subs, voice_dir, first):
    """Update window `first` in voice['done'] based on actual clip readiness, and write voice.json."""
    voice_dir = Path(voice_dir)
    _window_bounds(subs, first)
    done_set = set(voice.get('done', []))
    if _window_ready(voice, subs, voice_dir, first):
        done_set.add(first)
    else:
        done_set.discard(first)
    voice['done'] = sorted(done_set)
    voice['complete'] = voice_complete(subs, voice, voice_dir)
    store.write_json_atomic(voice_dir / 'voice.json', voice)


def _read_direction_file(voice_dir):
    try:
        data = json.loads((Path(voice_dir) / 'direction.json').read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def convert_voice(voice_dir, subs):
    """Convert a format 1 voice directory to format 2 in place."""
    voice_dir = Path(voice_dir)
    old = json.loads((voice_dir / 'voice.json').read_text(encoding='utf-8'))
    if old.get('format') == 2:
        return old
    if old.get('format') != 1:
        raise ValueError(f"Unsupported voice format: {old.get('format')}")

    rows = subs.get('rows', [])
    by_start = {}
    for idx, row in enumerate(rows):
        by_start.setdefault(round(row[0], 3), deque()).append(idx)

    old_cues = old.get('cues', [])
    groups = old.get('groups')
    fallback_set = set(old.get('fallbackLines') or [])
    alt_set = set(old.get('altVoiceLines') or [])

    resolved = []
    used_rows = set()
    for i, cue in enumerate(old_cues):
        start, end, text = cue[0], cue[1], cue[2]
        bucket = by_start.get(round(start, 3))
        if not bucket:
            continue
        first_row = bucket.popleft()
        if first_row in used_rows:
            continue
        used_rows.add(first_row)
        resolved.append((i, start, end, text, first_row))

    bounds = subs.get('bounds', [])

    def _win_end(r):
        for a, b in bounds:
            if a <= r <= b:
                return b
        return len(rows) - 1

    clips = {}
    clip_row_by_index = {}
    for pos, (i, start, end, text, first_row) in enumerate(resolved):
        if groups is not None and i < len(groups):
            ga, gb = groups[i]
            if gb > ga:
                nxt = resolved[pos + 1][4] if pos + 1 < len(resolved) else len(rows)
                limit = max(first_row, nxt - 1)
                win_end = _win_end(first_row)
                if limit > win_end and first_row + (gb - ga) <= win_end:
                    limit = win_end
                last_row = min(limit, len(rows) - 1)
            else:
                last_row = first_row
        else:
            last_row = first_row
        clip_row_by_index[i] = first_row
        src = voice_dir / f'{i}.mp3'
        dst = voice_dir / f'r{first_row}.mp3'
        if src.exists():
            os.replace(src, dst)
        via = 'piper' if i in fallback_set else ('alt' if i in alt_set else 'main')
        clips[str(first_row)] = {
            'start': start,
            'end': end,
            'text': text,
            'textHash': text_hash(text),
            'rows': [first_row, last_row],
            'via': via,
        }

    dir_data = _read_direction_file(voice_dir)
    tone = dir_data.get('tone') if dir_data else None
    direction = {}
    if dir_data:
        styles = dir_data.get('styles') or []
        levels = dir_data.get('levels') or []
        for a, b in subs.get('bounds', []):
            idxs = [i for i, r in clip_row_by_index.items() if a <= r <= b]
            if idxs:
                direction[str(a)] = {
                    'version': dir_data.get('version'),
                    'mode': dir_data.get('mode'),
                    'fellBack': dir_data.get('fellBack'),
                    'styles': [styles[i] for i in idxs if i < len(styles)],
                    'levels': [levels[i] for i in idxs if i < len(levels)],
                }

    v2 = {
        'format': 2,
        'voice': old['voice'],
        'tone': tone,
        'clips': clips,
        'done': [],
        'altVoice': old.get('altVoice'),
        'altReason': old.get('altReason'),
        'overrun': old.get('overrun', 0),
        'direction': direction,
        'complete': False,
    }
    v2['done'] = [a for a, _ in subs.get('bounds', []) if _window_ready(v2, subs, voice_dir, a)]
    v2['complete'] = voice_complete(subs, v2, voice_dir)
    store.write_json_atomic(voice_dir / 'voice.json', v2)
    return v2


def load_clips(folder):
    """Return [(start, end, text, mp3_path), ...] in start order for format 2, format 1, or standalone cues.json."""
    folder = Path(folder)
    vj = folder / 'voice.json'
    if vj.is_file():
        data = json.loads(vj.read_text(encoding='utf-8'))
        if data.get('format') == 2:
            items = sorted(data.get('clips', {}).items(), key=lambda kv: (kv[1]['start'], int(kv[0])))
            return [(info['start'], info['end'], info['text'], folder / f'r{row}.mp3') for row, info in items]
        return [(a, b, line, folder / f'{i}.mp3') for i, (a, b, line) in enumerate(data['cues'])]
    cues = json.loads((folder / 'cues.json').read_text(encoding='utf-8'))
    return [(a, b, line, folder / f'{i}.mp3') for i, (a, b, line) in enumerate(cues)]
