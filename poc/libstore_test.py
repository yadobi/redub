"""Stdlib-only tests for libstore.py (format 2 subs and voice storage). Run: python3 libstore_test.py"""
import json
import tempfile
from pathlib import Path

import libstore
import store
import windows


def make_rows(n, step=1.6, dur=1.5, text='hello'):
    return [[round(i * step, 3), round(i * step + dur, 3), f'{text} {i}'] for i in range(n)]


def make_format1_subs(rows, drop=()):
    drop_set = set(drop)
    cues = []
    for i, (start, end, _) in enumerate(rows):
        if i in drop_set:
            continue
        cues.append([round(start, 3), round(end, 3), f'บรรทัด {i}'])
    h = store.subs_hash(cues)
    return {
        'format': 1,
        'created': '2026-12-26T00:00:00.000Z',
        'provider': 'openrouter',
        'model': 'test-model',
        'hash': h,
        'rows': rows,
        'cues': cues,
    }


def test_upgrade_keeps_hash_and_marks_all_windows():
    rows = make_rows(90)
    subs1 = make_format1_subs(rows, drop=(2,))
    old_hash = subs1['hash']

    subs2 = libstore.upgrade_subs(subs1, rows)
    assert subs2['format'] == 2
    assert subs2['created'] == subs1['created']
    assert subs2['provider'] == 'openrouter'
    assert subs2['model'] == 'test-model'
    assert subs2['rows'] == rows
    assert subs2['hash'] == old_hash
    assert subs2['bounds'] == windows.split(rows) == [[0, 39], [40, 79], [80, 89]]
    assert subs2['windows'] == [0, 40, 80]
    assert subs2['complete'] is True

    cue_rows = [c[3] for c in subs2['cues']]
    assert 2 not in cue_rows
    assert cue_rows == [i for i in range(90) if i != 2]
    assert subs2['cues'][2] == [rows[3][0], rows[3][1], 'บรรทัด 3', 3]

    # read_subs upgrades format 1 in memory without overwriting the file on disk
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / 'thai.json'
        store.write_json_atomic(p, subs1)
        loaded = libstore.read_subs(p, rows)
        assert loaded == subs2
        assert json.loads(p.read_text())['format'] == 1

        # Missing file or mismatched rows returns None
        assert libstore.read_subs(Path(td) / 'missing.json', rows) is None
        assert libstore.read_subs(p, rows[:-1]) is None

        # Format 2 file is read back directly
        store.write_json_atomic(p, subs2)
        assert libstore.read_subs(p, rows) == subs2


def test_add_window_out_of_order():
    rows = make_rows(90)
    bounds = windows.split(rows)
    assert bounds == [[0, 39], [40, 79], [80, 89]]
    subs = {
        'format': 2,
        'created': '2026-12-26T00:00:00.000Z',
        'provider': 'openrouter',
        'model': 'test-model',
        'rows': rows,
        'cues': [],
        'bounds': bounds,
        'windows': [],
        'complete': False,
    }

    def win_cues(a, b):
        return [[rows[i][0], rows[i][1], f'ไทย {i}', i] for i in range(a, b + 1)]

    # Add last window first
    subs = libstore.add_window(subs, 80, win_cues(80, 89))
    assert subs['windows'] == [80]
    assert subs['complete'] is False
    assert [c[3] for c in subs['cues']] == list(range(80, 90))

    # Add first window second — cues must be ordered by start
    subs = libstore.add_window(subs, 0, win_cues(0, 39))
    assert subs['windows'] == [0, 80]
    assert subs['complete'] is False
    assert [c[3] for c in subs['cues']] == list(range(0, 40)) + list(range(80, 90))

    # Add middle window last — now complete
    subs = libstore.add_window(subs, 40, win_cues(40, 79))
    assert subs['windows'] == [0, 40, 80]
    assert subs['complete'] is True
    assert [c[3] for c in subs['cues']] == list(range(90))


def test_retranslate_drops_hash():
    rows = make_rows(90)
    subs1 = make_format1_subs(rows)
    subs2 = libstore.upgrade_subs(subs1, rows)
    assert 'hash' in subs2

    # Re-translate window 40 with new text
    new_w1 = [[rows[i][0], rows[i][1], f'ใหม่ {i}', i] for i in range(40, 80)]
    updated = libstore.add_window(subs2, 40, new_w1)
    assert 'hash' not in updated
    assert updated['windows'] == [0, 40, 80]
    assert updated['complete'] is True
    # Window 0 and 80 untouched, window 40 replaced
    by_row = {c[3]: c[2] for c in updated['cues']}
    assert by_row[0] == 'บรรทัด 0'
    assert by_row[40] == 'ใหม่ 40'
    assert by_row[79] == 'ใหม่ 79'
    assert by_row[80] == 'บรรทัด 80'
    # Original dict not mutated
    assert 'hash' in subs2


def test_convert_voice_paid_groups():
    # 3 rows with no gap between 0 & 1, sentence end at 1, row 2 separate -> groups [[0,1], [2,2]]
    rows = [
        [0.0, 1.0, 'hello'],
        [1.1, 2.0, 'world.'],
        [3.0, 4.0, 'bye.'],
    ]
    subs1 = make_format1_subs(rows)
    subs2 = libstore.upgrade_subs(subs1, rows)

    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'voice'
        vdir.mkdir()
        bytes0 = b'FAKE-MP3-CLIP-0-GROUP-0-1'
        bytes1 = b'FAKE-MP3-CLIP-1-GROUP-2'
        (vdir / '0.mp3').write_bytes(bytes0)
        (vdir / '1.mp3').write_bytes(bytes1)
        voice1 = {
            'format': 1,
            'voice': 'gemini-lite-kore',
            'subsHash': subs1['hash'],
            'fallbackLines': [],
            'altVoice': 'edge-premwadee',
            'altVoiceLines': [1],
            'altReason': 'error',
            'overrun': 1,
            'switchedToPiper': False,
            'groups': [[0, 1], [2, 2]],
            'cues': [
                [0.0, 2.0, 'บรรทัด 0 บรรทัด 1'],
                [3.0, 4.0, 'บรรทัด 2'],
            ],
            'direction': {'version': 3, 'mode': 'listen', 'fellBack': None},
        }
        store.write_json_atomic(vdir / 'voice.json', voice1)
        store.write_json_atomic(vdir / 'direction.json', {
            'format': 1,
            'version': 3,
            'mode': 'listen',
            'fellBack': None,
            'tone': 'warm steady voice',
            'styles': ['neutral', 'warm'],
            'levels': [1, 2],
        })

        # read_voice returns None for format 1
        assert libstore.read_voice(vdir) is None

        v2 = libstore.convert_voice(vdir, subs2)
        assert v2['format'] == 2
        assert v2['voice'] == 'gemini-lite-kore'
        assert v2['tone'] == 'warm steady voice'
        assert v2['altVoice'] == 'edge-premwadee'
        assert v2['altReason'] == 'error'
        assert v2['overrun'] == 1

        # Old files moved to r0.mp3 and r2.mp3 with identical bytes
        assert not (vdir / '0.mp3').exists()
        assert not (vdir / '1.mp3').exists()
        assert (vdir / 'r0.mp3').read_bytes() == bytes0
        assert (vdir / 'r2.mp3').read_bytes() == bytes1

        assert set(v2['clips'].keys()) == {'0', '2'}
        assert v2['clips']['0'] == {
            'start': 0.0,
            'end': 2.0,
            'text': 'บรรทัด 0 บรรทัด 1',
            'textHash': libstore.text_hash('บรรทัด 0 บรรทัด 1'),
            'rows': [0, 1],
            'via': 'main',
        }
        assert v2['clips']['2'] == {
            'start': 3.0,
            'end': 4.0,
            'text': 'บรรทัด 2',
            'textHash': libstore.text_hash('บรรทัด 2'),
            'rows': [2, 2],
            'via': 'alt',
        }
        assert v2['done'] == [0]
        assert v2['complete'] is True
        assert '0' in v2['direction']

        # read_voice now returns format 2 from disk
        assert libstore.read_voice(vdir) == v2


def test_convert_voice_with_dropped_row_and_piper():
    # Row 1 dropped -> subs cues map to rows [0, 2, 3]; groups [[0, 1], [2, 2]] -> r0 (rows 0..2), r3 (rows 3..3)
    rows = [
        [0.0, 1.0, 'a'],
        [1.05, 1.15, '...'],   # dropped
        [1.2, 2.0, 'b.'],
        [3.0, 4.0, 'c.'],
    ]
    subs1 = make_format1_subs(rows, drop=(1,))
    subs2 = libstore.upgrade_subs(subs1, rows)

    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'voice'
        vdir.mkdir()
        (vdir / '0.mp3').write_bytes(b'MP3-0')
        (vdir / '1.mp3').write_bytes(b'MP3-1')
        voice1 = {
            'format': 1,
            'voice': 'gemini-lite-kore',
            'subsHash': subs1['hash'],
            'fallbackLines': [1],
            'altVoice': 'edge-premwadee',
            'altVoiceLines': [],
            'altReason': None,
            'overrun': 0,
            'switchedToPiper': False,
            'groups': [[0, 1], [2, 2]],
            'cues': [
                [0.0, 2.0, 'บรรทัด 0 บรรทัด 2'],
                [3.0, 4.0, 'บรรทัด 3'],
            ],
        }
        store.write_json_atomic(vdir / 'voice.json', voice1)

        v2 = libstore.convert_voice(vdir, subs2)
        assert (vdir / 'r0.mp3').read_bytes() == b'MP3-0'
        assert (vdir / 'r3.mp3').read_bytes() == b'MP3-1'
        assert v2['clips']['0']['rows'] == [0, 2]
        assert v2['clips']['0']['via'] == 'main'
        assert v2['clips']['3']['rows'] == [3, 3]
        assert v2['clips']['3']['via'] == 'piper'
        assert v2['done'] == [0]
        assert v2['complete'] is True


def test_convert_voice_non_paid_with_dropped_row():
    rows = [
        [0.0, 1.0, 'a'],
        [1.1, 1.2, '...'],   # dropped
        [2.0, 3.0, 'b'],
    ]
    subs1 = make_format1_subs(rows, drop=(1,))
    subs2 = libstore.upgrade_subs(subs1, rows)

    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'voice'
        vdir.mkdir()
        (vdir / '0.mp3').write_bytes(b'EDGE-0')
        (vdir / '1.mp3').write_bytes(b'EDGE-1')
        voice1 = {
            'format': 1,
            'voice': 'edge-premwadee',
            'subsHash': subs1['hash'],
            'fallbackLines': [],
            'altVoice': 'edge-niwat',
            'altVoiceLines': [1],
            'altReason': None,
            'overrun': 0,
            'switchedToPiper': False,
            'cues': [
                [0.0, 1.0, 'บรรทัด 0'],
                [2.0, 3.0, 'บรรทัด 2'],
            ],
        }
        store.write_json_atomic(vdir / 'voice.json', voice1)

        v2 = libstore.convert_voice(vdir, subs2)
        assert (vdir / 'r0.mp3').read_bytes() == b'EDGE-0'
        assert (vdir / 'r2.mp3').read_bytes() == b'EDGE-1'
        assert v2['tone'] is None
        assert v2['direction'] == {}
        assert v2['clips']['0']['rows'] == [0, 0]
        assert v2['clips']['0']['via'] == 'main'
        assert v2['clips']['2']['rows'] == [2, 2]
        assert v2['clips']['2']['via'] == 'alt'
        assert v2['done'] == [0]
        assert v2['complete'] is True
        # Idempotent if called again on format 2
        assert libstore.convert_voice(vdir, subs2) == v2


def test_convert_voice_after_retranslate_dropped_row():
    # 50 rows -> two windows [[0, 39], [40, 49]]. Format 1 voice was built before re-translating window 0.
    rows = make_rows(50, step=2.5, dur=1.0, text='line.')
    subs1 = make_format1_subs(rows)
    subs2 = libstore.upgrade_subs(subs1, rows)

    # Re-translate window 0 with row 5 dropped (changes cue count, shifting every later subs['cues'] index)
    w0_new = [[rows[i][0], rows[i][1], f'ใหม่ {i}', i] for i in range(40) if i != 5]
    subs2 = libstore.add_window(subs2, 0, w0_new)
    assert len(subs2['cues']) == 49

    # Non-paid voice: all 50 format-1 clips must still land on r0..r49 without IndexError or shift
    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'edge'
        vdir.mkdir()
        for i in range(50):
            (vdir / f'{i}.mp3').write_bytes(f'EDGE-{i}'.encode())
        voice1 = {
            'format': 1,
            'voice': 'edge-premwadee',
            'subsHash': subs1['hash'],
            'fallbackLines': [],
            'altVoice': 'edge-niwat',
            'altVoiceLines': [],
            'altReason': None,
            'overrun': 0,
            'switchedToPiper': False,
            'cues': [[rows[i][0], rows[i][1], f'บรรทัด {i}'] for i in range(50)],
        }
        store.write_json_atomic(vdir / 'voice.json', voice1)

        v2 = libstore.convert_voice(vdir, subs2)
        assert (vdir / 'r40.mp3').read_bytes() == b'EDGE-40'
        assert (vdir / 'r49.mp3').read_bytes() == b'EDGE-49'
        assert v2['clips']['40']['rows'] == [40, 40]
        assert v2['clips']['49']['rows'] == [49, 49]
        # Window 1 was not re-translated so its clips are still ready and marked done; window 0 is not
        assert 40 in v2['done'] and 0 not in v2['done']

    # Paid voice with groups [[0,1], [2,2], ..., [40,41], [42,42], ...]: window 1 clips land on right rows
    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'paid'
        vdir.mkdir()
        # Make rows 40 & 41 join in a group (no '.' on row 40, small gap)
        rows_p = make_rows(50, step=2.5, dur=1.0, text='line.')
        rows_p[40] = [100.0, 101.0, 'part one']
        rows_p[41] = [101.1, 102.0, 'part two.']
        for i in range(42, 50):
            rows_p[i] = [round(104.0 + (i - 42) * 2.5, 3), round(105.0 + (i - 42) * 2.5, 3), f'tail {i}.']
        subs1_p = make_format1_subs(rows_p)
        subs2_p = libstore.upgrade_subs(subs1_p, rows_p)
        w0_new_p = [[rows_p[i][0], rows_p[i][1], f'ใหม่ {i}', i] for i in range(40) if i != 5]
        subs2_p = libstore.add_window(subs2_p, 0, w0_new_p)

        groups = [[i, i] for i in range(40)] + [[40, 41]] + [[i, i] for i in range(42, 50)]
        vcues = []
        for idx, (ga, gb) in enumerate(groups):
            (vdir / f'{idx}.mp3').write_bytes(f'PAID-{ga}-{gb}'.encode())
            text = ' '.join(f'บรรทัด {k}' for k in range(ga, gb + 1))
            vcues.append([rows_p[ga][0], rows_p[gb][1], text])
        voice1_p = {
            'format': 1,
            'voice': 'gemini-lite-kore',
            'subsHash': subs1_p['hash'],
            'fallbackLines': [],
            'altVoice': 'edge-premwadee',
            'altVoiceLines': [],
            'altReason': None,
            'overrun': 0,
            'switchedToPiper': False,
            'groups': groups,
            'cues': vcues,
        }
        store.write_json_atomic(vdir / 'voice.json', voice1_p)

        v2_p = libstore.convert_voice(vdir, subs2_p)
        assert (vdir / 'r40.mp3').read_bytes() == b'PAID-40-41'
        assert (vdir / 'r42.mp3').read_bytes() == b'PAID-42-42'
        assert (vdir / 'r49.mp3').read_bytes() == b'PAID-49-49'
        assert v2_p['clips']['40']['rows'] == [40, 41]
        assert v2_p['clips']['42']['rows'] == [42, 42]
        assert 40 in v2_p['done'] and 0 not in v2_p['done']


def test_convert_voice_stale_more_cues_than_subs():
    rows = make_rows(3, step=2.0, dur=1.0, text='hi.')
    subs1 = make_format1_subs(rows)
    subs2 = libstore.upgrade_subs(subs1, rows)

    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'stale'
        vdir.mkdir()
        # 5 cues: 0 matches row 0, 1 duplicates row 0's start (must NOT overwrite r0.mp3),
        # 2 matches row 2, 3 & 4 have timestamps not in rows at all
        stale_cues = [
            [rows[0][0], rows[0][1], 'บรรทัด 0'],
            [rows[0][0], rows[0][1], 'ซ้ำ 0'],
            [rows[2][0], rows[2][1], 'บรรทัด 2'],
            [99.0, 100.0, 'เกิน 1'],
            [105.0, 106.0, 'เกิน 2'],
        ]
        for i in range(len(stale_cues)):
            (vdir / f'{i}.mp3').write_bytes(f'STALE-{i}'.encode())
        voice1 = {
            'format': 1,
            'voice': 'edge-premwadee',
            'subsHash': 'different-stale-hash',
            'fallbackLines': [],
            'altVoice': 'edge-niwat',
            'altVoiceLines': [],
            'altReason': None,
            'overrun': 0,
            'switchedToPiper': False,
            'cues': stale_cues,
        }
        store.write_json_atomic(vdir / 'voice.json', voice1)

        v2 = libstore.convert_voice(vdir, subs2)
        assert set(v2['clips'].keys()) == {'0', '2'}
        # First match kept, duplicate timestamp skipped without overwriting r0.mp3
        assert (vdir / 'r0.mp3').read_bytes() == b'STALE-0'
        assert (vdir / 'r2.mp3').read_bytes() == b'STALE-2'
        assert v2['done'] == []
        assert v2['complete'] is False


def test_clip_ready_needs_file_and_hash():
    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'voice'
        vdir.mkdir()
        voice = {
            'format': 2,
            'voice': 'edge-premwadee',
            'tone': None,
            'clips': {},
            'done': [],
            'altVoice': 'edge-niwat',
            'altReason': None,
            'overrun': 0,
            'direction': {},
            'complete': False,
        }

        # Neither clip metadata nor file exists
        assert libstore.clip_ready(voice, vdir, 5, 'สวัสดี') is False

        # put_clip requires the clip file to already be in place
        try:
            libstore.put_clip(vdir, voice, 5, {
                'start': 5.0, 'end': 6.0, 'text': 'สวัสดี',
                'textHash': libstore.text_hash('สวัสดี'),
                'rows': [5, 5], 'via': 'main',
            })
            assert False, 'expected FileNotFoundError when clip file is missing'
        except FileNotFoundError:
            pass

        # Write clip file and put_clip
        (vdir / 'r5.mp3').write_bytes(b'audio-bytes')
        libstore.put_clip(vdir, voice, 5, {
            'start': 5.0, 'end': 6.0, 'text': 'สวัสดี',
            'textHash': libstore.text_hash('สวัสดี'),
            'rows': [5, 5], 'via': 'main',
        })
        assert libstore.clip_ready(voice, vdir, 5, 'สวัสดี') is True
        # Different text -> hash mismatch
        assert libstore.clip_ready(voice, vdir, 5, 'ลาก่อน') is False
        # Written atomically to voice.json
        assert libstore.read_voice(vdir)['clips']['5']['textHash'] == libstore.text_hash('สวัสดี')

        # Empty file -> not ready
        (vdir / 'r5.mp3').write_bytes(b'')
        assert libstore.clip_ready(voice, vdir, 5, 'สวัสดี') is False

        # Missing file -> not ready
        (vdir / 'r5.mp3').unlink()
        assert libstore.clip_ready(voice, vdir, 5, 'สวัสดี') is False


def test_prune_window_changed_grouping():
    # Window 0: rows 0..9 (finished, untouched), Window 1: rows 10..12
    # Use explicit bounds [[0, 9], [10, 12]] to keep the test focused and readable
    rows = make_rows(10, step=2.5, dur=1.0, text='keep.')
    # Window 1 rows: 10 ends with '.', 11 and 12 join -> new grouping is 10 | 11-12
    rows.append([30.0, 31.0, 'ten.'])
    rows.append([31.2, 32.0, 'eleven'])
    rows.append([32.2, 33.0, 'twelve.'])

    subs = {
        'format': 2,
        'created': '2026-12-26T00:00:00.000Z',
        'provider': 'openrouter',
        'model': 'm',
        'rows': rows,
        'cues': [
            [rows[0][0], rows[0][1], 'ศูนย์', 0],
            [30.0, 31.0, 'สิบ', 10],
            [31.2, 32.0, 'สิบเอ็ด', 11],
            [32.2, 33.0, 'สิบสอง', 12],
        ],
        'bounds': [[0, 9], [10, 12]],
        'windows': [0, 10],
        'complete': True,
    }

    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'voice'
        vdir.mkdir()
        (vdir / 'r0.mp3').write_bytes(b'w0')
        (vdir / 'r10.mp3').write_bytes(b'old-10-11')
        (vdir / 'r12.mp3').write_bytes(b'old-12')

        # Case 1: old r10 had combined text "สิบ สิบเอ็ด" -> does NOT match new row 10 text "สิบ"
        voice = {
            'format': 2,
            'voice': 'gemini-lite-kore',
            'tone': None,
            'clips': {
                '0': {'start': 0.0, 'end': 1.0, 'text': 'ศูนย์',
                      'textHash': libstore.text_hash('ศูนย์'), 'rows': [0, 0], 'via': 'main'},
                '10': {'start': 30.0, 'end': 32.0, 'text': 'สิบ สิบเอ็ด',
                       'textHash': libstore.text_hash('สิบ สิบเอ็ด'), 'rows': [10, 11], 'via': 'main'},
                '12': {'start': 32.2, 'end': 33.0, 'text': 'สิบสอง',
                       'textHash': libstore.text_hash('สิบสอง'), 'rows': [12, 12], 'via': 'main'},
            },
            'done': [0, 10],
            'altVoice': 'edge-premwadee',
            'altReason': None,
            'overrun': 0,
            'direction': {},
            'complete': True,
        }
        store.write_json_atomic(vdir / 'voice.json', voice)

        libstore.prune_window(vdir, voice, subs, 10)
        assert '0' in voice['clips'] and (vdir / 'r0.mp3').exists()
        assert '10' not in voice['clips'] and not (vdir / 'r10.mp3').exists()
        assert '12' not in voice['clips'] and not (vdir / 'r12.mp3').exists()
        assert 10 not in voice['done'] and 0 in voice['done']
        assert voice['complete'] is False

        # Case 2: old r10 had rows [10, 11] but its text happens to match new group 10 ("สิบ") -> kept!
        # r11 is still absent -> done still lacks window 10
        (vdir / 'r10.mp3').write_bytes(b'matching-10')
        voice['clips']['10'] = {
            'start': 30.0, 'end': 32.0, 'text': 'สิบ',
            'textHash': libstore.text_hash('สิบ'), 'rows': [10, 11], 'via': 'main',
        }
        voice['done'] = [0, 10]
        libstore.prune_window(vdir, voice, subs, 10)
        assert '10' in voice['clips'] and (vdir / 'r10.mp3').exists()
        assert '11' not in voice['clips']
        assert 10 not in voice['done']
        libstore.mark_done(voice, subs, vdir, 10)
        assert 10 not in voice['done']
        assert voice['complete'] is False


def test_voice_complete():
    rows = make_rows(50)
    bounds = windows.split(rows)
    assert len(bounds) == 2  # [[0, 39], [40, 49]]
    w0_cues = [[rows[i][0], rows[i][1], f'ไทย {i}', i] for i in range(40)]
    w1_cues = [[rows[i][0], rows[i][1], f'ไทย {i}', i] for i in range(40, 50)]

    subs = {
        'format': 2,
        'created': '2026-12-26T00:00:00.000Z',
        'provider': 'local',
        'model': 'nllb',
        'rows': rows,
        'cues': [],
        'bounds': bounds,
        'windows': [],
        'complete': False,
    }
    subs = libstore.add_window(subs, 0, w0_cues)

    with tempfile.TemporaryDirectory() as td:
        vdir = Path(td) / 'voice'
        vdir.mkdir()
        voice = {
            'format': 2,
            'voice': 'edge-premwadee',
            'tone': None,
            'clips': {},
            'done': [],
            'altVoice': 'edge-niwat',
            'altReason': None,
            'overrun': 0,
            'direction': {},
            'complete': False,
        }

        # Populate window 0 clips
        for start, end, text, r in w0_cues:
            (vdir / f'r{r}.mp3').write_bytes(b'mp3')
            libstore.put_clip(vdir, voice, r, {
                'start': start, 'end': end, 'text': text,
                'textHash': libstore.text_hash(text), 'rows': [r, r], 'via': 'main',
            })
        libstore.mark_done(voice, subs, vdir, 0)
        assert voice['done'] == [0]
        # Subs not complete yet -> voice_complete must be False
        assert libstore.voice_complete(subs, voice, vdir) is False
        assert voice['complete'] is False

        # Translate window 1, but no clips yet -> still False
        subs = libstore.add_window(subs, 40, w1_cues)
        assert subs['complete'] is True
        assert libstore.voice_complete(subs, voice, vdir) is False

        # Populate window 1 clips
        for start, end, text, r in w1_cues:
            (vdir / f'r{r}.mp3').write_bytes(b'mp3')
            libstore.put_clip(vdir, voice, r, {
                'start': start, 'end': end, 'text': text,
                'textHash': libstore.text_hash(text), 'rows': [r, r], 'via': 'main',
            })
        libstore.mark_done(voice, subs, vdir, 40)
        assert voice['done'] == [0, 40]
        assert libstore.voice_complete(subs, voice, vdir) is True
        assert voice['complete'] is True

        # Delete one clip file on disk -> voice_complete immediately returns False
        (vdir / 'r45.mp3').unlink()
        assert libstore.voice_complete(subs, voice, vdir) is False


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name, flush=True)
    print('PASS libstore')
