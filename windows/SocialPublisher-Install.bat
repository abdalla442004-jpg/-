@echo off
chcp 65001 >nul
title Social Publisher - Installer
echo ===============================================
echo    Social Publisher - downloading and installing
echo ===============================================
set "DEST=%LOCALAPPDATA%\SocialPublisher\src"
set "ZIP=%TEMP%\SocialPublisher.zip"
set "URL=https://github.com/abdalla442004-jpg/-/archive/refs/heads/claude/social-media-publisher-tool-3yldvk.zip"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';" ^
  "Write-Host 'Downloading...';" ^
  "Invoke-WebRequest -UseBasicParsing -Uri '%URL%' -OutFile '%ZIP%';" ^
  "if (Test-Path '%DEST%') { Remove-Item -Recurse -Force '%DEST%' };" ^
  "New-Item -ItemType Directory -Force -Path '%DEST%' | Out-Null;" ^
  "Expand-Archive -Path '%ZIP%' -DestinationPath '%DEST%' -Force;" ^
  "$src = Get-ChildItem '%DEST%' -Directory | Select-Object -First 1;" ^
  "& (Join-Path $src.FullName 'windows\install.ps1')"
if errorlevel 1 (
  echo.
  echo Something went wrong. Take a screenshot of this window and send it to Claude.
)
echo.
pause
