from __future__ import annotations

import torch

from . import functional as F


class Resample(torch.nn.Module):
    def __init__(self, orig_freq: int = 16000, new_freq: int = 16000, *args, **kwargs):
        super().__init__()
        self.orig_freq = int(orig_freq)
        self.new_freq = int(new_freq)

    def forward(self, waveform: torch.Tensor) -> torch.Tensor:
        return F.resample(waveform, self.orig_freq, self.new_freq)
