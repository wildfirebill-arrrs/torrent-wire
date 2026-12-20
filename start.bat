@echo off
setlocal EnableExtensions
title Torrent Wire
cd /d "%~dp0"

node --version >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found.
  echo Install Node.js 22.12 or newer from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 (
  echo Torrent Wire needs Node.js 22.12 or newer. Your version is:
  node -v
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 goto fail
)

if not exist "dist\web\index.html" (
  echo Building the web UI...
  call npm run build
  if errorlevel 1 goto fail
)

if "%PORT%"=="0" set "PORT="
if defined PORT goto have_port
for /f %%p in ('%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -Command "$p=8787; while($p -lt 8800){$l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,$p); try{$l.Start();$l.Stop();Write-Output $p; break}catch{$p++}}"') do set "PORT=%%p"
:have_port
if not defined PORT set "PORT=8787"

echo.
echo Starting Torrent Wire at http://127.0.0.1:%PORT%
echo Keep this window open while you use Torrent Wire. Press Ctrl+C to stop it.
echo.
start "" /b %SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 3; Start-Process 'http://127.0.0.1:%PORT%'"
call npm start
if errorlevel 1 goto fail
exit /b 0

:fail
echo.
echo Torrent Wire did not start.
pause
exit /b 1
