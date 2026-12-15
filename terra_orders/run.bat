@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul || (echo Python mesh mitsatab. nazzelo men python.org we 3allem 3ala "Add to PATH" & pause & exit /b)
python -c "import playwright" 2>nul || (echo Installing Playwright... & python -m pip install -q playwright)
python terra_orders.py %*
echo.
pause
