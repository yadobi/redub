"""Stdlib-only tests for sentences.py (Thai lines joined into spoken sentences). Run: python3 sentences_test.py"""
import sentences


def cue(a, b, t='ก'):
    return [a, b, t]


def test_joins_lines_until_the_original_ends_a_sentence():
    cues = [cue(0, 1.9, 'มันตลกดีนะ'), cue(2.0, 2.8, 'ในชีวิตเรา'), cue(2.9, 4.5, 'คือช่วงเปลี่ยนงาน'), cue(4.6, 6, 'ต่อไป')]
    rows = [[0, 1.9, "It's funny how the best time in our"], [2.0, 2.8, 'lives'],
            [2.9, 4.5, "is when we're in between jobs."], [4.6, 6, 'Next one.']]
    assert sentences.group(cues, rows) == [[0, 2], [3, 3]]


def test_question_marks_and_japanese_full_stops_end_sentences():
    cues = [cue(0, 1), cue(1.1, 2), cue(2.1, 3), cue(3.1, 4)]
    rows = [[0, 1, 'right?'], [1.1, 2, 'ですね。'], [2.1, 3, 'wow!'], [3.1, 4, '本当！']]
    assert sentences.group(cues, rows) == [[0, 0], [1, 1], [2, 2], [3, 3]]


def test_a_pause_longer_than_gap_starts_a_new_sentence():
    cues = [cue(0, 1), cue(1.0 + sentences.GAP + 0.05, 2.5), cue(2.6, 3)]
    rows = [[c[0], c[1], 'and'] for c in cues]
    assert sentences.group(cues, rows) == [[0, 0], [1, 2]]


def test_a_sentence_never_runs_past_span_seconds_from_its_start():
    cues = [cue(i * 2.0, i * 2.0 + 1.9) for i in range(12)]          # one unpunctuated run, 24 s
    rows = [[c[0], c[1], 'and so'] for c in cues]
    groups = sentences.group(cues, rows)
    assert [g for g in groups] == [[0, 5], [6, 11]]
    assert all(cues[b][0] - cues[a][0] <= sentences.SPAN for a, b in groups)


def test_missing_or_unpunctuated_originals_join_on_timing_alone():
    cues = [cue(0, 1), cue(1.1, 2), cue(5, 6)]
    assert sentences.group(cues, []) == [[0, 1], [2, 2]]
    assert sentences.group(cues, [[0, 1, 'สวัสดี'], [1.1, 2, 'ครับ'], [5, 6, 'ไป']]) == [[0, 1], [2, 2]]


def test_rows_are_matched_by_start_even_when_lines_were_dropped():
    # dub.py drops untranslated rows, so rows and cues are not index-aligned
    cues = [cue(0, 1), cue(2.2, 3), cue(3.1, 4)]
    rows = [[0, 1, 'one.'], [1.05, 2.1, '[music]'], [2.2, 3, 'two'], [3.1, 4, 'three.']]
    assert sentences.group(cues, rows) == [[0, 0], [1, 2]]


def test_single_and_empty():
    assert sentences.group([cue(0, 1)], []) == [[0, 0]]
    assert sentences.group([], []) == []


def test_voice_cues_join_thai_with_a_space_and_span_the_group():
    cues = [cue(0, 1.9, 'มันตลกดีนะ'), cue(2.0, 2.8, ' ในชีวิตเรา '), cue(5, 6, 'ต่อไป')]
    assert sentences.voice_cues(cues, [[0, 1], [2, 2]]) == [[0, 2.8, 'มันตลกดีนะ ในชีวิตเรา'], [5, 6, 'ต่อไป']]


def test_originals_join_the_source_text_of_each_group():
    cues = [cue(0, 1), cue(1.1, 2), cue(5, 6)]
    rows = [[0, 1, 'the best'], [1.1, 2, 'time.'], [3, 4, 'dropped'], [5, 6, 'next']]
    assert sentences.originals(cues, rows, [[0, 1], [2, 2]]) == ['the best time.', 'next']


# The captions of N9GfS0Xrl5I at 6:56-7:15 ("everything it told me while it was on my / wrist."): the voice
# was cut after "on my", said words that are not in the script, and "wrist" came seconds later.
WRIST = [[413.195, 418.495, 'my regular watches, and it [music]\nstayed in that drawer for about a month'],
         [416.595, 423.155, "until the battery died.\nWhat's interesting is that the whole"],
         [420.595, 428.355, 'time it kept giving me notifications and\ndata as if I had been wearing it all'],
         [426.555, 432.155, 'day, and that really made me doubt\neverything it told me while it was on my'],
         [431.275, 437.155, 'wrist.\nA long time ago, I had a regular sized'],
         [435.115, 443.355, 'gold Apple Watch, which I featured in\nepisodes from way [music] back, and that'],
         [439.395, 443.355, 'specific watch kept coming back to me.']]


def words(rows):
    return ' '.join(r[2] for r in rows).split()


def as_cues(rows):
    return [[a, min(b, rows[i + 1][0]) if i + 1 < len(rows) else b, 'ก'] for i, (a, b, _) in enumerate(rows)]


def test_relines_ends_lines_where_sentences_end():
    out = sentences.relines(WRIST)
    texts = [r[2] for r in out]
    assert 'day, and that really made me doubt\neverything it told me while it was on my wrist.' in texts, texts
    assert 'until the battery died.' in texts and 'A long time ago, I had a regular sized' in texts, texts
    assert words(out) == words(WRIST)                                     # nothing lost, nothing moved
    assert all(a[0] < b[0] for a, b in zip(out, out[1:])) and all(a < b for a, b, _ in out), out
    assert out[0] == WRIST[0] and out[-1] == WRIST[-1]                    # untouched lines keep their times


def test_a_relined_sentence_is_one_voice_clip():
    out = sentences.relines(WRIST)
    said = [' '.join(r[2] for r in out[a:b + 1]) for a, b in sentences.group(as_cues(out), out, 2)]
    clip = next(t for t in said if 'on my' in t)
    assert clip.startswith("What's interesting") and clip.endswith('on my wrist.'), said


def test_relines_moves_a_short_start_to_the_next_line():
    rows = [[0, 4, 'and that is all I wanted to say. So'], [4, 7, 'let us go on.']]
    assert [r[2] for r in sentences.relines(rows)] == ['and that is all I wanted to say.', 'So\nlet us go on.']


def test_relines_leaves_abbreviations_numbers_and_pauses():
    for text in ('I met Dr. Smith about it', 'the U.S. Market is big', 'it is No. 1 this year', 'costs 3.5 Million now',
                 'well... Maybe not today', 'ends here.', ''):
        assert sentences.relines([[0, 5, text]]) == [[0, 5, text]], text
    # a word after a real pause is not pulled back into the line before it
    rows = [[0, 2, 'it was on my'], [6, 10, 'wrist. A long time ago I had one']]
    assert sentences.relines(rows)[0] == [0, 2, 'it was on my']
    assert sentences.relines([]) == []


def test_relines_japanese_full_stops():
    out = sentences.relines([[0, 6, 'これはとても長い文です。次の文もとても長いです']])
    assert [r[2] for r in out] == ['これはとても長い文です。', '次の文もとても長いです'], out


def test_a_long_sentence_is_cut_at_a_comma_not_after_a_small_word():
    texts = ['when I first tried it on', 'and saw how it looked,', 'I wanted to keep it on my', 'wrist for the whole day and', 'never take it off.']
    rows = [[i * 3.0, i * 3.0 + 3, t] for i, t in enumerate(texts)]
    cues = [[a, b, 'ก'] for a, b, _ in rows]
    assert sentences.group(cues, rows) == [[0, 3], [4, 4]]                # the cuts older voices were made with
    assert sentences.group(cues, rows, 2) == [[0, 1], [2, 4]]
    rows[1][2] = 'and saw how it looked'
    assert sentences.group(cues, rows, 2) == [[0, 1], [2, 4]]             # no comma: still not after "my" or "and"


def test_version_2_never_runs_past_span():
    cues = [cue(i * 2.0, i * 2.0 + 1.9) for i in range(30)]
    rows = [[c[0], c[1], 'and so'] for c in cues]
    groups = sentences.group(cues, rows, 2)
    assert [i for a, b in groups for i in range(a, b + 1)] == list(range(30))
    assert all(cues[b][0] - cues[a][0] <= sentences.SPAN for a, b in groups)
    assert sentences.group([], [], 2) == []


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name, flush=True)
    print('PASS sentences')
