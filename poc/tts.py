"""Thai voice rendering: Microsoft Edge TTS, paid voices through OpenRouter, and a local Piper fallback.
The voice list is voices.json, shared with the service."""
import asyncio
import json
import math
import os
from pathlib import Path

import redub_env
import redub_stop
import subprocess
import sys
import tempfile
import wave

CACHE = redub_env.cache_dir()
CATALOG = {v['id']: v for v in json.loads((Path(__file__).parent / 'voices.json').read_text())['voices']}
# Edge voice name per Edge id, None for Piper (paid voices are not here; see CATALOG)
VOICES = {k: v.get('voice') for k, v in CATALOG.items() if v['provider'] in ('edge', 'piper')}
# where a paid voice's failed lines go before Piper
PAID_FALLBACK = 'edge-premwadee'
# Edge refuses some texts in one voice every time (Premwadee: "บรรทัด", "ที่หนึ่ง"), while the
# other voice says them. Lines that fail in the chosen voice try the other one before Piper.
ALTERNATE = {'edge-premwadee': 'edge-niwat', 'edge-niwat': 'edge-premwadee'}
# Errors that repeat for the same text and voice: retrying only wastes ~13 s per attempt.
NO_RETRY = {'ConnectionClosedBeforeAudio'}
ATTEMPTS = []   # (line, voice name) per Edge attempt, for tests
CONCURRENCY = 4
RETRY_DELAYS = (1, 2, 4)
MAX_RATE = 40
TAIL_SLOT = 1.0
GAP = 0.06


def slots(cues, next_start=None):
    """Seconds each line may speak: until the next line starts (minus a gap)."""
    out = []
    for i, (start, end, _) in enumerate(cues):
        if i + 1 < len(cues):
            out.append(cues[i + 1][0] - GAP - start)
        elif next_start is not None:
            out.append(next_start - GAP - start)
        else:
            out.append((end - start) + TAIL_SLOT)
    return out


def fake_on():
    return os.environ.get('REDUB_TTS_FAKE') == '1'


class ConnectionClosedBeforeAudio(Exception):
    """Fake of edge_tts's error of the same name (matched by class name)."""


def edge_fails(i, name=None):
    only = os.environ.get('REDUB_EDGE_FAIL_ONLY')
    if only and name is not None and VOICES.get(only) != name:
        return False
    spec = os.environ.get('REDUB_EDGE_FAIL', '')
    if spec == 'all':
        return True
    return str(i) in [s.strip() for s in spec.split(',') if s.strip()]


def probe(path):
    p = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                        '-of', 'default=nw=1:nk=1', str(path)], capture_output=True, text=True, check=True)
    return float(p.stdout.strip())


def synth_edge_sync(text, name, rate, path, i):
    """Write the line to path as mp3 and return its length in seconds."""
    ATTEMPTS.append((i, name))
    if edge_fails(i, name):
        if os.environ.get('REDUB_EDGE_FAIL_KIND') == 'closed':
            raise ConnectionClosedBeforeAudio(f'forced Edge failure on line {i}')
        raise RuntimeError(f'forced Edge failure on line {i}')
    if fake_on():
        redub_stop.log_fake('edge_tts', text)
        length = len(text) * 0.1 / (1 + rate / 100)
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
                        'anullsrc=r=24000:cl=mono', '-t', str(length), '-q:a', '9', str(path)], check=True)
        return length
    return None


def attempt_timeout():
    return float(os.environ.get('REDUB_EDGE_TIMEOUT') or 18)


def edge_hangs(i):
    spec = os.environ.get('REDUB_EDGE_HANG', '')
    return spec == 'all' or str(i) in [x.strip() for x in spec.split(',') if x.strip()]


async def synth_edge(text, name, rate, path, i, timeout):
    """One bounded Edge attempt; a hung connection raises TimeoutError."""
    return await asyncio.wait_for(synth_edge_run(text, name, rate, path, i), timeout)


async def synth_edge_run(text, name, rate, path, i):
    if fake_on() and edge_hangs(i):
        await asyncio.sleep(3600)
    length = await asyncio.to_thread(synth_edge_sync, text, name, rate, path, i)
    if length is not None:
        return length
    import edge_tts
    await edge_tts.Communicate(text, name, rate=f'+{rate}%').save(str(path))
    length = await asyncio.to_thread(probe, path)
    if not length > 0 or Path(path).stat().st_size == 0:
        raise RuntimeError(f'Edge returned no audio for line {i}')
    return length


async def edge_line(i, text, slot, name, out_dir, sem, stem=None):
    """Render one line with retries and one rate-fitting pass. Returns the audio length.
    Each attempt is time-bounded and holds a slot only while it runs, not during backoff."""
    stem = str(i) if stem is None else stem
    tmp, final = out_dir / f'{stem}.tmp.mp3', out_dir / f'{stem}.mp3'
    timeout = attempt_timeout()
    length = None
    for attempt in range(len(RETRY_DELAYS) + 1):
        if redub_stop.requested():
            tmp.unlink(missing_ok=True)
            raise redub_stop.Stopped('stop requested')
        if attempt and not fake_on():
            await asyncio.sleep(RETRY_DELAYS[attempt - 1])
            if redub_stop.requested():
                tmp.unlink(missing_ok=True)
                raise redub_stop.Stopped('stop requested')
        try:
            async with sem:
                if redub_stop.requested():
                    tmp.unlink(missing_ok=True)
                    raise redub_stop.Stopped('stop requested')
                length = await synth_edge(text, name, 0, tmp, i, timeout)
            break
        except redub_stop.Stopped:
            tmp.unlink(missing_ok=True)
            raise
        except Exception as e:  # noqa: BLE001 - any failure is retried, except one that repeats
            if type(e).__name__ in NO_RETRY or attempt == len(RETRY_DELAYS):
                tmp.unlink(missing_ok=True)
                raise
    n = math.ceil((length / slot - 1) * 100) if slot > 0 else MAX_RATE
    if n > 0 and not redub_stop.requested():
        n = min(n, MAX_RATE)
        fit = out_dir / f'{stem}.fit.mp3'
        try:
            async with sem:
                if not redub_stop.requested():
                    length = await synth_edge(text, name, n, fit, i, timeout * 2 / 3)
                    os.replace(fit, tmp)
        except asyncio.CancelledError:
            fit.unlink(missing_ok=True)
            raise
        except Exception:  # noqa: BLE001 - keep the unsped render
            fit.unlink(missing_ok=True)
    os.replace(tmp, final)
    return length


async def edge_all(indexes, cues, slot, name, out_dir, progress, names=None, on_line=None, via='main'):
    """Returns (lengths {i: seconds}, failed [i], switched)."""
    if not indexes or redub_stop.requested():
        return {}, [], False
    sem = asyncio.Semaphore(CONCURRENCY)
    lengths, failed = {}, []
    stem_of = (lambda i: names[i]) if names is not None else str

    async def one(i):
        return await edge_line(i, cues[i][2], slot[i], name, out_dir, sem, stem=stem_of(i))

    tasks = {asyncio.ensure_future(one(i)): i for i in indexes}
    pending, results = set(tasks), []
    switched = False
    try:
        while pending:
            done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for t in sorted(done, key=lambda t: tasks[t]):
                i = tasks[t]
                e = t.exception()
                if isinstance(e, redub_stop.Stopped):
                    continue
                ok = e is None
                results.append(ok)
                if ok:
                    length = t.result()
                    lengths[i] = length
                    if on_line:
                        on_line(i, length, via)
                else:
                    failed.append(i)
                    print(f'Edge failed on line {i}: {type(e).__name__}: {str(e)[:200]}',
                          file=sys.stderr, flush=True)
                progress()
                if len(results) >= 3 and not any(results[:3]):
                    switched = True
                    break
            if switched:
                break
    finally:
        for t in pending:
            t.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        for t in tasks:
            if t.done() and not t.cancelled():
                t.exception()
        for i in indexes:
            stem = stem_of(i)
            (out_dir / f'{stem}.tmp.mp3').unlink(missing_ok=True)
            (out_dir / f'{stem}.fit.mp3').unlink(missing_ok=True)
    return lengths, failed, switched


def load_piper():
    from piper_tts import PiperVoice
    from piper_tts.config import PiperConfig
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.add_session_config_entry('session.intra_op.allow_spinning', '0')
    voice_path = CACHE / 'th_TH-tsync2-medium.onnx'
    config = PiperConfig.from_dict(json.loads(Path(str(voice_path) + '.json').read_text()))
    return PiperVoice(config=config, session=ort.InferenceSession(
        str(voice_path), options, providers=['CPUExecutionProvider']))


def piper_lines(indexes, cues, slot, out_dir, progress, names=None, on_line=None, via='piper'):
    """Render the lines locally. Returns {i: seconds}."""
    if not indexes or redub_stop.requested():
        return {}
    stem_of = (lambda i: names[i]) if names is not None else str
    model = load_piper()
    lengths = {}
    with tempfile.TemporaryDirectory() as tmp:
        raw = str(Path(tmp) / 'raw.wav')
        for i in indexes:
            if redub_stop.requested():
                break
            with wave.open(raw, 'wb') as wav:
                model.synthesize_wav(cues[i][2], wav)
            with wave.open(raw) as wav:
                duration = wav.getnframes() / wav.getframerate()
            if not duration:
                raise ValueError(f'No speech for cue {i}')
            speed = max(1, duration / max(.25, slot[i]))
            stem = stem_of(i)
            part = out_dir / f'{stem}.tmp.mp3'
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', raw, '-af', f'atempo={speed}',
                            str(part)], check=True)
            os.replace(part, out_dir / f'{stem}.mp3')
            lengths[i] = duration / speed
            if on_line:
                on_line(i, lengths[i], via)
            progress()
    return lengths


def need_piper(**params):
    """Piper is optional: stop with the reason before anything tries to load it."""
    if not redub_env.feature_ready('piper'):
        redub_env.fail('feature-missing', feature='piper', **params)


def render_voice(cues, out_dir, voice, only=None, previous=None, direction=None,
                 names=None, next_start=None, on_line=None, start_at='main'):
    """direction: {'tone', 'styles', 'levels': per cue} from direct.py, used by paid voices only."""
    if voice not in CATALOG:
        raise ValueError(f'Unknown voice {voice}')
    if start_at not in ('main', 'alt', 'piper'):
        raise ValueError(f'Unknown start_at {start_at}')
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    slot = slots(cues, next_start=next_start)
    indexes = list(range(len(cues))) if only is None else sorted(set(only))
    done = [0]

    def progress():
        done[0] += 1
        if names is None and (done[0] - 1) % 3 == 0:
            print('Voice', done[0], '/', len(indexes), flush=True)

    lengths, fallback, switched, switched_to, alt_lines, alt_reason = {}, [], False, None, [], None
    alt = ALTERNATE.get(voice)
    if CATALOG[voice]['provider'] == 'openrouter':
        alt = PAID_FALLBACK
        if start_at == 'main':
            from providers import openrouter
            import direct
            styles = (direction or {}).get('styles') or []
            levels = (direction or {}).get('levels') or []
            tone = (direction or {}).get('tone') or ''
            said = {i: direct.instruction(cues[i][2], slot[i], tone, styles[i] if i < len(styles) else 'neutral',
                                          levels[i] if i < len(levels) else 1)
                    for i in indexes}
            lengths, _, stopped = openrouter.lines(indexes, cues, slot, CATALOG[voice], out_dir, progress, probe,
                                                   1 + MAX_RATE / 100, said, names=names, on_line=on_line)
            todo = sorted(set(indexes) - set(lengths))
            if todo and not redub_stop.requested():
                alt_reason = stopped or 'error'
                if alt_reason in ('key', 'credit'):
                    switched_to = 'alt'
        else:
            todo = list(indexes)
        if todo and start_at in ('main', 'alt') and not redub_stop.requested():
            done[0] = len(indexes) - len(todo)
            more, _, alt_switched = asyncio.run(
                edge_all(todo, cues, slot, VOICES[alt], out_dir, progress, names=names, on_line=on_line, via='alt'))
            if alt_switched:
                more = {}
                if start_at == 'alt' or switched_to == 'alt':
                    switched_to = 'piper'
            lengths.update(more)
            alt_lines = sorted(more)
            todo = sorted(set(todo) - set(more))
        if todo and not redub_stop.requested():
            done[0] = len(indexes) - len(todo)
            need_piper(lines=len(todo))
            more = piper_lines(todo, cues, slot, out_dir, progress, names=names, on_line=on_line, via='piper')
            lengths.update(more)
            fallback = sorted(more)
    elif VOICES[voice] is None:
        if not redub_stop.requested():
            need_piper()
            via = 'main' if start_at == 'main' else 'piper'
            lengths = piper_lines(indexes, cues, slot, out_dir, progress, names=names, on_line=on_line, via=via)
    else:
        if start_at == 'main':
            lengths, failed, switched = asyncio.run(
                edge_all(indexes, cues, slot, VOICES[voice], out_dir, progress, names=names, on_line=on_line, via='main'))
            if switched:
                lengths = {}
                switched_to = 'alt' if alt else 'piper'
            todo = sorted(set(indexes) - set(lengths))
        else:
            todo = list(indexes)
        if todo and alt and start_at in ('main', 'alt') and not redub_stop.requested():
            done[0] = len(indexes) - len(todo)
            more, _, alt_switched = asyncio.run(
                edge_all(todo, cues, slot, VOICES[alt], out_dir, progress, names=names, on_line=on_line, via='alt'))
            if alt_switched:
                more = {}
                if start_at == 'alt' or switched:
                    switched_to = 'piper'
            lengths.update(more)
            alt_lines = sorted(more)
            todo = sorted(set(todo) - set(more))
            switched = switched and alt_switched
        if todo and not redub_stop.requested():
            done[0] = len(indexes) - len(todo)
            need_piper(lines=len(todo))
            more = piper_lines(todo, cues, slot, out_dir, progress, names=names, on_line=on_line, via='piper')
            lengths.update(more)
            fallback = sorted(more)
    overrun, out = 0, []
    for i, (start, end, text) in enumerate(cues):
        nxt = cues[i + 1][0] if i + 1 < len(cues) else next_start
        if i in lengths:
            length = lengths[i]
            if length > slot[i] + 1e-9:
                overrun += 1
            audio_end = start + length
            if nxt is not None:
                audio_end = min(audio_end, nxt)
            out.append([start, round(audio_end, 3), text])
        else:
            prev_end = previous[i][1] if previous and i < len(previous) else end
            out.append([start, prev_end, text])
    return {'fallbackLines': fallback, 'altVoice': alt, 'altVoiceLines': alt_lines, 'altReason': alt_reason,
            'overrun': overrun, 'switchedToPiper': switched, 'switched': switched_to, 'cues': out}
