# Optional: use the tool from claude.ai (browser / phone) too.
# Serves the MCP server locally and opens a free Cloudflare tunnel to it.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Py = Join-Path $env:LOCALAPPDATA "SocialPublisher\venv\Scripts\python.exe"

if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
    winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
$token = (& $Py -m social_publisher http-token).Trim()
Start-Process -WindowStyle Minimized -FilePath $Py -ArgumentList "-m social_publisher mcp-http --port 8765 --token $token"
Write-Host ""
Write-Host "Look for the https://....trycloudflare.com link below, then add this as a custom connector in claude.ai:" -ForegroundColor Green
Write-Host "    https://<that-link>/$token/mcp" -ForegroundColor Yellow
Write-Host "Keep this window open while you use it."
cloudflared tunnel --url http://127.0.0.1:8765
