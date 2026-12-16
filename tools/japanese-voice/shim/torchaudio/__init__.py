"""Minimal torchaudio shim (soundfile + torch) for GPT-SoVITS when native torchaudio.pyd fails on Windows."""

from __future__ import annotations

import torch

from . import functional, transforms

__all__ = ["load", "save", "functional", "transforms"]


def load(filepath, *args, **kwargs):
    import soundfile as sf

    data, sr = sf.read(str(filepath), always_2d=True, dtype="float32")
    # soundfile returns (frames, channels) -> torchaudio expects (channels, frames)
    waveform = torch.from_numpy(data.T.copy())
    return waveform, int(sr)


def save(filepath, src, sample_rate, *args, **kwargs):
    import soundfile as sf

    if not torch.is_tensor(src):
        raise TypeError("src must be a Tensor")
    audio = src.detach().cpu()
    if audio.ndim == 1:
        audio = audio.unsqueeze(0)
    sf.write(str(filepath), audio.transpose(0, 1).numpy(), int(sample_rate))
