"""One place for env and default paths (same rules as env.cjs).

REDUB_* first; the old SABAI_* names only for values a running install uses. Default folders fall back to the
old sabai ones when the new ones do not exist yet. Never creates anything."""
import json
import os
import sys
from pathlib import Path

LEGACY = ('PORT', 'HOSTS', 'DATA', 'LIBRARY', 'KEYS')


def get(name, env=None):
    env = os.environ if env is None else env
    if env.get('REDUB_' + name):
        return env['REDUB_' + name]
    if name in LEGACY and env.get('SABAI_' + name):
        return env['SABAI_' + name]
    return None


def _fallback(fresh, old):
    return old if not fresh.exists() and old.exists() else fresh


def data_dir(env=None, home=None):
    home = Path(home) if home else Path.home()
    got = get('DATA', env)
    return Path(got) if got else _fallback(home / '.local/share/redub', home / '.local/share/sabai')


def keys_file(env=None, home=None):
    home = Path(home) if home else Path.home()
    got = get('KEYS', env)
    return Path(got) if got else _fallback(home / '.config/redub/keys.env', home / '.config/sabai/keys.env')


def library_dir(env=None, home=None):
    got = get('LIBRARY', env)
    return Path(got) if got else data_dir(env, home) / 'library'


def cache_dir(env=None, home=None):
    """Models (Piper, Whisper, NLLB) and the service log."""
    home = Path(home) if home else Path.home()
    got = get('CACHE', env)
    return Path(got) if got else _fallback(home / '.cache/redub', home / '.cache/sabai')


def torch_home(env=None, home=None):
    return cache_dir(env, home) / 'torch'


def feature_ready(feature_id, env=None, home=None):
    """Every file of the feature (features.json) is there and not empty."""
    features = json.loads(Path(__file__).with_name('features.json').read_text(encoding='utf-8'))
    cache = cache_dir(env, home)
    for name in features[feature_id]['files']:
        found = list(cache.glob(name))
        if not found or any(not f.is_file() or not f.stat().st_size for f in found):
            return False
    return True


def fail(code, **params):
    """End with a reason the service can put into words: one line on stderr (service.cjs failureLine), exit 3."""
    print('REDUB_ERROR ' + json.dumps({'code': code, **params}), file=sys.stderr, flush=True)
    sys.exit(3)
