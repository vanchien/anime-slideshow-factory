from jieba.posseg import *  # noqa: F403
import jieba.posseg as _psg

__all__ = [name for name in dir(_psg) if not name.startswith("_")]
