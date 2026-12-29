"""Translate timed lines to Thai with a chat model on OpenRouter (OPENROUTER_API_KEY).

Same prompt, batches, ID check, Thai check and shortening pass as gemini_translate (agy); only the
transport differs. OpenRouter chat has no tools, so the text from the video can only ever be data."""
import threading

import gemini_translate
import redub_stop
from providers import openrouter


def _make_ask(gate, stop):
    def ask(prompt, payload, model):
        if redub_stop.requested():
            raise redub_stop.Stopped('stop requested')
        if not prompt.endswith('INPUT:\n'):
            prompt += '\n\nINPUT:\n'
        try:
            return openrouter.chat(model, prompt + payload, stop=stop, gate=gate)
        except (openrouter.Stopped, openrouter.ModelMissing):
            if stop is not redub_stop.EVENT:
                stop.set()      # a dead key, no credit or no model: the other batches stop too
            raise
    return ask


def translate_openrouter(rows, video=None, model=openrouter.DEFAULT_MODEL):
    gate = openrouter.Gate(gemini_translate.WORKERS)
    stop = threading.Event()
    return gemini_translate.translate_gemini(rows, video, model, ask=_make_ask(gate, stop), label='OpenRouter')


def translate_span(rows, first, last, video=None, model=openrouter.DEFAULT_MODEL):
    if redub_stop.requested():
        raise redub_stop.Stopped('stop requested')
    model = model or openrouter.DEFAULT_MODEL
    ask = _make_ask(openrouter.Gate(1), redub_stop.EVENT)
    return gemini_translate.run_batch(rows, first, last + 1, video=video, model=model, ask=ask, label='OpenRouter')
