@echo off
chcp 65001 >nul
"%LOCALAPPDATA%\SocialPublisher\venv\Scripts\python.exe" -m social_publisher setup
pause
