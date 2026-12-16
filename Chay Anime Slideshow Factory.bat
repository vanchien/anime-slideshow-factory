@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Anime Slideshow Factory

where npm >nul 2>&1
if errorlevel 1 (
  echo Không thấy npm. Hãy cài Node.js rồi mở lại file này.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Đang cài thư viện lần đầu...
  call npm.cmd install
  if errorlevel 1 (
    echo Cài đặt thất bại.
    pause
    exit /b 1
  )
)

echo Đang mở Anime Slideshow Factory...
call npm.cmd run dev
if errorlevel 1 (
  echo Ứng dụng thoát với lỗi.
  pause
)
