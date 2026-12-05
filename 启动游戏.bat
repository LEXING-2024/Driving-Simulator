@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 端州·鼎湖 REAL DRIVE ...

rem 5173 上已经有 dev server 就直接复用，不再开第二个 vite
powershell -NoProfile -Command "try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:5173/@vite/client').StatusCode -eq 200) { exit 0 } } catch {}; exit 1"
if errorlevel 1 (
  start "REAL DRIVE SERVER" cmd /k "npm run dev -- --port 5173 --strictPort"
  timeout /t 4 >nul
)

start "" "http://127.0.0.1:5173/"
