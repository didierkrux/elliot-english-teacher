"""Elliot's main voice: Paul (Pocket TTS), one model per language. Same protocol as worker.py, which takes over if this one fails."""
import base64, json, os, sys

DOWNLOAD = '--download' in sys.argv
if not DOWNLOAD:
    os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
out = os.fdopen(os.dup(1), 'w', encoding='utf-8')
os.dup2(2, 1)  # keep library messages off the answer channel

import numpy as np
from pocket_tts import TTSModel

LANGUAGES = {'fr': 'french', 'en': 'english', 'es': 'spanish'}
models = {code: TTSModel.load_model(language=name) for code, name in LANGUAGES.items()}
voices = {code: model.get_state_for_audio_prompt('paul') for code, model in models.items()}
RATE = models['fr'].sample_rate


def clean(wave, keep=0.06, level=0.11):
    """Cut the silence at each end and give every phrase the same loudness: the models differ from one phrase to the next."""
    loud = np.flatnonzero(np.abs(wave) > 0.008)
    if not len(loud):
        return wave[:0]
    pad = int(RATE * keep)
    wave = wave[max(0, loud[0] - pad):loud[-1] + pad].copy()
    fade = min(pad // 2, len(wave) // 2)
    wave[:fade] *= np.linspace(0, 1, fade)
    wave[len(wave) - fade:] *= np.linspace(1, 0, fade)
    voiced = wave[np.abs(wave) > 0.01]
    return wave * min(level / float(np.sqrt((voiced ** 2).mean())), 6) if len(voiced) else wave


def speak(parts):
    clips = []
    for part in parts:
        wave = models[part['lang']].generate_audio(voices[part['lang']], part['text'])
        if clips:
            clips.append(np.zeros(int(RATE * 0.14), dtype=np.float32))
        clips.append(clean(np.asarray(wave.numpy(), dtype=np.float32).squeeze()))
    wave = np.concatenate(clips)
    peak = float(np.abs(wave).max()) if len(wave) else 0
    if peak > 0.95:
        wave = wave * (0.95 / peak)
    return (wave * 32767).astype('<i2').tobytes()


speak([{'text': 'Bonjour !', 'lang': 'fr'}, {'text': 'Hello!', 'lang': 'en'}, {'text': '¡Hola!', 'lang': 'es'}])
if DOWNLOAD:
    sys.exit(0)
print(json.dumps({'ready': True}), file=out, flush=True)
for line in sys.stdin:
    job = {}
    try:
        job = json.loads(line)
        answer = {'id': job['id'], 'sampleRate': RATE, 'pcmBase64': base64.b64encode(speak(job['parts'])).decode()}
    except Exception as error:
        answer = {'id': job.get('id'), 'error': str(error)[:200]}
    print(json.dumps(answer), file=out, flush=True)
