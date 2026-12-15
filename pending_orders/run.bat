@echo off
chcp 65001 >nul
cd /d "%~dp0"
python pending_orders.py %*
echo.
pause
