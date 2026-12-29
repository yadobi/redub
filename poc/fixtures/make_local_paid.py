"""Regenerate from poc/ with python3 fixtures/make_local_paid.py. No network or CLI."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import gemini_translate as gemini
from providers import openrouter

rows = [[i, i + .5, f'context {i}'] for i in range(7)]
rows += [[7, 7.2, 'Quotes " and comma, colon: 日本語'], [7.625, 8, 'Names'],
         [7.625, 8, 'Noise'], [7.7, 8.7, 'End']]
video = {'title': 'ชื่อ 🎙', 'channel': 'Example'}
cases = [
    ('shorten', 7, 10, video, [{'7': ' ก ' * 10, '8': ' iPhone ', '9': '', '10': ' จบ '},
                              {'7': ' สวัสดี '}]),
    ('ceiling inclusive', 10, 10, None, [{'10': 'ก ' * 28}]),
    ('names', 7, 8, None, [{'7': 'iPhone', '8': 'Galaxy'}]),
    ('invalid IDs', 7, 8, None, [{'7': 'ไทย', '9': 'ไทย'}]),
    ('invalid Thai', 7, 10, None, [{'7': 'a', '8': 'b', '9': 'c', '10': ''}]),
    ('invalid value', 7, 8, None, [{'7': 'ไทย', '8': 1}]),
    ('malformed shortening', 7, 7, None, [{'7': 'ก' * 10}, 'invalid JSON']),
    ('reject shortening', 7, 7, None, [{'7': 'ก' * 10}, {'7': 'English'}]),
]
fixtures = []
for name, first, last, video, answers in cases:
    replies = [answer if isinstance(answer, str) else json.dumps(answer) for answer in answers]
    messages = []

    def run(args, **kwargs):
        messages.append(args[2])
        return SimpleNamespace(returncode=0, stdout=replies[len(messages) - 1])

    with patch.object(gemini.redub_stop, 'requested', return_value=False), \
         patch.object(gemini.redub_stop, 'log_fake'), patch.object(gemini.subprocess, 'run', run):
        try:
            expected = gemini.run_batch(rows, first, last + 1, video=video)
        except ValueError:
            expected = None
    fixtures.append(dict(name=name, first=first, last=last, video=video, replies=replies,
                         messages=messages, expected=expected))
speeds = [[d, slot, openrouter.fit_speed(d, slot, float('inf'))]
          for slot in (0, .1, .25, .5, 1, 1.94, 1.999, 2, 2.001, 4, 7.3, 12, 60) for d in (0, .2, .5, 1, 1.6, 1.7, 1.8, 1.9, 2, 2.4, 3, 6, 10.2, 11.4, 11.7, 11.8, 12.5)]
Path(__file__).with_name('local-paid.json').write_text(
    json.dumps(dict(rows=rows, cases=fixtures), ensure_ascii=False, indent=2)[:-2] +
    ',\n  "speeds": ' + json.dumps(speeds) + '\n}\n', encoding='utf-8')
