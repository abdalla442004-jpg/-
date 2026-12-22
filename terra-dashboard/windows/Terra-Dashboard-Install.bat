@echo off
chcp 65001 >nul
title Terra Store Dashboard
echo.
echo   Terra Store dashboard: installing, or updating if it is already here.
echo   It takes a minute or two, then the dashboard opens by itself.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';" ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072;" ^
  "$work = Join-Path $env:TEMP ('TerraDashboard-' + [guid]::NewGuid().ToString('N').Substring(0, 8));" ^
  "New-Item -ItemType Directory -Force -Path $work | Out-Null;" ^
  "$zip = Join-Path $work 'files.zip'; $script = $null; $why = $null;" ^
  "foreach ($branch in 'claude/youthful-dijkstra-1tqptx', 'claude/social-media-publisher-tool-3yldvk') {" ^
  "  try {" ^
  "    Invoke-WebRequest -UseBasicParsing -Uri ('https://github.com/abdalla442004-jpg/-/archive/refs/heads/' + $branch + '.zip') -OutFile $zip;" ^
  "    $files = Join-Path $work 'files'; if (Test-Path $files) { Remove-Item -Recurse -Force $files };" ^
  "    Expand-Archive -Path $zip -DestinationPath $files -Force;" ^
  "    $script = Get-ChildItem $files -Directory | ForEach-Object { Join-Path $_.FullName 'terra-dashboard\windows\install.ps1' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1;" ^
  "    if ($script) { break }" ^
  "  } catch { $why = $_ }" ^
  "};" ^
  "try { if ($script) { & $script } elseif ($why) { throw $why } else { throw 'The dashboard files were not found.' } }" ^
  "catch { Write-Host ''; Write-Host ('  ' + $_) -ForegroundColor Red; Write-Host ('  ' + $_.InvocationInfo.PositionMessage); exit 1 }" ^
  "finally { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue };" ^
  "exit 0"
if errorlevel 1 (
  echo.
  echo   It did not finish. Take a screenshot of this window and send it to Claude.
  echo.
  pause
  exit /b 1
)
timeout /t 5 >nul
