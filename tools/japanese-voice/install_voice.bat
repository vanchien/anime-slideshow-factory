@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "ROOT=%LOCALAPPDATA%\Anime Slideshow Factory\gpt-sovits"
set "REPO=%ROOT%\repo"
set "VENV=%ROOT%\venv"
set "PYTHON_BIN=python"
set "REQ_FILTERED=%ROOT%\requirements.filtered.txt"

echo === install_voice.bat (GPT-SoVITS for Japanese Voice TTS) ===
echo Root: %ROOT%

where git >nul 2>&1
if errorlevel 1 (
  echo [FAIL] Chua co git trong PATH.
  exit /b 1
)

where python >nul 2>&1
if errorlevel 1 (
  echo [FAIL] Chua co python trong PATH. Can Python 3.10-3.12.
  exit /b 1
)

if not exist "%ROOT%" mkdir "%ROOT%"

if not exist "%REPO%\api_v2.py" (
  echo Cloning RVC-Boss/GPT-SoVITS ...
  if exist "%REPO%" rmdir /s /q "%REPO%"
  git clone --depth 1 https://github.com/RVC-Boss/GPT-SoVITS.git "%REPO%"
  if errorlevel 1 (
    echo [FAIL] git clone that bai.
    exit /b 1
  )
) else (
  echo Repo da co: %REPO%
)

if not exist "%REPO%\GPT_SoVITS\pretrained_models\fast_langdetect" (
  mkdir "%REPO%\GPT_SoVITS\pretrained_models\fast_langdetect"
)

if not exist "%VENV%\Scripts\python.exe" (
  echo Tao venv rieng ...
  "%PYTHON_BIN%" -m venv "%VENV%"
  if errorlevel 1 (
    echo [FAIL] Tao venv that bai.
    exit /b 1
  )
)

call "%VENV%\Scripts\activate.bat"
python -m pip install --upgrade pip setuptools wheel

echo.
echo [1/4] Cai pyopenjtalk-plus (wheel Windows, import van la pyopenjtalk) ...
pip install "pyopenjtalk-plus>=0.4.1"
if errorlevel 1 (
  echo [FAIL] pyopenjtalk-plus cai that bai. Can de doc Japanese G2P.
  exit /b 1
)

echo.
echo [2/4] Cai PyTorch CUDA neu chua co ...
python -c "import torch; print(torch.__version__, torch.cuda.is_available())" 2>nul
if errorlevel 1 (
  pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
)

echo.
echo [3/4] Cai extra-req ...
if exist "%REPO%\extra-req.txt" (
  pip install -r "%REPO%\extra-req.txt" --no-deps
)

echo.
echo [4/5] Cai inference deps toi thieu (tranh build C++ fail tren Windows) ...
pip install "transformers<4.50" fastapi uvicorn python-multipart ffmpeg-python soundfile einops peft sentencepiece "librosa==0.10.2" numba scipy tqdm pyyaml "pytorch-lightning>=2.4" LangSegment x-transformers matplotlib fast_langdetect split_lang jieba cn2an pypinyin resampy huggingface_hub "wordsegment>=1.3,<2" g2p_en nltk

echo.
echo [5/5] Tai pretrained models neu thieu ...
if not exist "%REPO%\GPT_SoVITS\pretrained_models\gsv-v2final-pretrained\s2G2333k.pth" (
  cd /d "%REPO%"
  python -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='lj1995/GPT-SoVITS', local_dir='GPT_SoVITS/pretrained_models', allow_patterns=['chinese-hubert-base/*','chinese-roberta-wwm-ext-large/*','gsv-v2final-pretrained/*','s1v3.ckpt','sv/*'])"
  cd /d "%~dp0"
)

echo.
python -c "import pyopenjtalk,sys; print('[OK] pyopenjtalk', getattr(pyopenjtalk,'__version__','ok'))"
python -c "import torch; print('[OK] torch', torch.__version__, 'cuda=', torch.cuda.is_available())" 2>nul || echo [WARN] torch chua san sang

echo.
echo [OK] Buoc cai dat da chay xong.
echo start_voice.bat se dung shim torchaudio/jieba_fast neu wheel native loi.
echo Tiep theo: start_voice.bat
exit /b 0
