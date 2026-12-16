"""Transcribe the first ~8s of a reference clip for GPT-SoVITS prompt_text.

Windows consoles often use a charmap codec that cannot print Japanese.
Always emit UTF-8 bytes and optionally write a JSON sidecar file.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import uuid
import wave
from pathlib import Path

import numpy as np


def emit(payload: dict, sidecar: Path | None) -> None:
    raw = json.dumps(payload, ensure_ascii=True)
    if sidecar:
        sidecar.write_text(raw, encoding="utf-8")
    data = (raw + "\n").encode("utf-8", errors="replace")
    try:
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    except Exception:
        try:
            sys.stdout.write(raw + "\n")
            sys.stdout.flush()
        except Exception:
            pass


SENTENCE_END = set("。！？!?.…")
CLAUSE_END = set("、，,;；:：")
SPACED_LANGS = {"en", "ko"}


def punctuate_by_pauses(segments, lang: str) -> str:
    """Rebuild the transcript from word timings, adding a comma / full stop where the speaker paused."""
    words = []
    for segment in segments:
        for word in getattr(segment, "words", None) or []:
            token = (word.word or "")
            if token.strip():
                words.append((token, float(word.start), float(word.end)))
    if len(words) < 3:
        return ""
    spaced = lang in SPACED_LANGS
    comma = "," if spaced else "、"
    stop = "." if spaced else "。"
    out = ""
    for index, (token, start, end) in enumerate(words):
        out += token
        if index + 1 >= len(words):
            break
        gap = words[index + 1][1] - end
        stripped = out.rstrip()
        if not stripped or stripped[-1] in SENTENCE_END or stripped[-1] in CLAUSE_END:
            continue
        if gap >= 0.75:
            out = stripped + stop + (" " if spaced else "")
        elif gap >= 0.3:
            out = stripped + comma + (" " if spaced else "")
    return " ".join(out.split()) if spaced else "".join(out.split())

def main() -> int:
    if len(sys.argv) < 3:
        emit({"ok": False, "message": "Usage: transcribe_ref.py <ffmpeg> <audio> [out.json]"}, None)
        return 2
    ffmpeg = sys.argv[1]
    audio = Path(sys.argv[2])
    sidecar = Path(sys.argv[3]) if len(sys.argv) > 3 else None
    if not audio.exists():
        emit({"ok": False, "message": f"Missing audio: {audio}"}, sidecar)
        return 1

    wav_path = Path(tempfile.gettempdir()) / f"jtts_asr_{uuid.uuid4().hex}.wav"
    try:
        subprocess.run(
            [
                ffmpeg,
                "-y",
                "-i",
                str(audio),
                "-af",
                "silenceremove=start_periods=1:start_duration=0.15:start_threshold=-40dB:detection=peak",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-sample_fmt",
                "s16",
                "-t",
                "8",
                str(wav_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with wave.open(str(wav_path), "rb") as handle:
            frames = handle.readframes(handle.getnframes())
            rate = handle.getframerate()
            audio_np = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
            duration_sec = len(audio_np) / float(rate or 16000)

        from faster_whisper import WhisperModel

        # small >> base for Japanese diction/pitch phrases used as GPT-SoVITS prompt_text.
        # int8 CPU keeps local clone flow offline and practical on consumer GPUs busy with SoVITS.
        model_name = (os.environ.get("ASF_WHISPER_MODEL") or "small").strip() or "small"
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        supported = {"ja", "en", "zh", "yue", "ko"}
        requested = (sys.argv[4] if len(sys.argv) > 4 else "").strip().lower()
        if requested not in supported:
            requested = "ja"

        # The user chooses the language BEFORE cloning, so Whisper is forced to it.
        # A separate detection pass tells the app when the audio is clearly another language.
        detected = ""
        detected_prob = 0.0
        try:
            det_lang, det_prob, _ = model.detect_language(audio_np)
            detected = (det_lang or "").lower()
            detected_prob = float(det_prob or 0)
        except Exception:  # noqa: BLE001
            pass

        def run_transcribe(lang: str):
            return model.transcribe(
                audio_np,
                language=lang,
                beam_size=5,
                vad_filter=True,
                condition_on_previous_text=False,
                word_timestamps=True,
            )

        try:
            segments, info = run_transcribe(requested)
        except Exception:  # noqa: BLE001
            # Older Whisper builds have no Cantonese token — Mandarin is the closest fallback.
            segments, info = run_transcribe("zh" if requested == "yue" else requested)
        segments = list(segments)
        text = "".join(segment.text for segment in segments).strip()
        text = " ".join(text.split())
        raw_text = text
        # Mark the pauses the speaker really made: GPT-SoVITS ties pause length to punctuation in the
        # prompt, so a transcript without them makes the clone run phrases together.
        text = punctuate_by_pauses(segments, requested) or text
        if not text:
            emit({"ok": False, "message": "Khong nhan duoc loi thoai tu audio mau."}, sidecar)
            return 1
        emit(
            {
                "ok": True,
                "text": text,
                "rawText": raw_text,
                "language": requested,
                "detectedLanguage": detected,
                "detectedProbability": round(detected_prob, 3),
                "durationSec": round(duration_sec, 2),
                "languageProbability": round(float(info.language_probability or 0), 3),
                "asrModel": model_name,
            },
            sidecar,
        )
        return 0
    except Exception as exc:  # noqa: BLE001
        emit({"ok": False, "message": str(exc).encode("ascii", "replace").decode("ascii")}, sidecar)
        return 1
    finally:
        try:
            wav_path.unlink(missing_ok=True)
        except Exception:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
