# Removes the Terra Store dashboard from this Windows user.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms

$Name = "لوحة تيرا ستور"
$Root = Join-Path $env:LOCALAPPDATA "TerraDashboard"
$Arabic = [Windows.Forms.MessageBoxOptions]::RightAlign -bor [Windows.Forms.MessageBoxOptions]::RtlReading

$question = "تمسح أرقامك ومفاتيح الربط كمان؟`n`nنعم (Yes): يتمسح كل حاجة.`nلا (No): يتمسح البرنامج بس، وأرقامك تفضل لو ثبّته تاني."
$answer = [Windows.Forms.MessageBox]::Show($question, $Name, "YesNoCancel", "Question", "Button2", $Arabic)
if ($answer -eq "Cancel") { exit }

$inside = $Root + [IO.Path]::DirectorySeparatorChar
Get-Process -Name python, pythonw -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($inside, [StringComparison]::OrdinalIgnoreCase) } |
    Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

foreach ($place in "Desktop", "Programs", "Startup") {
    $folder = [Environment]::GetFolderPath($place)
    if (-not $folder) { continue }
    $shortcut = Join-Path $folder "$Name.lnk"
    if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
}

Set-Location ([IO.Path]::GetTempPath())
$parts = @("app", "python", "new", "app.old", "python.old")
if ($answer -eq "Yes") { $parts += "data" }
foreach ($part in $parts) {
    $folder = Join-Path $Root $part
    if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
}
if ((Test-Path -LiteralPath $Root) -and -not (Get-ChildItem -LiteralPath $Root -Force)) { Remove-Item -LiteralPath $Root -Force }
Remove-Item -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\TerraDashboard" -Recurse -Force -ErrorAction SilentlyContinue

[void][Windows.Forms.MessageBox]::Show("اتمسحت. تقارير الـ PDF لسه في المستندات.", $Name, "OK", "Information", "Button1", $Arabic)
