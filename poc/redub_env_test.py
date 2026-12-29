"""redub_env: the same cases as env.test.cjs."""
import subprocess
import sys
import tempfile
from pathlib import Path

import redub_env as e


def tree(d):
    return sorted(str(p) for p in Path(d).rglob('*'))


def main():
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        assert e.get('PORT', {'SABAI_PORT': '1', 'REDUB_PORT': '2'}) == '2'
        assert e.get('PORT', {'SABAI_PORT': '1'}) == '1'
        for n in ('HOSTS', 'DATA', 'LIBRARY', 'KEYS'):
            assert e.get(n, {'SABAI_' + n: 'x'}) == 'x', n
        assert e.get('EDGE_FAIL', {'SABAI_EDGE_FAIL': 'x'}) is None
        assert e.get('EDGE_FAIL', {'REDUB_EDGE_FAIL': 'y'}) == 'y'

        h1 = tmp / 'h1'; h1.mkdir()
        assert e.data_dir({}, h1) == h1 / '.local/share/redub'
        assert e.keys_file({}, h1) == h1 / '.config/redub/keys.env'
        assert e.library_dir({}, h1) == h1 / '.local/share/redub/library'

        h2 = tmp / 'h2'; (h2 / '.local/share/sabai').mkdir(parents=True)
        assert e.data_dir({}, h2) == h2 / '.local/share/sabai'
        assert e.library_dir({}, h2) == h2 / '.local/share/sabai/library'

        h3 = tmp / 'h3'; (h3 / '.local/share/sabai').mkdir(parents=True); (h3 / '.local/share/redub').mkdir(parents=True)
        assert e.data_dir({}, h3) == h3 / '.local/share/redub'

        h4 = tmp / 'h4'; (h4 / '.config/sabai').mkdir(parents=True); (h4 / '.config/sabai/keys.env').write_text('')
        (h4 / '.local/share/redub').mkdir(parents=True)
        assert e.keys_file({}, h4) == h4 / '.config/sabai/keys.env'
        assert e.data_dir({}, h4) == h4 / '.local/share/redub'

        assert e.data_dir({'REDUB_DATA': '/d'}, h2) == Path('/d')
        assert e.data_dir({'SABAI_DATA': '/s'}, h3) == Path('/s')
        assert e.library_dir({'REDUB_DATA': '/d'}, h2) == Path('/d/library')
        assert e.keys_file({'REDUB_KEYS': '/k'}, h4) == Path('/k')

        assert e.cache_dir({}, h1) == h1 / '.cache/redub'
        h5 = tmp / 'h5'; (h5 / '.cache/sabai').mkdir(parents=True)
        assert e.cache_dir({}, h5) == h5 / '.cache/sabai'
        (h5 / '.cache/redub').mkdir(parents=True)
        assert e.cache_dir({}, h5) == h5 / '.cache/redub'
        assert e.cache_dir({'REDUB_CACHE': '/c'}, h5) == Path('/c')

        c = tmp / 'models'
        env = {'REDUB_CACHE': str(c)}
        assert e.torch_home(env, h1) == c / 'torch'
        assert not e.feature_ready('nllb', env=env)
        (c / 'nllb').mkdir(parents=True)
        for n in ('config.json', 'shared_vocabulary.txt', 'sentencepiece.bpe.model', 'model.bin'):
            (c / 'nllb' / n).write_text('x')
        assert e.feature_ready('nllb', env=env)
        (c / 'nllb/model.bin').write_text('')
        assert not e.feature_ready('nllb', env=env)
        assert not e.feature_ready('demucs', env=env)
        (c / 'torch/hub/checkpoints').mkdir(parents=True)
        (c / 'torch/hub/checkpoints/955717e8-abc.th').write_text('x')
        assert e.feature_ready('demucs', env=env)

        before = tree(tmp)
        for h in (h1, h2, h3, h4):
            e.data_dir({}, h); e.keys_file({}, h); e.library_dir({}, h); e.cache_dir({}, h)
        assert tree(tmp) == before
    # fail(): one machine-readable line on stderr and exit 3
    r = subprocess.run([sys.executable, '-c', "import redub_env; redub_env.fail('feature-missing', feature='nllb')"],
                       cwd=Path(__file__).resolve().parent, capture_output=True, text=True)
    assert r.returncode == 3, r
    assert r.stderr.splitlines()[-1] == 'REDUB_ERROR {"code": "feature-missing", "feature": "nllb"}', r.stderr
    print('redub_env_test: ok')


if __name__ == '__main__':
    main()
