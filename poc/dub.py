# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["numpy<2","tltk","pandas","piper-tts==1.9.1","requests","beautifulsoup4","unicode-rbnf","ctranslate2==4.9.5","sentencepiece","edge-tts==7.4.2"]
# ///
"""Build a Thai dub locally from an audio file or timed captions."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path

import redub_env
import re
import shutil
import subprocess
import sys
import tempfile
import threading

import libstore
import redub_stop
import sentences
import store
import tts
import windows

CACHE = redub_env.cache_dir()
LANGS = {'ja':'jpn_Jpan','en':'eng_Latn','zh':'zho_Hans','ko':'kor_Hang','th':'tha_Thai'}


def asr_lines(events, gap=.7, longest=8.0, chars=36):
    """YouTube auto-captions arrive as overlapping rolling windows cut mid-word.
    Rebuild subtitle lines from the per-word offsets instead."""
    words = []
    for e in events:
        if e.get('aAppend') or 'tStartMs' not in e:
            continue
        for s in e.get('segs', []):
            text = s.get('utf8', '')
            if text.strip():
                words.append(((e['tStartMs'] + s.get('tOffsetMs', 0)) / 1000, text))
    words.sort(key=lambda w: w[0])
    rows, line = [], []
    for i, (t, w) in enumerate(words):
        if line and (t - line[-1][0] > gap or t - line[0][0] > longest or
                     len(''.join(x for _, x in line)) >= chars):
            rows.append(line); line = []
        line.append((t, w))
    if line:
        rows.append(line)
    merged = []
    for line in rows:
        # A lone particle such as よ or な belongs to the line before it.
        if merged and len(''.join(w for _, w in line).strip()) == 1 and line[0][0] - merged[-1][-1][0] < 1.5:
            merged[-1] += line
        else:
            merged.append(line)
    rows = merged
    out = []
    for i, line in enumerate(rows):
        start, text = line[0][0], ''.join(w for _, w in line).strip()
        nxt = rows[i + 1][0][0] if i + 1 < len(rows) else line[-1][0] + 1.5
        end = min(nxt, line[-1][0] + .8)
        out.append([round(start, 3), round(max(end, start + .6), 3), text])
    return out


def read_source(path, language):
    if path.suffix == '.json':
        data = json.loads(path.read_text())
        if isinstance(data, list):
            return data
        events = data['events']
        if any(e.get('aAppend') or any('tOffsetMs' in s for s in e.get('segs', [])) for e in events):
            return asr_lines(events)
        rows = []
        for e in events:
            line = ''.join(s.get('utf8','') for s in e.get('segs',[])).strip()
            if line and 'tStartMs' in e:
                start = e['tStartMs']/1000
                rows.append([start,start+e.get('dDurationMs',3000)/1000,line])
        return rows
    # Whisper is optional and lives in its own script, so its packages are only installed for those who use it
    if not redub_env.feature_ready('whisper'):
        redub_env.fail('feature-missing', feature='whisper')
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / 'rows.json'
        p = subprocess.run(['uv', 'run', str(Path(__file__).with_name('transcribe.py')), str(path), str(out),
                            '--lang', language])
        if p.returncode:
            sys.exit(p.returncode)
        return json.loads(out.read_text())


def _check_openrouter_model(model):
    from providers import openrouter
    model = model or openrouter.DEFAULT_MODEL
    if openrouter.model_info(model)['exists'] is False:
        raise ValueError(openrouter.missing_text(model))
    return model


def _run_openrouter(model, call):
    from providers import openrouter
    model = _check_openrouter_model(model)
    try:
        return call(model)
    except openrouter.ModelMissing as e:
        raise ValueError(str(e)) from None
    except openrouter.Stopped as e:
        # the same words the panel uses for a paid voice that stopped
        raise ValueError('OpenRouter key rejected' if e.reason == 'key' else 'OpenRouter credit used up') from None


def translate_openrouter(rows, video, model):
    """OpenRouter translation; a model OpenRouter does not have stops the job with a Thai reason."""
    import openrouter_translate
    return _run_openrouter(model, lambda m: openrouter_translate.translate_openrouter(rows, video, m))


def translate_openrouter_span(rows, first, last, video, model):
    """OpenRouter translation of one window span [first, last]."""
    import openrouter_translate
    return _run_openrouter(model, lambda m: openrouter_translate.translate_span(rows, first, last, video, m))


class Translator:
    """Local NLLB translator loaded once per job; Thai source copies text without loading a model."""
    def __init__(self, lang):
        self.lang = lang
        self._sp = None
        self._model = None

    def _load(self):
        if self._model is not None:
            return
        if not redub_env.feature_ready('nllb'):
            redub_env.fail('feature-missing', feature='nllb')
        import ctranslate2
        import sentencepiece
        cache = redub_env.cache_dir()
        self._sp = sentencepiece.SentencePieceProcessor(model_file=str(cache / 'nllb/sentencepiece.bpe.model'))
        self._model = ctranslate2.Translator(str(cache / 'nllb'), compute_type='int8', intra_threads=6)

    def span(self, rows, first, last):
        part = rows[first:last + 1]
        if self.lang == 'th':
            return [[a, b, t] for a, b, t in part]
        self._load()
        tokens = [[LANGS[self.lang]] + self._sp.encode(t, out_type=str) + ['</s>'] for _, _, t in part]
        out = self._model.translate_batch(
            tokens, target_prefix=[['tha_Thai'] for _ in part],
            beam_size=3, max_batch_size=12, max_decoding_length=120, no_repeat_ngram_size=4,
        )
        return [[a, b, self._sp.decode(r.hypotheses[0][1:]).strip()] for (a, b, _), r in zip(part, out)]


def translate(rows, lang):
    if not rows:
        return []
    return Translator(lang).span(rows, 0, len(rows) - 1)


def paid(voice):
    return tts.CATALOG.get(voice, {}).get('provider') == 'openrouter'


def read_direction(voice_dir):
    try:
        d = json.loads((Path(voice_dir) / 'direction.json').read_text())
        return d if isinstance(d.get('styles'), list) else None
    except (OSError, ValueError, AttributeError):
        return None


def _clip_tuple(clip):
    if isinstance(clip, dict):
        return clip['start'], clip['end'], clip['text'], clip['rows'][0]
    return clip[0], clip[1], clip[2], clip[3]


def direct_window(clips, originals, video, voice_dir, audio, model, voice_json, before):
    """Direction for one window of a paid voice (format 2), saved under voice_json['direction'][str(first_row)]."""
    import direct
    from providers import openrouter
    if not direct.enabled() or not clips or redub_stop.requested():
        return None
    model = model or os.environ.get('REDUB_OPENROUTER_MODEL') or openrouter.DEFAULT_MODEL
    parsed = [_clip_tuple(c) for c in clips]
    first_row = parsed[0][3]
    cues3 = [[start, end, text] for start, end, text, _ in parsed]
    if direct.mode() == 'fast':
        result = direct.fast(len(clips))
    elif openrouter.model_info(model)['audio'] is False:
        print('Direction model cannot hear audio:', model, flush=True)
        result = direct.fast(len(clips), 'model')
    elif not audio:
        result = direct.fast(len(clips), 'download')
    else:
        slot = tts.slots(cues3)
        lines = [(slot[i], originals[i], c[2], c[0], c[1]) for i, c in enumerate(cues3)]
        voice_dir = Path(voice_dir)
        voice_dir.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=voice_dir.parent, prefix=f'{voice_dir.name}.listen-') as work:
            result = direct.listen(lines, audio, work, video, model, before=before)
        if redub_stop.requested() and not (result.get('mode') == 'listen' and result.get('fellBack') is None):
            return None
    if voice_json.get('tone'):
        result['tone'] = voice_json['tone']
    elif result.get('mode') == 'listen' and result.get('fellBack') is None and result.get('tone'):
        voice_json['tone'] = result['tone']
    voice_json.setdefault('direction', {})[str(first_row)] = dict(result)
    voice_dir = Path(voice_dir)
    voice_dir.mkdir(parents=True, exist_ok=True)
    store.write_json_atomic(voice_dir / 'voice.json', voice_json)
    return result


def _window_clips(window_cues, rows, voice, lines=1):
    """Build [(start, end, text, first_row, last_row), ...] for one window."""
    ordered = sorted(window_cues, key=lambda c: (c[0], c[3]))
    if not ordered:
        return []
    if paid(voice):
        cues3 = [[c[0], c[1], c[2]] for c in ordered]
        groups = sentences.group(cues3, rows, lines)
        vcues = sentences.voice_cues(cues3, groups)
        return [
            (vcues[k][0], vcues[k][1], vcues[k][2], ordered[ga][3], ordered[gb][3])
            for k, (ga, gb) in enumerate(groups)
        ]
    return [(c[0], c[1], c[2], c[3], c[3]) for c in ordered]


def _window_originals(window_cues, rows, voice, lines=1):
    """Original source texts aligned with _window_clips(window_cues, rows, voice, lines)."""
    ordered = sorted(window_cues, key=lambda c: (c[0], c[3]))
    if not ordered:
        return []
    if paid(voice):
        cues3 = [[c[0], c[1], c[2]] for c in ordered]
        groups = sentences.group(cues3, rows, lines)
        return [
            ' '.join(rows[c[3]][2].strip() for c in ordered[ga:gb + 1] if rows[c[3]][2].strip())
            for ga, gb in groups
        ]
    return [rows[c[3]][2].strip() for c in ordered]


def _window_cues(rows, first, translated):
    cues = []
    for offset, (start, end, text) in enumerate(translated):
        i = first + offset
        if i + 1 < len(rows):
            end = min(rows[i + 1][0], max(end, start + 1.3))
        if end - start >= .25 and re.search('[ก-๙]', text):
            cues.append([round(start, 3), round(end, 3), text, i])
    return cues


def _new_voice_v2(voice):
    return {
        'format': 2,
        'voice': voice,
        'tone': None,
        'clips': {},
        'done': [],
        'altVoice': None,
        'altReason': None,
        'overrun': 0,
        'direction': {},
        'complete': False,
    }


def voice_window(window_cues, first, rows, voice, voice_dir, subs, next_start, direction=None, chain=None):
    """Render one window's clips into a format 2 voice dir, skipping already-ready clips."""
    voice_dir = Path(voice_dir)
    voice_dir.mkdir(parents=True, exist_ok=True)
    voice_json = libstore.read_voice(voice_dir)
    if voice_json is None:
        voice_json = _new_voice_v2(voice)
    libstore.prune_window(voice_dir, voice_json, subs, first)
    clips = _window_clips(window_cues, rows, voice, subs.get('lines', 1))
    if not clips:
        if not redub_stop.requested():
            libstore.mark_done(voice_json, subs, voice_dir, first)
        return None
    todo = [i for i, (_, _, text, first_row, _) in enumerate(clips)
            if not libstore.clip_ready(voice_json, voice_dir, first_row, text)]
    if not todo:
        libstore.mark_done(voice_json, subs, voice_dir, first)
        return None
    if redub_stop.requested():
        return None
    if chain is not None:
        chain.setdefault('start_at', 'main')
    start_at = chain['start_at'] if chain is not None else 'main'
    render_cues = [[start, end, text] for start, end, text, _, _ in clips]
    names = [f'r{first_row}' for _, _, _, first_row, _ in clips]

    def on_line(i, length, via):
        start, _, text, first_row, last_row = clips[i]
        nxt = clips[i + 1][0] if i + 1 < len(clips) else next_start
        audio_end = start + length
        if nxt is not None:
            audio_end = min(audio_end, nxt)
        libstore.put_clip(voice_dir, voice_json, first_row, {
            'start': start,
            'end': round(audio_end, 3),
            'text': text,
            'textHash': libstore.text_hash(text),
            'rows': [first_row, last_row],
            'via': via,
        })

    result = tts.render_voice(
        render_cues, voice_dir, voice, only=todo,
        direction=direction if paid(voice) else None,
        names=names, next_start=next_start, on_line=on_line, start_at=start_at,
    )
    voice_json['overrun'] = voice_json.get('overrun', 0) + result['overrun']
    if result.get('altVoice') is not None:
        voice_json['altVoice'] = result['altVoice']
    if result.get('altReason'):
        voice_json['altReason'] = result['altReason']
    if redub_stop.requested():
        store.write_json_atomic(voice_dir / 'voice.json', voice_json)
        return None
    if chain is not None and result.get('switched'):
        chain['start_at'] = result['switched']
    libstore.mark_done(voice_json, subs, voice_dir, first)
    return None


def _next_start_after(subs, voice_json, last_row):
    rows = subs.get('rows') or []
    bounds = subs.get('bounds') or []
    translated = set(subs.get('windows') or [])
    cues = subs.get('cues') or []
    for a, b in bounds:
        if a <= last_row:
            continue
        if a in translated:
            win_cues = [c[0] for c in cues if a <= c[3] <= b]
            if win_cues:
                return min(win_cues)
            continue
        if a < len(rows):
            return rows[a][0]
    return None


def _repair_voice_v2(subs, voice_dir, voice_json):
    """Re-render format 2 clips with via != 'main' in place with their stored direction."""
    voice = voice_json['voice']
    is_paid = paid(voice)
    clips_map = voice_json.get('clips') or {}
    if not any(info.get('via') != 'main' for info in clips_map.values()):
        print('Nothing to repair', flush=True)
        return
    bounds = subs.get('bounds') or []
    directions = voice_json.get('direction') or {}
    for a, b in bounds:
        if redub_stop.requested():
            break
        win_clips = sorted(
            ((int(k), info) for k, info in clips_map.items() if a <= int(k) <= b),
            key=lambda item: (item[1]['start'], item[0]),
        )
        if not win_clips:
            continue
        only = [i for i, (_, info) in enumerate(win_clips) if info.get('via') != 'main']
        if not only:
            continue
        win_dir = None
        if is_paid:
            win_dir = directions.get(str(a))
            if win_dir is None:
                win_dir = directions.get(str(win_clips[0][0]))
            if win_dir is not None and not win_dir.get('tone') and voice_json.get('tone'):
                win_dir = {**win_dir, 'tone': voice_json['tone']}
        next_start = _next_start_after(subs, voice_json, b)
        render_cues = [[info['start'], info['end'], info['text']] for _, info in win_clips]
        names = [f'r{row}' for row, _ in win_clips]

        def on_line(i, length, via, _win_clips=win_clips, _next_start=next_start):
            row, info = _win_clips[i]
            start, text = info['start'], info['text']
            nxt = _win_clips[i + 1][1]['start'] if i + 1 < len(_win_clips) else _next_start
            audio_end = start + length
            if nxt is not None:
                audio_end = min(audio_end, nxt)
            libstore.put_clip(voice_dir, voice_json, row, {
                'start': start,
                'end': round(audio_end, 3),
                'text': text,
                'textHash': libstore.text_hash(text),
                'rows': info['rows'],
                'via': via,
            })

        result = tts.render_voice(
            render_cues, voice_dir, voice, only=only,
            direction=win_dir, names=names, next_start=next_start, on_line=on_line,
        )
        voice_json['overrun'] = voice_json.get('overrun', 0) + result['overrun']
        if result.get('altVoice') is not None:
            voice_json['altVoice'] = result['altVoice']
        if is_paid:
            if any(info.get('via') == 'alt' for info in (voice_json.get('clips') or {}).values()):
                if result.get('altReason'):
                    voice_json['altReason'] = result['altReason']
            else:
                voice_json['altReason'] = None
        libstore.mark_done(voice_json, subs, voice_dir, a)


def repair_voice(cues, voice_dir):
    """Re-render only the lines that fell back (to Piper; for a paid voice also to Edge), in a copy
    that replaces the voice on success (format 1) or in place (format 2)."""
    voice_dir = Path(voice_dir)
    old = json.loads((voice_dir / 'voice.json').read_text())
    if old.get('format') == 2:
        return _repair_voice_v2(cues, voice_dir, old)
    is_paid = paid(old['voice'])
    if old.get('groups'):
        # a voice said sentence by sentence keeps those sentences (older voices stay line by line)
        cues = sentences.voice_cues(cues, old['groups'])
    alt_before = old.get('altVoiceLines') or []
    lines = sorted(set(old.get('fallbackLines') or []) | (set(alt_before) if is_paid else set()))
    if not lines:
        print('Nothing to repair', flush=True)
        return
    tmp = voice_dir.with_name(f'{voice_dir.name}.tmp-{os.getpid()}')
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(voice_dir, tmp)
    try:
        # the same direction the voice was made with, so repaired lines match their neighbours
        direction = read_direction(tmp) if is_paid else None
        extra = {'direction': direction} if direction else {}
        result = tts.render_voice(cues, tmp, old['voice'], only=lines, previous=old['cues'], **extra)
        # a paid voice re-tried its Edge lines, so only this run's Edge lines remain
        kept = set() if is_paid else set(alt_before)
        alt_lines = sorted(kept | set(result['altVoiceLines']))
        old.update(fallbackLines=[i for i in lines if i in result['fallbackLines']],
                   altVoice=result['altVoice'],
                   altVoiceLines=alt_lines,
                   overrun=old.get('overrun', 0) + result['overrun'], cues=result['cues'])
        if is_paid:
            old.pop('altReason', None)
            if result.get('altReason') and alt_lines:
                old['altReason'] = result['altReason']
        store.write_json_atomic(tmp / 'voice.json', old)
        store.swap_dir(tmp, voice_dir)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def voice_current(voice_dir, voice, sub_hash):
    try:
        d = json.loads((Path(voice_dir) / 'voice.json').read_text())
    except (OSError, ValueError):
        return False
    return d.get('voice') == voice and d.get('subsHash') == sub_hash


def _read_raw_json(path):
    try:
        data = json.loads(Path(path).read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _resolve_model(provider, model):
    if model:
        return model
    if provider == 'openrouter':
        from providers import openrouter
        return openrouter.DEFAULT_MODEL
    if provider == 'gemini':
        import gemini_translate
        return gemini_translate.MODEL
    return 'default' if provider == 'claude' else 'nllb'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('input', type=Path)
    parser.add_argument('--subs', type=Path, required=True)
    parser.add_argument('--voice')
    parser.add_argument('--voice-dir', type=Path)
    parser.add_argument('--lang', choices=LANGS, default='ja')
    parser.add_argument('--provider', choices=['local', 'claude', 'gemini', 'openrouter'], default='local')
    parser.add_argument('--model', help='translator model; recorded in the subs file')
    parser.add_argument('--meta', type=Path)
    parser.add_argument('--force', action='store_true')
    parser.add_argument('--repair', action='store_true')
    parser.add_argument('--video-id', help='YouTube id; listen-mode direction fetches its audio')
    parser.add_argument('--from', dest='from_s', type=float, default=None)
    parser.add_argument('--to', dest='to_s', type=float, default=None)
    args = parser.parse_args()
    if args.voice and not args.voice_dir:
        parser.error('--voice needs --voice-dir')
    redub_stop.watch()
    if redub_stop.requested():
        return
    rows = read_source(args.input, args.lang)
    if not rows:
        raise ValueError('No timed speech or captions')
    rows = json.loads(json.dumps(rows))
    video = None
    if args.meta:
        info = _read_raw_json(args.meta)
        if info:
            video = {k: info.get(k) for k in ('title', 'channel', 'description')}

    raw_subs = _read_raw_json(args.subs)
    # Lines that end where sentences end (Thai captions are shown as they are). Subs made before that keep
    # their own lines, and so their paid voices, until the whole clip is made again.
    relined = rows if args.lang == 'th' else json.loads(json.dumps(sentences.relines(rows)))
    old_lines = (raw_subs is not None and raw_subs.get('format') in (1, 2) and
                 raw_subs.get('lines', 1) < sentences.LINES and raw_subs.get('rows', rows) == rows)
    if not old_lines:
        rows = relined
    was_v1_subs = raw_subs is not None and raw_subs.get('format') == 1 and raw_subs.get('rows') == rows
    existing = libstore.read_subs(args.subs, rows)

    def new_subs():
        return {
            'format': 2,
            'lines': sentences.LINES,
            'created': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z',
            'provider': args.provider,
            'model': _resolve_model(args.provider, args.model),
            'rows': rows,
            'cues': [],
            'bounds': windows.split(rows),
            'windows': [],
            'complete': False,
        }

    subs = existing if existing is not None else new_subs()
    bounds = subs['bounds']

    if args.repair and args.voice:
        raw_voice = _read_raw_json(args.voice_dir / 'voice.json')
        if raw_voice and raw_voice.get('voice') == args.voice:
            if raw_voice.get('format') == 2:
                repair_voice(subs, args.voice_dir)
                return
            if raw_voice.get('format') == 1 and subs.get('hash') and raw_voice.get('subsHash') == subs['hash']:
                repair_voice([[c[0], c[1], c[2]] for c in subs['cues']], args.voice_dir)
                return

    todo = windows.overlapping(bounds, rows, args.from_s, args.to_s)
    need_trans = [wi for wi in todo if bounds[wi][0] not in subs['windows'] or args.force]
    if was_v1_subs and not need_trans:
        store.write_json_atomic(args.subs, subs)

    if need_trans and args.lang != 'th':
        if args.provider == 'local' and not redub_env.feature_ready('nllb'):
            redub_env.fail('feature-missing', feature='nllb')
        if args.provider == 'openrouter':
            _check_openrouter_model(args.model)

    local_translator = Translator(args.lang) if (args.provider == 'local' or args.lang == 'th') else None

    def translate_one(first, last):
        if args.lang == 'th' or args.provider == 'local':
            return local_translator.span(rows, first, last)
        if args.provider == 'claude':
            from claude_translate import translate_span
            return translate_span(rows, first, last, video)
        if args.provider == 'gemini':
            from gemini_translate import translate_span
            return translate_span(rows, first, last, video, args.model)
        return translate_openrouter_span(rows, first, last, video, args.model)

    again = args.force
    if existing is not None and old_lines and args.force and todo and len(todo) == len(bounds):
        # The whole clip is made again: move it to the new lines. The row numbers change, so the old file
        # stays until every line is translated; a failure or a stop before that loses nothing.
        rows = relined
        moved = new_subs()
        bounds = moved['bounds']
        print(f'Range {len(bounds)}', flush=True)
        for k, (a, b) in enumerate(bounds):
            if redub_stop.requested():
                return
            print(f'Window {k + 1} / {len(bounds)} {rows[a][0]} {rows[b][1]}', flush=True)
            try:
                moved = libstore.add_window(moved, a, _window_cues(rows, a, translate_one(a, b)))
            except redub_stop.Stopped:
                return
        subs = moved
        store.write_json_atomic(args.subs, subs)
        todo = list(range(len(bounds)))
        again = False

    print(f'Range {len(todo)}', flush=True)
    if not todo:
        return

    if not args.voice:
        for idx, wi in enumerate(todo):
            if redub_stop.requested():
                return
            a, b = bounds[wi]
            print(f'Window {idx + 1} / {len(todo)} {rows[a][0]} {rows[b][1]}', flush=True)
            if a not in subs['windows'] or again:
                try:
                    translated = translate_one(a, b)
                except redub_stop.Stopped:
                    return
                subs = libstore.add_window(subs, a, _window_cues(rows, a, translated))
                store.write_json_atomic(args.subs, subs)
        return

    voice_dir = args.voice_dir
    raw_voice = _read_raw_json(voice_dir / 'voice.json')
    v1_voice = raw_voice is not None and raw_voice.get('format') == 1 and raw_voice.get('voice') == args.voice
    if v1_voice and not args.force and not need_trans and subs.get('hash') and raw_voice.get('subsHash') == subs['hash']:
        return

    lock = threading.Lock()
    cond = threading.Condition(lock)
    state = {
        'subs': subs,
        'ready': set(),
        'speak_idx': 0,
        'trans_err': None,
        'trans_done': False,
        'main_done': False,
    }

    def trans_worker():
        try:
            for t_idx, wi in enumerate(todo):
                with cond:
                    while t_idx - state['speak_idx'] > 2 and not state['main_done'] and not redub_stop.requested():
                        cond.wait(timeout=0.2)
                    if state['main_done'] or redub_stop.requested():
                        return
                    cur_subs = state['subs']
                a, b = bounds[wi]
                if a not in cur_subs['windows'] or again:
                    try:
                        translated = translate_one(a, b)
                    except redub_stop.Stopped:
                        return
                    wcues = _window_cues(rows, a, translated)
                    with cond:
                        state['subs'] = libstore.add_window(state['subs'], a, wcues)
                        store.write_json_atomic(args.subs, state['subs'])
                        state['ready'].add(t_idx)
                        cond.notify_all()
                else:
                    with cond:
                        state['ready'].add(t_idx)
                        cond.notify_all()
        except BaseException as e:
            with cond:
                state['trans_err'] = e
                cond.notify_all()
        finally:
            with cond:
                state['trans_done'] = True
                cond.notify_all()

    worker = threading.Thread(target=trans_worker, daemon=True)
    worker.start()

    listen_work = None
    audio = None
    audio_fetched = False
    v1_needs_convert = v1_voice
    chain = {'start_at': 'main'}
    prev_dir_tail = None
    try:
        for k, wi in enumerate(todo):
            with cond:
                while (
                    state['trans_err'] is None
                    and not redub_stop.requested()
                    and not (k in state['ready'] and (k + 1 >= len(todo) or k + 1 in state['ready']))
                    and not state['trans_done']
                ):
                    cond.wait(timeout=0.2)
                if state['trans_err'] is not None or redub_stop.requested() or k not in state['ready']:
                    break
                cur_subs = state['subs']

            a, b = bounds[wi]
            print(f'Window {k + 1} / {len(todo)} {rows[a][0]} {rows[b][1]}', flush=True)
            wcues = [c for c in cur_subs['cues'] if a <= c[3] <= b]
            if v1_needs_convert:
                libstore.convert_voice(voice_dir, cur_subs)
                v1_needs_convert = False
            voice_json = libstore.read_voice(voice_dir)
            if voice_json is None:
                voice_json = _new_voice_v2(args.voice)
            clips = _window_clips(wcues, rows, args.voice, cur_subs.get('lines', 1))
            all_ready = all(libstore.clip_ready(voice_json, voice_dir, fr, txt) for _, _, txt, fr, _ in clips)

            win_dir = None
            if paid(args.voice) and clips:
                import direct
                if direct.enabled():
                    first_row = clips[0][3]
                    stored = (voice_json.get('direction') or {}).get(str(first_row))
                    if stored is None:
                        stored = (voice_json.get('direction') or {}).get(str(a))
                    if not args.force and stored and len(stored.get('styles') or []) == len(clips):
                        win_dir = dict(stored)
                        if not win_dir.get('tone') and voice_json.get('tone'):
                            win_dir['tone'] = voice_json['tone']
                    elif args.force or not all_ready:
                        from providers import openrouter
                        dir_model = os.environ.get('REDUB_OPENROUTER_MODEL') or openrouter.DEFAULT_MODEL
                        if direct.mode() == 'listen' and openrouter.model_info(dir_model)['audio'] is not False and not audio_fetched:
                            audio_fetched = True
                            if not redub_stop.requested():
                                import original
                                listen_work = voice_dir.with_name(voice_dir.name + '.listen')
                                shutil.rmtree(listen_work, ignore_errors=True)
                                listen_work.mkdir(parents=True, exist_ok=True)
                                try:
                                    audio = original.fetch(args.video_id, listen_work)
                                except RuntimeError as e:
                                    print('Original audio unavailable:', e, flush=True)
                                    audio = None
                        originals = _window_originals(wcues, rows, args.voice, cur_subs.get('lines', 1))
                        win_dir = direct_window(clips, originals, video, voice_dir, audio, dir_model, voice_json, prev_dir_tail)
                        if redub_stop.requested():
                            break
                    if win_dir and win_dir.get('styles'):
                        prev_dir_tail = (win_dir['styles'][-1], win_dir['levels'][-1], clips[-1][0], clips[-1][1])

            next_start = _next_start_after(cur_subs, voice_json, b)
            voice_window(wcues, a, rows, args.voice, voice_dir, cur_subs, next_start, direction=win_dir, chain=chain)
            if redub_stop.requested():
                break
            with cond:
                state['speak_idx'] = k + 1
                cond.notify_all()
    finally:
        with cond:
            state['main_done'] = True
            cond.notify_all()
        worker.join()
        if listen_work is not None:
            shutil.rmtree(listen_work, ignore_errors=True)

    if state['trans_err'] is not None and not redub_stop.requested():
        raise state['trans_err']


if __name__ == '__main__':
    main()
