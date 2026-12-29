#!/usr/bin/env python3
"""Generate fixtures/local-core.json from the real Python core functions.

Run from poc/:
    python3 fixtures/make_local_core.py

Uses only the Python 3.11 standard library (dub.py, windows.py, sentences.py,
and tts.py import cleanly without third-party packages). No network, no model.
"""
import json
import random
import sys
import tempfile
from pathlib import Path

POC = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(POC))

import dub  # noqa: E402
import sentences  # noqa: E402
import tts  # noqa: E402
import windows  # noqa: E402


def run_read_source(data):
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / 'source.json'
        p.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
        return dub.read_source(p, 'ja')


def build_read_source_cases():
    # 1. Rolling ASR events: aAppend, tOffsetMs, out-of-order words, gap > 0.7s,
    #    span > 8.0s, >= 36 chars, lone particle merge (< 1.5s vs >= 1.5s),
    #    Python round(x, 3) half-even ties (0.0625, 0.3125, 1.0625),
    #    and Python vs JS whitespace (\x85, \x1f, \ufeff).
    asr_events = {
        'events': [
            # Missing tStartMs -> skipped
            {'segs': [{'utf8': 'ignored'}]},
            # aAppend -> skipped (also triggers ASR mode)
            {'tStartMs': 50, 'aAppend': 1, 'segs': [{'utf8': '\n'}]},
            # 0.0625s -> Python round(0.0625, 3) == 0.062 (JS Math.round gives 0.063)
            # end = max(0.0625+0.6, min(0.3125, 0.0625+0.8)) -> 0.6625 -> 0.662 (JS gives 0.663)
            {'tStartMs': 62.5, 'segs': [
                {'utf8': 'hello', 'tOffsetMs': 0},
                {'utf8': '   \x85\x1f  ', 'tOffsetMs': 100},  # whitespace in Python -> skipped
                {'utf8': ' world', 'tOffsetMs': 250},          # t = 0.3125
            ]},
            # Next line after gap > 0.7s (t = 1.0625 -> round == 1.062, JS gives 1.063)
            {'tStartMs': 1062.5, 'segs': [
                {'utf8': '\x85alpha', 'tOffsetMs': 0},
                {'utf8': ' beta\x1f', 'tOffsetMs': 200},
            ]},
            # Lone particle within 1.5s -> merged into previous line
            {'tStartMs': 2200, 'segs': [{'utf8': 'よ', 'tOffsetMs': 0}]},
            # Lone particle >= 1.5s after previous word -> NOT merged
            {'tStartMs': 3800, 'segs': [{'utf8': 'ね', 'tOffsetMs': 0}]},
            # Long line hitting >= 36 chars and out-of-order timestamp
            {'tStartMs': 6000, 'segs': [
                {'utf8': '12345678901234567890', 'tOffsetMs': 200},
                {'utf8': '00000000001111111111', 'tOffsetMs': 0},
                {'utf8': 'after36', 'tOffsetMs': 400},
            ]},
            # Line exceeding longest (8.0s) without gap > 0.7s
            {'tStartMs': 10000, 'segs': [
                {'utf8': 'a', 'tOffsetMs': k * 600} for k in range(16)
            ]},
            # BOM (\ufeff) is NOT stripped by Python str.strip()
            {'tStartMs': 25000, 'segs': [{'utf8': '\ufeffbom\ufeff', 'tOffsetMs': 0}]},
        ]
    }

    # 2. Plain events (no aAppend, no tOffsetMs)
    plain_events = {
        'events': [
            {'tStartMs': 1000, 'dDurationMs': 1500, 'segs': [{'utf8': ' first '}, {'utf8': 'line '}]},
            # Default duration 3000ms
            {'tStartMs': 3000, 'segs': [{'utf8': 'second'}]},
            # Missing tStartMs -> skipped
            {'dDurationMs': 1000, 'segs': [{'utf8': 'no-start'}]},
            # Whitespace-only in Python (\x85 and \x1f) -> skipped
            {'tStartMs': 6000, 'dDurationMs': 1000, 'segs': [{'utf8': '\x85\x1f'}]},
            # BOM-only is NOT empty in Python str.strip()
            {'tStartMs': 7500, 'dDurationMs': 500, 'segs': [{'utf8': '\ufeff'}]},
            # Leading/trailing \x85 stripped by Python
            {'tStartMs': 9000, 'dDurationMs': 1250, 'segs': [{'utf8': '\x85clean\x1f'}]},
        ]
    }

    # 3. Already-parsed rows list
    pre_rows = [[0.0, 1.5, 'already'], [2.0, 3.5, 'rows']]

    return [
        {'name': 'asr-rolling', 'input': asr_events, 'expected': run_read_source(asr_events)},
        {'name': 'asr-events-array', 'input': asr_events['events'], 'expected': dub.asr_lines(asr_events['events'])},
        {'name': 'plain-events', 'input': plain_events, 'expected': run_read_source(plain_events)},
        {'name': 'pre-parsed-rows', 'input': pre_rows, 'expected': run_read_source(pre_rows)},
    ]


def build_split_cases():
    # 1. 95 rows with pauses, sentence endings (including trailing \x85), and stretched-cue non-cuts
    rows_95 = []
    t = 0.0
    for i in range(95):
        if i == 28:
            # Pause > 0.6s after previous row -> legal cut at 28
            t += 1.5
        elif i == 60:
            # Raw gap 0.7s > 0.6s, but row 59 is only 0.4s long so stretched end is start+1.3 -> no gap!
            pass
        text = f'line {i}'
        if i == 52:
            text = 'done!\x85'  # trailing NEL stripped by Python rstrip() -> ends with '!'
        elif i == 75:
            text = 'ended。\t '
        elif i == 78:
            text = 'not-end.\ufeff'  # trailing BOM is NOT stripped by Python rstrip() -> NOT a sentence end!
        dur = 0.4 if i == 59 else 1.5
        rows_95.append([round(t, 3), round(t + dur, 3), text])
        if i == 59:
            t += 1.1  # raw gap 0.7s, stretched cue end is start+1.3 -> cue gap 0
        else:
            t += 1.6

    # 2. 95 rows with no legal cut -> forced cuts at 40 and 80
    rows_no_cut = [[round(i * 1.6, 3), round(i * 1.6 + 1.5, 3), f'word {i}'] for i in range(95)]

    # 3. Short clip (12 rows) and empty
    rows_short = [[round(i * 1.6, 3), round(i * 1.6 + 1.5, 3), f's {i}'] for i in range(12)]

    # 4. Custom size=12, least=6
    rows_custom = [
        [round(i * 1.6, 3), round(i * 1.6 + 1.5, 3), 'end?' if i in (8, 19) else f'c {i}']
        for i in range(30)
    ]

    return [
        {'name': '95-rows-with-pauses', 'rows': rows_95, 'size': 40, 'least': 20,
         'expected': windows.split(rows_95)},
        {'name': '95-rows-no-legal-cut', 'rows': rows_no_cut, 'size': 40, 'least': 20,
         'expected': windows.split(rows_no_cut)},
        {'name': 'short-clip', 'rows': rows_short, 'size': 40, 'least': 20,
         'expected': windows.split(rows_short)},
        {'name': 'empty', 'rows': [], 'size': 40, 'least': 20,
         'expected': windows.split([])},
        {'name': 'custom-12-6', 'rows': rows_custom, 'size': 12, 'least': 6,
         'expected': windows.split(rows_custom, size=12, least=6)},
    ]


def build_overlapping_cases():
    rows = [
        [5.0, 6.0, 'a'],
        [6.0, 7.0, 'b'],
        # silence 7.0..15.0
        [15.0, 16.0, 'c'],
        [16.0, 17.0, 'd'],
        # silence 17.0..25.0
        [25.0, 26.0, 'e'],
    ]
    bounds = [[0, 1], [2, 3], [4, 4]]
    ranges = [
        ('open-both', None, None),
        ('open-start', None, 15.5),
        ('open-end', 15.5, None),
        ('before-clip', 0.0, 4.0),
        ('before-clip-touch-edge', 0.0, 5.0),
        ('inside-first', 5.2, 5.8),
        ('inside-middle', 15.5, 16.5),
        ('exact-edge', 6.0, 7.0),
        ('over-silence-1', 7.0, 15.0),
        ('over-silence-mid', 9.0, 12.0),
        ('over-silence-2', 18.0, 22.0),
        ('spanning-two', 6.5, 15.5),
        ('spanning-all', 5.5, 25.5),
        ('after-clip', 30.0, 40.0),
        ('after-clip-open', 30.0, None),
    ]
    cases = [
        {'name': name, 'bounds': bounds, 'rows': rows, 'from': a, 'to': b,
         'expected': windows.overlapping(bounds, rows, a, b)}
        for name, a, b in ranges
    ]
    cases.append({
        'name': 'empty', 'bounds': [], 'rows': [], 'from': 0.0, 'to': 10.0,
        'expected': windows.overlapping([], [], 0.0, 10.0),
    })
    return cases


def build_window_cues_cases():
    # Include exact binary half-even rounding values where Python round(x, 3) != Math.round(x*1000)/1000:
    # 0.0625 -> 0.062 (JS: 0.063)
    # 0.3125 -> 0.312 (JS: 0.313)
    # 1.0005 -> 1.0 (JS: 1.001, because 1.0005 in IEEE-754 is 1.00049999999999994493...)
    # 1.0625 -> 1.062 (JS: 1.063)
    # 2.5625 -> 2.562 (JS: 2.563)
    # 35.855 -> wait: 35.8555 -> check exact binary
    rows = [
        [0.0625, 0.2, 'src0'],          # stretched to 0.0625+1.3=1.3625, capped at rows[1][0]=1.0005 -> 1.0
        [1.0005, 1.1, 'src1'],          # stretched to 2.3005, capped at 1.2 -> dur 0.1995 < 0.25 -> dropped
        [1.2, 1.45, 'src2'],            # dur 0.25 exact, capped at 1.45 -> kept
        [1.45, 2.0, 'src3'],            # no Thai -> dropped
        [2.5625, 3.0625, 'src4'],       # stretched to 3.8625, capped at 3.3125 -> 3.312 (JS: 3.313)
        [3.3125, 4.0625, 'src5'],       # last row: not stretched, round(3.3125,3)=3.312, round(4.0625,3)=4.062
    ]
    translated_all = [
        [0.0625, 0.2, 'สวัสดี'],
        [1.0005, 1.1, 'สั้นเกิน'],
        [1.2, 1.45, 'พอดี'],
        [1.45, 2.0, 'English 123 日本語'],
        [2.5625, 3.0625, 'ก'],
        [3.3125, 4.0625, '๙'],
    ]
    translated_slice = translated_all[2:]
    return [
        {'name': 'full-with-rounding-and-filters', 'rows': rows, 'first': 0, 'translated': translated_all,
         'expected': dub._window_cues(rows, 0, translated_all)},
        {'name': 'nonzero-first', 'rows': rows, 'first': 2, 'translated': translated_slice,
         'expected': dub._window_cues(rows, 2, translated_slice)},
    ]


def build_slots_cases():
    cues = [
        [0.0, 1.5, 'ก'],
        [2.0, 3.2, 'ข'],
        [5.0, 6.5, 'ค'],
    ]
    return [
        {'name': 'no-next-start', 'cues': cues, 'nextStart': None,
         'expected': tts.slots(cues, next_start=None)},
        {'name': 'with-next-start', 'cues': cues, 'nextStart': 8.0,
         'expected': tts.slots(cues, next_start=8.0)},
        {'name': 'single-no-next', 'cues': [[1.25, 2.75, 'ก']], 'nextStart': None,
         'expected': tts.slots([[1.25, 2.75, 'ก']], next_start=None)},
        {'name': 'single-with-next', 'cues': [[1.25, 2.75, 'ก']], 'nextStart': 4.0,
         'expected': tts.slots([[1.25, 2.75, 'ก']], next_start=4.0)},
        {'name': 'empty', 'cues': [], 'nextStart': None,
         'expected': tts.slots([], next_start=None)},
    ]


def build_sentence_cases():
    cases = {
        'punctuation': [[i, i + 1, text] for i, text in enumerate(
            ['part', 'done! ', 'question?', 'period.', 'next'])],
        'japanese-punctuation': [[i, i + 1, text] for i, text in enumerate(
            ['続き', '終わり。', '質問？', '驚き！', '次'])],
        'gap-boundary': [[0, 0, 'a'], [0.6, 1, 'b'], [1.601, 2, 'c']],
        'gap-float': [[0, 1, 'a'], [1.6, 3, 'b'], [3.6, 4, 'c']],
        'span-limit-without-punctuation': [[i, i + 2, '続き'] for i in range(0, 14, 2)],
        'one-row': [[0, 1, 'a']],
    }
    return [
        {'name': name, 'rows': rows,
         'cues': [[a, b, 'ไทย', i] for i, (a, b, _) in enumerate(rows)],
         'expected': sentences.group([[a, b, 'ไทย'] for a, b, _ in rows], rows)}
        for name, rows in cases.items()
    ]


def line_sources():
    """Original lines for relines() and the grouping of "lines": 2."""
    from sentences_test import WRIST
    asr = dub.asr_lines([{'tStartMs': i * 2600, 'segs': [
        {'utf8': word + ' ', 'tOffsetMs': k * 310} for k, word in enumerate(text.split())]}
        for i, text in enumerate(['so I was going to say that. And then', 'we went to the U.S. Market and it',
                                  'was closed. OK. So what do we do', 'now? well... Nothing at all I think'])])
    sources = {
        'wrist': WRIST,
        'short-start': [[0, 4, 'and that is all I wanted to say. So'], [4, 7, 'let us go on.']],
        'long-pause': [[0, 2, 'it was on my'], [6, 10, 'wrist. A long time ago I had one']],
        'comma': [[i * 3.0, i * 3.0 + 3, t] for i, t in enumerate(
            ['when I first tried it on', 'and saw how it looked,', 'I wanted to keep it on my',
             'wrist for the whole day and', 'never take it off.'])],
        'weak-words': [[i * 2.0, i * 2.0 + 1.9, 'and so'] for i in range(30)],
        'japanese': [[0, 6, 'これはとても長い文です。次の文もとても長いです'], [6, 9, 'から。「はい。」と言った！？本当'], [9, 12, 'です、'],
                     [12, 16, 'そう。はい。終わり']],
        'chinese': [[0, 5, '今天我们来看一下这个手表。它非常'], [4.5, 9, '好看，而且很便宜！你觉得呢？我'], [9, 12, '觉得不错']],
        'korean': [[0, 4, '오늘은 시계를 볼게요. 정말'], [4, 8, '예쁘고 가격도 좋아요. 그렇죠? 네'], [8, 11, '맞아요']],
        'asr': asr,
        'odd': [[0.0625, 0.0625, ''], [0.0625, 3.3125, ' . '], [3, 2, 'back. In time it went on. Yes'], [3, 9, 'a "quoted." Word (here.) Next'],
                [9, 9.5, '...'], [9.5, 14, '\ufeffbom. \x85Next\x1fword. \u3000Then 🎙🎙🎙🎙🎙🎙. 🎙 last'], [14, 14, 'x. Y z. I. Am']],
    }
    texts = ('I met Dr. Smith about it', 'the U.S. Market is big', 'it is No. 1 this year', 'say No. Then go away',
             'costs 3.5 Million now', 'well... Maybe not today', 'ends here.', '', 'Plan b. Next one', 'So did I. Then he left',
             'one. two three', '(e.g. Apples) and so on')
    sources.update((f'text-{i}', [[0, 5, text]]) for i, text in enumerate(texts))
    rng = random.Random(7)
    pieces = ['a', 'my', 'watch', 'and,', 'wrist.', 'Then', 'Dr.', 'what?', 'no.', '1', 'I.', 'so', 'it', 'ended."', '\n', 'です。', '次の', '、',
              '！', '」', 'done!', 'U.S.', 'over;', '그래요.', '🎙']
    for n in range(25):
        rows, at = [], rng.random() * 3
        for _ in range(rng.randint(1, 30)):
            length = rng.choice([.2, .8, 1.5, 3, 6]) * (.5 + rng.random())
            text = rng.choice([' ', ' ', '']).join(rng.choice(pieces) for _ in range(rng.randint(1, 9)))
            rows.append([round(at, 3), round(at + length, 3), text])
            at += max(.001, length + rng.choice([0, 0, 0, -.4, .3, .62, 1.5]))
        sources[f'random-{n}'] = rows
    return sources


def build_relines_cases():
    return [{'name': name, 'rows': rows, 'expected': sentences.relines(rows)} for name, rows in line_sources().items()]


def build_lines2_cases():
    """Groups of the cues of one window (one per line, some without Thai) and of the lines themselves."""
    cases = []
    for name, source in line_sources().items():
        rows = sentences.relines(source)
        cues = dub._window_cues(rows, 0, [[a, b, '' if i % 7 == 3 else 'ไทย'] for i, (a, b, _) in enumerate(rows)])
        cases.append({'name': name, 'rows': rows, 'cues': cues,
                      'expected': sentences.group([c[:3] for c in cues], rows, 2)})
        if len({a for a, _, _ in rows}) == len(rows):      # Python finds a line by its start
            cues = [[a, b, t, i] for i, (a, b, t) in enumerate(rows)]
            cases.append({'name': name + ' lines', 'rows': rows, 'cues': cues,
                          'expected': sentences.group([c[:3] for c in cues], rows, 2)})
    return cases


def main():
    fixture = {
        'readSource': build_read_source_cases(),
        'split': build_split_cases(),
        'overlapping': build_overlapping_cases(),
        'windowCues': build_window_cues_cases(),
        'slots': build_slots_cases(),
        'sentenceGroups': build_sentence_cases(),
    }
    out = Path(__file__).resolve().parent / 'local-core.json'
    text = json.dumps(fixture, ensure_ascii=False, indent=2)[:-2]
    # many cases: one on each line
    for name, cases in (('relines', build_relines_cases()), ('sentenceGroups2', build_lines2_cases())):
        text += f',\n  "{name}": [\n    ' + ',\n    '.join(json.dumps(c, ensure_ascii=False) for c in cases) + '\n  ]'
    out.write_text(text + '\n}\n', encoding='utf-8')
    print(f'Wrote {out}')


if __name__ == '__main__':
    main()
