"""Stdlib-only tests for dub.py and store.py. Run: python3 dub_test.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import store

HERE = Path(__file__).resolve().parent


def run_code(*args, env=None):
    e = dict(os.environ)
    e.update(env or {})
    p = subprocess.run([sys.executable, 'dub.py', *map(str, args)], cwd=HERE, text=True,
                       capture_output=True, env=e)
    return p.returncode, p.stdout, p.stderr


def run(*args, **kw):
    code, out, err = run_code(*args, **kw)
    assert code == 0, err
    return out


def fixture(tmp):
    src = tmp / 'src.json'
    src.write_text(json.dumps([[0, 2, 'สวัสดีครับ'], [3, 5, 'ไปกันเถอะ']], ensure_ascii=False))
    src_ja = tmp / 'src_ja.json'
    src_ja.write_text(json.dumps([[0, 2, 'こんにちは'], [3, 5, '行こう']], ensure_ascii=False))
    return src, src_ja, tmp / 'lib' / 'thai.json'


def bare(tmp, name):
    """A cache with no optional feature, and a uv that only logs what it was asked (REDUB test stand-in).
    Returns the env for dub.py."""
    d = tmp / name
    (d / 'bin').mkdir(parents=True)
    (d / 'cache').mkdir()
    uv = d / 'bin' / 'uv'
    uv.write_text(f'#!{sys.executable}\n'
                  'import json, os, sys\n'
                  f'open({str(d / "uv.log")!r}, "a").write(json.dumps(sys.argv[1:]) + "\\n")\n'
                  'code = int(os.environ.get("FAKE_UV_EXIT") or 0)\n'
                  'if not code:\n'
                  '    open(sys.argv[4], "w").write(json.dumps([[0, 2, "สวัสดีครับ"]]))\n'
                  'sys.exit(code)\n')
    uv.chmod(0o755)
    return {'HOME': str(d), 'REDUB_CACHE': str(d / 'cache'), 'REDUB_DATA': str(d / 'data'),
            'PATH': f'{d / "bin"}{os.pathsep}{os.environ["PATH"]}'}


def test_thai_captions_need_no_feature(src, tmp):
    env = bare(tmp, 'thai-only')
    run(src, '--subs', tmp / 'thai-only' / 'thai.json', '--lang', 'th', '--provider', 'local', env=env)
    assert not (tmp / 'thai-only' / 'uv.log').exists()


def test_local_translation_without_nllb_says_so(src_ja, tmp):
    env = bare(tmp, 'no-nllb')
    subs = tmp / 'no-nllb' / 'thai.json'
    code, _, err = run_code(src_ja, '--subs', subs, '--lang', 'en', '--provider', 'local', env=env)
    assert code == 3 and '"feature": "nllb"' in err and 'Traceback' not in err and not subs.exists(), (code, err)


def test_audio_without_whisper_says_so(tmp):
    env = bare(tmp, 'no-whisper')
    code, _, err = run_code('x.wav', '--subs', tmp / 'no-whisper' / 'thai.json', env=env)
    assert code == 3 and '"feature": "whisper"' in err and 'Traceback' not in err, (code, err)
    assert not (tmp / 'no-whisper' / 'uv.log').exists()     # checked before anything is started


def test_audio_is_transcribed_by_transcribe_py(tmp):
    env = bare(tmp, 'whisper')
    for name in ('config.json', 'tokenizer.json', 'vocabulary.txt', 'model.bin'):
        f = tmp / 'whisper' / 'cache' / 'small' / name
        f.parent.mkdir(exist_ok=True)
        f.write_text('x')
    subs = tmp / 'whisper' / 'thai.json'
    run('x.wav', '--subs', subs, '--lang', 'th', env=env)
    assert json.loads(subs.read_text())['rows'] == [[0, 2, 'สวัสดีครับ']]
    args = json.loads((tmp / 'whisper' / 'uv.log').read_text())
    assert args[0] == 'run' and Path(args[1]) == HERE / 'transcribe.py' and args[2] == 'x.wav', args
    assert args[4:] == ['--lang', 'th'] and not Path(args[3]).exists(), args     # the scratch file is gone
    # a transcriber that fails ends the job with its exit code
    subs.unlink()
    code, _, _ = run_code('x.wav', '--subs', subs, '--lang', 'th', env={**env, 'FAKE_UV_EXIT': '7'})
    assert code == 7 and not subs.exists()


def test_writes_subs_with_hash(src, subs):
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'local')
    d = json.loads(subs.read_text())
    assert d['format'] == 2 and d['provider'] == 'local' and d['model'] == 'nllb'
    assert d['complete'] is True and d['bounds'] == [[0, 1]] and d['windows'] == [0]
    assert d['rows'] == [[0.0, 2.0, 'สวัสดีครับ'], [3.0, 5.0, 'ไปกันเถอะ']]
    assert d['created'].endswith('Z')


def test_reuse_does_not_rewrite(src, subs):
    before = subs.stat().st_mtime_ns
    out = run(src, '--subs', subs, '--lang', 'th', '--provider', 'local')
    assert 'Range 1' in out and subs.stat().st_mtime_ns == before


def test_failed_force_keeps_old_subs(src, subs):
    before = subs.read_bytes()
    code, _, err = run_code(src, '--subs', subs, '--lang', 'ja', '--provider', 'gemini',
                            '--force', env={'REDUB_AGY': shutil.which('false')})
    assert code != 0 and 'Gemini failed' in err and subs.read_bytes() == before
    assert not [f for f in subs.parent.iterdir() if '.tmp' in f.name]


def test_voice_path(src, subs, tmp):
    import dub
    calls = []

    def stub(cues, folder, voice, only=None, previous=None, direction=None, names=None, next_start=None, on_line=None, start_at='main'):
        calls.append(len(only) if only is not None else len(cues))
        for i in (only if only is not None else range(len(cues))):
            stem = names[i] if names else str(i)
            (folder / f'{stem}.mp3').write_bytes(b'x')
            if on_line:
                on_line(i, 1.0, 'main')
        return {'fallbackLines': [], 'overrun': 0, 'switchedToPiper': False, 'cues': cues,
                'altVoice': None, 'altVoiceLines': [], 'altReason': None, 'switched': None}

    real, argv = dub.tts.render_voice, sys.argv
    dub.tts.render_voice = stub
    vdir = tmp / 'voice'
    try:
        sys.argv = ['dub.py', str(src), '--subs', str(subs), '--lang', 'th', '--provider', 'local',
                    '--voice', 'piper', '--voice-dir', str(vdir)]
        dub.main()
        v = json.loads((vdir / 'voice.json').read_text())
        assert v['format'] == 2 and v['voice'] == 'piper' and v['complete'] is True
        assert not (vdir / 'cues.json').exists() and (vdir / 'r0.mp3').exists() and (vdir / 'r1.mp3').exists()
        assert calls == [2]
        dub.main()
        assert calls == [2]
    finally:
        dub.tts.render_voice, sys.argv = real, argv


FAKE = {'REDUB_TTS_FAKE': '1'}


def fake_director(tmp, audio=True):
    """An OpenRouter director that hears one chunk and directs every line it is sent as one clearly amused run.
    Logs each request's lines to tmp/agy.log. Returns the env for dub.py."""
    f = tmp / 'director.py'
    f.write_text('import json\n'
                 'def reply(body):\n'
                 '    parts = body["messages"][0]["content"]\n'
                 '    assert parts[1]["type"] == "input_audio", parts\n'
                 '    lines = json.loads(parts[0]["text"].split("INPUT:\\n", 1)[1])["lines"]\n'
                 '    keys = sorted(int(k) for k in lines)\n'
                 f'    open({str(tmp / "agy.log")!r}, "a").write(json.dumps(lines, ensure_ascii=False) + "\\n")\n'
                 '    return json.dumps({"baseline": "Calm narration", "segments": '
                 '[{"from": keys[0], "to": keys[-1], "style": "amused", "level": 2}]})\n')
    models = tmp / 'director-models.json'
    models.write_text(json.dumps({'data': [{'id': 'google/gemini-3.8-flash', 'architecture': {'input_modalities': ['text', 'audio']}},
                                           {'id': 'x/text-only', 'architecture': {'input_modalities': ['text']}}]}))
    return {'REDUB_OPENROUTER_CHAT_FAKE': str(f), 'REDUB_OPENROUTER_MODELS_FAKE': str(models),
            'REDUB_DATA': tempfile.mkdtemp(dir=tmp), 'REDUB_AGY': '/nonexistent/agy'}


def test_dub_writes_current_voice(src, subs, tmp):
    vdir = tmp / 'edge-voice'
    args = (src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'edge-premwadee',
            '--voice-dir', vdir)
    run(*args, env=FAKE)
    v = json.loads((vdir / 'voice.json').read_text())
    assert v['format'] == 2 and v['voice'] == 'edge-premwadee' and v['complete'] is True
    assert all(c['via'] == 'main' for c in v['clips'].values()) and (vdir / 'r1.mp3').exists()
    req_log = tmp / 'edge-reuse.log'
    run(*args, env={**FAKE, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    assert not req_log.exists()
    assert not [f for f in vdir.parent.iterdir() if '.tmp-' in f.name]
    v['clips']['1']['via'] = 'piper'
    (vdir / 'voice.json').write_text(json.dumps(v))
    run(*args, '--repair', env=FAKE)
    assert json.loads((vdir / 'voice.json').read_text())['clips']['1']['via'] == 'main'
    # repair: a line Premwadee still refuses is said by Niwat ('alt') instead of Piper
    v = json.loads((vdir / 'voice.json').read_text())
    v['clips']['0']['via'] = 'piper'
    v['clips']['1']['via'] = 'piper'
    (vdir / 'voice.json').write_text(json.dumps(v))
    run(*args, '--repair', env={**FAKE, 'REDUB_EDGE_FAIL': '1', 'REDUB_EDGE_FAIL_ONLY': 'edge-premwadee'})
    v = json.loads((vdir / 'voice.json').read_text())
    assert v['clips']['0']['via'] == 'main' and v['clips']['1']['via'] == 'alt' and v['altVoice'] == 'edge-niwat'


def test_repair_paid_voice_retries_edge_lines(src, subs, tmp):
    # a credit-out left lines 0-1 on Edge; with credit back, repair says them with the paid voice again
    wav = tmp / 'tone.wav'
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=1', str(wav)], check=True)
    paid = {**FAKE, 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
            **fake_director(tmp), 'REDUB_ORIGINAL_FAKE': str(wav)}
    vdir = tmp / 'paid-voice'
    args = (src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
            '--video-id=-bcdefghijk')
    run(*args, env={**paid, 'REDUB_OPENROUTER_FAIL': 'all:402'})
    v = json.loads((vdir / 'voice.json').read_text())
    assert [v['clips'][k]['via'] for k in ('0', '1')] == ['alt', 'alt']
    assert v['altReason'] == 'credit' and v['altVoice'] == 'edge-premwadee'
    run(*args, '--repair', env=paid)
    v = json.loads((vdir / 'voice.json').read_text())
    assert [v['clips'][k]['via'] for k in ('0', '1')] == ['main', 'main'] and v['altReason'] is None, v
    # the direction made with the voice is kept inside voice.json for repairs
    d = v['direction']['0']
    assert d['styles'] == ['amused', 'amused'] and d['levels'] == [2, 2] and v['tone'] == 'Calm narration'
    assert d['version'] == 3 and d['mode'] == 'listen' and d['fellBack'] is None
    assert not [f for f in vdir.parent.iterdir() if '.listen' in f.name or '.tmp-' in f.name]
    test_repair_keeps_v2_direction(args, paid, vdir, tmp)


def test_repair_keeps_v2_direction(args, paid, vdir, tmp):
    # a voice directed with version 2 keeps that direction when repaired without calling the director again
    old = {'version': 2, 'mode': 'listen', 'fellBack': None, 'tone': 'Old agy tone',
           'styles': ['warm', 'warm'], 'levels': [1, 1]}
    v = json.loads((vdir / 'voice.json').read_text())
    v['tone'] = 'Old agy tone'
    v['direction']['0'] = old
    v['clips']['1']['via'] = 'alt'
    v['altReason'] = 'error'
    (vdir / 'voice.json').write_text(json.dumps(v))
    (tmp / 'agy.log').unlink(missing_ok=True)
    run(*args, '--repair', env=paid)
    v2 = json.loads((vdir / 'voice.json').read_text())
    assert v2['direction']['0'] == old and not (tmp / 'agy.log').exists()


def test_listen_model_without_audio_falls_back(src, subs, tmp):
    wav = tmp / 'tone.wav'
    vdir = tmp / 'deaf'
    out = run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
              '--video-id=-bcdefghijk',
              env={**FAKE, **fake_director(tmp), 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
                   'REDUB_OPENROUTER_MODEL': 'x/text-only', 'REDUB_ORIGINAL_FAKE': 'fail'})
    assert 'Original audio unavailable' not in out      # nothing was downloaded for a model that cannot listen
    d = json.loads((vdir / 'voice.json').read_text())['direction']['0']
    assert d['version'] == 3 and d['mode'] == 'fast' and d['fellBack'] == 'model'


def test_listen_uses_the_resolved_model(src, subs, tmp):
    wav = tmp / 'tone.wav'
    vdir = tmp / 'resolved'
    env = {**FAKE, **fake_director(tmp), 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
           'REDUB_ORIGINAL_FAKE': str(wav)}
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
        '--video-id=-bcdefghijk', env=env)
    d = json.loads((vdir / 'voice.json').read_text())['direction']['0']
    assert d['by'] == 'openrouter' and d['model'] == 'google/gemini-3.8-flash' and d['version'] == 3


def test_paid_voice_falls_back_when_youtube_refuses(src, subs, tmp):
    wav = tmp / 'tone.wav'
    vdir = tmp / 'refused'
    out = run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
              '--video-id=-bcdefghijk',
              env={**FAKE, 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
                   'REDUB_ORIGINAL_FAKE': 'fail', 'REDUB_AGY': '/nonexistent/agy'})
    assert 'Original audio unavailable' in out
    d = json.loads((vdir / 'voice.json').read_text())['direction']['0']
    assert d['version'] == 3 and d['mode'] == 'fast' and d['fellBack'] == 'download'
    assert d['tone'].startswith('Natural conversational')


def test_fast_mode_never_downloads_or_asks(src, subs, tmp):
    wav = tmp / 'tone.wav'
    vdir = tmp / 'fast'
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
        '--video-id=-bcdefghijk',
        env={**FAKE, 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_DIRECT_MODE': 'fast',
             'REDUB_ORIGINAL_FAKE': 'fail', 'REDUB_AGY': '/nonexistent/agy'})
    d = json.loads((vdir / 'voice.json').read_text())['direction']['0']
    assert d['version'] == 3 and d['mode'] == 'fast' and d['fellBack'] is None


def test_paid_voice_without_direction(src, subs, tmp):
    wav = tmp / 'tone.wav'
    vdir = tmp / 'plain-paid'
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
        env={**FAKE, 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
             'REDUB_DIRECT': '0', 'REDUB_AGY': '/nonexistent/agy'})
    assert not (vdir / 'direction.json').exists() and json.loads((vdir / 'voice.json').read_text())['direction'] == {}


def test_free_voice_is_not_directed(src, subs, tmp):
    vdir = tmp / 'free-voice'
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'edge-premwadee', '--voice-dir', vdir,
        env={**FAKE, 'REDUB_AGY': '/nonexistent/agy'})
    assert not (vdir / 'direction.json').exists() and json.loads((vdir / 'voice.json').read_text())['direction'] == {}


def test_paid_voice_says_each_sentence_in_one_request(tmp):
    # a sentence the captions split over two lines is one voice clip; the subtitles keep both lines
    src = tmp / 'sentence.json'
    src.write_text(json.dumps([[0, 2, 'มันตลกดีนะ'], [2.1, 3, 'ในชีวิตเรา'], [5, 7, 'ต่อไป']], ensure_ascii=False))
    subs = tmp / 'lib' / 'sentence.json'
    wav = tmp / 'tone.wav'
    paid = {**FAKE, 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
            **fake_director(tmp), 'REDUB_ORIGINAL_FAKE': str(wav)}
    (tmp / 'agy.log').unlink(missing_ok=True)
    vdir = tmp / 'sentence-voice'
    args = (src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'gemini-lite-kore', '--voice-dir', vdir,
            '--video-id=-bcdefghijk')
    run(*args, env=paid)
    v = json.loads((vdir / 'voice.json').read_text())
    assert sorted(v['clips'].keys()) == ['0', '2'], v
    assert v['clips']['0']['rows'] == [0, 1] and v['clips']['0']['text'] == 'มันตลกดีนะ ในชีวิตเรา' and v['clips']['0']['start'] == 0
    assert v['clips']['2']['rows'] == [2, 2] and v['clips']['2']['text'] == 'ต่อไป'
    assert sorted(f.name for f in vdir.glob('*.mp3')) == ['r0.mp3', 'r2.mp3']
    assert len(json.loads(subs.read_text())['cues']) == 3
    assert len(v['direction']['0']['styles']) == 2
    # the listening director hears whole sentences with their whole original text
    heard = json.loads((tmp / 'agy.log').read_text().splitlines()[0])
    assert heard['0'][2] == 'มันตลกดีนะ ในชีวิตเรา' and heard['1'][2] == 'ต่อไป', heard
    # repair re-says the whole sentence and keeps the sentences
    v['clips']['0']['via'] = 'alt'
    v['altReason'] = 'error'
    (vdir / 'voice.json').write_text(json.dumps(v))
    run(*args, '--repair', env=paid)
    v = json.loads((vdir / 'voice.json').read_text())
    assert v['clips']['0']['via'] == 'main' and v['clips']['0']['rows'] == [0, 1]
    assert v['clips']['0']['text'] == 'มันตลกดีนะ ในชีวิตเรา'
    # free voices stay line by line
    edir = tmp / 'sentence-edge'
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'local', '--voice', 'edge-premwadee', '--voice-dir', edir, env=FAKE)
    e = json.loads((edir / 'voice.json').read_text())
    assert sorted(e['clips'].keys()) == ['0', '1', '2']


def test_failed_repair_keeps_voice(src, subs, tmp):
    import dub
    # Build a format 1 voice dir to test atomic swap rollback on failed format 1 repair
    vdir = tmp / 'keep-voice'
    vdir.mkdir()
    cues = [[0.0, 2.0, 'สวัสดีครับ'], [3.0, 5.0, 'ไปกันเถอะ']]
    (vdir / '0.mp3').write_bytes(b'audio0')
    (vdir / '1.mp3').write_bytes(b'audio1')
    (vdir / 'voice.json').write_text(json.dumps({
        'format': 1, 'voice': 'edge-premwadee', 'subsHash': store.subs_hash(cues),
        'cues': cues, 'fallbackLines': [1], 'altVoiceLines': [], 'overrun': 0,
    }))
    before = {f.name: f.read_bytes() for f in vdir.iterdir()}
    real = dub.tts.render_voice

    def boom(cues, out_dir, voice, only=None, previous=None):
        (Path(out_dir) / '1.mp3').write_bytes(b'half written')
        raise RuntimeError('tts down')
    dub.tts.render_voice = boom
    try:
        try:
            dub.repair_voice(cues, vdir)
            raise AssertionError('repair should fail')
        except RuntimeError:
            pass
    finally:
        dub.tts.render_voice = real
    assert {f.name: f.read_bytes() for f in vdir.iterdir()} == before
    assert not [f for f in vdir.parent.iterdir() if '.tmp-' in f.name]


def test_swap_dir_replaces_and_cleans(tmp):
    new_dir, final_dir = tmp / 'new', tmp / 'final'
    new_dir.mkdir(); final_dir.mkdir()
    stale = tmp / f'final.old-{os.getpid()}'
    stale.mkdir(); (stale / 'z').write_text('z')
    (new_dir / 'a.txt').write_text('new')
    (final_dir / 'a.txt').write_text('old')
    store.swap_dir(new_dir, final_dir)
    assert (final_dir / 'a.txt').read_text() == 'new'
    assert not new_dir.exists()
    assert not [f for f in tmp.iterdir() if '.old-' in f.name]


def chat_fake(tmp, reply):
    """A REDUB_OPENROUTER_CHAT_FAKE that logs every request body to tmp/chat.log and answers reply(body)."""
    log = tmp / 'chat.log'
    log.unlink(missing_ok=True)
    f = tmp / 'chatfake.py'
    f.write_text('import json\n'
                 f'def reply(body):\n    open({str(log)!r}, "a").write(json.dumps(body) + "\\n")\n'
                 f'    return {reply}\n')
    return {'REDUB_OPENROUTER_CHAT_FAKE': str(f), 'REDUB_OPENROUTER_FAKE_DELAY': '0',
            'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_DATA': tempfile.mkdtemp(dir=tmp)}, log


def models_fake(tmp, ids):
    f = tmp / 'models.json'
    f.write_text(json.dumps({'data': [{'id': i, 'architecture': {'input_modalities': ['text', 'audio']}} for i in ids]}))
    return {'REDUB_OPENROUTER_MODELS_FAKE': str(f)}


def test_openrouter_translates(tmp):
    _, src_ja, _ = fixture(tmp)
    subs = tmp / 'or' / 'thai.json'
    env, log = chat_fake(tmp, """'{"0":"สวัสดีครับ","1":"ไปกันเถอะ"}'""")
    out = run(src_ja, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
              env={**env, **models_fake(tmp, ['x/y'])})
    d = json.loads(subs.read_text())
    assert d['format'] == 2 and d['provider'] == 'openrouter' and d['model'] == 'x/y'
    assert [c[2] for c in d['cues']] == ['สวัสดีครับ', 'ไปกันเถอะ']
    assert 'Range 1' in out and 'OpenRouter ' not in out and json.loads(log.read_text().splitlines()[0])['model'] == 'x/y'


def test_thai_track_skips_openrouter(tmp):
    src, _, _ = fixture(tmp)
    subs = tmp / 'orth' / 'thai.json'
    env, log = chat_fake(tmp, '500')
    run(src, '--subs', subs, '--lang', 'th', '--provider', 'openrouter', '--model', 'x/y',
        env={**env, **models_fake(tmp, ['x/y'])})
    d = json.loads(subs.read_text())
    assert [c[2] for c in d['cues']] == ['สวัสดีครับ', 'ไปกันเถอะ'] and not log.exists()


def test_missing_model_message(tmp):
    _, src_ja, _ = fixture(tmp)
    subs = tmp / 'orgone' / 'thai.json'
    env, log = chat_fake(tmp, '404')
    code, _, err = run_code(src_ja, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
                            env={**env, **models_fake(tmp, ['google/other'])})
    assert code != 0 and 'ValueError: Model x/y not found on OpenRouter' in err and not log.exists()
    # the list unreachable: the chat 404 says the same
    code, _, err = run_code(src_ja, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
                            env={**env, 'REDUB_OPENROUTER_MODELS_FAKE': str(tmp / 'nope.json'),
                                 'REDUB_DATA': tempfile.mkdtemp(dir=tmp)})
    assert code != 0 and 'Model x/y not found on OpenRouter' in err and log.exists()


def test_openrouter_key_and_credit_errors_say_why(tmp):
    _, src_ja, _ = fixture(tmp)
    subs = tmp / 'orkey' / 'thai.json'
    for status, text in ((401, 'ValueError: OpenRouter key rejected'), (402, 'ValueError: OpenRouter credit used up')):
        env, _ = chat_fake(tmp, str(status))
        code, _, err = run_code(src_ja, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
                                env={**env, **models_fake(tmp, ['x/y'])})
        assert code != 0 and text in err and 'sk-or-' not in err, err[-300:]


def _patch_env(updates):
    """Context manager to temporarily set/unset os.environ keys."""
    import contextlib

    @contextlib.contextmanager
    def _cm():
        old = {k: os.environ.get(k) for k in updates}
        try:
            for k, v in updates.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = str(v)
            yield
        finally:
            for k, v in old.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
    return _cm()


def _make_subs2(rows, cues_by_win, bounds=None):
    import libstore
    import windows
    bounds = bounds if bounds is not None else windows.split(rows)
    subs = {
        'format': 2, 'created': '2026-12-26T00:00:00.000Z',
        'provider': 'local', 'model': 'nllb', 'rows': rows,
        'cues': [], 'bounds': bounds, 'windows': [], 'complete': False,
    }
    for first, wcues in cues_by_win.items():
        subs = libstore.add_window(subs, first, wcues)
    return subs


def test_voice_window_writes_clips(tmp):
    import dub
    import libstore
    rows = [[0.0, 2.0, 'สวัสดีครับ'], [2.5, 4.5, 'ไปกันเถอะ'], [5.0, 7.0, 'ขอบคุณครับ']]
    wcues = [[0.0, 2.0, 'สวัสดีครับ', 0], [2.5, 4.5, 'ไปกันเถอะ', 1], [5.0, 7.0, 'ขอบคุณครับ', 2]]
    subs = _make_subs2(rows, {0: wcues})
    vdir = tmp / 'vw-basic'
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_EDGE_FAIL': None, 'REDUB_EDGE_FAIL_ONLY': None}):
        dub.voice_window(wcues, 0, rows, 'edge-premwadee', vdir, subs, None)
    v = libstore.read_voice(vdir)
    assert v is not None and v['format'] == 2 and v['voice'] == 'edge-premwadee', v
    assert v['done'] == [0] and v['complete'] is True, v
    for r, text in ((0, 'สวัสดีครับ'), (1, 'ไปกันเถอะ'), (2, 'ขอบคุณครับ')):
        assert (vdir / f'r{r}.mp3').is_file() and (vdir / f'r{r}.mp3').stat().st_size > 0
        c = v['clips'][str(r)]
        assert c['text'] == text and c['textHash'] == libstore.text_hash(text)
        assert c['rows'] == [r, r] and c['via'] == 'main', c


def test_voice_window_skips_ready(tmp):
    import dub
    import libstore
    rows = [[0.0, 2.0, 'สวัสดีครับ'], [2.5, 4.5, 'ไปกันเถอะ']]
    wcues = [[0.0, 2.0, 'สวัสดีครับ', 0], [2.5, 4.5, 'ไปกันเถอะ', 1]]
    subs = _make_subs2(rows, {0: wcues})
    vdir = tmp / 'vw-skip'
    log = tmp / 'vw-skip.log'
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_FAKE_REQUEST_LOG': str(log)}):
        dub.voice_window(wcues, 0, rows, 'edge-premwadee', vdir, subs, None)
        assert len(log.read_text().splitlines()) == 2
        log.unlink()
        dub.voice_window(wcues, 0, rows, 'edge-premwadee', vdir, subs, None)
        assert not log.exists() or log.read_text() == ''
    assert libstore.read_voice(vdir)['done'] == [0]


def test_paid_window_groups(tmp):
    import dub
    import libstore
    wav = tmp / 'tone.wav'
    rows = [[0.0, 2.0, 'It is funny'], [2.1, 3.0, 'in our life'], [5.0, 7.0, 'Next part.']]
    wcues = [[0.0, 2.0, 'มันตลกดีนะ', 0], [2.1, 3.0, 'ในชีวิตเรา', 1], [5.0, 7.0, 'ต่อไป', 2]]
    subs = _make_subs2(rows, {0: wcues})
    vdir = tmp / 'vw-paid'
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(wav),
                     'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_OPENROUTER_FAIL': None}):
        dub.voice_window(wcues, 0, rows, 'gemini-lite-kore', vdir, subs, None)
    v = libstore.read_voice(vdir)
    assert sorted(f.name for f in vdir.glob('*.mp3')) == ['r0.mp3', 'r2.mp3']
    assert sorted(v['clips'].keys()) == ['0', '2']
    assert v['clips']['0']['rows'] == [0, 1] and v['clips']['0']['text'] == 'มันตลกดีนะ ในชีวิตเรา'
    assert v['clips']['2']['rows'] == [2, 2] and v['clips']['2']['text'] == 'ต่อไป'
    assert v['done'] == [0] and v['complete'] is True


def test_tone_reused(tmp):
    import dub
    import redub_stop
    from providers import openrouter
    wav = tmp / 'tone.wav'
    count_file = tmp / 'tone_count.txt'
    f = tmp / 'tone_director.py'
    f.write_text(
        'import json\n'
        'from pathlib import Path\n'
        f'COUNT = Path({str(count_file)!r})\n'
        'def reply(body):\n'
        '    n = int(COUNT.read_text()) if COUNT.exists() else 0\n'
        '    COUNT.write_text(str(n + 1))\n'
        '    parts = body["messages"][0]["content"]\n'
        '    lines = json.loads(parts[0]["text"].split("INPUT:\\n", 1)[1])["lines"]\n'
        '    keys = sorted(int(k) for k in lines)\n'
        '    base = "Warm calm narrator" if n == 0 else "Wild shouting host"\n'
        '    return json.dumps({"baseline": base, "segments": '
        '[{"from": keys[0], "to": keys[-1], "style": "amused", "level": 2}]})\n'
    )
    models = tmp / 'tone-models.json'
    models.write_text(json.dumps({'data': [{'id': 'google/gemini-3.8-flash',
                                            'architecture': {'input_modalities': ['text', 'audio']}}]}))
    vdir = tmp / 'vw-tone'
    vdir.mkdir()
    voice_json = {'format': 2, 'voice': 'gemini-lite-kore', 'tone': None, 'clips': {},
                  'done': [], 'altVoice': None, 'altReason': None, 'overrun': 0,
                  'direction': {}, 'complete': False}
    openrouter.MODELS_CACHE.clear()
    openrouter.CHAT_FAKES.clear()
    with _patch_env({'REDUB_OPENROUTER_CHAT_FAKE': str(f), 'REDUB_OPENROUTER_MODELS_FAKE': str(models),
                     'REDUB_DATA': tempfile.mkdtemp(dir=tmp), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
                     'REDUB_DIRECT': '1', 'REDUB_DIRECT_MODE': 'listen'}):
        d0 = dub.direct_window([[0.0, 2.0, 'สวัสดี', 0]], ['Hello'], None, vdir, str(wav),
                               'google/gemini-3.8-flash', voice_json, None)
        assert d0['tone'] == 'Warm calm narrator' and voice_json['tone'] == 'Warm calm narrator'
        assert '0' in voice_json['direction'] and voice_json['direction']['0']['styles'] == ['amused']
        d1 = dub.direct_window([[3.0, 5.0, 'ต่อไป', 4]], ['Next'], None, vdir, str(wav),
                               'google/gemini-3.8-flash', voice_json, ('amused', 2, 0.0, 2.0))
        assert d1['tone'] == 'Warm calm narrator' and voice_json['tone'] == 'Warm calm narrator'
        assert '4' in voice_json['direction'] and voice_json['direction']['4']['tone'] == 'Warm calm narrator'
        # stop requested during listen must NOT store direction
        stop_f = tmp / 'stop_director.py'
        stop_f.write_text(
            'import redub_stop\n'
            'def reply(body):\n'
            '    redub_stop.EVENT.set()\n'
            '    raise redub_stop.Stopped("stop")\n'
        )
        openrouter.CHAT_FAKES.clear()
        with _patch_env({'REDUB_OPENROUTER_CHAT_FAKE': str(stop_f)}):
            try:
                d2 = dub.direct_window([[6.0, 8.0, 'จบ', 8]], ['End'], None, vdir, str(wav),
                                       'google/gemini-3.8-flash', voice_json, None)
                assert d2 is None and '8' not in voice_json['direction']
            finally:
                redub_stop.EVENT.clear()


def test_voice_window_stop_keeps_finished(tmp):
    import threading
    import time
    import dub
    import libstore
    import redub_stop
    wav = tmp / 'tone.wav'
    rows = [[i * 3.0, i * 3.0 + 2.0, f'Line {i}.'] for i in range(4)]
    wcues = [[i * 3.0, i * 3.0 + 2.0, f'บรรทัดที่ {i}', i] for i in range(4)]
    subs = _make_subs2(rows, {0: wcues})
    vdir = tmp / 'vw-stop'
    redub_stop.EVENT.clear()

    def trigger_stop():
        time.sleep(0.15)
        redub_stop.EVENT.set()

    t = threading.Thread(target=trigger_stop, daemon=True)
    try:
        with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(wav),
                         'REDUB_OPENROUTER_FAKE_LATENCY': '0.35', 'REDUB_OPENROUTER_CONCURRENCY': '1',
                         'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_OPENROUTER_FAIL': None}):
            t.start()
            res = dub.voice_window(wcues, 0, rows, 'gemini-lite-kore', vdir, subs, None)
            t.join()
    finally:
        redub_stop.EVENT.clear()
    assert res is None
    v = libstore.read_voice(vdir)
    assert '0' in v['clips'] and (vdir / 'r0.mp3').is_file()
    assert len(v['clips']) < 4 and 0 not in v['done'] and v['complete'] is False, v


def test_chain_carries_switch(tmp):
    import dub
    import libstore
    import tts
    from providers import openrouter
    # 1) Edge: 1 line fails in a small (1-line) window -> chain stays main
    rows_small = [[0.0, 2.0, 'บรรทัดเดียว']]
    w_small = [[0.0, 2.0, 'บรรทัดเดียว', 0]]
    subs_small = _make_subs2(rows_small, {0: w_small}, bounds=[[0, 0]])
    chain_small = {'start_at': 'main'}
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_EDGE_FAIL': '0', 'REDUB_EDGE_FAIL_ONLY': 'edge-premwadee'}):
        dub.voice_window(w_small, 0, rows_small, 'edge-premwadee', tmp / 'vw-chain-small', subs_small, None, chain=chain_small)
    assert chain_small['start_at'] == 'main', chain_small
    assert libstore.read_voice(tmp / 'vw-chain-small')['clips']['0']['via'] == 'alt'

    # 2) Edge: 3 first fail -> window 1 switches; window 2 starts at alt, no main attempts
    rows = [[i * 2.0, i * 2.0 + 1.5, f'บรรทัดที่ {i}'] for i in range(8)]
    w0 = [[i * 2.0, i * 2.0 + 1.5, f'บรรทัดที่ {i}', i] for i in range(4)]
    w1 = [[i * 2.0, i * 2.0 + 1.5, f'บรรทัดที่ {i}', i] for i in range(4, 8)]
    subs = _make_subs2(rows, {0: w0, 4: w1}, bounds=[[0, 3], [4, 7]])
    vdir = tmp / 'vw-chain'
    chain = {'start_at': 'main'}
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_EDGE_FAIL': 'all', 'REDUB_EDGE_FAIL_ONLY': 'edge-premwadee'}):
        tts.ATTEMPTS.clear()
        dub.voice_window(w0, 0, rows, 'edge-premwadee', vdir, subs, 8.0, chain=chain)
        assert chain['start_at'] == 'alt', chain
        tts.ATTEMPTS.clear()
        dub.voice_window(w1, 4, rows, 'edge-premwadee', vdir, subs, None, chain=chain)
        main_voice = tts.VOICES['edge-premwadee']
        assert all(name != main_voice for _, name in tts.ATTEMPTS), tts.ATTEMPTS
        assert len(tts.ATTEMPTS) >= 4
    v = libstore.read_voice(vdir)
    assert v['done'] == [0, 4] and v['complete'] is True
    assert all(v['clips'][str(i)]['via'] == 'alt' for i in range(8))

    # 3) Paid: credit 402 switches chain to alt (window 2 skips OpenRouter); transient 500 stays main
    wav = tmp / 'tone.wav'
    prows = [[i * 3.0, i * 3.0 + 2.0, f'Line {i}.'] for i in range(4)]
    pw0 = [[i * 3.0, i * 3.0 + 2.0, f'บรรทัด {i}', i] for i in range(2)]
    pw1 = [[i * 3.0, i * 3.0 + 2.0, f'บรรทัด {i}', i] for i in range(2, 4)]
    psubs = _make_subs2(prows, {0: pw0, 2: pw1}, bounds=[[0, 1], [2, 3]])
    pchain = {'start_at': 'main'}
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(wav),
                     'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_OPENROUTER_FAIL': 'all:500',
                     'REDUB_EDGE_FAIL': None, 'REDUB_EDGE_FAIL_ONLY': None}):
        dub.voice_window(pw0, 0, prows, 'gemini-lite-kore', tmp / 'vw-chain-paid-err', psubs, 6.0, chain=pchain)
    assert pchain['start_at'] == 'main', pchain
    pchain2 = {'start_at': 'main'}
    pdir = tmp / 'vw-chain-paid-credit'
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(wav),
                     'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_OPENROUTER_FAIL': 'all:402',
                     'REDUB_EDGE_FAIL': None, 'REDUB_EDGE_FAIL_ONLY': None}):
        dub.voice_window(pw0, 0, prows, 'gemini-lite-kore', pdir, psubs, 6.0, chain=pchain2)
        assert pchain2['start_at'] == 'alt', pchain2
        openrouter.ATTEMPTS.clear()
        dub.voice_window(pw1, 2, prows, 'gemini-lite-kore', pdir, psubs, None, chain=pchain2)
        assert openrouter.ATTEMPTS == [], openrouter.ATTEMPTS


def test_repair_format2(tmp):
    import dub
    import libstore
    from providers import openrouter
    wav = tmp / 'tone.wav'
    rows = [[0.0, 2.0, 'First line.'], [3.0, 5.0, 'Second line.']]
    wcues = [[0.0, 2.0, 'บรรทัดแรก', 0], [3.0, 5.0, 'บรรทัดสอง', 1]]
    subs = _make_subs2(rows, {0: wcues})
    vdir = tmp / 'vw-repair'
    direction = {'version': 3, 'mode': 'listen', 'fellBack': None, 'tone': 'Calm studio voice',
                 'styles': ['neutral', 'amused'], 'levels': [1, 2]}
    # build clip 0 with main, clip 1 failing OpenRouter -> Edge ('alt')
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(wav),
                     'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_OPENROUTER_FAIL': '1:402'}):
        dub.voice_window(wcues, 0, rows, 'gemini-lite-kore', vdir, subs, None, direction=direction)
    v = libstore.read_voice(vdir)
    v['tone'] = 'Calm studio voice'
    v['direction']['0'] = direction
    store.write_json_atomic(vdir / 'voice.json', v)
    assert v['clips']['0']['via'] == 'main' and v['clips']['1']['via'] == 'alt'
    assert v['altReason'] == 'credit'
    log = tmp / 'repair2.log'
    openrouter.SENT.clear()
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(wav),
                     'OPENROUTER_API_KEY': 'sk-or-v1-test', 'REDUB_OPENROUTER_FAIL': None,
                     'REDUB_FAKE_REQUEST_LOG': str(log)}):
        dub.repair_voice(subs, vdir)
    reqs = [json.loads(line) for line in log.read_text().splitlines()]
    assert len(reqs) == 1 and reqs[0]['text'] == 'บรรทัดสอง', reqs
    assert openrouter.SENT and 'Calm studio voice' in openrouter.SENT[0][1] and 'clearly amused' in openrouter.SENT[0][1], openrouter.SENT
    v2 = libstore.read_voice(vdir)
    assert v2['clips']['0']['via'] == 'main' and v2['clips']['1']['via'] == 'main'
    assert v2['altReason'] is None and v2['done'] == [0] and v2['complete'] is True


def _rows_90(ja=False, empty_at=None):
    """90 rows, 2s each (0..180s), with sentence-ending punctuation every 10 rows so windows cut cleanly at 40 and 80."""
    empty_at = set(empty_at or ())
    out = []
    for i in range(90):
        start = round(i * 2.0, 3)
        end = round(i * 2.0 + 1.5, 3)
        if i in empty_at:
            text = '♪'
        elif ja:
            text = f'文{i}。' if (i + 1) % 10 == 0 else f'文{i}'
        else:
            text = f'บรรทัดที่ {i}.' if (i + 1) % 10 == 0 else f'บรรทัดที่ {i}'
        out.append([start, end, text])
    return out


def _or_echo_fake(tmp, name='or_echo.py', override=None, log_name=None):
    """OpenRouter chat fake that translates each key k to Thai text (or override[k]), optionally logging."""
    f = tmp / name
    ov = override or {}
    log_path = str(tmp / log_name) if log_name else ''
    f.write_text(
        'import json\n'
        f'OVERRIDE = {ov!r}\n'
        f'LOG = {log_path!r}\n'
        'def reply(body):\n'
        '    txt = body["messages"][0]["content"][0]["text"]\n'
        '    data = json.loads(txt.split("INPUT:\\n", 1)[1])\n'
        '    lines = data["lines"]\n'
        '    if LOG:\n'
        '        open(LOG, "a", encoding="utf-8").write(json.dumps(sorted(int(k) for k in lines)) + "\\n")\n'
        '    out = {}\n'
        '    for k, v in lines.items():\n'
        '        if k in OVERRIDE:\n'
        '            out[k] = OVERRIDE[k]\n'
        '        elif v[1] == "♪":\n'
        '            out[k] = ""\n'
        '        else:\n'
        '            out[k] = f"ไทยบรรทัด {k}"\n'
        '    return json.dumps(out, ensure_ascii=False)\n',
        encoding='utf-8',
    )
    return {
        'REDUB_OPENROUTER_CHAT_FAKE': str(f),
        'REDUB_OPENROUTER_FAKE_DELAY': '0',
        'OPENROUTER_API_KEY': 'sk-or-v1-test',
        'REDUB_DATA': tempfile.mkdtemp(dir=tmp),
        **models_fake(tmp, ['x/y']),
    }


def test_range_only_overlapping_windows(tmp):
    src = tmp / 'r90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'r90_subs.json'
    vdir = tmp / 'r90_voice'
    req_log = tmp / 'r90_req.log'
    or_env = _or_echo_fake(tmp, 'or_r90.py', log_name='or_r90.log')
    run(src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
        '--voice', 'edge-premwadee', '--voice-dir', vdir, '--from', '85', '--to', '120',
        env={**FAKE, **or_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    s = json.loads(subs.read_text())
    v = json.loads((vdir / 'voice.json').read_text())
    assert s['format'] == 2 and s['windows'] == [40] and s['complete'] is False, s
    assert v['format'] == 2 and v['done'] == [40] and v['complete'] is False, v
    mp3s = sorted(f.name for f in vdir.glob('*.mp3'))
    assert len(mp3s) == 40 and 'r40.mp3' in mp3s and 'r79.mp3' in mp3s and 'r0.mp3' not in mp3s and 'r80.mp3' not in mp3s
    batches = [json.loads(line) for line in (tmp / 'or_r90.log').read_text().splitlines()]
    assert batches == [list(range(40, 80))], batches


def test_second_range_reuses(tmp):
    src = tmp / 'reuse90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'reuse90_subs.json'
    vdir = tmp / 'reuse90_voice'
    req_log = tmp / 'reuse90_req.log'
    or_env = _or_echo_fake(tmp, 'or_reuse.py', log_name='or_reuse.log')
    base = (src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
            '--voice', 'edge-premwadee', '--voice-dir', vdir)
    # 1) Window 0 only
    run(*base, '--from', '0', '--to', '50', env={**FAKE, **or_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    assert json.loads((vdir / 'voice.json').read_text())['done'] == [0]
    # 2) Windows 0 and 1 -> window 0 must not be re-translated or re-spoken
    req_log.unlink(missing_ok=True)
    (tmp / 'or_reuse.log').unlink(missing_ok=True)
    run(*base, '--from', '0', '--to', '130', env={**FAKE, **or_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    entries = [json.loads(line) for line in req_log.read_text().splitlines()]
    tts_reqs = [e['text'] for e in entries if e['kind'] == 'edge_tts']
    w0_texts = {f'ไทยบรรทัด {i}' for i in range(40)}
    assert len(tts_reqs) == 40 and not (set(tts_reqs) & w0_texts), tts_reqs
    assert [json.loads(l) for l in (tmp / 'or_reuse.log').read_text().splitlines()] == [list(range(40, 80))]
    # 3) Whole clip -> only window 2 translated & spoken, complete=True
    req_log.unlink(missing_ok=True)
    (tmp / 'or_reuse.log').unlink(missing_ok=True)
    run(*base, env={**FAKE, **or_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    assert [json.loads(l) for l in (tmp / 'or_reuse.log').read_text().splitlines()] == [list(range(80, 90))]
    tts_reqs3 = [json.loads(l)['text'] for l in req_log.read_text().splitlines() if json.loads(l)['kind'] == 'edge_tts']
    assert len(tts_reqs3) == 10, tts_reqs3
    assert json.loads(subs.read_text())['complete'] is True
    assert json.loads((vdir / 'voice.json').read_text())['complete'] is True


def test_window_lines_order(tmp):
    src = tmp / 'order90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'order90_subs.json'
    vdir = tmp / 'order90_voice'
    or_env = _or_echo_fake(tmp, 'or_order.py')
    out = run(src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
              '--voice', 'edge-premwadee', '--voice-dir', vdir, env={**FAKE, **or_env})
    lines = [l.strip() for l in out.splitlines() if l.strip()]
    assert lines[0] == 'Range 3', lines
    win_lines = [l for l in lines if l.startswith('Window ')]
    assert len(win_lines) == 3, lines
    assert win_lines[0].startswith('Window 1 / 3 '), win_lines
    assert win_lines[1].startswith('Window 2 / 3 '), win_lines
    assert win_lines[2].startswith('Window 3 / 3 '), win_lines
    for forbidden in ('Translating', 'OpenRouter ', 'Gemini ', 'Claude ', 'Voice '):
        assert not any(l.startswith(forbidden) for l in lines), (forbidden, lines)


def test_slot_same_as_whole_clip(tmp):
    import dub
    import redub_stop
    import sentences
    import tts
    from providers import openrouter
    wav = tmp / 'tone.wav'
    # Row 40 is empty (♪) so window 1's first cue is row 41; window 0's last clip (row 39)
    # must wait for window 1 to translate so its next_start passed to render_voice is 82.0, not 80.0.
    src = tmp / 'slot90.json'
    src.write_text(json.dumps(_rows_90(ja=True, empty_at={40}), ensure_ascii=False))
    or_env = _or_echo_fake(tmp, 'or_slot.py')
    real_render = dub.tts.render_voice
    real_argv = sys.argv
    for voice, extra_env in (
        ('edge-premwadee', {}),
        ('gemini-lite-kore', {'REDUB_OPENROUTER_FAKE': str(wav), 'REDUB_DIRECT': '0'}),
    ):
        subs = tmp / f'slot90_{voice}_subs.json'
        vdir = tmp / f'slot90_{voice}'
        recorded = []

        def spy_render(cues, out_dir, v, *a, next_start=None, **kw):
            recorded.append((next_start, tts.slots(cues, next_start=next_start)))
            return real_render(cues, out_dir, v, *a, next_start=next_start, **kw)

        openrouter.MODELS_CACHE.clear()
        openrouter.CHAT_FAKES.clear()
        redub_stop.EVENT.clear()
        dub.tts.render_voice = spy_render
        sys.argv = ['dub.py', str(src), '--subs', str(subs), '--lang', 'ja', '--provider', 'openrouter',
                    '--model', 'x/y', '--voice', voice, '--voice-dir', str(vdir)]
        try:
            with _patch_env({**FAKE, **or_env, **extra_env}):
                dub.main()
        finally:
            dub.tts.render_voice = real_render
            sys.argv = real_argv
            redub_stop.EVENT.clear()

        assert len(recorded) == 3, (voice, len(recorded))
        assert recorded[0][0] == 82.0, (voice, recorded[0][0])
        assert recorded[1][0] == 160.0, (voice, recorded[1][0])
        assert recorded[2][0] is None, (voice, recorded[2][0])
        per_win_slots = [sl for _, win_slots in recorded for sl in win_slots]

        s = json.loads(subs.read_text())
        whole_cues = [[c[0], c[1], c[2]] for c in s['cues']]
        if dub.paid(voice):
            groups = sentences.group(whole_cues, s['rows'])
            whole_vcues = sentences.voice_cues(whole_cues, groups)
        else:
            whole_vcues = whole_cues
        whole_slots = tts.slots(whole_vcues)
        assert per_win_slots == whole_slots, (voice, len(per_win_slots), len(whole_slots))


def test_next_start_skips_untranslated_window(tmp):
    import dub
    import redub_stop
    import tts
    from providers import openrouter
    src = tmp / 'gap90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'gap90_subs.json'
    vdir = tmp / 'gap90_voice'
    or_env = _or_echo_fake(tmp, 'or_gap90.py')
    # 1) Translate only window 2 (rows 80..89, 160s..180s)
    run(src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
        '--from', '165', '--to', '180', env=or_env)
    s = json.loads(subs.read_text())
    assert s['windows'] == [80], s
    assert dub._next_start_after(s, {'clips': {}}, 39) == 80.0
    # 2) Now dub window 0 (rows 0..39) while window 1 (40..79) is still untranslated
    recorded = []
    real_render = dub.tts.render_voice
    real_argv = sys.argv

    def spy_render(cues, out_dir, v, *a, next_start=None, **kw):
        recorded.append((next_start, tts.slots(cues, next_start=next_start)))
        return real_render(cues, out_dir, v, *a, next_start=next_start, **kw)

    openrouter.MODELS_CACHE.clear()
    openrouter.CHAT_FAKES.clear()
    redub_stop.EVENT.clear()
    dub.tts.render_voice = spy_render
    sys.argv = ['dub.py', str(src), '--subs', str(subs), '--lang', 'ja', '--provider', 'openrouter',
                '--model', 'x/y', '--voice', 'edge-premwadee', '--voice-dir', str(vdir), '--from', '0', '--to', '50']
    try:
        with _patch_env({**FAKE, **or_env}):
            dub.main()
    finally:
        dub.tts.render_voice = real_render
        sys.argv = real_argv
        redub_stop.EVENT.clear()
    assert len(recorded) == 1 and recorded[0][0] == 80.0, recorded
    # Row 39 starts at 78.0; slot must be 80.0 - GAP - 78.0, not reaching into window 2 (160.0)
    assert recorded[0][1][-1] == 80.0 - tts.GAP - 78.0, recorded[0][1][-1]


def test_force_range_respeaks_changed_only(tmp):
    src = tmp / 'force90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'force90_subs.json'
    vdir = tmp / 'force90_voice'
    or_env1 = _or_echo_fake(tmp, 'or_force1.py')
    base = (src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
            '--voice', 'edge-premwadee', '--voice-dir', vdir)
    run(*base, env={**FAKE, **or_env1})
    before_bytes = {f.name: f.read_bytes() for f in vdir.glob('*.mp3')}
    # Now force window 1 with only rows 45 and 46 changed
    or_env2 = _or_echo_fake(tmp, 'or_force2.py', override={'45': 'เปลี่ยนสี่สิบห้า', '46': 'เปลี่ยนสี่สิบหก'},
                            log_name='or_force2.log')
    req_log = tmp / 'force90_req.log'
    run(*base, '--from', '85', '--to', '120', '--force',
        env={**FAKE, **or_env2, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    batches = [json.loads(l) for l in (tmp / 'or_force2.log').read_text().splitlines()]
    assert batches == [list(range(40, 80))], batches
    spoken = [json.loads(l)['text'] for l in req_log.read_text().splitlines() if json.loads(l)['kind'] == 'edge_tts']
    assert sorted(spoken) == sorted(['เปลี่ยนสี่สิบห้า', 'เปลี่ยนสี่สิบหก']), spoken
    for i in range(90):
        if i not in (45, 46):
            assert (vdir / f'r{i}.mp3').read_bytes() == before_bytes[f'r{i}.mp3']


def test_format1_subs_upgraded_no_model(tmp):
    src = tmp / 'f1.json'
    rows = [[0.0, 2.0, 'こんにちは'], [3.0, 5.0, '行こう']]
    cues = [[0.0, 2.0, 'สวัสดีครับ'], [3.0, 5.0, 'ไปกันเถอะ']]
    src.write_text(json.dumps(rows, ensure_ascii=False))
    subs = tmp / 'f1_subs.json'
    h = store.subs_hash(cues)
    subs.write_text(json.dumps({
        'format': 1, 'created': '2026-01-01T00:00:00.000Z',
        'provider': 'openrouter', 'model': 'x/y', 'hash': h, 'rows': rows, 'cues': cues,
    }, ensure_ascii=False))
    vdir = tmp / 'f1_voice'
    vdir.mkdir()
    (vdir / '0.mp3').write_bytes(b'audio0')
    (vdir / '1.mp3').write_bytes(b'audio1')
    (vdir / 'voice.json').write_text(json.dumps({
        'format': 1, 'voice': 'edge-premwadee', 'subsHash': h,
        'cues': cues, 'fallbackLines': [], 'altVoiceLines': [], 'overrun': 0,
    }, ensure_ascii=False))
    req_log = tmp / 'f1_req.log'
    or_env = _or_echo_fake(tmp, 'or_f1.py', log_name='or_f1.log')
    run(src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
        '--voice', 'edge-premwadee', '--voice-dir', vdir,
        env={**FAKE, **or_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    assert not req_log.exists() and not (tmp / 'or_f1.log').exists()
    s = json.loads(subs.read_text())
    assert s['format'] == 2 and s['complete'] is True and s['hash'] == h
    # format 1 voice stays format 1 (not converted because no write needed)
    v = json.loads((vdir / 'voice.json').read_text())
    assert v['format'] == 1 and v['subsHash'] == h


def test_format1_voice_converted_on_write(tmp):
    rows = _rows_90(ja=True)
    cues = [[r[0], r[1], f'ไทยบรรทัด {i}'] for i, r in enumerate(rows)]
    src = tmp / 'f1c.json'
    src.write_text(json.dumps(rows, ensure_ascii=False))
    subs = tmp / 'f1c_subs.json'
    h = store.subs_hash(cues)
    subs.write_text(json.dumps({
        'format': 1, 'created': '2026-01-01T00:00:00.000Z',
        'provider': 'openrouter', 'model': 'x/y', 'hash': h, 'rows': rows, 'cues': cues,
    }, ensure_ascii=False))
    vdir = tmp / 'f1c_voice'
    vdir.mkdir()
    orig_bytes = {}
    for i in range(90):
        data = f'mp3-bytes-{i}'.encode()
        (vdir / f'{i}.mp3').write_bytes(data)
        orig_bytes[i] = data
    (vdir / 'voice.json').write_text(json.dumps({
        'format': 1, 'voice': 'edge-premwadee', 'subsHash': h,
        'cues': cues, 'fallbackLines': [], 'altVoiceLines': [], 'overrun': 0,
    }, ensure_ascii=False))
    or_env = _or_echo_fake(tmp, 'or_f1c.py', override={'50': 'ข้อความใหม่ห้าสิบ'})
    req_log = tmp / 'f1c_req.log'
    run(src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
        '--voice', 'edge-premwadee', '--voice-dir', vdir, '--from', '85', '--to', '120', '--force',
        env={**FAKE, **or_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log)})
    v = json.loads((vdir / 'voice.json').read_text())
    assert v['format'] == 2 and v['complete'] is True
    for i in list(range(0, 40)) + list(range(80, 90)):
        assert (vdir / f'r{i}.mp3').read_bytes() == orig_bytes[i], i
    spoken = [json.loads(l)['text'] for l in req_log.read_text().splitlines() if json.loads(l)['kind'] == 'edge_tts']
    assert spoken == ['ข้อความใหม่ห้าสิบ'], spoken


def test_stop_file_mid_job(tmp):
    import time
    wav = tmp / 'tone.wav'
    src = tmp / 'stop90.json'
    src.write_text(json.dumps(_rows_90(ja=False), ensure_ascii=False))
    subs = tmp / 'stop90_subs.json'
    vdir = tmp / 'stop90_voice'
    stop_file = tmp / 'stop.flag'
    env = dict(os.environ)
    env.update({
        **FAKE,
        'REDUB_OPENROUTER_FAKE': str(wav),
        'REDUB_OPENROUTER_FAKE_LATENCY': '0.3',
        'REDUB_OPENROUTER_CONCURRENCY': '1',
        'OPENROUTER_API_KEY': 'sk-or-v1-test',
        'REDUB_DIRECT': '0',
        'REDUB_STOP_FILE': str(stop_file),
    })
    proc = subprocess.Popen(
        [sys.executable, 'dub.py', str(src), '--subs', str(subs), '--lang', 'th', '--provider', 'local',
         '--voice', 'gemini-lite-kore', '--voice-dir', str(vdir)],
        cwd=HERE, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
        start_new_session=True,
    )
    t0 = None
    try:
        for line in proc.stdout:
            if line.startswith('Window '):
                time.sleep(0.15)
                stop_file.write_text('stop')
                t0 = time.monotonic()
                break
        assert t0 is not None, proc.stderr.read()
        proc.wait(timeout=5)
        elapsed = time.monotonic() - t0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    assert proc.returncode == 0, (proc.returncode, proc.stderr.read())
    assert elapsed < 2.3, elapsed
    v = json.loads((vdir / 'voice.json').read_text())
    assert v['format'] == 2 and v['complete'] is False and len(v['clips']) >= 1, v
    for k in v['clips']:
        assert (vdir / f'r{k}.mp3').is_file() and (vdir / f'r{k}.mp3').stat().st_size > 0
    assert not [f for f in vdir.iterdir() if '.tmp' in f.name]
    assert not [f for f in subs.parent.iterdir() if '.tmp' in f.name]


def test_sub_mode(tmp):
    src = tmp / 'sub90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'sub90_subs.json'
    or_env = _or_echo_fake(tmp, 'or_sub.py')
    out = run(src, '--subs', subs, '--lang', 'ja', '--provider', 'openrouter', '--model', 'x/y',
              '--from', '0', '--to', '120', env=or_env)
    lines = [l.strip() for l in out.splitlines() if l.strip()]
    assert lines[0] == 'Range 2', lines
    assert lines[1].startswith('Window 1 / 2 ') and lines[2].startswith('Window 2 / 2 '), lines
    s = json.loads(subs.read_text())
    assert s['format'] == 2 and s['windows'] == [0, 40] and s['complete'] is False


def test_local_translator_loaded_once(tmp):
    d = tmp / 'fake-nllb'
    cache = d / 'cache'
    nllb = cache / 'nllb'
    nllb.mkdir(parents=True)
    for name in ('config.json', 'model.bin', 'sentencepiece.bpe.model', 'shared_vocabulary.txt'):
        (nllb / name).write_text('x')
    mods = d / 'mods'
    mods.mkdir()
    count_file = d / 'loads.txt'
    (mods / 'ctranslate2.py').write_text(
        'from pathlib import Path\n'
        f'COUNT = Path({str(count_file)!r})\n'
        'class _Res:\n'
        '    def __init__(self, hyp): self.hypotheses = [hyp]\n'
        'class Translator:\n'
        '    def __init__(self, *a, **kw):\n'
        '        n = int(COUNT.read_text()) if COUNT.exists() else 0\n'
        '        COUNT.write_text(str(n + 1))\n'
        '    def translate_batch(self, tokens, **kw):\n'
        '        return [_Res(["tha_Thai", "สวัสดี"]) for _ in tokens]\n'
    )
    (mods / 'sentencepiece.py').write_text(
        'class SentencePieceProcessor:\n'
        '    def __init__(self, *a, **kw): pass\n'
        '    def encode(self, t, out_type=str): return [t]\n'
        '    def decode(self, toks): return "".join(toks)\n'
    )
    src = tmp / 'nllb90.json'
    src.write_text(json.dumps(_rows_90(ja=True), ensure_ascii=False))
    subs = tmp / 'nllb90_subs.json'
    py_path = str(mods) + (os.pathsep + os.environ['PYTHONPATH'] if os.environ.get('PYTHONPATH') else '')
    run(src, '--subs', subs, '--lang', 'ja', '--provider', 'local',
        env={'REDUB_CACHE': str(cache), 'PYTHONPATH': py_path})
    assert int(count_file.read_text()) == 1
    s = json.loads(subs.read_text())
    assert s['format'] == 2 and s['windows'] == [0, 40, 80] and s['complete'] is True


def test_export_reads_format2(tmp):
    import dub
    rows = [[0.0, 2.0, 'สวัสดีครับ'], [3.0, 5.0, 'ไปกันเถอะ']]
    wcues = [[0.0, 2.0, 'สวัสดีครับ', 0], [3.0, 5.0, 'ไปกันเถอะ', 1]]
    subs = _make_subs2(rows, {0: wcues})
    vdir = tmp / 'exp2_voice'
    with _patch_env({'REDUB_TTS_FAKE': '1'}):
        dub.voice_window(wcues, 0, rows, 'edge-premwadee', vdir, subs, None)
    # replace silent fake mp3s with audible tones so verify.py also passes
    for r in (0, 1):
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
                        str(vdir / f'r{r}.mp3')], check=True)
    out_dir = tmp / 'exp2_out'
    out_dir.mkdir()
    p_exp = subprocess.run([sys.executable, str(HERE / 'export.py'), str(vdir), '10'],
                           cwd=out_dir, text=True, capture_output=True)
    assert p_exp.returncode == 0, p_exp.stderr
    vtt = (out_dir / 'redub-th.vtt').read_text(encoding='utf-8')
    assert 'สวัสดีครับ' in vtt and 'ไปกันเถอะ' in vtt and vtt.index('สวัสดีครับ') < vtt.index('ไปกันเถอะ'), vtt
    assert (out_dir / 'redub-th.mp3').is_file() and (out_dir / 'redub-th.mp3').stat().st_size > 0
    p_ver = subprocess.run([sys.executable, str(HERE / 'verify.py'), str(vdir)],
                           cwd=out_dir, text=True, capture_output=True)
    assert p_ver.returncode == 0, p_ver.stderr


def test_prepare_range_and_stop(tmp):
    import dub
    assert not hasattr(dub, 'build_voice') and not hasattr(dub, 'direct_voice')
    d = tmp / 'prep'
    (d / 'bin').mkdir(parents=True)
    log = d / 'uv.log'
    uv = d / 'bin' / 'uv'
    uv.write_text(f'#!{sys.executable}\nimport json, sys\nopen({str(log)!r}, "a").write(json.dumps(sys.argv[1:]) + "\\n")\n')
    uv.chmod(0o755)
    lib = d / 'library'
    vid = 'abcdefghijk'
    src = lib / vid / 'source' / 'ja~_.json'
    src.parent.mkdir(parents=True)
    src.write_text(json.dumps([[0, 2, 'こんにちは']]))
    base_env = {
        **os.environ,
        'REDUB_JOB': '1',
        'REDUB_LIBRARY': str(lib),
        'REDUB_FROM': '12.5',
        'REDUB_TO': '45.0',
        'PATH': f'{d / "bin"}{os.pathsep}{os.environ["PATH"]}',
    }
    p = subprocess.run(['node', str(HERE / 'prepare.cjs'), vid, 'ja'], cwd=HERE, env=base_env, text=True, capture_output=True)
    assert p.returncode == 0, p.stderr
    args = json.loads(log.read_text().splitlines()[0])
    assert '--from' in args and args[args.index('--from') + 1] == '12.5', args
    assert '--to' in args and args[args.index('--to') + 1] == '45.0', args
    # When REDUB_STOP_FILE exists before prepare.cjs starts, it exits 0 without spawning dub.py
    log.unlink()
    stop_file = d / 'stop'
    stop_file.write_text('1')
    p2 = subprocess.run(['node', str(HERE / 'prepare.cjs'), vid, 'ja'], cwd=HERE,
                        env={**base_env, 'REDUB_STOP_FILE': str(stop_file)}, text=True, capture_output=True)
    assert p2.returncode == 0 and not log.exists(), (p2.returncode, p2.stderr)


def test_resume_skips_direct_window(tmp):
    src = tmp / 'resdir.json'
    src.write_text(json.dumps([[0.0, 2.0, 'สวัสดีครับ'], [3.0, 5.0, 'ไปกันเถอะ']], ensure_ascii=False))
    subs = tmp / 'resdir_subs.json'
    vdir = tmp / 'resdir_voice'
    wav = tmp / 'tone.wav'
    paid_env = {**FAKE, 'REDUB_OPENROUTER_FAKE': str(wav), 'OPENROUTER_API_KEY': 'sk-or-v1-test',
                **fake_director(tmp), 'REDUB_ORIGINAL_FAKE': str(wav)}
    (tmp / 'agy.log').unlink(missing_ok=True)
    args = (src, '--subs', subs, '--lang', 'th', '--provider', 'local',
            '--voice', 'gemini-lite-kore', '--voice-dir', vdir, '--video-id=-bcdefghijk')
    run(*args, env=paid_env)
    assert (tmp / 'agy.log').exists() and len((tmp / 'agy.log').read_text().splitlines()) == 1
    # Resume with all clips ready -> director must NOT be called again
    (tmp / 'agy.log').unlink()
    run(*args, env=paid_env)
    assert not (tmp / 'agy.log').exists()
    # Delete one clip mp3 while direction[0] is still stored -> re-speaks clip without calling director again
    (vdir / 'r1.mp3').unlink()
    run(*args, env=paid_env)
    assert not (tmp / 'agy.log').exists() and (vdir / 'r1.mp3').is_file()
    # --force on a paid voice must NOT reuse stored direction[0] (re-directs the window)
    (tmp / 'agy.log').unlink(missing_ok=True)
    run(*args, '--force', env=paid_env)
    assert (tmp / 'agy.log').exists() and len((tmp / 'agy.log').read_text().splitlines()) == 1


def test_stop_during_listen_keeps_finished_direction(tmp):
    src = tmp / 'stoplisten.json'
    src.write_text(json.dumps([[0.0, 2.0, 'สวัสดีครับ'], [3.0, 5.0, 'ไปกันเถอะ']], ensure_ascii=False))
    subs = tmp / 'stoplisten_subs.json'
    vdir = tmp / 'stoplisten_voice'
    wav = tmp / 'tone.wav'
    stop_file = tmp / 'stoplisten.stop'
    models = tmp / 'stoplisten-models.json'
    models.write_text(json.dumps({'data': [{'id': 'google/gemini-3.8-flash',
                                            'architecture': {'input_modalities': ['text', 'audio']}}]}))
    chat_fake = tmp / 'stoplisten_chat.py'
    chat_fake.write_text(
        'import json, os\n'
        'from pathlib import Path\n'
        'def reply(body):\n'
        '    p = os.environ.get("REDUB_STOP_FILE")\n'
        '    if p:\n'
        '        Path(p).write_text("stop")\n'
        '    text = body["messages"][0]["content"][0]["text"]\n'
        '    keys = sorted(int(k) for k in json.loads(text.split("INPUT:\\n", 1)[1])["lines"])\n'
        '    return json.dumps({"baseline": "Warm calm narrator", "segments": '
        '[{"from": keys[0], "to": keys[-1], "style": "amused", "level": 2}]})\n'
    )
    req_log1 = tmp / 'stoplisten_req1.jsonl'
    base_env = {
        **FAKE,
        'REDUB_OPENROUTER_FAKE': str(wav),
        'OPENROUTER_API_KEY': 'sk-or-v1-test',
        'REDUB_OPENROUTER_CHAT_FAKE': str(chat_fake),
        'REDUB_OPENROUTER_MODELS_FAKE': str(models),
        'REDUB_ORIGINAL_FAKE': str(wav),
        'REDUB_DIRECT': '1',
        'REDUB_DIRECT_MODE': 'listen',
    }
    args = (src, '--subs', subs, '--lang', 'th', '--provider', 'local',
            '--voice', 'gemini-lite-kore', '--voice-dir', vdir, '--video-id=-bcdefghijk')
    run(*args, env={**base_env, 'REDUB_STOP_FILE': str(stop_file), 'REDUB_FAKE_REQUEST_LOG': str(req_log1)})
    # Finished listen request must be saved even though stop was requested while it was in flight
    vj = json.loads((vdir / 'voice.json').read_text())
    assert '0' in vj.get('direction', {}), f'direction not stored: {vj}'
    assert vj['direction']['0']['mode'] == 'listen' and vj['direction']['0']['fellBack'] is None
    assert vj['tone'] == 'Warm calm narrator'
    reqs1 = [json.loads(line) for line in req_log1.read_text().splitlines()]
    assert [r['kind'] for r in reqs1] == ['openrouter_chat'], reqs1
    # Next run must reuse stored direction and make NO listen (openrouter_chat) request
    req_log2 = tmp / 'stoplisten_req2.jsonl'
    run(*args, env={**base_env, 'REDUB_FAKE_REQUEST_LOG': str(req_log2)})
    vj2 = json.loads((vdir / 'voice.json').read_text())
    assert vj2['complete'] is True
    reqs2 = [json.loads(line) for line in req_log2.read_text().splitlines()]
    assert not any(r['kind'] == 'openrouter_chat' for r in reqs2), f'unexpected listen on resume: {reqs2}'
    assert any(r['kind'] == 'openrouter_tts' for r in reqs2), reqs2


CUT_ROWS = [[0.0, 5.0, 'the battery died. What is interesting is that the whole'],
            [4.0, 10.0, 'time it kept giving me notifications and'],
            [8.0, 14.0, 'data as if I had been wearing it, and I doubt'],
            [12.0, 17.0, 'everything it told me while it was on my'],
            [16.0, 22.0, 'wrist. A long time ago, I had a regular one.']]


def _cut_job(tmp, name):
    """A paid dub of captions cut in the middle of sentences. Returns (paths, dub(*flags) -> requests sent)."""
    d = tmp / name
    d.mkdir()
    src, subs, vdir, log = d / 'src.json', d / 'subs.json', d / 'voice', d / 'req.log'
    src.write_text(json.dumps(CUT_ROWS))

    def dub_it(*flags, code=0, **env):
        log.unlink(missing_ok=True)
        got, _, err = run_code(
            src, '--subs', subs, '--lang', 'en', '--provider', 'openrouter', '--model', 'x/y',
            '--voice', 'gemini-lite-kore', '--voice-dir', vdir, *flags,
            env={**FAKE, **_or_echo_fake(d), 'REDUB_OPENROUTER_FAKE': str(tmp / 'tone.wav'), 'REDUB_DIRECT': '0',
                 'REDUB_FAKE_REQUEST_LOG': str(log), **env})
        assert (got != 0) == bool(code), err
        return [json.loads(x)['kind'] for x in log.read_text().splitlines()] if log.exists() else []
    return src, subs, vdir, dub_it


def _old_job(tmp, name):
    """The same dub as made before lines were re-cut: YouTube's own rows, clips cut at SPAN."""
    import dub
    src, subs, vdir, dub_it = _cut_job(tmp, name)
    cues = dub._window_cues(CUT_ROWS, 0, [[a, b, f'ไทยเก่า {i}'] for i, (a, b, _) in enumerate(CUT_ROWS)])
    old = {**_make_subs2(CUT_ROWS, {0: cues}), 'provider': 'openrouter', 'model': 'x/y'}
    subs.write_text(json.dumps(old, ensure_ascii=False))
    with _patch_env({'REDUB_TTS_FAKE': '1', 'REDUB_OPENROUTER_FAKE': str(tmp / 'tone.wav'),
                     'OPENROUTER_API_KEY': 'sk-or-v1-test'}):
        dub.voice_window(cues, 0, CUT_ROWS, 'gemini-lite-kore', vdir, old, None)
    return src, subs, vdir, dub_it


def test_new_dub_keeps_a_sentence_in_one_clip(tmp):
    import sentences
    _, subs, vdir, dub_it = _cut_job(tmp, 'cut-new')
    dub_it()
    s, v = json.loads(subs.read_text()), json.loads((vdir / 'voice.json').read_text())
    texts = [r[2] for r in s['rows']]
    assert s['lines'] == sentences.LINES and s['complete'] and v['complete'], (s, v)
    assert 'everything it told me while it was on my wrist.' in texts, texts
    ends = [texts[c['rows'][1]] for c in v['clips'].values()]
    assert not any(t.endswith(('on my', 'the whole', 'and')) for t in ends), ends
    assert dub_it() == []                                   # finished: nothing is asked again


def test_old_dub_keeps_its_paid_clips(tmp):
    _, subs, vdir, dub_it = _old_job(tmp, 'cut-old')
    before = {f.name: f.read_bytes() for f in vdir.iterdir()}
    assert json.loads(before['voice.json'])['complete'] is True and len(before) > 2
    text = subs.read_bytes()
    assert dub_it() == [] and dub_it('--from', '0', '--to', '3') == []
    assert subs.read_bytes() == text
    assert {f.name for f in vdir.iterdir()} == set(before)
    assert all((vdir / n).read_bytes() == b for n, b in before.items() if n.endswith('.mp3'))


def test_making_an_old_dub_again_moves_it_to_the_new_lines(tmp):
    _, subs, vdir, dub_it = _old_job(tmp, 'cut-again')
    text, voice = subs.read_bytes(), (vdir / 'voice.json').read_bytes()
    broken = tmp / 'cut-again' / 'broken.py'
    broken.write_text('def reply(body):\n    return 400\n')
    dub_it('--force', code=1, REDUB_OPENROUTER_CHAT_FAKE=str(broken))
    assert subs.read_bytes() == text and (vdir / 'voice.json').read_bytes() == voice      # a failure loses nothing
    sent = dub_it('--force')
    assert sent.count('openrouter_chat') == 1, sent          # translated once, not again by the voice pass
    s, v = json.loads(subs.read_text()), json.loads((vdir / 'voice.json').read_text())
    assert s['lines'] == 2 and s['complete'] and v['complete'], (s, v)
    assert 'everything it told me while it was on my wrist.' in [r[2] for r in s['rows']]
    assert not any('ไทยเก่า' in c['text'] for c in v['clips'].values()), v['clips']
    assert {f.name for f in vdir.glob('*.mp3')} == {f'r{k}.mp3' for k in v['clips']}


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        src, src_ja, subs = fixture(tmp)
        test_thai_captions_need_no_feature(src, tmp)
        test_local_translation_without_nllb_says_so(src_ja, tmp)
        test_audio_without_whisper_says_so(tmp)
        test_audio_is_transcribed_by_transcribe_py(tmp)
        test_writes_subs_with_hash(src, subs)
        test_reuse_does_not_rewrite(src, subs)
        test_failed_force_keeps_old_subs(src, subs)
        test_voice_path(src, subs, tmp)
        test_dub_writes_current_voice(src, subs, tmp)
        test_repair_paid_voice_retries_edge_lines(src, subs, tmp)
        test_paid_voice_without_direction(src, subs, tmp)
        test_paid_voice_falls_back_when_youtube_refuses(src, subs, tmp)
        test_fast_mode_never_downloads_or_asks(src, subs, tmp)
        test_free_voice_is_not_directed(src, subs, tmp)
        test_listen_model_without_audio_falls_back(src, subs, tmp)
        test_listen_uses_the_resolved_model(src, subs, tmp)
        test_paid_voice_says_each_sentence_in_one_request(tmp)
        test_failed_repair_keeps_voice(src, subs, tmp)
        test_swap_dir_replaces_and_cleans(tmp)
        test_openrouter_translates(tmp)
        test_thai_track_skips_openrouter(tmp)
        test_missing_model_message(tmp)
        test_openrouter_key_and_credit_errors_say_why(tmp)
        test_voice_window_writes_clips(tmp)
        test_voice_window_skips_ready(tmp)
        test_paid_window_groups(tmp)
        test_tone_reused(tmp)
        test_voice_window_stop_keeps_finished(tmp)
        test_chain_carries_switch(tmp)
        test_repair_format2(tmp)
        test_range_only_overlapping_windows(tmp)
        test_second_range_reuses(tmp)
        test_window_lines_order(tmp)
        test_slot_same_as_whole_clip(tmp)
        test_next_start_skips_untranslated_window(tmp)
        test_force_range_respeaks_changed_only(tmp)
        test_format1_subs_upgraded_no_model(tmp)
        test_format1_voice_converted_on_write(tmp)
        test_stop_file_mid_job(tmp)
        test_sub_mode(tmp)
        test_local_translator_loaded_once(tmp)
        test_export_reads_format2(tmp)
        test_prepare_range_and_stop(tmp)
        test_resume_skips_direct_window(tmp)
        test_stop_during_listen_keeps_finished_direction(tmp)
        test_new_dub_keeps_a_sentence_in_one_clip(tmp)
        test_old_dub_keeps_its_paid_clips(tmp)
        test_making_an_old_dub_again_moves_it_to_the_new_lines(tmp)
    print('PASS dub subs')
