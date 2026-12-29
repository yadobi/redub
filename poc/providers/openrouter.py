"""OpenRouter speech (Gemini TTS): one request per line, wav back, sped up to fit its slot.

Fakes for tests: REDUB_OPENROUTER_FAKE=<wav> answers every request with that file;
REDUB_OPENROUTER_FAIL=<line>:<status>[,<line>:<status>…] or all:<status> forces that HTTP error on every try;
REDUB_OPENROUTER_BUSY=<line>:<n>[,…] or all:<n> answers that line's first n tries with OpenRouter's in-flight 402;
REDUB_OPENROUTER_FAKE_DELAY=<seconds> is the retry wait under the fake (default none).

chat(): one chat completion (translation, voice direction). Fakes: REDUB_OPENROUTER_CHAT_FAKE=<python file>
defining reply(body) -> str (the content) | int (an HTTP status) | "busy" (OpenRouter's in-flight 402);
REDUB_OPENROUTER_MODELS_FAKE=<json file> stands in for the public model list (a missing file = unreachable)."""
import concurrent.futures as cf
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import tempfile
import time
import urllib.request

import redub_env
import redub_stop

URL = 'https://openrouter.ai/api/v1/audio/speech'
CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'
MODELS_URL = 'https://openrouter.ai/api/v1/models'
CHAT_TIMEOUT = 300      # a 40-line batch with thinking took up to ~60 s in the spike
DEFAULT_MODEL = 'google/gemini-3.8-flash'
MODEL_RE = re.compile(r'^[a-z0-9-]+/[\w.:-]+$')
MODELS_TTL = 3600
TIMEOUT = 60            # seconds per request; a stalled audio stream once hung urllib for minutes
RETRY_DELAYS = (1, 2, 4)
# OpenRouter caps the cost of requests in flight at once by the credit left (about 3 Gemini TTS
# requests at $8). Over it, it answers 402 in_flight_budget_exhausted: wait for the others, not stop.
BUSY_DELAYS = (2, 4, 8, 15, 15, 15, 15, 15)
BUSY_REASON = 'in_flight_budget_exhausted'
# Edge's own level (measured on the bake-off samples: Premwadee -18.3, Niwat -21.3 LUFS), so a
# switch of voice does not jump in loudness.
EDGE_LUFS = -19.5
# Gemini pads each answer with up to ~0.6 s of silence at either end; cut it so lines follow each
# other the way the original speaker's do. A line that is still short of its slot is slowed a little.
TRIM = ('silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03,areverse,'
        'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse')
MIN_SPEED = 0.85        # slow a short line by at most 15%
FILL = 0.85             # ...towards this share of its slot,
REST = 0.3              # or, for a longer clip, until this many seconds are left before the next one
SENT = []               # (line, instructions) per request, for tests
CHAT_SENT = []          # chat request bodies (audio data replaced by its length), for tests
MODELS_CACHE = {}
ATTEMPTS = []           # (line, model) per request, for tests


class Stopped(Exception):
    """401/402: the key or the credit is gone, so no further line should try. reason: 'key' | 'credit'."""
    def __init__(self, text, reason='credit'):
        super().__init__(text)
        self.reason = reason


class Gate:
    """How many requests may be in flight; an in-flight 402 lowers it (never below one)."""
    def __init__(self, limit):
        self.limit, self.active = max(1, limit), 0
        self.cond = threading.Condition()

    def acquire(self):
        with self.cond:
            self.cond.wait_for(lambda: self.active < self.limit)
            self.active += 1

    def release(self):
        with self.cond:
            self.active -= 1
            self.cond.notify_all()

    def busy(self):
        with self.cond:
            self.limit = max(1, self.limit - 1)


def concurrency():
    return int(os.environ.get('REDUB_OPENROUTER_CONCURRENCY') or 2)


class ModelMissing(Exception):
    """OpenRouter does not have this model (any more)."""
    def __init__(self, model):
        super().__init__(missing_text(model))
        self.model = model


def missing_text(model):
    return f'Model {model} not found on OpenRouter • change it in Redub settings or OPENROUTER_MODEL in keys.env'


def valid_model(model):
    return (isinstance(model, str) and len(model) <= 100 and bool(MODEL_RE.match(model))
            and '__' not in model and '_-' not in model)


def encode(model):
    """An OpenRouter id as a library file-name part (reversible; valid ids never hold __ or _-)."""
    return model.replace('/', '__').replace(':', '_-')


def decode(name):
    return name.replace('_-', ':').replace('__', '/')


def _models():
    """{id: input_modalities} from the public list (no key), cached 1 h in memory and on disk; None if unreachable."""
    now = time.time()
    if MODELS_CACHE.get('at', 0) > now - MODELS_TTL:
        return MODELS_CACHE['models']
    cache = redub_env.data_dir() / 'openrouter-models.json'
    data = None
    try:
        if cache.stat().st_mtime > now - MODELS_TTL:
            data = json.loads(cache.read_text())
    except (OSError, ValueError):
        pass
    if data is None:
        try:
            fake = os.environ.get('REDUB_OPENROUTER_MODELS_FAKE')
            if fake:
                raw = Path(fake).read_text()
            else:
                with urllib.request.urlopen(MODELS_URL, timeout=15) as r:
                    raw = r.read().decode()
            data = json.loads(raw)
            cache.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache.with_suffix(f'.tmp{os.getpid()}')
            tmp.write_text(raw)
            os.replace(tmp, cache)
        except (OSError, ValueError):
            return None
    try:
        models = {m['id']: (m.get('architecture') or {}).get('input_modalities') or [] for m in data['data']}
    except (KeyError, TypeError):
        return None
    MODELS_CACHE.update(at=now, models=models)
    return models


def model_info(model):
    """{'exists', 'audio'}: True/False, or None for both when the list cannot be fetched."""
    models = _models()
    if models is None:
        return {'exists': None, 'audio': None}
    return {'exists': model in models, 'audio': 'audio' in models.get(model, [])}


class HttpError(Exception):
    def __init__(self, status, text):
        super().__init__(f'HTTP {status}: {redact(text)[:200]}')
        self.status = status
        self.busy = status == 402 and BUSY_REASON in str(text)


def redact(text):
    text = re.sub(r'Bearer\s+\S+', 'Bearer ***', str(text), flags=re.I)
    return re.sub(r'sk-or-[\w-]+', '***', text)


def forced(i):
    for part in os.environ.get('REDUB_OPENROUTER_FAIL', '').split(','):
        where, _, status = part.strip().partition(':')
        if where and (where == 'all' or where == str(i)):
            return int(status or 500)
    return None


BUSY_SEEN = {}


def busy_forced(i):
    for part in os.environ.get('REDUB_OPENROUTER_BUSY', '').split(','):
        where, _, n = part.strip().partition(':')
        if where and (where == 'all' or where == str(i)):
            BUSY_SEEN[i] = BUSY_SEEN.get(i, 0) + 1
            return BUSY_SEEN[i] <= int(n or 1)
    return False


def request(i, text, entry, wav, instructions=''):
    """Write the line's wav; raise HttpError for a non-200 answer."""
    ATTEMPTS.append((i, entry['model']))
    SENT.append((i, instructions))
    if busy_forced(i):
        raise HttpError(402, '{"error":{"code":402,"metadata":{"reason":"%s"}}}' % BUSY_REASON)
    status = forced(i)
    if status:
        raise HttpError(status, 'forced failure')
    fake = os.environ.get('REDUB_OPENROUTER_FAKE')
    if fake:
        redub_stop.log_fake('openrouter_tts', text)
        latency = float(os.environ.get('REDUB_OPENROUTER_FAKE_LATENCY') or 0)
        if latency > 0:
            time.sleep(latency)
        shutil.copyfile(fake, wav)
        return
    body = {'model': entry['model'], 'input': text, 'voice': entry['voice'], 'response_format': 'wav'}
    if instructions:
        # delivery goes here, never into input: Gemini reads input aloud word for word
        body['instructions'] = instructions
    post(URL, json.dumps(body), wav, TIMEOUT)


def post(url, body, out, timeout):
    """POST body (a JSON string) to url, the answer into out; raise HttpError for a non-200 answer.
    The key goes in through a curl config on stdin, never on the command line, and the body through a
    temporary file (an audio chunk is too big for an argument)."""
    config = f'header = "Authorization: Bearer {os.environ.get("OPENROUTER_API_KEY", "")}"\n'
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
        f.write(body)
    try:
        r = subprocess.run(['curl', '-s', '--max-time', str(timeout), '-K', '-', '-H', 'Content-Type: application/json',
                            '--data-binary', '@' + f.name, '-o', str(out), '-w', '%{http_code}', url],
                           input=config, capture_output=True, text=True)
    finally:
        os.unlink(f.name)
    if r.returncode:
        raise HttpError(0, f'curl exit {r.returncode}')
    status = int(r.stdout.strip() or 0)
    if status != 200:
        text = Path(out).read_text('utf8', 'replace') if Path(out).exists() else ''
        Path(out).unlink(missing_ok=True)
        raise HttpError(status, text)


def chat_fake(body):
    """The REDUB_OPENROUTER_CHAT_FAKE answer for body, or raise its HttpError."""
    import runpy
    path = os.environ['REDUB_OPENROUTER_CHAT_FAKE']
    mod = CHAT_FAKES.get(path) or CHAT_FAKES.setdefault(path, runpy.run_path(path))
    got = mod['reply'](body)
    if got == 'busy':
        raise HttpError(402, '{"error":{"code":402,"metadata":{"reason":"%s"}}}' % BUSY_REASON)
    if isinstance(got, int):
        raise HttpError(got, 'forced failure')
    return got


CHAT_FAKES = {}


def chat_once(model, text, audio_mp3=None):
    content = [{'type': 'text', 'text': text}]
    if audio_mp3:
        import base64
        content.append({'type': 'input_audio', 'input_audio': {
            'format': 'mp3', 'data': base64.b64encode(Path(audio_mp3).read_bytes()).decode()}})
    body = {'model': model, 'temperature': 0.2, 'reasoning': {'effort': 'low'},
            'messages': [{'role': 'user', 'content': content}]}
    logged = json.loads(json.dumps(body))
    for part in logged['messages'][0]['content']:
        if part['type'] == 'input_audio':
            part['input_audio']['data'] = len(part['input_audio']['data'])
    CHAT_SENT.append(logged)
    if os.environ.get('REDUB_OPENROUTER_CHAT_FAKE'):
        redub_stop.log_fake('openrouter_chat', text)
        latency = float(os.environ.get('REDUB_OPENROUTER_FAKE_LATENCY') or 0)
        if latency > 0:
            time.sleep(latency)
        return chat_fake(body)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / 'reply.json'
        post(CHAT_URL, json.dumps(body), out, CHAT_TIMEOUT)
        try:
            return json.loads(out.read_text())['choices'][0]['message']['content']
        except (ValueError, KeyError, IndexError, TypeError) as e:
            raise HttpError(502, 'unreadable chat answer') from e


def _check_stop(stop, message):
    if redub_stop.requested():
        raise redub_stop.Stopped('stop requested')
    if stop is not None and stop.is_set():
        if stop is redub_stop.EVENT or redub_stop.requested():
            raise redub_stop.Stopped('stop requested')
        raise Stopped(message)


def chat(model, text, audio_mp3=None, stop=None, gate=None):
    """One chat completion; returns the assistant's text. Retries like synth(): 5xx, 408, 429 and timeouts,
    and an in-flight 402 waits. 401/402 raise Stopped; 404 (or a 400 naming the model) raises ModelMissing."""
    gate = gate or Gate(1)
    attempt = busy = 0
    while True:
        _check_stop(stop, 'stopped by another request')
        gate.acquire()
        try:
            _check_stop(stop, 'stopped by another request')
            return chat_once(model, text, audio_mp3)
        except HttpError as e:
            if e.busy:
                gate.busy()
                if busy == len(BUSY_DELAYS):
                    raise
                busy += 1
                wait = BUSY_DELAYS[busy - 1]
            elif e.status in (401, 402):
                raise Stopped(str(e), 'key' if e.status == 401 else 'credit') from e
            elif e.status == 404 or (e.status == 400 and 'model' in str(e).lower()):
                raise ModelMissing(model) from e
            elif (400 <= e.status < 500 and e.status not in (408, 429)) or attempt == len(RETRY_DELAYS):
                raise
            else:
                attempt += 1
                wait = RETRY_DELAYS[attempt - 1]
        finally:
            gate.release()
        pause(wait, stop)


def pause(seconds, stop):
    if os.environ.get('REDUB_OPENROUTER_FAKE') or os.environ.get('REDUB_OPENROUTER_CHAT_FAKE'):
        seconds = float(os.environ.get('REDUB_OPENROUTER_FAKE_DELAY') or 0)
    if seconds <= 0:
        return
    # wake early when another line stops the run or a stop file appears
    if stop is None or stop is redub_stop.EVENT:
        redub_stop.EVENT.wait(seconds)
        return
    end = time.monotonic() + seconds
    while not stop.is_set() and not redub_stop.requested():
        left = end - time.monotonic()
        if left <= 0:
            break
        stop.wait(min(left, 0.05))


def fit_speed(duration, slot, max_speed):
    """atempo for a line: faster up to max_speed when it overruns, a little slower when it is short."""
    slot = max(.25, slot)
    if duration > slot:
        return min(duration / slot, max_speed)
    full = max(FILL * slot, slot - REST)
    if duration < full:
        return max(MIN_SPEED, duration / full)
    return 1.0


def trim(wav, out):
    """Cut leading and trailing silence into out; returns out, or wav when nothing would be left."""
    r = subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', str(wav), '-af', TRIM, str(out)],
                       capture_output=True)
    if r.returncode or not out.exists() or out.stat().st_size < 1000:
        return wav
    return out


def synth(i, text, entry, slot, out_dir, probe, max_speed, stop=None, gate=None, instructions='', stem=None):
    """Render line i to out_dir/{stem}.mp3, retrying 5xx, timeouts and in-flight 402s. Returns its length in seconds.
    Once stop is set (another line hit 401/402) no further request goes out, retries included."""
    stem = str(i) if stem is None else stem
    wav, part, cut = out_dir / f'{stem}.tmp.wav', out_dir / f'{stem}.tmp.mp3', out_dir / f'{stem}.tmp.trim.wav'
    gate = gate or Gate(1)
    attempt = busy = 0
    try:
        while True:
            _check_stop(stop, 'stopped by another line')
            gate.acquire()
            try:
                _check_stop(stop, 'stopped by another line')
                request(i, text, entry, wav, instructions)
                break
            except HttpError as e:
                if e.busy:
                    gate.busy()
                    if busy == len(BUSY_DELAYS):
                        raise
                    busy += 1
                    wait = BUSY_DELAYS[busy - 1]
                elif e.status in (401, 402):
                    raise Stopped(str(e), 'key' if e.status == 401 else 'credit') from e
                elif (400 <= e.status < 500 and e.status not in (408, 429)) or attempt == len(RETRY_DELAYS):
                    raise
                else:
                    attempt += 1
                    wait = RETRY_DELAYS[attempt - 1]
            finally:
                gate.release()
            pause(wait, stop)
        if not probe(wav) > 0:
            raise RuntimeError(f'OpenRouter returned no audio for line {i}')
        source = trim(wav, cut)
        duration = probe(source)
        speed = fit_speed(duration, slot, max_speed)
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', str(source), '-af',
                        f'atempo={speed},loudnorm=I={EDGE_LUFS}:TP=-1.5', '-ar', '24000', '-ac', '1', str(part)],
                       check=True)
        os.replace(part, out_dir / f'{stem}.mp3')
        return duration / speed
    finally:
        wav.unlink(missing_ok=True)
        part.unlink(missing_ok=True)
        cut.unlink(missing_ok=True)


def lines(indexes, cues, slot, entry, out_dir, progress, probe, max_speed, instructions=None, names=None, on_line=None):
    """instructions: {line: TTS delivery text}, optional. Returns (lengths {i: seconds}, failed [i], stopped: None | 'key' | 'credit').
    After a 401 or a credit 402 nothing new starts."""
    lengths, failed = {}, []
    stop = threading.Event()
    reason = []
    workers = concurrency()
    gate = Gate(workers)
    lock = threading.Lock()
    stem_of = (lambda i: names[i]) if names is not None else str

    def one(i):
        if stop.is_set() or redub_stop.requested():
            return
        try:
            length = synth(i, cues[i][2], entry, slot[i], out_dir, probe, max_speed, stop, gate,
                           (instructions or {}).get(i, ''), stem=stem_of(i))
            with lock:
                lengths[i] = length
                if on_line:
                    on_line(i, length, 'main')
        except redub_stop.Stopped:
            return
        except Stopped as e:
            if not stop.is_set():
                reason.append(e.reason)
            stop.set()
            print(f'OpenRouter stopped at line {i}: {e}', flush=True, file=__import__('sys').stderr)
        except Exception as e:  # noqa: BLE001 - the line falls back
            print(f'OpenRouter failed on line {i}: {type(e).__name__}: {redact(e)[:200]}',
                  flush=True, file=__import__('sys').stderr)
        finally:
            progress()

    with cf.ThreadPoolExecutor(workers) as pool:
        list(pool.map(one, indexes))
    failed = [i for i in indexes if i not in lengths]
    return lengths, failed, (reason[0] if reason else 'credit') if stop.is_set() else None
