"""Stdlib-only tests for windows.py (fixed windows of source rows). Run: python3 windows_test.py"""
import random
import sentences
import windows


def row(a, b, t='word'):
    return [a, b, t]


def test_short_clip_one_window():
    rows = [row(i * 1.6, i * 1.6 + 1.5) for i in range(12)]
    assert windows.split(rows) == [[0, 11]]
    assert windows.split([]) == []


def test_cut_at_gap():
    rows = []
    t = 0.0
    for i in range(50):
        if i == 33:
            t += 2.5
        rows.append(row(t, t + 1.5))
        t += 1.6
    assert windows.split(rows) == [[0, 32], [33, 49]]


def test_stretched_cue_no_cut():
    # At position 30, row 29 is [t, t+0.5] and row 30 starts at t+1.2:
    # raw row gap is 0.7 (> GAP=0.6), but stretched cue end is t+1.3, so cue gap is 0.
    rows = []
    t = 0.0
    for i in range(50):
        if i == 29:
            rows.append(row(t, t + 0.5))
            t += 1.2
        else:
            rows.append(row(t, t + 1.5))
            t += 1.6
    bounds = windows.split(rows)
    assert bounds[0] == [0, 39]
    assert bounds == [[0, 39], [40, 49]]


def test_cut_at_sentence_end():
    rows = [row(i * 1.6, i * 1.6 + 1.5, 'word.' if i == 29 else 'word') for i in range(50)]
    bounds = windows.split(rows)
    assert bounds == [[0, 29], [30, 49]]


def test_no_cut_point_cuts_at_40():
    rows = [row(i * 1.6, i * 1.6 + 1.5) for i in range(90)]
    assert windows.split(rows) == [[0, 39], [40, 79], [80, 89]]


def test_never_below_least():
    rows = [row(i * 1.6, i * 1.6 + 1.5, 'end.' if i == 9 else 'word') for i in range(50)]
    bounds = windows.split(rows)
    assert bounds[0] == [0, 39]
    assert bounds == [[0, 39], [40, 49]]


def test_window_edges_are_group_edges():
    rng = random.Random(42)
    rows = []
    t = 0.0
    for _ in range(250):
        dur = rng.choice([0.4, 0.8, 1.4, 2.0])
        gap = rng.choice([0.05, 0.1, 0.2, 0.7, 1.2])
        end_mark = rng.choice(['', '', '', '.', '?', '!', '。'])
        rows.append([round(t, 3), round(t + dur, 3), 'hello' + end_mark])
        t += dur + gap

    # Build cues exactly like dub.py lines 296-306
    cues = []
    for i, (start, end, _text) in enumerate(rows):
        if i + 1 < len(rows):
            end = min(rows[i + 1][0], max(end, start + 1.3))
        if end - start >= 0.25:
            cues.append([round(start, 3), round(end, 3), 'ก'])
    assert len(cues) == len(rows)

    groups = sentences.group(cues, rows)
    group_starts = {cues[a][0] for a, _ in groups}

    for size, least, min_checked in [(40, 20, 4), (12, 6, 15), (8, 4, 25)]:
        bounds = windows.split(rows, size=size, least=least)
        assert bounds[0][0] == 0
        assert bounds[-1][1] == len(rows) - 1
        for prev, nxt in zip(bounds, bounds[1:]):
            assert prev[1] + 1 == nxt[0]

        checked = 0
        for a, b in bounds[:-1]:
            has_allowed_break = any(
                (cues[k][0] - cues[k - 1][1] > sentences.GAP)
                or rows[k - 1][2].rstrip().endswith(sentences.ENDS)
                for k in range(a + least, a + size + 1)
            )
            if has_allowed_break:
                next_start = round(rows[b + 1][0], 3)
                assert next_start in group_starts, (
                    f'window edge at {b + 1} (t={next_start}) is not a group edge '
                    f'for size={size}, least={least}'
                )
                checked += 1
        assert checked >= min_checked, f'expected >= {min_checked} checked edges, got {checked}'


def test_overlapping():
    rows = [
        row(0.0, 1.0),
        row(1.0, 2.0),
        # silent gap 2.0..10.0
        row(10.0, 11.0),
        row(11.0, 12.0),
        # silent gap 12.0..20.0
        row(20.0, 21.0),
    ]
    bounds = [[0, 1], [2, 3], [4, 4]]

    # Open ends -> all windows
    assert windows.overlapping(bounds, rows, None, None) == [0, 1, 2]
    assert windows.overlapping(bounds, rows, None, 10.5) == [0, 1]
    assert windows.overlapping(bounds, rows, 10.5, None) == [1, 2]

    # Inside a single window
    assert windows.overlapping(bounds, rows, 0.2, 0.8) == [0]
    assert windows.overlapping(bounds, rows, 10.5, 11.5) == [1]

    # At exact edges (strict inequalities: row.start < end and row.end > start)
    assert windows.overlapping(bounds, rows, 1.0, 2.0) == [0]
    assert windows.overlapping(bounds, rows, 2.0, 10.0) == [1]  # silent span -> next window

    # Spanning multiple windows
    assert windows.overlapping(bounds, rows, 1.5, 10.5) == [0, 1]
    assert windows.overlapping(bounds, rows, 1.5, 20.5) == [0, 1, 2]

    # Silent span -> nearest window after start
    assert windows.overlapping(bounds, rows, 4.0, 6.0) == [1]
    assert windows.overlapping(bounds, rows, 15.0, 18.0) == [2]

    # Past all rows -> []
    assert windows.overlapping(bounds, rows, 25.0, 30.0) == []
    assert windows.overlapping(bounds, rows, 25.0, None) == []
    assert windows.overlapping([], [], 0.0, 10.0) == []


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name, flush=True)
    print('PASS windows')
