"""Local OpenVoice V2 runner.

The script reads one JSON job from stdin and writes one JSON result to stdout.
It does not upload audio and does not download weights. Offline flags are set
before any optional import.
"""

import json
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"


def emit(payload):
    print(json.dumps(payload, ensure_ascii=False))


def fail(message):
    emit({"ok": False, "message": message})
    return 1


def main():
    try:
        job = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        return fail("Job OpenVoice không phải JSON.")
    text = str(job.get("text") or "").strip()
    reference = str(job.get("reference") or "")
    output = str(job.get("output") or "")
    checkpoint = str(job.get("checkpoint") or "")
    emotion = str(job.get("emotion") or "anime")
    if not text or not reference or not output or not checkpoint:
        return fail("Thiếu text, mẫu giọng, file đích hoặc thư mục checkpoint.")
    if emotion not in ("", "anime"):
        return fail("OpenVoice V2 không nhận kiểu cảm xúc này. Không đổi pitch để giả lập.")
    if not os.path.isfile(reference):
        return fail("Không thấy file mẫu giọng trên máy.")
    if not os.path.isdir(checkpoint):
        return fail("Chưa có thư mục checkpoint OpenVoice V2.")
    try:
        import torch
    except Exception as error:
        return fail(f"PyTorch chưa được cài: {error}")
    preference = str(job.get("device") or "auto")
    cuda = bool(torch.cuda.is_available())
    device = "cpu"
    if preference == "cuda":
        if not cuda:
            return fail("Thiếu CUDA. Hãy chọn CPU fallback.")
        device = "cuda:0"
    elif preference == "auto" and cuda:
        free, _total = torch.cuda.mem_get_info()
        limit = int(job.get("vramLimitMb") or 8192) * 1024 * 1024
        device = "cuda:0" if free >= min(limit, 2 * 1024 * 1024 * 1024) else "cpu"
    try:
        from melo.api import TTS
        from openvoice import se_extractor
        from openvoice.api import ToneColorConverter
    except Exception as error:
        return fail(f"OpenVoice V2 chưa được cài trên máy: {error}")
    try:
        os.makedirs(os.path.dirname(output), exist_ok=True)
        converter_dir = os.path.join(checkpoint, "converter")
        converter = ToneColorConverter(os.path.join(converter_dir, "config.json"), device=device)
        converter.load_ckpt(os.path.join(converter_dir, "checkpoint.pth"))
        tts = TTS(language="JP", device=device)
        speaker_ids = tts.hps.data.spk2id
        speaker_key = "JP" if "JP" in speaker_ids else next(iter(speaker_ids))
        base_path = output + ".base.wav"
        speed = float(job.get("speed") or 1)
        tts.tts_to_file(text, speaker_ids[speaker_key], base_path, speed=speed)
        target_se, _name = se_extractor.get_se(reference, converter, vad=True)
        source_path = os.path.join(checkpoint, "base_speakers", "ses", "jp.pth")
        if not os.path.isfile(source_path):
            return fail("Checkpoint OpenVoice không có base speaker tiếng Nhật.")
        source_se = torch.load(source_path, map_location=device)
        converter.convert(audio_src_path=base_path, src_se=source_se, tgt_se=target_se, output_path=output)
        embedding = os.path.splitext(output)[0] + ".se.pt"
        torch.save(target_se, embedding)
        if os.path.isfile(base_path):
            os.remove(base_path)
    except Exception as error:
        return fail(f"OpenVoice V2 lỗi: {error}")
    emit(
        {
            "ok": True,
            "wavPath": output,
            "embeddingPath": embedding,
            "modelVersion": "openvoice-v2",
            "device": "cuda" if device.startswith("cuda") else "cpu",
            "cloned": True,
            "emotionApplied": False,
            "speedApplied": True,
            "note": "OpenVoice V2 chạy local. Không gửi audio ra ngoài.",
        }
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
