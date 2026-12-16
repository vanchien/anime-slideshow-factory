"""Fine-tune GPT-SoVITS (v2ProPlus) on one speaker so the clone learns their intonation and pauses.

Usage: finetune_voice.py <config.json>

config = {
  "repo": GPT-SoVITS repo dir, "ffmpeg": ffmpeg path, "sources": [audio paths],
  "lang": "ja"|"en"|"zh"|"ko"|"yue", "workDir": scratch dir, "outDir": where weights go,
  "expName": ascii name, "maxSpeechSec": 1200, "sovitsEpochs": 8, "gptEpochs": 15,
  "holdout": 4
}

Progress lines on stdout: {"type":"progress","stage":..,"percent":..,"detail":..}
Last line: {"type":"result","ok":true,"gpt":..,"sovits":..,"clips":..,"speechSec":..,"holdout":[..]}
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import wave
from pathlib import Path

import numpy as np

RATE = 32000
SENTENCE_END = set("。！？!?.…")
CLAUSE_END = set("、，,;；:：")
SPACED_LANGS = {"en", "ko"}
CLIP_MIN_SEC = 2.0
CLIP_MAX_SEC = 11.0
CLIP_BREAK_GAP = 0.55
COMMA_GAP = 0.25
# Bump when the slicing rules change so cached datasets are rebuilt.
DATASET_VERSION = 2


def emit(payload: dict) -> None:
    sys.stdout.buffer.write((json.dumps(payload, ensure_ascii=True) + "\n").encode("utf-8"))
    sys.stdout.buffer.flush()


def progress(stage: str, percent: float, detail: str) -> None:
    emit({"type": "progress", "stage": stage, "percent": round(percent, 1), "detail": detail})


def fail(message: str) -> int:
    emit({"type": "result", "ok": False, "message": message})
    return 1


def decode(ffmpeg: str, source: str, max_sec: float) -> np.ndarray:
    raw = subprocess.run(
        [ffmpeg, "-v", "error", "-i", source, "-t", str(int(max_sec)), "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
        check=True,
        stdout=subprocess.PIPE,
    ).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def load_whisper(prefer_gpu: bool = True):
    from faster_whisper import WhisperModel

    name = (os.environ.get("ASF_WHISPER_MODEL") or "small").strip() or "small"
    if prefer_gpu:
        try:
            import torch  # ships the cuBLAS / cuDNN DLLs CTranslate2 needs on Windows

            torch_lib = Path(torch.__file__).parent / "lib"
            if hasattr(os, "add_dll_directory") and torch_lib.exists():
                os.add_dll_directory(str(torch_lib))
                os.environ["PATH"] = str(torch_lib) + os.pathsep + os.environ.get("PATH", "")
            import ctranslate2

            if ctranslate2.get_cuda_device_count() > 0:
                return WhisperModel(name, device="cuda", compute_type="float16")
        except Exception:  # noqa: BLE001
            pass
    return WhisperModel(name, device="cpu", compute_type="int8")


def transcribe_words(model, audio: np.ndarray, lang: str):
    audio16 = audio[:: 2] if RATE == 32000 else audio  # 32k -> 16k (whisper input)
    try:
        segments, _ = model.transcribe(
            audio16, language=lang, beam_size=5, vad_filter=True,
            condition_on_previous_text=False, word_timestamps=True,
        )
    except Exception:  # noqa: BLE001
        segments, _ = model.transcribe(
            audio16, language="zh" if lang == "yue" else lang, beam_size=5, vad_filter=True,
            condition_on_previous_text=False, word_timestamps=True,
        )
    words = []
    for segment in segments:
        for word in getattr(segment, "words", None) or []:
            token = word.word or ""
            if token.strip() and word.end > word.start:
                words.append((token, float(word.start), float(word.end), float(getattr(word, "probability", 1.0))))
    return words


def build_clips(words, lang: str):
    """Group words into whole phrases; commas / full stops mark where the speaker really paused."""
    spaced = lang in SPACED_LANGS
    comma = "," if spaced else "、"
    stop = "." if spaced else "。"
    clips = []
    current: list = []

    mid_phrase = [False]

    def close(forced: bool = False):
        if not current:
            return
        if forced or mid_phrase[0]:
            # A phrase cut by the length limit has no real start/end: a full stop there would teach
            # the model a false sentence ending, so both halves are skipped.
            mid_phrase[0] = forced
            current.clear()
            return
        start, end = current[0][1], current[-1][2]
        if end - start >= CLIP_MIN_SEC and sum(w[3] for w in current) / len(current) >= 0.55:
            text = ""
            for index, (token, _, w_end, _) in enumerate(current):
                text += token
                if index + 1 < len(current):
                    gap = current[index + 1][1] - w_end
                    tail = text.rstrip()
                    if tail and tail[-1] not in SENTENCE_END and tail[-1] not in CLAUSE_END and gap >= COMMA_GAP:
                        text = tail + comma + (" " if spaced else "")
            text = " ".join(text.split()) if spaced else "".join(text.split())
            if text and text[-1] not in SENTENCE_END and text[-1] not in CLAUSE_END:
                text += stop
            elif text and text[-1] in CLAUSE_END:
                text = text[:-1] + stop
            clips.append({"start": start, "end": end, "text": text})
        current.clear()

    def best_split() -> int:
        """Index after which the running phrase pauses longest (sentence/clause marks count extra)."""
        best, best_value = -1, 0.0
        for k in range(len(current) - 1):
            if current[k][2] - current[0][1] < CLIP_MIN_SEC:
                continue
            gap = current[k + 1][1] - current[k][2]
            mark = current[k][0].strip()[-1:]
            value = gap + (0.3 if mark in SENTENCE_END else 0.12 if mark in CLAUSE_END else 0.0)
            if value > best_value:
                best, best_value = k, value
        return best if best_value >= 0.15 else -1

    for word in words:
        if current:
            gap = word[1] - current[-1][2]
            length_if_added = word[2] - current[0][1]
            ends_sentence = current[-1][0].strip()[-1:] in SENTENCE_END
            if gap >= 1.5:
                close()
            elif length_if_added > CLIP_MAX_SEC:
                k = best_split()
                if k < 0:
                    close(forced=True)
                else:
                    rest = current[k + 1:]
                    del current[k + 1:]
                    close()
                    current.extend(rest)
            elif current[-1][2] - current[0][1] >= 3.0 and (gap >= CLIP_BREAK_GAP or (ends_sentence and gap >= 0.25)):
                close()
        current.append(word)
    close()
    return clips


def write_wav(path: Path, samples: np.ndarray) -> None:
    pcm = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes(pcm.tobytes())


def run_step(python: str, repo: Path, script: str, env_extra: dict, log_path: Path, args: list | None = None) -> None:
    env = os.environ.copy()
    env.update({k: str(v) for k, v in env_extra.items()})
    env["PYTHONIOENCODING"] = "utf-8"
    here = Path(__file__).resolve().parent
    env["PYTHONPATH"] = os.pathsep.join(
        [str(here / "shim"), str(here / "train_shim"), str(repo), str(repo / "GPT_SoVITS"), env.get("PYTHONPATH", "")]
    )
    with open(log_path, "ab") as log:
        log.write(f"\n===== {script} {args or ''}\n".encode("utf-8"))
        log.flush()
        proc = subprocess.run([python, "-s", script, *(args or [])], cwd=str(repo), env=env, stdout=log, stderr=log)
    if proc.returncode != 0:
        tail = log_path.read_text(encoding="utf-8", errors="replace")[-1500:]
        raise RuntimeError(f"{script} failed ({proc.returncode}): {tail}")


def main() -> int:
    if len(sys.argv) < 2:
        return fail("Usage: finetune_voice.py <config.json>")
    cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    repo = Path(cfg["repo"]).resolve()
    ffmpeg = cfg["ffmpeg"]
    lang = (cfg.get("lang") or "ja").lower()
    work = Path(cfg["workDir"]).resolve()
    out_dir = Path(cfg["outDir"]).resolve()
    exp = cfg.get("expName") or "voice"
    max_speech = float(cfg.get("maxSpeechSec") or 1200)
    s2_epochs = int(cfg.get("sovitsEpochs") or 8)
    s1_epochs = int(cfg.get("gptEpochs") or 15)
    holdout_n = int(cfg.get("holdout") or 4)
    python = sys.executable

    wav_dir = work / "wavs"
    list_path = work / "dataset.list"
    dataset_path = work / "dataset.json"
    dataset_key = json.dumps([DATASET_VERSION, cfg.get("sources"), lang, max_speech, holdout_n], ensure_ascii=True)
    cached = None
    if dataset_path.exists():
        try:
            cached = json.loads(dataset_path.read_text(encoding="utf-8"))
            if cached.get("key") != dataset_key or not all(Path(e["path"]).exists() for e in cached["entries"]):
                cached = None
        except Exception:  # noqa: BLE001
            cached = None
    if cached is None and work.exists():
        shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(work / "exp", ignore_errors=True)
    for stale in ("train.log", "s1.yaml", "s2.json"):
        (work / stale).unlink(missing_ok=True)
    wav_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = work / "train.log"

    if cached is not None:
        entries, holdout, speech = cached["entries"], cached["holdout"], float(cached["speechSec"])
        progress("asr", 20, f"Dùng lại {len(entries)} câu đã cắt · {speech / 60:.1f} phút lời nói")
    else:
        built = build_dataset(cfg, ffmpeg, lang, wav_dir, max_speech, holdout_n)
        if isinstance(built, str):
            return fail(built)
        entries, holdout, speech = built
        dataset_path.write_text(
            json.dumps({"key": dataset_key, "entries": entries, "holdout": holdout, "speechSec": speech},
                       ensure_ascii=False),
            encoding="utf-8",
        )
    list_path.write_text(
        "\n".join(f"{e['name']}|{exp}|{lang}|{e['text']}" for e in entries) + "\n", encoding="utf-8"
    )
    return train(cfg, repo, work, out_dir, exp, lang, list_path, wav_dir, log_path, entries, holdout, speech,
                 s2_epochs, s1_epochs, python)


def build_dataset(cfg: dict, ffmpeg: str, lang: str, wav_dir: Path, max_speech: float, holdout_n: int):
    """Transcribe the sources and slice them into whole phrases. Returns an error string on failure."""
    progress("asr", 2, "Đang nạp Whisper để chép lời audio gốc…")
    model = load_whisper()
    entries = []
    holdout = []
    speech = 0.0
    sources = [s for s in cfg.get("sources") or [] if s and Path(s).exists()]
    if not sources:
        return "Không tìm thấy file audio gốc để huấn luyện."
    per_source = max_speech / len(sources)
    for s_index, source in enumerate(sources):
        progress("asr", 4 + 16 * s_index / len(sources), f"Chép lời + cắt câu: {Path(source).name}")
        # Decode a bit more than needed: silences are dropped from the speech budget.
        audio = decode(ffmpeg, source, per_source * 1.6 + 30)
        try:
            words = transcribe_words(model, audio, lang)
        except Exception:  # noqa: BLE001
            model = load_whisper(prefer_gpu=False)
            words = transcribe_words(model, audio, lang)
        clips = build_clips(words, lang)
        taken = 0.0
        for clip in clips:
            if taken >= per_source:
                break
            a = max(0, int((clip["start"] - 0.12) * RATE))
            b = min(len(audio), int((clip["end"] + 0.18) * RATE))
            segment = audio[a:b]
            peak = float(np.max(np.abs(segment))) if segment.size else 0
            if peak < 0.02:
                continue
            name = f"s{s_index}_{len(entries) + len(holdout):05d}.wav"
            write_wav(wav_dir / name, segment * min(1.0, 0.95 / peak))
            row = {"name": name, "path": str(wav_dir / name), "text": clip["text"], "sec": round((b - a) / RATE, 2)}
            # Every ~12th clip is kept out of training so the result is judged on unseen speech.
            if len(holdout) < holdout_n and (len(entries) + len(holdout)) % 12 == 6 and 3.0 <= row["sec"] <= 10.0:
                holdout.append(row)
            else:
                entries.append(row)
                taken += row["sec"]
        speech += taken
    del model
    # Short sources rarely reach the every-12th pick: hold out the last phrases instead (never trained on).
    while len(holdout) < min(2, holdout_n) and len(entries) >= 10:
        moved = next((e for e in reversed(entries) if 3.0 <= e["sec"] <= 10.0), None)
        if moved is None:
            break
        entries.remove(moved)
        holdout.append(moved)
        speech -= moved["sec"]
    if len(entries) < 8 or speech < 45:
        return f"Audio gốc quá ít lời nói rõ ({speech:.0f}s). Cần ít nhất ~1 phút, tốt nhất 5–20 phút."
    progress("asr", 20, f"Đã cắt {len(entries)} câu · {speech / 60:.1f} phút lời nói")
    return entries, holdout, speech


def train(cfg, repo, work, out_dir, exp, lang, list_path, wav_dir, log_path, entries, holdout, speech,
          s2_epochs, s1_epochs, python) -> int:

    # 2 · features
    opt_dir = work / "exp"
    opt_dir.mkdir(parents=True, exist_ok=True)
    pm = repo / "GPT_SoVITS" / "pretrained_models"
    s2g = pm / "v2Pro" / "s2Gv2ProPlus.pth"
    s2d = pm / "v2Pro" / "s2Dv2ProPlus.pth"
    s1 = pm / "s1v3.ckpt"
    base_env = {
        "inp_text": list_path, "inp_wav_dir": wav_dir, "exp_name": exp, "opt_dir": opt_dir,
        "i_part": 0, "all_parts": 1, "_CUDA_VISIBLE_DEVICES": 0, "is_half": "True", "version": "v2ProPlus",
    }
    progress("prep", 22, "Trích đặc trưng chữ/âm vị (BERT)…")
    run_step(python, repo, "GPT_SoVITS/prepare_datasets/1-get-text.py",
             {**base_env, "bert_pretrained_dir": pm / "chinese-roberta-wwm-ext-large"}, log_path)
    part = opt_dir / "2-name2text-0.txt"
    (opt_dir / "2-name2text.txt").write_text(part.read_text(encoding="utf-8"), encoding="utf-8")
    part.unlink()
    progress("prep", 28, "Trích đặc trưng âm thanh (HuBERT)…")
    run_step(python, repo, "GPT_SoVITS/prepare_datasets/2-get-hubert-wav32k.py",
             {**base_env, "cnhubert_base_dir": pm / "chinese-hubert-base"}, log_path)
    progress("prep", 33, "Trích dấu vân giọng (speaker vector)…")
    run_step(python, repo, "GPT_SoVITS/prepare_datasets/2-get-sv.py",
             {**base_env, "sv_path": pm / "sv" / "pretrained_eres2netv2w24s4ep4.ckpt"}, log_path)
    progress("prep", 38, "Trích mã ngữ nghĩa…")
    run_step(python, repo, "GPT_SoVITS/prepare_datasets/3-get-semantic.py",
             {**base_env, "pretrained_s2G": s2g, "s2config_path": "GPT_SoVITS/configs/s2v2ProPlus.json"}, log_path)
    part = opt_dir / "6-name2semantic-0.tsv"
    (opt_dir / "6-name2semantic.tsv").write_text(
        "item_name\tsemantic_audio\n" + part.read_text(encoding="utf-8").strip("\n") + "\n", encoding="utf-8"
    )
    part.unlink()

    batch = 8 if len(entries) >= 16 else max(2, len(entries) // 2)

    # 3 · SoVITS (timbre)
    progress("sovits", 40, f"Huấn luyện âm sắc SoVITS · {s2_epochs} epoch…")
    s2 = json.loads((repo / "GPT_SoVITS" / "configs" / "s2v2ProPlus.json").read_text(encoding="utf-8"))
    (opt_dir / "logs_s2_v2ProPlus").mkdir(exist_ok=True)
    s2["train"].update({
        "batch_size": batch, "epochs": s2_epochs, "text_low_lr_rate": 0.4,
        "pretrained_s2G": str(s2g), "pretrained_s2D": str(s2d) if s2d.exists() else "",
        "if_save_latest": True, "if_save_every_weights": True, "save_every_epoch": s2_epochs,
        "gpu_numbers": "0", "grad_ckpt": False, "lora_rank": 32,
    })
    s2["model"]["version"] = "v2ProPlus"
    s2["data"]["exp_dir"] = s2["s2_ckpt_dir"] = str(opt_dir)
    s2["save_weight_dir"] = str(out_dir)
    s2["name"] = exp
    s2["version"] = "v2ProPlus"
    s2_cfg = work / "s2.json"
    s2_cfg.write_text(json.dumps(s2), encoding="utf-8")
    t0 = time.time()
    run_step(python, repo, "GPT_SoVITS/s2_train.py", {}, log_path, ["--config", str(s2_cfg)])
    progress("sovits", 70, f"Xong SoVITS ({time.time() - t0:.0f}s)")

    # 4 · GPT (intonation / rhythm / pauses)
    import yaml

    progress("gpt", 72, f"Huấn luyện ngữ điệu GPT · {s1_epochs} epoch…")
    s1cfg = yaml.safe_load((repo / "GPT_SoVITS" / "configs" / "s1longer-v2.yaml").read_text(encoding="utf-8"))
    s1cfg["train"].update({
        "batch_size": batch, "epochs": s1_epochs, "save_every_n_epoch": s1_epochs,
        "if_save_every_weights": True, "if_save_latest": True, "if_dpo": False,
        "half_weights_save_dir": str(out_dir), "exp_name": exp,
    })
    s1cfg["pretrained_s1"] = str(s1)
    s1cfg["train_semantic_path"] = str(opt_dir / "6-name2semantic.tsv")
    s1cfg["train_phoneme_path"] = str(opt_dir / "2-name2text.txt")
    s1cfg["output_dir"] = str(opt_dir / "logs_s1_v2ProPlus")
    s1_cfg = work / "s1.yaml"
    s1_cfg.write_text(yaml.dump(s1cfg, default_flow_style=False), encoding="utf-8")
    t0 = time.time()
    run_step(python, repo, "GPT_SoVITS/s1_train.py", {"_CUDA_VISIBLE_DEVICES": 0, "hz": "25hz"}, log_path,
             ["--config_file", str(s1_cfg)])
    progress("gpt", 96, f"Xong GPT ({time.time() - t0:.0f}s)")

    sovits = sorted(out_dir.glob(f"{exp}_e{s2_epochs}_s*.pth"), key=lambda p: p.stat().st_mtime)
    gpt = sorted(out_dir.glob(f"{exp}-e{s1_epochs}.ckpt"), key=lambda p: p.stat().st_mtime)
    if not sovits or not gpt:
        return fail("Huấn luyện xong nhưng không thấy file trọng số đầu ra.")
    emit({
        "type": "result", "ok": True, "gpt": str(gpt[-1]), "sovits": str(sovits[-1]),
        "clips": len(entries), "speechSec": round(speech, 1), "holdout": holdout,
    })
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        raise SystemExit(fail(str(exc)[-1800:]))
