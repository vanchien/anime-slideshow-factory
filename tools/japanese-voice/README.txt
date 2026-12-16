Japanese Voice TTS (GPT-SoVITS)
===============================

Engine: https://github.com/RVC-Boss/GPT-SoVITS
- Zero-shot / few-shot TTS
- Japanese supported (text_lang=ja, prompt_lang=ja)
- Local GPU (CUDA) — no per-generation cloud fee

Install (one time):
  1. install_voice.bat
     - Clones GPT-SoVITS
     - Creates dedicated venv
     - Installs pyopenjtalk-plus (Windows wheel)
     - Installs PyTorch CUDA + inference deps
     - Downloads pretrained models from Hugging Face
  2. start_voice.bat
     - Serves api_v2 on http://127.0.0.1:9880
     - Uses local shims for torchaudio/jieba_fast when native Windows wheels fail

Check:
  check_voice.bat

In the Electron app:
  Menu -> Japanese Voice TTS
  1) Upload MP3/WAV + transcript -> Clone Voice (locks Master Voice)
  2) Paste Japanese script -> Original/Anime -> Generate -> Download

Master Voice is stored under the app userData:
  %LOCALAPPDATA%\Anime Slideshow Factory\japanese-voice\master\

Verified on this machine:
  - RTX 4060 Ti 16GB / CUDA torch detected
  - api_v2 started
  - /tts returned a playable WAV for Japanese text

