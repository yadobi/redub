# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["numpy<2","tltk","pandas","piper-tts==1.9.1","requests","beautifulsoup4","unicode-rbnf","ctranslate2==4.9.5","sentencepiece","edge-tts==7.4.2"]
# ///
"""Tests for tts.py. Edge is faked (REDUB_TTS_FAKE=1); Piper runs for real. Run: uv run tts_test.py"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

os.environ['REDUB_TTS_FAKE'] = '1'
import tts
from tts import render_voice

# Real Thai words (Piper cannot say repeated lone consonants); lengths stay 20/40/60/5 chars.
W = 'สวัสดีครับ'
cues = [[0, 1, W * 2], [3, 4, W * 4], [6, 7, W * 6], [9, 10, 'ไปกัน']]
# slots: 2.94, 2.94, 2.94, (10-9)+1.0=2.0


@contextlib.contextmanager
def env(**kw):
    old = {k: os.environ.get(k) for k in kw}
    os.environ.update(kw)
    try:
        yield
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


# The no-Piper tests stay first: one asserts that piper_tts was never imported.
def missing_piper(out, voice):
    """Render with an empty cache; returns (exit code, the REDUB_ERROR line)."""
    err = io.StringIO()
    (out / 'cache').mkdir()
    with env(REDUB_CACHE=str(out / 'cache')), contextlib.redirect_stderr(err):
        try:
            render_voice(cues[:2], out / 'voice', voice)
        except SystemExit as e:
            said = [l for l in err.getvalue().splitlines() if l.startswith('REDUB_ERROR ')]
            return e.code, json.loads(said[-1][len('REDUB_ERROR '):])
    raise AssertionError('expected to stop without Piper')


def test_piper_voice_without_piper_says_so(out):
    assert missing_piper(out, 'piper') == (3, {'code': 'feature-missing', 'feature': 'piper'})
    assert not list((out / 'voice').glob('*.mp3'))


def test_edge_lines_needing_piper_without_it_say_how_many(out):
    # both lines fail in the chosen voice and in the other one
    with env(REDUB_EDGE_FAIL='0,1'):
        assert missing_piper(out, 'edge-premwadee') == (3, {'code': 'feature-missing', 'feature': 'piper', 'lines': 2})
    assert 'piper_tts' not in sys.modules


def test_paid_lines_needing_piper_without_it_say_how_many(out):
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_FAIL='all:500', REDUB_EDGE_FAIL='all',
             OPENROUTER_API_KEY='sk-or-v1-test'):
        assert missing_piper(out, 'gemini-lite-kore') == (3, {'code': 'feature-missing', 'feature': 'piper', 'lines': 2})


def test_stop_skips_unstarted(out):
    import redub_stop
    tts.ATTEMPTS.clear()
    redub_stop.EVENT.set()
    try:
        r = render_voice(cues[:2], out, 'edge-premwadee')
        assert r['fallbackLines'] == [] and r['altVoiceLines'] == []
        assert not list(out.glob('*.mp3'))
        assert tts.ATTEMPTS == []
        assert 'piper_tts' not in sys.modules
    finally:
        redub_stop.EVENT.clear()


def test_fit_rate_and_overrun(out):
    r = render_voice(cues, out, 'edge-premwadee')
    assert r['cues'][0][1] == 2.0
    assert abs(r['cues'][1][1] - (3 + 4.0 / 1.37)) < .02
    assert r['cues'][2][1] == 9 and r['overrun'] == 1
    assert r['fallbackLines'] == [] and not r['switchedToPiper']
    assert all((out / f'{i}.mp3').stat().st_size > 0 for i in range(4))
    assert not [f for f in out.iterdir() if '.tmp' in f.name]


def test_one_line_falls_back(out):
    with env(REDUB_EDGE_FAIL='1'):
        r = render_voice(cues, out, 'edge-premwadee')
    assert r['fallbackLines'] == [1] and not r['switchedToPiper']
    assert (out / '1.mp3').stat().st_size > 0


def test_edge_down_switches_whole_job(out):
    with env(REDUB_EDGE_FAIL='all'):
        r = render_voice(cues, out, 'edge-premwadee')
    assert r['switchedToPiper'] and r['fallbackLines'] == [0, 1, 2, 3]
    assert all((out / f'{i}.mp3').stat().st_size > 0 for i in range(4))


def test_repair_touches_only_listed_lines(out):
    first = render_voice(cues, out, 'edge-premwadee')
    before = {i: (out / f'{i}.mp3').stat().st_mtime_ns for i in (0, 2)}
    r = render_voice(cues, out, 'edge-premwadee', only=[1], previous=first['cues'])
    assert {i: (out / f'{i}.mp3').stat().st_mtime_ns for i in (0, 2)} == before
    assert r['fallbackLines'] == []
    assert r['cues'][0][1] == first['cues'][0][1] and r['cues'][2][1] == first['cues'][2][1]


def test_repair_reports_still_failing(out):
    first = render_voice(cues, out, 'edge-premwadee')
    with env(REDUB_EDGE_FAIL='1'):
        r = render_voice(cues, out, 'edge-premwadee', only=[1], previous=first['cues'])
    assert r['fallbackLines'] == [1]


def test_last_line_keeps_full_length(out):
    long = [[0, 1, W], [3, 4, 'ค' * 60]]   # last slot (4-3)+1.0 = 2.0 s, audio 6.0/1.4 s at +40%
    r = render_voice(long, out, 'edge-premwadee')
    assert abs(r['cues'][1][1] - (3 + 6.0 / 1.4)) < .02 and r['overrun'] == 1


def test_hung_attempts_time_out_and_fall_back(out):
    import time
    with env(REDUB_EDGE_HANG='1', REDUB_EDGE_TIMEOUT='0.3'):
        t0 = time.time()
        r = render_voice(cues, out, 'edge-premwadee')
    assert r['fallbackLines'] == [1] and not r['switchedToPiper']
    assert time.time() - t0 < 60


def test_failed_line_tries_the_other_edge_voice(out):
    with env(REDUB_EDGE_FAIL='1', REDUB_EDGE_FAIL_ONLY='edge-premwadee'):
        r = render_voice(cues, out, 'edge-premwadee')
    assert r['fallbackLines'] == [] and r['altVoiceLines'] == [1] and r['altVoice'] == 'edge-niwat'
    assert not r['switchedToPiper']


def test_first_lines_failing_switch_to_the_other_voice_not_piper(out):
    with env(REDUB_EDGE_FAIL='all', REDUB_EDGE_FAIL_ONLY='edge-premwadee'):
        r = render_voice(cues, out, 'edge-premwadee')
    assert r['fallbackLines'] == [] and r['altVoiceLines'] == [0, 1, 2, 3] and not r['switchedToPiper']


def test_both_voices_fail_then_piper(out):
    with env(REDUB_EDGE_FAIL='1'):
        r = render_voice(cues, out, 'edge-niwat')
    assert r['fallbackLines'] == [1] and r['altVoiceLines'] == [] and r['altVoice'] == 'edge-premwadee'


def test_closed_before_audio_is_not_retried(out):
    tts.ATTEMPTS.clear()
    with env(REDUB_EDGE_FAIL='1', REDUB_EDGE_FAIL_ONLY='edge-premwadee', REDUB_EDGE_FAIL_KIND='closed'):
        r = render_voice(cues, out, 'edge-premwadee')
    assert r['altVoiceLines'] == [1]
    assert tts.ATTEMPTS.count((1, 'th-TH-PremwadeeNeural')) == 1
    tts.ATTEMPTS.clear()
    with env(REDUB_EDGE_FAIL='1', REDUB_EDGE_FAIL_ONLY='edge-premwadee'):
        render_voice(cues, out, 'edge-premwadee')
    assert tts.ATTEMPTS.count((1, 'th-TH-PremwadeeNeural')) == 4, 'other errors keep their retries'


def fake_wav(seconds):
    """A tone as the fake OpenRouter answer, made once per length."""
    path = Path(tempfile.gettempdir()) / f'redub-or-fake-{seconds}.wav'
    if not path.exists():
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', f'sine=frequency=440:duration={seconds}',
                        '-ar', '24000', '-ac', '1', str(path)], check=True)
    return str(path)


def test_openrouter_voice(out):
    from providers import openrouter
    openrouter.ATTEMPTS.clear()
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    assert r['altVoiceLines'] == [] and r['fallbackLines'] == [] and r['altReason'] is None
    assert all((out / f'{i}.mp3').stat().st_size > 0 for i in range(4))
    assert sorted(i for i, _ in openrouter.ATTEMPTS) == [0, 1, 2, 3]
    assert {m for _, m in openrouter.ATTEMPTS} == {'google/gemini-3.8-flash-lite-tts'}
    assert not [f for f in out.iterdir() if '.tmp' in f.name or f.suffix == '.wav']


def test_openrouter_credit_out_falls_back_to_edge(out):
    from providers import openrouter
    openrouter.ATTEMPTS.clear()
    # one at a time so "no call after the 402" is exact
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_FAIL='1:402', REDUB_OPENROUTER_CONCURRENCY='1',
             OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    assert r['altVoiceLines'] == [1, 2, 3] and r['altVoice'] == 'edge-premwadee' and r['altReason'] == 'credit'
    assert r['fallbackLines'] == []
    assert [i for i, _ in openrouter.ATTEMPTS] == [0, 1], openrouter.ATTEMPTS


def test_openrouter_stop_reaches_lines_already_retrying(out):
    from providers import openrouter
    openrouter.ATTEMPTS.clear()
    # line 0 keeps getting 503 and retries; line 1 hits 402 meanwhile: line 0 must give up, 2-3 never start
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_FAIL='0:503,1:402', REDUB_OPENROUTER_CONCURRENCY='2',
             REDUB_OPENROUTER_FAKE_DELAY='0.3', OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    tries = [i for i, _ in openrouter.ATTEMPTS]
    assert tries.count(0) < 4 and 2 not in tries and 3 not in tries, tries
    assert r['altReason'] == 'credit' and r['altVoiceLines'] == [0, 1, 2, 3]


def test_openrouter_busy_waits_instead_of_stopping(out):
    from providers import openrouter
    openrouter.ATTEMPTS.clear()
    # OpenRouter's in-flight budget (402 in_flight_budget_exhausted) means "wait", not "credit gone":
    # line 1 is told so twice, then answers; every line stays Gemini and nothing stops.
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_BUSY='1:2', REDUB_OPENROUTER_FAKE_DELAY='0.05',
             OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    assert r['altVoiceLines'] == [] and r['fallbackLines'] == [] and r['altReason'] is None, r
    assert [i for i, _ in openrouter.ATTEMPTS].count(1) == 3, openrouter.ATTEMPTS


def test_openrouter_busy_lowers_concurrency():
    from providers import openrouter
    gate = openrouter.Gate(2)
    gate.acquire()
    gate.busy()
    assert gate.limit == 1
    gate.busy()
    assert gate.limit == 1          # never below one
    gate.release()


def test_openrouter_busy_for_too_long_falls_back_per_line(out):
    from providers import openrouter
    openrouter.ATTEMPTS.clear()
    # line 2 never gets through: only it goes to Edge, as an error (not credit), and the others stay Gemini
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_BUSY='2:99', REDUB_OPENROUTER_FAKE_DELAY='0.01',
             OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    assert r['altVoiceLines'] == [2] and r['altReason'] == 'error', r
    assert 3 in [i for i, _ in openrouter.ATTEMPTS]


def test_openrouter_bad_key_is_not_credit(out):
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_FAIL='all:401', OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    assert r['altReason'] == 'key' and r['altVoiceLines'] == [0, 1, 2, 3], r


def test_openrouter_default_runs_two_at_a_time():
    from providers import openrouter
    with env(REDUB_OPENROUTER_CONCURRENCY=''):
        assert openrouter.concurrency() == 2


def test_openrouter_and_edge_down_go_to_piper(out):
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_FAIL='all:500', REDUB_EDGE_FAIL='all',
             OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues, out, 'gemini-lite-kore')
    assert r['fallbackLines'] == [0, 1, 2, 3] and r['altReason'] == 'error'
    assert all((out / f'{i}.mp3').stat().st_size > 0 for i in range(4))


def test_openrouter_slot_fit_speeds_up(out):
    with env(REDUB_OPENROUTER_FAKE=fake_wav(4), OPENROUTER_API_KEY='sk-or-v1-test'):
        r = render_voice(cues[:1], out, 'gemini-flash-fenrir')
    length = tts.probe(out / '0.mp3')
    assert length < 4 and abs(length - 4 / 1.4) < .1, length   # capped at 1 + MAX_RATE/100
    assert r['overrun'] == 1


def test_openrouter_error_text_hides_the_key():
    from providers import openrouter
    msg = openrouter.redact('HTTP 401 Bearer sk-or-v1-abc for key sk-or-v1-abc')
    assert 'sk-or' not in msg and 'abc' not in msg


def test_openrouter_direction_reaches_each_line(out):
    from providers import openrouter
    openrouter.SENT.clear()
    direction = {'tone': 'Casual narration', 'styles': ['lively', 'neutral', 'serious', 'warm'], 'levels': [1, 1, 2, 1]}
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), OPENROUTER_API_KEY='sk-or-v1-test'):
        render_voice(cues, out, 'gemini-lite-kore', direction=direction)
    said = dict(openrouter.SENT)
    assert said[0].startswith('Casual narration. Deliver this line slightly lively.')
    assert said[1].startswith('Casual narration.') and 'Deliver' not in said[1]
    assert said[2] == 'Casual narration. Deliver this line clearly serious.'     # 60 chars in 2.94 s: no room
    assert 'unhurried' in said[3]                                         # 5 chars in 2 s


def test_openrouter_without_direction_only_paces_short_lines(out):
    from providers import openrouter
    openrouter.SENT.clear()
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), OPENROUTER_API_KEY='sk-or-v1-test'):
        render_voice(cues, out, 'gemini-lite-kore')
    said = dict(openrouter.SENT)
    assert said[2] == '' and 'unhurried' in said[3]


def test_openrouter_request_body_keeps_instructions_out_of_input(out):
    from providers import openrouter
    seen = {}

    def curl(cmd, **kw):
        seen['body'] = json.loads(Path(cmd[cmd.index('--data-binary') + 1][1:]).read_text())  # body goes in a temp file
        return subprocess.CompletedProcess(cmd, 0, stdout='200', stderr='')
    entry = {'model': 'google/gemini-3.8-flash-tts', 'voice': 'Charon'}
    real = openrouter.subprocess.run
    openrouter.subprocess.run = curl
    try:
        openrouter.request(0, 'สวัสดี', entry, out / 'x.wav', 'Warm. Deliver this line amazed.')
        assert seen['body']['input'] == 'สวัสดี' and seen['body']['instructions'] == 'Warm. Deliver this line amazed.'
        openrouter.request(0, 'สวัสดี', entry, out / 'x.wav')
        assert 'instructions' not in seen['body']
    finally:
        openrouter.subprocess.run = real


def test_openrouter_fit_speed():
    from providers.openrouter import fit_speed
    assert fit_speed(4, 2, 1.4) == 1.4                     # overrun: capped speed-up
    assert abs(fit_speed(2.4, 2, 1.4) - 1.2) < 1e-9
    assert fit_speed(1.8, 2, 1.4) == 1.0                   # 90% of the slot: leave it
    assert abs(fit_speed(1.6, 2, 1.4) - 1.6 / 1.7) < 1e-9  # short: slowed towards 85%
    assert fit_speed(0.5, 2, 1.4) == 0.85                  # never slower than 0.85
    # a clip of a whole sentence leaves a breath before the next one, not 15% of its slot (1.8 s here)
    assert abs(11.4 / fit_speed(11.4, 12, 1.4) - 11.7) < 1e-9
    assert fit_speed(11.8, 12, 1.4) == 1.0
    assert fit_speed(6, 12, 1.4) == 0.85


def test_openrouter_trims_padding_silence(out):
    from providers import openrouter
    padded = out / 'padded.wav'
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.5',
                    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=24000',
                    '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.6', '-filter_complex', '[0][1][2]concat=n=3:v=0:a=1',
                    str(padded)], check=True)
    length = tts.probe(openrouter.trim(padded, out / 'cut.wav'))
    assert 1.0 <= length < 1.15, length
    silent = out / 'silent.wav'
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=1',
                    str(silent)], check=True)
    assert openrouter.trim(silent, out / 'cut2.wav') == silent      # nothing left: keep the original


def test_piper_voice(out):
    r = render_voice(cues[:2], out, 'piper')
    assert r['fallbackLines'] == [] and not r['switchedToPiper'] and r['altVoiceLines'] == []
    assert all(c[1] <= n + .001 for c, n in zip(r['cues'], (3, 5)))
    assert all((out / f'{i}.mp3').stat().st_size > 0 for i in range(2))


def test_names_and_on_line(out):
    seen = []
    r = render_voice(cues[:3], out, 'edge-premwadee', names=['r4', 'r5', 'r9'],
                     on_line=lambda i, length, via: seen.append((i, length, via)))
    assert sorted(p.name for p in out.glob('*.mp3')) == ['r4.mp3', 'r5.mp3', 'r9.mp3']
    assert sorted(i for i, _, _ in seen) == [0, 1, 2]
    assert all(via == 'main' and length > 0 for _, length, via in seen)
    assert r['fallbackLines'] == [] and r['altVoiceLines'] == []


def test_next_start_slot():
    assert tts.slots([[0, 1, 'a']], next_start=3.0) == [2.94]
    assert tts.slots([[0, 1, 'a']]) == [2.0]


def test_start_at_alt(out):
    tts.ATTEMPTS.clear()
    seen = []
    r = render_voice(cues[:2], out, 'edge-premwadee', start_at='alt',
                     on_line=lambda i, length, via: seen.append((i, length, via)))
    assert tts.ATTEMPTS[0][1] == 'th-TH-NiwatNeural', tts.ATTEMPTS
    assert all(v == 'th-TH-NiwatNeural' for _, v in tts.ATTEMPTS)
    assert sorted(i for i, _, _ in seen) == [0, 1]
    assert all(via == 'alt' for _, _, via in seen)
    assert r['altVoice'] == 'edge-niwat' and r['altVoiceLines'] == [0, 1] and r['fallbackLines'] == []


def test_stop_keeps_inflight(out):
    import threading
    import time
    import redub_stop
    from providers import openrouter

    eight = [[i * 3, i * 3 + 1, f'สวัสดี {i}'] for i in range(8)]
    stop_file = out / 'stop'
    req_log = out / 'requests.jsonl'
    seen = []
    tts.ATTEMPTS.clear()
    openrouter.ATTEMPTS.clear()
    redub_stop.EVENT.clear()

    def trigger():
        time.sleep(0.3)
        stop_file.write_text('stop')

    t = threading.Thread(target=trigger, daemon=True)
    with env(REDUB_OPENROUTER_FAKE=fake_wav(1), REDUB_OPENROUTER_FAKE_LATENCY='1',
             REDUB_OPENROUTER_CONCURRENCY='2', REDUB_STOP_FILE=str(stop_file),
             REDUB_FAKE_REQUEST_LOG=str(req_log), OPENROUTER_API_KEY='sk-or-v1-test'):
        try:
            redub_stop.watch(0.05)
            t.start()
            r = render_voice(eight, out, 'gemini-lite-kore',
                             on_line=lambda i, length, via: seen.append((i, length, via)))
            t.join(timeout=2)
        finally:
            redub_stop.EVENT.clear()

    sent_ids = sorted(i for i, _ in openrouter.ATTEMPTS)
    assert 0 < len(sent_ids) < 8, sent_ids
    assert sorted(i for i, _, _ in seen) == sent_ids, (seen, sent_ids)
    assert all(via == 'main' for _, _, via in seen)
    assert sorted(p.name for p in out.glob('*.mp3')) == sorted(f'{i}.mp3' for i in sent_ids)
    logged = [json.loads(line) for line in req_log.read_text().splitlines() if line.strip()]
    # two requests at once may be logged in either order
    assert sorted(entry['text'] for entry in logged) == sorted(eight[i][2] for i in sent_ids)
    assert all(entry['kind'] == 'openrouter_tts' for entry in logged)
    assert tts.ATTEMPTS == []
    assert r['fallbackLines'] == [] and r['altVoiceLines'] == []


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            with tempfile.TemporaryDirectory() as t:
                fn(Path(t)) if fn.__code__.co_argcount else fn()
            print('ok', name, flush=True)
    print('PASS tts')
