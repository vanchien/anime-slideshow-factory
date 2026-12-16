"""Alias jieba_fast -> jieba when the C extension cannot be built on Windows."""

from jieba import *  # noqa: F403
import jieba as _jieba

__all__ = [name for name in dir(_jieba) if not name.startswith("_")]
