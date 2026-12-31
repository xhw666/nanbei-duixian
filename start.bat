@echo off
chcp 65001 >nul
cd /d "%~dp0"
if "%PORT%"=="" set PORT=4173
echo 正在启动「南北对线局」...
echo 浏览器会自动打开 http://localhost:%PORT%
echo 关闭本窗口或按 Ctrl+C 即可停止服务。
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:%PORT%'"
node server.mjs
pause
