@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "ROOT=%LOCALAPPDATA%\Anime Slideshow Factory\gpt-sovits"
set "REPO=%ROOT%\repo"
set "VENV=%ROOT%\venv"
set "PORT=9880"
set "SHIM=%~dp0shim"

echo === start_voice.bat ===
powershell -NoProfile -WindowStyle Hidden -Command "try { $c = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction Stop | Select-Object -First 1; if ($c) { exit 2 } } catch { exit 0 }"
if %ERRORLEVEL%==2 (
  echo [OK] GPT-SoVITS da chay tren 127.0.0.1:%PORT% — khong mo them cua so.
  exit /b 0
)
if not exist "%REPO%\api_v2.py" (
  echo [FAIL] Chua cai GPT-SoVITS. Chay install_voice.bat truoc.
  exit /b 1
)
if not exist "%VENV%\Scripts\python.exe" (
  echo [FAIL] Chua co venv. Chay install_voice.bat truoc.
  exit /b 1
)

call "%VENV%\Scripts\activate.bat"
cd /d "%REPO%"

REM GPT-SoVITS points fast_langdetect cache here; library will not auto-create a custom path.
if not exist "%REPO%\GPT_SoVITS\pretrained_models\fast_langdetect" (
  mkdir "%REPO%\GPT_SoVITS\pretrained_models\fast_langdetect"
)

REM Prefer shim when native torchaudio CUDA wheel fails to load on some Windows setups.
set "PYTHONPATH=%SHIM%;%PYTHONPATH%"
REM Japanese prompt_text / ASR JSON must not go through cp1252 charmap.
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
chcp 65001 >nul

if exist "%REPO%\GPT_SoVITS\pretrained_models\v2Pro\s2Gv2ProPlus.pth" (
  echo Model: v2ProPlus ^(zero-shot similarity cao hon v2^)
) else (
  echo Model: v2 ^(khong tim thay v2ProPlus^)
)
echo Starting GPT-SoVITS api_v2 on 127.0.0.1:%PORT% ...
echo CUDA se tu detect neu PyTorch + driver NVIDIA san sang.
python api_v2.py -a 127.0.0.1 -p %PORT%
exit /b %ERRORLEVEL%
