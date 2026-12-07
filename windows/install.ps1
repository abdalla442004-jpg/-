# Social Publisher - Windows installer (also used to update).
# Run through install.bat (double click).
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ProgressPreference = "SilentlyContinue"

$Root    = Split-Path -Parent $PSScriptRoot
$AppHome = Join-Path $env:LOCALAPPDATA "SocialPublisher"
$Venv    = Join-Path $AppHome "venv"
$Py      = Join-Path $Venv "Scripts\python.exe"
$PyW     = Join-Path $Venv "Scripts\pythonw.exe"

function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }

New-Item -ItemType Directory -Force -Path $AppHome | Out-Null

Step "1/5 uv (Python manager)"
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression
    $env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
}
uv --version

Step "2/5 Python 3.12 + environment"
if (-not (Test-Path $Py)) {
    uv venv --python 3.12 $Venv
}

Step "3/5 Installing Social Publisher"
# stop a running worker so its files can be replaced
Get-CimInstance Win32_Process -Filter "Name like 'python%'" |
    Where-Object { $_.CommandLine -like "*social_publisher worker*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
uv pip install --python $Py --upgrade "$Root"

Step "4/5 Built-in browser (Chromium for TikTok / YouTube / Facebook / Snapchat)"
& $Py -m playwright install chromium

Step "5/5 Shortcuts"
$Shell   = New-Object -ComObject WScript.Shell
$Desktop = [Environment]::GetFolderPath("Desktop")
$lnk = $Shell.CreateShortcut((Join-Path $Desktop "Social Publisher - Setup.lnk"))
$lnk.TargetPath = $Py
$lnk.Arguments = "-m social_publisher setup"
$lnk.WorkingDirectory = $AppHome
$lnk.Save()
$media = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "SocialPublisher Media"
New-Item -ItemType Directory -Force -Path $media | Out-Null
$lnk = $Shell.CreateShortcut((Join-Path $Desktop "SocialPublisher Media.lnk"))
$lnk.TargetPath = $media
$lnk.Save()

Write-Host ""
Write-Host "Installed. Starting the setup wizard..." -ForegroundColor Green
& $Py -m social_publisher setup
