"""Detect the spoken language at several points of a long audio file.

Usage: detect_language.py <ffmpeg> <audio> <out.json> <start1,start2,...> [seconds]

One short sample from the very start of a podcast is often music / a jingle, which Whisper happily
labels as some random language. Sampling the middle of the file and voting avoids false alarms.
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
    try:
        sys.stdout.buffer.write((raw + "\n").encode("utf-8", errors="replace"))
        sys.stdout.buffer.flush()
    except Exception:  # noqa: BLE001
        pass


def extract(ffmpeg: str, audio: Path, start: float, seconds: float):
    wav_path = Path(tempfile.gettempdir()) / f"jtts_lang_{uuid.uuid4().hex}.wav"
    try:
        subprocess.run(
            [
                ffmpeg, "-y", "-ss", f"{start:.2f}", "-i", str(audio), "-t", f"{seconds:.2f}",
                "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", str(wav_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with wave.open(str(wav_path), "rb") as handle:
            frames = handle.readframes(handle.getnframes())
        return np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    finally:
        try:
            wav_path.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass


def main() -> int:
    if len(sys.argv) < 5:
        emit({"ok": False, "message": "Usage: detect_language.py <ffmpeg> <audio> <out.json> <starts>"}, None)
        return 2
    ffmpeg = sys.argv[1]
    audio = Path(sys.argv[2])
    sidecar = Path(sys.argv[3])
    starts = [float(item) for item in sys.argv[4].split(",") if item.strip()]
    seconds = float(sys.argv[5]) if len(sys.argv) > 5 else 20.0
    if not audio.exists():
        emit({"ok": False, "message": f"Missing audio: {audio}"}, sidecar)
        return 1
    try:
        from faster_whisper import WhisperModel

        model_name = (os.environ.get("ASF_WHISPER_MODEL") or "small").strip() or "small"
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        samples = []
        for start in starts:
            try:
                samples_np = extract(ffmpeg, audio, start, seconds)
            except Exception:  # noqa: BLE001
                continue
            if len(samples_np) < 16000 * 3:
                continue
            try:
                try:
                    lang, prob, _ = model.detect_language(samples_np, vad_filter=True)
                except TypeError:
                    lang, prob, _ = model.detect_language(samples_np)
            except Exception:  # noqa: BLE001
                continue
            samples.append(
                {"start": round(start, 1), "language": (lang or "").lower(), "probability": round(float(prob or 0), 3)}
            )
        emit({"ok": True, "samples": samples}, sidecar)
        return 0
    except Exception as exc:  # noqa: BLE001
        emit({"ok": False, "message": str(exc).encode("ascii", "replace").decode("ascii")}, sidecar)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
