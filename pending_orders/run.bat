@echo off
chcp 65001 >nul
cd /d "%~dp0"
python -c "import playwright" 2>nul || (echo Installing Playwright... & python -m pip install -q playwright)
python pending_orders.py %*
echo.
pause
