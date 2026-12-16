param(
  [string]$Stage = "D:\JPAuto-release\stage",
  [string]$OutDir = "D:\JPAuto-release\dist",
  [int64]$LimitBytes = 1800MB
)

$ErrorActionPreference = "Stop"
if (Test-Path $OutDir) { Remove-Item -LiteralPath $OutDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$files = Get-ChildItem -LiteralPath $Stage -Recurse -File | Sort-Object FullName
$part = 1
$batch = New-Object System.Collections.Generic.List[string]
$batchBytes = [int64]0

function Write-Part([int]$Index, [System.Collections.Generic.List[string]]$Items) {
  if ($Items.Count -eq 0) { return }
  $name = "AnimeSlideshowFactory-win-x64-part{0:D2}.zip" -f $Index
  $zip = Join-Path $OutDir $name
  $list = Join-Path $OutDir ("part{0:D2}.txt" -f $Index)
  $normalized = $Items | ForEach-Object { $_.Replace("\", "/") }
  [System.IO.File]::WriteAllLines($list, $normalized)
  Push-Location $Stage
  try {
    & tar.exe -a -c -f $zip --files-from $list
    if ($LASTEXITCODE -ne 0) { throw "tar failed for $name" }
  } finally {
    Pop-Location
  }
  Remove-Item -LiteralPath $list -Force
  $size = (Get-Item -LiteralPath $zip).Length
  Write-Output ("{0} {1:N1} MB" -f $name, ($size / 1MB))
}

foreach ($file in $files) {
  $relative = $file.FullName.Substring($Stage.Length).TrimStart("\")
  if ($batch.Count -gt 0 -and ($batchBytes + $file.Length) -gt $LimitBytes) {
    Write-Part $part $batch
    $part += 1
    $batch = New-Object System.Collections.Generic.List[string]
    $batchBytes = 0
  }
  if ($file.Length -gt $LimitBytes) { throw "File qua lon: $relative" }
  $batch.Add($relative)
  $batchBytes += $file.Length
}
Write-Part $part $batch
Write-Output "done"
