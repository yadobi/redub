# From the repository root:
# uv run --no-project --python 3.12 --with piper_tts==1.9.1 --with tltk==1.16 --with unicode-rbnf==2.5.2 poc/fixtures/make_voice0.py
import json
from pathlib import Path

from piper_tts import PiperVoice, SynthesisConfig

fixtures = Path(__file__).parent
text = json.loads((fixtures / 'g2p.json').read_text())[0]['text']
voice = PiperVoice.load(Path.home() / '.cache/redub/th_TH-tsync2-medium.onnx')
config = SynthesisConfig(noise_scale=0, length_scale=1, noise_w_scale=0)
with (fixtures / 'voice0.pcm').open('wb') as pcm:
    for chunk in voice.synthesize(text, config):
        pcm.write(chunk.audio_float_array.astype('<f4').tobytes())
