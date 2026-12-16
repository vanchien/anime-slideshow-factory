from __future__ import annotations

import torch


def resample(waveform: torch.Tensor, orig_freq: int, new_freq: int, *args, **kwargs) -> torch.Tensor:
    if int(orig_freq) == int(new_freq):
        return waveform
    if waveform.ndim == 1:
        waveform = waveform.unsqueeze(0)
        squeeze = True
    else:
        squeeze = False
    # (channels, time) -> (1, channels, time) for interpolate
    x = waveform.unsqueeze(0)
    length = max(1, int(round(waveform.shape[-1] * float(new_freq) / float(orig_freq))))
    y = torch.nn.functional.interpolate(x, size=length, mode="linear", align_corners=False)
    y = y.squeeze(0)
    return y.squeeze(0) if squeeze else y
