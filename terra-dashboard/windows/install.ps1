# Installs the Terra Store dashboard for this Windows user, or updates it.
# It needs no administrator rights, and never touches the numbers in "data".
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$PythonVersion = "3.13.17"
$PythonSha256 = "DCE409744B088F94C6E37BA41F8100C384C27E029E843237364C602D30D475E5"
$PythonUrl = "https://api.nuget.org/v3-flatcontainer/python/$PythonVersion/python.$PythonVersion.nupkg"

$Source = Split-Path -Parent $PSScriptRoot
$Root = Join-Path $env:LOCALAPPDATA "TerraDashboard"
$App = Join-Path $Root "app"
$Python = Join-Path $Root "python"
$Work = Join-Path $Root "new"

function Step($text) { Write-Host "  $text" }

function Get-File($url, $to) {
    foreach ($try in 1..3) {
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $to
            return
        } catch {
            if ($try -eq 3) { throw }
            Start-Sleep -Seconds 3
        }
    }
}

function Stop-Dashboard {
    $inside = $Root + [IO.Path]::DirectorySeparatorChar
    Get-Process -Name python, pythonw -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($inside, [StringComparison]::OrdinalIgnoreCase) } |
        Stop-Process -Force -ErrorAction SilentlyContinue
}

function Switch-Folder($new, $current) {
    # Windows keeps a file busy for a moment after its program ends, so try more than once.
    $old = "$current.old"
    foreach ($try in 1..10) {
        try {
            if (Test-Path -LiteralPath $current) {
                if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
                Move-Item -LiteralPath $current -Destination $old
            }
            Move-Item -LiteralPath $new -Destination $current
            break
        } catch {
            if ($try -eq 10) { throw }
            Start-Sleep -Milliseconds 800
        }
    }
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
}

if (-not [Environment]::Is64BitOperatingSystem) { throw "The dashboard needs 64-bit Windows." }
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Work | Out-Null

$mark = Join-Path $Python "terra-version.txt"
$have = ""
if (Test-Path -LiteralPath $mark) { $have = ([IO.File]::ReadAllText($mark)).Trim() }
if ($have -ne $PythonVersion) {
    Step "1/3  Getting Python $PythonVersion, about 15 MB..."
    $package = Join-Path $Work "python.zip"
    Get-File $PythonUrl $package
    if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $PythonSha256) {
        throw "The Python file that arrived is not the expected one. Try again later."
    }
    $unpacked = Join-Path $Work "python"
    [IO.Compression.ZipFile]::ExtractToDirectory($package, $unpacked)
    $tools = Join-Path $unpacked "tools"
    # With this file Python looks in these folders only, so no other Python on the PC gets in the way.
    [IO.File]::WriteAllText((Join-Path $tools "python313._pth"), "Lib`r`nDLLs`r`n..\app`r`n")
    [IO.File]::WriteAllText((Join-Path $tools "terra-version.txt"), $PythonVersion)
} else {
    Step "1/3  Python is already here."
}

Step "2/3  Putting the dashboard in place..."
$fresh = Join-Path $Work "app"
New-Item -ItemType Directory -Force -Path $fresh | Out-Null
foreach ($part in "terra_dashboard", "windows", "README.md", "THIRD-PARTY.md") {
    Copy-Item -LiteralPath (Join-Path $Source $part) -Destination $fresh -Recurse -Force
}
Stop-Dashboard
if ($have -ne $PythonVersion) { Switch-Folder $tools $Python }
Switch-Folder $fresh $App
Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue

Step "3/3  Shortcuts, then starting..."
$run = Join-Path $Python "python.exe"
& $run -m terra_dashboard setup
if ($LASTEXITCODE -ne 0) { throw "The shortcuts could not be made." }
& $run -m terra_dashboard open
if ($LASTEXITCODE -ne 0) {
    $log = Join-Path (Join-Path $Root "data") "dashboard.log"
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 15 | Write-Host }
    throw "The dashboard did not start."
}
Write-Host ""
Write-Host "  Done. The dashboard is open in your browser." -ForegroundColor Green
