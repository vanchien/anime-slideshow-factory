import json
import pathlib
import tempfile
import urllib.error
import urllib.parse
import urllib.request

import numpy as np
import soundfile as sf


def make_voicevox_ref(path: pathlib.Path) -> str:
    text = "こんにちは。テスト音声です。"
    query_url = "http://127.0.0.1:50021/audio_query?" + urllib.parse.urlencode({"text": text, "speaker": 2})
    query = urllib.request.urlopen(query_url, timeout=5).read()
    req = urllib.request.Request(
        "http://127.0.0.1:50021/synthesis?speaker=2",
        data=query,
        headers={"Content-Type": "application/json"},
    )
    wav = urllib.request.urlopen(req, timeout=60).read()
    path.write_bytes(wav)
    return text


def make_tone_ref(path: pathlib.Path) -> str:
    sr = 32000
    t = np.linspace(0, 4, sr * 4, False)
    sig = 0.15 * np.sin(2 * np.pi * 220 * t)
    sf.write(str(path), sig.astype("float32"), sr)
    return "あいうえお"


def main() -> None:
    ref = pathlib.Path(tempfile.gettempdir()) / "jp_ref_voice.wav"
    try:
        prompt = make_voicevox_ref(ref)
        print("ref from voicevox", ref, ref.stat().st_size)
    except Exception as exc:  # noqa: BLE001
        print("voicevox unavailable", exc)
        prompt = make_tone_ref(ref)
        print("ref tone", ref)

    body = {
        "text": "雨が降る。葵は傘を差す。",
        "text_lang": "ja",
        "ref_audio_path": str(ref),
        "prompt_text": prompt,
        "prompt_lang": "ja",
        "top_k": 5,
        "top_p": 0.85,
        "temperature": 0.7,
        "speed_factor": 1.0,
        "text_split_method": "cut5",
        "media_type": "wav",
        "streaming_mode": False,
    }
    req = urllib.request.Request(
        "http://127.0.0.1:9880/tts",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            data = resp.read()
            out = pathlib.Path(tempfile.gettempdir()) / "jp_tts_out.wav"
            out.write_bytes(data)
            print("ok bytes", len(data), "saved", out)
    except urllib.error.HTTPError as exc:
        print("tts failed", exc.code, exc.read().decode("utf-8", "ignore"))
    except Exception as exc:  # noqa: BLE001
        print("tts failed", exc)


if __name__ == "__main__":
    main()
