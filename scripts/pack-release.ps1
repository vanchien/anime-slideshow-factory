# Assemble the portable Windows folder after electron-builder --win dir.
param(
  [string]$Stage = "D:\JPAuto-release\stage",
  [string]$AppDir = "D:\JPAuto-release\build\win-unpacked"
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path (Join-Path $AppDir "Anime Slideshow Factory.exe"))) {
  throw "Chua co ban unpacked: $AppDir"
}
if (-not (Test-Path (Join-Path $Stage "runtime\python\python.exe"))) {
  throw "Chua copy runtime vao $Stage\runtime"
}

Get-ChildItem $Stage -Force | Where-Object { $_.Name -ne "runtime" } | Remove-Item -Recurse -Force
Copy-Item (Join-Path $AppDir "*") $Stage -Recurse -Force

@"
@echo off
cd /d "%~dp0"
start "" "Anime Slideshow Factory.exe"
"@ | Set-Content -LiteralPath (Join-Path $Stage "Chay.bat") -Encoding ASCII

@"
Anime Slideshow Factory
=======================

May khac chi can:
1. Tai het cac file zip cua ban phat hanh.
2. Giai nen tat ca vao CUNG MOT thu muc.
3. Mo Chay.bat hoac "Anime Slideshow Factory.exe".

Khong can cai Node.js, Python, FFmpeg hay VOICEVOX.
Can Windows 10/11 64-bit. Giong noi GPT-SoVITS can card NVIDIA va driver NVIDIA.

Khong copy thu muc nay vao o dia khac roi chi mang file exe. Runtime phai nam canh file exe.
"@ | Set-Content -LiteralPath (Join-Path $Stage "DOC-TRUOC.txt") -Encoding UTF8

Write-Output "staged $Stage"
