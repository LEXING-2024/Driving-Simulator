@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 端州·鼎湖 REAL DRIVE ...
start "REAL DRIVE SERVER" cmd /k "npm run dev -- --port 5180 --strictPort"
timeout /t 4 >nul
start "" "http://127.0.0.1:5180/"
