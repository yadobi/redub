"""Stdlib-only tests for providers/openrouter.py chat() and model helpers. Nothing reaches the network:
requests go to REDUB_OPENROUTER_CHAT_FAKE or a patched subprocess.run. Run: python3 openrouter_chat_test.py"""
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from providers import openrouter as orr

TMP = Path(tempfile.mkdtemp())


def fake(code):
    """Point REDUB_OPENROUTER_CHAT_FAKE at a file defining reply(body)."""
    f = TMP / f'fake{abs(hash(code))}.py'
    f.write_text(code)
    os.environ['REDUB_OPENROUTER_CHAT_FAKE'] = str(f)
    os.environ['REDUB_OPENROUTER_FAKE_DELAY'] = '0'
    orr.CHAT_SENT.clear()


def test_chat_sends_low_reasoning_and_text():
    fake('def reply(body): return "สวัสดี"')
    assert orr.chat('google/gemini-3.8-flash', 'hello') == 'สวัสดี'
    body = orr.CHAT_SENT[0]
    assert body['model'] == 'google/gemini-3.8-flash'
    assert body['reasoning'] == {'effort': 'low'} and body['temperature'] == 0.2
    assert body['messages'][0]['content'][0] == {'type': 'text', 'text': 'hello'}


def test_chat_attaches_audio_inline():
    fake('def reply(body): return "{}"')
    mp3 = TMP / 'chunk.mp3'
    mp3.write_bytes(b'x' * 300)
    orr.chat('a/b', 'listen', audio_mp3=str(mp3))
    part = orr.CHAT_SENT[0]['messages'][0]['content'][1]
    assert part == {'type': 'input_audio', 'input_audio': {'format': 'mp3', 'data': 400}}  # base64 length


def test_chat_retries_500_then_ok():
    fake('N=[0]\ndef reply(body):\n    N[0]+=1\n    return 500 if N[0]==1 else "ok"')
    assert orr.chat('a/b', 'x') == 'ok' and len(orr.CHAT_SENT) == 2


def test_chat_busy_402_waits():
    fake('N=[0]\ndef reply(body):\n    N[0]+=1\n    return "busy" if N[0]<3 else "ok"')
    assert orr.chat('a/b', 'x') == 'ok' and len(orr.CHAT_SENT) == 3


def test_chat_401_stops_key():
    fake('def reply(body): return 401')
    try:
        orr.chat('a/b', 'x')
        raise AssertionError('no error')
    except orr.Stopped as e:
        assert e.reason == 'key'


def test_chat_402_stops_credit():
    fake('def reply(body): return 402')
    try:
        orr.chat('a/b', 'x')
        raise AssertionError('no error')
    except orr.Stopped as e:
        assert e.reason == 'credit'


def test_chat_404_is_model_missing():
    fake('def reply(body): return 404')
    try:
        orr.chat('x/y', 'x')
        raise AssertionError('no error')
    except orr.ModelMissing as e:
        assert e.model == 'x/y'
    assert len(orr.CHAT_SENT) == 1


def test_key_never_in_argv():
    os.environ.pop('REDUB_OPENROUTER_CHAT_FAKE', None)
    calls = []

    def run(cmd, **kw):
        calls.append((cmd, kw.get('input')))
        out = cmd[cmd.index('-o') + 1]
        Path(out).write_text(json.dumps({'choices': [{'message': {'content': 'ok'}}]}))
        return SimpleNamespace(returncode=0, stdout='200', stderr='')

    with mock.patch.dict(os.environ, {'OPENROUTER_API_KEY': 'sk-or-v1-secret'}), mock.patch.object(subprocess, 'run', run):
        assert orr.chat('a/b', 'x') == 'ok'
    cmd, stdin = calls[0]
    assert not any('sk-or-' in str(a) for a in cmd)
    assert 'sk-or-v1-secret' in stdin
    assert orr.CHAT_URL in cmd


# --- model ids and the public model list (Task 2) ---

MODELS = {'data': [{'id': 'google/gemini-3.8-flash', 'architecture': {'input_modalities': ['text', 'audio']}},
                   {'id': 'x/text-only', 'architecture': {'input_modalities': ['text']}}]}


def models_fake(data=MODELS):
    f = TMP / 'models.json'
    if data is None:
        f.unlink(missing_ok=True)
    else:
        f.write_text(json.dumps(data))
    os.environ['REDUB_OPENROUTER_MODELS_FAKE'] = str(f)
    os.environ['REDUB_DATA'] = tempfile.mkdtemp(dir=TMP)
    orr.MODELS_CACHE.clear()


def test_valid_model():
    for ok in ('google/gemini-3.8-flash', 'x/y:free', 'meta-llama/llama-4.1-70b'):
        assert orr.valid_model(ok), ok
    for bad in ('gemini', 'a/b c', 'a__b/c', 'a/b_-c', 'A/b', '', None, 'a/' + 'b' * 99):
        assert not orr.valid_model(bad), bad


def test_encode_roundtrip():
    assert orr.encode('x/y:free') == 'x__y_-free'
    assert orr.decode('x__y_-free') == 'x/y:free'
    assert orr.decode(orr.encode('google/gemini-3.8-flash')) == 'google/gemini-3.8-flash'


def test_model_info_audio():
    models_fake()
    assert orr.model_info('google/gemini-3.8-flash') == {'exists': True, 'audio': True}
    assert orr.model_info('x/text-only') == {'exists': True, 'audio': False}


def test_model_info_missing():
    models_fake()
    assert orr.model_info('x/gone') == {'exists': False, 'audio': False}


def test_models_unreachable_means_unknown():
    models_fake(None)
    assert orr.model_info('google/gemini-3.8-flash') == {'exists': None, 'audio': None}


def test_models_cached():
    models_fake()
    assert orr.model_info('x/text-only')['exists']
    Path(os.environ['REDUB_OPENROUTER_MODELS_FAKE']).write_text(json.dumps({'data': []}))
    orr.MODELS_CACHE.clear()  # memory gone, disk cache (< 1 h) still answers
    assert orr.model_info('x/text-only')['exists']
    cache = Path(os.environ['REDUB_DATA']) / 'openrouter-models.json'
    old = time.time() - 3700
    os.utime(cache, (old, old))
    orr.MODELS_CACHE.clear()
    assert orr.model_info('x/text-only')['exists'] is False


def test_chat_stop_race_raises_redub_stop():
    import redub_stop
    fake('def reply(body): return "ok"')
    redub_stop.EVENT.set()
    # Simulate watch() setting EVENT right between redub_stop.requested() and stop.is_set()
    with mock.patch.dict(os.environ, {}, clear=False), \
            mock.patch.object(redub_stop, 'requested', side_effect=[False, True]):
        os.environ.pop('REDUB_STOP_FILE', None)
        try:
            orr.chat('a/b', 'x', stop=redub_stop.EVENT)
            raise AssertionError('expected redub_stop.Stopped')
        except redub_stop.Stopped:
            pass
        finally:
            redub_stop.EVENT.clear()


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name, flush=True)
    print('PASS openrouter chat')
