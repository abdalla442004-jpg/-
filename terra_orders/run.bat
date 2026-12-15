@echo off
cd /d "%~dp0"
where python >nul 2>nul || (echo Python is not installed. Get it from python.org and tick "Add Python to PATH". & pause & exit /b)
python -c "import playwright" 2>nul || (echo First run: installing Playwright, please wait... & python -m pip install -q playwright)
python terra_orders.py
pause
