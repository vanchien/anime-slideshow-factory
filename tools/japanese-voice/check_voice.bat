@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "ROOT=%LOCALAPPDATA%\Anime Slideshow Factory\gpt-sovits"
set "REPO=%ROOT%\repo"
set "VENV=%ROOT%\venv"
set "URL=http://127.0.0.1:9880"

echo === check_voice.bat ===
echo.

where nvidia-smi >nul 2>&1
if errorlevel 1 (
  echo [WARN] nvidia-smi khong co trong PATH.
) else (
  echo [GPU]
  nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
)

echo.
if exist "%REPO%\api_v2.py" (
  echo [OK] Repo: %REPO%
) else (
  echo [FAIL] Thieu repo GPT-SoVITS. Chay install_voice.bat
)

if exist "%VENV%\Scripts\python.exe" (
  echo [OK] Venv: %VENV%
  call "%VENV%\Scripts\activate.bat"
  python -c "import torch,sys; print('[OK] torch', torch.__version__, 'cuda', torch.cuda.is_available())" 2>nul || echo [WARN] Chua import duoc torch trong venv.
) else (
  echo [FAIL] Thieu venv. Chay install_voice.bat
)

echo.
echo Checking API %URL% ...
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%URL%/' -TimeoutSec 3; Write-Host '[OK] API phan hoi' $r.StatusCode } catch { if ($_.Exception.Response -and $_.Exception.Response.StatusCode.value__ -ge 400) { Write-Host '[OK] API dang chay (HTTP' $_.Exception.Response.StatusCode.value__ ')' } else { try { Invoke-WebRequest -UseBasicParsing -Uri '%URL%/tts' -Method POST -ContentType 'application/json' -Body '{}' -TimeoutSec 3 | Out-Null; Write-Host '[OK] API /tts reachable' } catch { if ($_.Exception.Response) { Write-Host '[OK] API /tts dang chay' } else { Write-Host '[FAIL] API chua chay. Chay start_voice.bat' } } } }"

echo.
echo Master Voice app data:
if exist "%LOCALAPPDATA%\Anime Slideshow Factory\japanese-voice\master\master.json" (
  echo [OK] master.json ton tai
  type "%LOCALAPPDATA%\Anime Slideshow Factory\japanese-voice\master\master.json"
) else (
  echo [INFO] Chua clone Master Voice trong app.
)
exit /b 0
