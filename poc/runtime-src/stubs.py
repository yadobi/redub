import sys
import types

sys.path.insert(0, '/lib/redub')


# TLTK imports these for APIs outside the Thai phonemizer's syllable path.
class _Any(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        return type(name, (), {'__init__': lambda self, *args, **kwargs: None})


for name in (
    'numpy', 'pandas', 'nltk', 'nltk.tag', 'nltk.tag.perceptron',
    'nltk.parse', 'nltk.parse.malt', 'sklearn', 'sklearn.ensemble',
    'sklearn.feature_extraction', 'sklearn.pipeline', 'sklearn_crfsuite',
):
    sys.modules[name] = _Any(name)
sys.modules['nltk.parse'].malt = sys.modules['nltk.parse.malt']
